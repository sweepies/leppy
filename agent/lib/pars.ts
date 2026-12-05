import { allStores, money } from "./claims";
import { leppy, leppyTx, type Row } from "./db";
import { describeRole, NotAllowed, type User } from "./identity";
import { currentPars, parReport, type ParLine } from "./legacy-data";
import { notifyUser } from "./notify";
import { SITE_URL } from "./site";

// Pars: how many of each deli item a store makes a day.
//
// The deli manager owns their store's pars and is the one who changes them.
// The deli regional manager watches every store's and, when one is costing
// money, asks the store to change it. The request goes to the deli manager;
// if they do not act it goes to their store manager. Nobody above the store
// changes a par.

/** A par worth acting on: the suggestion differs by this share of the par, and this much is thrown out or the item sells out. */
const WORTH_CHANGING = 0.12;
const WORTH_DOLLARS = 150;

const isDeliRegional = (u: User) => u.role === "regional_manager" && (u.dept_cd == null || u.dept_cd === "DLI");

// The par in force is read in legacy-data.ts, next to the figures it is compared with.
export { currentPars };

function pick(lines: ParLine[], item: string): ParLine[] {
  const asked = item.trim().toLowerCase();
  const byNumber = lines.filter((l) => String(l.itm_nbr) === asked);
  if (byNumber.length) return byNumber;
  const words = asked.split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !["the", "par", "sandwich", "sandwiches"].includes(w));
  if (!words.length) return [];
  return lines.filter((l) => words.every((w) => l.item.toLowerCase().split(/[^a-z0-9]+/).some((t) => t.startsWith(w.replace(/s$/, "")))));
}

/** What the figures say about moving from one par to another, in a sentence. */
function effect(l: ParLine, to: number): string {
  if (to < l.par && l.avg_thrown_out > 0) {
    const fewer = Math.max(0, Math.min(l.avg_thrown_out, l.par - to));
    return `About ${Math.round(l.avg_thrown_out)} a day were being thrown out; this should cut that by about ${Math.round(fewer)}, roughly ${money(Math.round(fewer * (l.thrown_out_dollars_per_day / Math.max(l.avg_thrown_out, 0.01)) * 30))} a month.`;
  }
  if (to > l.par && l.days_sold_out > 0) return `It sold out on ${l.days_sold_out} of the last ${l.days} days, so there were sales being missed.`;
  return "";
}

export interface SetParInput { item: string; par: number; str_nbr?: number; reason?: string }

/**
 * Change the par for one deli item at one store. A deli or store manager
 * changes their own store's; a deli regional manager changes one at a store
 * in their region, which is recorded and announced as stepping in.
 * Setting a par to what it already is changes nothing and says so.
 */
export async function setPar(user: User, input: SetParInput, opts: { tellRegional?: boolean } = {}): Promise<Row> {
  const stores = await allStores();
  const regional = isDeliRegional(user);
  if (user.role === "regional_manager" && !regional) throw new NotAllowed("Pars are a deli matter. This person is the produce regional manager; the deli regional manager and the deli managers set them.");
  if (user.role === "dept_manager" && user.dept_cd !== "DLI") throw new NotAllowed(`Pars are set by the deli. This person is the ${describeRole(user)}.`);

  // Pars belong to the store. A regional manager asks for a change; they do not make it.
  if (regional) throw new NotAllowed("A regional manager does not change a store's pars. The store's deli manager does. Ask for the change with request_par_change and it goes to them; if they do not act it goes to the store manager.");
  if (input.str_nbr != null && input.str_nbr !== user.str_nbr) throw new NotAllowed(`This person can only change pars at their own store, ${stores.get(user.str_nbr!)?.name ?? user.str_nbr}.`);
  const store = user.str_nbr!;
  const name = stores.get(store)?.name ?? `store ${store}`;

  if (!Number.isInteger(input.par) || input.par < 0) return { ok: false, problem: "A par is a whole number of items to make each day." };
  const lines = (await parReport(user.org_id, [store], user.id)).byStore.get(store) ?? [];
  const matches = pick(lines, input.item);
  if (matches.length === 0) return { ok: false, problem: `No deli item made at ${name} matches "${input.item}".`, items: lines.map((l) => l.item) };
  if (matches.length > 1) return { ok: false, problem: `"${input.item}" could be more than one item. Ask which.`, could_be: matches.map((l) => l.item) };
  const line = matches[0]!;

  const outcome = await leppyTx(async (q) => {
    // One change at a time per store and item, so two people do not both "change it from 40".
    await q("select pg_advisory_xact_lock(hashtext('leppy.par'), $1::int)", [store * 100000 + (line.itm_nbr % 100000)]);
    const [latest] = await q("select par_qty, set_as, stepped_in, extract(epoch from now() - set_at)::int as age_s from store_pars where org_id = $1 and str_nbr = $2 and itm_nbr = $3 order by set_at desc limit 1", [user.org_id, store, line.itm_nbr]);
    const was = latest ? Number(latest.par_qty) : line.par;
    if (was === input.par) return { same: true as const, was, latest };
    if (input.par > Math.max(was * 3, was + 30)) return { tooBig: true as const, was };
    const [row] = await q<{ id: string }>(
      "insert into store_pars (org_id, str_nbr, itm_nbr, par_qty, was_qty, set_by, set_as, stepped_in, reason) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id",
      [user.org_id, store, line.itm_nbr, input.par, was, user.id, describeRole(user), false, input.reason?.trim().slice(0, 200) || null],
    );
    return { id: row!.id, was };
  });
  if ("same" in outcome) return { ok: true, changed: false, item: line.item, store: name, par: outcome.was, what_happened: `The ${line.item} par at ${name} is already ${outcome.was}${outcome.latest ? `, set by ${outcome.latest.stepped_in ? "the regional manager" : outcome.latest.set_as}` : ""}. Nothing changed.` };
  if ("tooBig" in outcome) return { ok: false, problem: `${input.par} is more than three times the current par of ${outcome.was}. If that is really meant, ask them to confirm the number.` };

  const why = effect({ ...line, par: outcome.was }, input.par);
  const reason = input.reason?.trim() ? ` They said: "${input.reason.trim().slice(0, 200)}".` : "";
  let told = 0;
  // The store changed its own par: the deli regional manager is kept in the picture.
  const region = stores.get(store)!.rgn_cd;
  const overseers = await leppy<{ id: string }>("select id from users where org_id = $1 and not is_bot and role = 'regional_manager' and rgn_cd = $2 and (dept_cd is null or dept_cd = 'DLI')", [user.org_id, region]);
  const news = `${name} changed its ${line.item} par from ${outcome.was} to ${input.par}. ${why}`.trim();
  // When the change answers the regional manager's own request, they hear it once, from that answer.
  if (opts.tellRegional !== false) for (const p of overseers) if ((await notifyUser(p.id, { kind: "par_changed", ref: `par:${outcome.id}`, body: news })).recorded) told++;
  // A request from the regional manager for this item is answered by the change.
  await leppy("update par_requests set status = 'done', answered_by = $4, answered_at = now() where org_id = $1 and str_nbr = $2 and itm_nbr = $3 and status in ('asked', 'escalated')", [user.org_id, store, line.itm_nbr, user.id]);
  return {
    ok: true,
    changed: true,
    item: line.item,
    store: name,
    was: outcome.was,
    now: input.par,
    suggested: line.suggested_par,
    expected: why || undefined,
    told: `${told} regional manager${told === 1 ? "" : "s"}`,
    starts: "tomorrow morning",
    // The store's par sheet is drawn from the pars in force, so this change is already on it.
    updated_par_sheet: `${SITE_URL}/par-sheet/${store}`,
  };
}

/**
 * Pars that are costing money, with whether the store has acted. For a deli
 * or store manager: their own store. For a deli regional manager: every store
 * in the region, worst first, so they can see where to step in.
 */
export async function parReview(user: User, onlyStore?: number): Promise<Row> {
  const stores = await allStores();
  const regional = isDeliRegional(user);
  if (user.role === "regional_manager" && !regional) throw new NotAllowed("Pars are a deli matter. This person is the produce regional manager.");
  if (user.role === "dept_manager" && user.dept_cd !== "DLI") throw new NotAllowed(`Pars are a deli matter. This person is the ${describeRole(user)}.`);
  let scope = regional ? [...stores.values()].filter((s) => s.rgn_cd === user.rgn_cd).map((s) => s.number) : [user.str_nbr!];
  if (onlyStore != null) {
    if (!scope.includes(onlyStore)) throw new NotAllowed("That store is outside what this person looks after.");
    scope = [onlyStore];
  }
  // The lines carry the par in force and the same suggestion par_advice gives, so the two always agree.
  const { byStore, set } = await parReport(user.org_id, scope, user.id);
  const rows: Row[] = [];
  for (const store of scope) {
    for (const l of byStore.get(store) ?? []) {
      const mine = set.get(`${store}:${l.itm_nbr}`);
      const gap = l.change;
      const costly = l.thrown_out_dollars_per_month >= WORTH_DOLLARS || l.days_sold_out >= l.days / 2;
      if (Math.abs(gap) < Math.max(2, l.par * WORTH_CHANGING) || !costly) continue;
      // After a change the figures are the old par's: what is left to save is what the new par would still throw out.
      const dollars = gap < 0 ? (l.par_changed ? (l.saves_dollars_per_month ?? 0) : l.thrown_out_dollars_per_month) : 0;
      const before = l.par_changed ? ` under the old par of ${l.par_before_change}` : "";
      rows.push({
        store: stores.get(store)?.name,
        str_nbr: store,
        item: l.item,
        par_now: l.par,
        suggested_par: l.suggested_par,
        problem: gap < 0 ? `about ${Math.round(l.avg_thrown_out)} a day thrown out${before}, ${money(l.thrown_out_dollars_per_month)} a month` : `sold out on ${l.days_sold_out} of the last ${l.days} days${before}`,
        dollars_per_month: dollars,
        store_has_changed_it: mine ? `yes, to ${mine.par}` : "no, still on the printed par",
        par_changed: l.par_changed,
      });
    }
  }
  rows.sort((a, b) => b.dollars_per_month - a.dollars_per_month);
  const untouched = rows.filter((r) => String(r.store_has_changed_it).startsWith("no"));
  return {
    ok: true,
    for: regional ? `deli pars across region ${user.rgn_cd}` : `deli pars at ${stores.get(scope[0]!)?.name}`,
    pars_worth_changing: rows.slice(0, 12),
    summary: rows.length
      ? `${rows.length} par${rows.length === 1 ? "" : "s"} worth changing, ${money(rows.reduce((s, r) => s + r.dollars_per_month, 0))} a month being thrown out. ${untouched.length} ${untouched.length === 1 ? "has" : "have"} not been touched by the store.`
      : "Every par is close to what sells. Nothing needs changing.",
    who_changes_pars: regional
      ? "The store's deli manager changes pars; a regional manager cannot. Ask the store with request_par_change. If the deli manager does not act, it goes to their store manager."
      : "This person changes their own store's pars with set_par.",
  };
}

// ---------------------------------------------------------------------------
// Asking a store to change a par, and what happens if it does not
// ---------------------------------------------------------------------------

/** How long a request waits with the deli manager before it goes to the store manager. */
const ESCALATE_AFTER_MINUTES = 5;

const REQUEST_SELECT = `select r.*, extract(epoch from now() - r.created_at)::int as age_s from par_requests r`;

async function storePeople(orgId: string, store: number, who: "deli" | "store_manager"): Promise<{ id: string }[]> {
  return leppy(
    who === "deli"
      ? "select id from users where org_id = $1 and not is_bot and str_nbr = $2 and role = 'dept_manager' and dept_cd = 'DLI'"
      : "select id from users where org_id = $1 and not is_bot and str_nbr = $2 and role = 'store_manager'",
    [orgId, store],
  );
}

/**
 * A deli regional manager asks a store to change a par. It goes to the
 * store's deli manager. One open request per store and item: asking again
 * returns the one already out.
 */
export async function requestParChange(user: User, input: { item: string; par: number; str_nbr: number; reason?: string }): Promise<Row> {
  if (!isDeliRegional(user)) throw new NotAllowed("Only the deli regional manager asks a store to change a par.");
  const stores = await allStores();
  const s = stores.get(input.str_nbr);
  if (!s) return { ok: false, problem: `There is no store ${input.str_nbr}.` };
  if (s.rgn_cd !== user.rgn_cd) throw new NotAllowed(`${s.name} is in another region.`);
  if (!Number.isInteger(input.par) || input.par < 0) return { ok: false, problem: "A par is a whole number of items to make each day." };
  const lines = (await parReport(user.org_id, [s.number])).byStore.get(s.number) ?? [];
  const matches = pick(lines, input.item);
  if (matches.length !== 1) return { ok: false, problem: matches.length ? `"${input.item}" could be more than one item. Ask which.` : `No deli item made at ${s.name} matches "${input.item}".`, items: (matches.length ? matches : lines).map((l) => l.item) };
  const line = matches[0]!;
  const now = line.par;
  if (now === input.par) return { ok: true, asked: false, what_happened: `${s.name}'s ${line.item} par is already ${now}. Nothing to ask.` };

  const [open] = await leppy(`${REQUEST_SELECT} where r.org_id = $1 and r.str_nbr = $2 and r.itm_nbr = $3 and r.status in ('asked', 'escalated')`, [user.org_id, s.number, line.itm_nbr]);
  if (open) return { ok: true, asked: false, request_id: Number(open.id), what_happened: `${s.name} has already been asked to change its ${line.item} par to ${open.to_par}, and it is ${open.status === "escalated" ? "now with the store manager" : "with the deli manager"}. It was not asked again.` };

  const reason = input.reason?.trim().slice(0, 200) || null;
  const [row] = await leppy<{ id: string }>(
    "insert into par_requests (org_id, rgn_cd, str_nbr, itm_nbr, itm_name, from_par, to_par, reason, asked_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id",
    [user.org_id, s.rgn_cd, s.number, line.itm_nbr, line.item, now, input.par, reason, user.id],
  );
  if (!row) return { ok: true, asked: false, what_happened: `${s.name} was just asked about its ${line.item} par. It was not asked again.` };
  const why = effect({ ...line, par: now }, input.par);
  const body = `Your regional manager is asking you to change the ${line.item} par at ${s.name} from ${now} to ${input.par}. ${why}${reason ? ` They said: "${reason}".` : ""} Reply yes to change it, or tell me why not.`.replace(/\s+/g, " ");
  const deli = await storePeople(user.org_id, s.number, "deli");
  let told = 0;
  for (const p of deli) if ((await notifyUser(p.id, { kind: "par_request", ref: `par_request:${row.id}`, body })).recorded) told++;
  return {
    ok: true,
    asked: true,
    request_id: Number(row.id),
    store: s.name,
    item: line.item,
    from: now,
    to: input.par,
    sent_to: told ? `${told} deli manager${told === 1 ? "" : "s"} at ${s.name}` : `nobody yet: no one holds the deli manager job at ${s.name}`,
    what_next: `If the deli manager has not acted in ${ESCALATE_AFTER_MINUTES} minutes it goes to the store manager by itself.`,
  };
}

/**
 * The store answers a regional manager's request. The deli manager answers
 * while it is with them; the store manager once it has been escalated, or at
 * any time. Yes makes the change in the answerer's name. First answer wins.
 */
export async function answerParRequest(user: User, input: { request_id?: number; the_only_open_one?: boolean; answer: "yes" | "no"; note?: string }): Promise<Row> {
  const atStore = user.role === "store_manager" || (user.role === "dept_manager" && user.dept_cd === "DLI");
  if (!atStore || user.str_nbr == null) throw new NotAllowed("A par request is answered by the store's deli manager or store manager.");
  const open = await leppy(`${REQUEST_SELECT} where r.org_id = $1 and r.str_nbr = $2 and r.status in ('asked', 'escalated') order by r.created_at`, [user.org_id, user.str_nbr]);
  let r = input.request_id != null ? open.find((x) => Number(x.id) === input.request_id) : open.length === 1 ? open[0] : undefined;
  if (!r && input.request_id != null) {
    const [any] = await leppy(`${REQUEST_SELECT} where r.org_id = $1 and r.id = $2`, [user.org_id, input.request_id]);
    if (!any || Number(any.str_nbr) !== user.str_nbr) return { ok: false, problem: "There is no par request with that number for this store." };
    return { ok: true, changed: false, what_happened: `That request was already ${any.status === "done" ? "done" : any.status}. Nothing changed.` };
  }
  if (!r) return open.length ? { ok: false, problem: "More than one par request is waiting. Ask which.", waiting: open.map((x) => ({ request_id: Number(x.id), item: x.itm_name, to: x.to_par })) } : { ok: false, problem: "No par request is waiting for this store." };
  const stores = await allStores();
  const name = stores.get(user.str_nbr)?.name ?? `store ${user.str_nbr}`;

  if (input.answer === "no") {
    const note = input.note?.trim().slice(0, 200) || null;
    if (!note) return { ok: false, problem: "Ask them why not, in a few words, so their regional manager knows." };
    const claimed = await leppy("update par_requests set status = 'declined', answered_by = $2, answered_at = now(), answer_note = $3 where id = $1 and status in ('asked', 'escalated') returning id", [r.id, user.id, note]);
    if (!claimed.length) return { ok: true, changed: false, what_happened: "Someone else at the store answered that request first. Nothing changed." };
    await notifyUser(r.asked_by, { kind: "par_request_answered", ref: `par_request:${r.id}:no`, body: `${name} is keeping its ${r.itm_name} par at ${r.from_par}, not changing to ${r.to_par}. The ${describeRole(user).split(" at ")[0]} said: "${note}". Reply escalate to take it to the store manager.` });
    return { ok: true, changed: false, declined: true, what_happened: `Told their regional manager the par stays at ${r.from_par}, and why.` };
  }
  const claimed = await leppy("update par_requests set status = 'done', answered_by = $2, answered_at = now(), answer_note = $3 where id = $1 and status in ('asked', 'escalated') returning id", [r.id, user.id, input.note?.trim().slice(0, 200) || null]);
  if (!claimed.length) return { ok: true, changed: false, what_happened: "Someone else at the store answered that request first. Nothing changed." };
  const done = await setPar(user, { item: String(r.itm_nbr), par: Number(r.to_par), reason: "asked for by the regional manager" }, { tellRegional: false });
  await notifyUser(r.asked_by, { kind: "par_request_answered", ref: `par_request:${r.id}:yes`, body: `${name} has changed its ${r.itm_name} par from ${r.from_par} to ${r.to_par}, as you asked.` });
  return { ...done, request_id: Number(r.id), as_asked_by: "their regional manager" };
}

/**
 * The regional manager's requests waiting on this person's answer right now,
 * oldest first: for a deli manager every open one at their store, for a store
 * manager the ones that have been escalated to them. Whoever holds the job
 * now sees them, whether or not they held it when the request was made.
 */
export async function openParRequestsFor(user: User): Promise<{ id: number; item: string; from: number; to: number; escalated: boolean; reason: string | null; age_s: number }[]> {
  const deli = user.role === "dept_manager" && user.dept_cd === "DLI";
  if (user.str_nbr == null || (!deli && user.role !== "store_manager")) return [];
  const rows = await leppy(
    `select id, itm_name, from_par, to_par, status, reason, extract(epoch from now() - created_at)::int as age_s
     from par_requests where org_id = $1 and str_nbr = $2 and status = any($3::text[]) order by created_at limit 8`,
    [user.org_id, user.str_nbr, deli ? ["asked", "escalated"] : ["escalated"]],
  );
  return rows.map((r) => ({ id: Number(r.id), item: String(r.itm_name), from: Number(r.from_par), to: Number(r.to_par), escalated: r.status === "escalated", reason: r.reason, age_s: Number(r.age_s) }));
}

/** Send one waiting request on to the store manager. Returns false when it was no longer waiting. */
async function escalate(r: Row, why: string): Promise<boolean> {
  const claimed = await leppy("update par_requests set status = 'escalated', escalated_at = now() where id = $1 and status in ('asked', 'declined') returning id", [r.id]);
  if (!claimed.length) return false;
  const stores = await allStores();
  const name = stores.get(Number(r.str_nbr))?.name ?? `store ${r.str_nbr}`;
  const body = `Your regional manager asked for the ${r.itm_name} par at ${name} to change from ${r.from_par} to ${r.to_par}${r.reason ? ` ("${r.reason}")` : ""}. ${why} As store manager, reply yes to change it, or tell me why not.`;
  for (const p of await storePeople(r.org_id, Number(r.str_nbr), "store_manager")) await notifyUser(p.id, { kind: "par_request", ref: `par_request:${r.id}:store_manager`, body });
  return true;
}

/** A regional manager's own requests, and escalating one to the store manager. */
export async function parRequests(user: User, input: { escalate?: number } = {}): Promise<Row> {
  const stores = await allStores();
  if (input.escalate != null) {
    if (!isDeliRegional(user)) throw new NotAllowed("Only the deli regional manager escalates a par request.");
    const [r] = await leppy(`${REQUEST_SELECT} where r.org_id = $1 and r.id = $2 and r.rgn_cd = $3`, [user.org_id, input.escalate, user.rgn_cd]);
    if (!r) return { ok: false, problem: "There is no par request with that number in this region." };
    if (r.status === "escalated") return { ok: true, escalated: false, what_happened: "That request is already with the store manager. Nothing changed." };
    if (r.status === "done") return { ok: true, escalated: false, what_happened: "The store has already made that change. Nothing to escalate." };
    const went = await escalate(r, r.status === "declined" ? `The deli manager said no: "${r.answer_note}".` : "The deli manager has not acted on it.");
    return { ok: true, escalated: went, what_happened: went ? `It is now with the store manager at ${stores.get(Number(r.str_nbr))?.name}.` : "It was answered a moment ago. Nothing changed." };
  }
  const rows = isDeliRegional(user)
    ? await leppy(`${REQUEST_SELECT} where r.org_id = $1 and r.rgn_cd = $2 order by r.created_at desc limit 20`, [user.org_id, user.rgn_cd])
    : await leppy(`${REQUEST_SELECT} where r.org_id = $1 and r.str_nbr = $2 order by r.created_at desc limit 20`, [user.org_id, user.str_nbr]);
  const words: Record<string, string> = { asked: "with the deli manager", escalated: "with the store manager", done: "changed", declined: "declined by the store" };
  return {
    ok: true,
    requests: rows.map((r) => ({ request_id: Number(r.id), store: stores.get(Number(r.str_nbr))?.name, item: r.itm_name, from: r.from_par, to: r.to_par, status: words[r.status] ?? r.status, why_not: r.answer_note ?? undefined, asked_minutes_ago: Math.round(Number(r.age_s) / 60) })),
  };
}

/** Called by the clock: requests the deli manager has sat on go to the store manager, and the asker is told. */
export async function escalateStaleParRequests(): Promise<number> {
  const stale = await leppy(`${REQUEST_SELECT} where r.status = 'asked' and r.created_at < now() - make_interval(mins => $1)`, [ESCALATE_AFTER_MINUTES]);
  const stores = await allStores();
  let n = 0;
  for (const r of stale) {
    if (!(await escalate(r, `The deli manager has not acted on it in ${ESCALATE_AFTER_MINUTES} minutes.`))) continue;
    n++;
    await notifyUser(r.asked_by, { kind: "par_request_escalated", ref: `par_request:${r.id}:escalated`, body: `${stores.get(Number(r.str_nbr))?.name}'s deli manager has not acted on the ${r.itm_name} par, so it has gone to their store manager.` });
  }
  return n;
}
