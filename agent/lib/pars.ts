import { allStores, money } from "./claims";
import { leppy, leppyTx, type Row } from "./db";
import { describeRole, NotAllowed, type User } from "./identity";
import { parReport, type ParLine } from "./legacy-data";
import { notifyUser } from "./notify";
import { SITE_URL } from "./site";

// Pars: how many of each deli item a store makes a day.
//
// The deli manager owns their store's pars and changes them. The deli
// regional manager watches every store's, and steps in to change one when a
// store has left an expensive par alone. Either way the other side is told.

/** A par worth acting on: the suggestion differs by this share of the par, and this much is thrown out or the item sells out. */
const WORTH_CHANGING = 0.12;
const WORTH_DOLLARS = 150;

const isDeliRegional = (u: User) => u.role === "regional_manager" && (u.dept_cd == null || u.dept_cd === "DLI");

/** The latest par each store has set for each item. */
export async function currentPars(orgId: string, stores: number[]): Promise<Map<string, { par: number; set_as: string; stepped_in: boolean; age_s: number }>> {
  const rows = await leppy(
    `select distinct on (str_nbr, itm_nbr) str_nbr, itm_nbr, par_qty, set_as, stepped_in, extract(epoch from now() - set_at)::int as age_s
     from store_pars where org_id = $1 and str_nbr = any($2::int[]) order by str_nbr, itm_nbr, set_at desc`,
    [orgId, stores],
  );
  return new Map(rows.map((r) => [`${r.str_nbr}:${r.itm_nbr}`, { par: Number(r.par_qty), set_as: r.set_as, stepped_in: r.stepped_in, age_s: Number(r.age_s) }]));
}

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
export async function setPar(user: User, input: SetParInput): Promise<Row> {
  const stores = await allStores();
  const regional = isDeliRegional(user);
  if (user.role === "regional_manager" && !regional) throw new NotAllowed("Pars are a deli matter. This person is the produce regional manager; the deli regional manager and the deli managers set them.");
  if (user.role === "dept_manager" && user.dept_cd !== "DLI") throw new NotAllowed(`Pars are set by the deli. This person is the ${describeRole(user)}.`);

  let store: number;
  if (regional) {
    if (input.str_nbr == null) return { ok: false, problem: "Say which store's par to change.", stores: [...stores.values()].filter((s) => s.rgn_cd === user.rgn_cd).map((s) => ({ number: s.number, name: s.name })) };
    const s = stores.get(input.str_nbr);
    if (!s) return { ok: false, problem: `There is no store ${input.str_nbr}.` };
    if (s.rgn_cd !== user.rgn_cd) throw new NotAllowed(`${s.name} is in another region. This person can only change pars at stores in region ${user.rgn_cd}.`);
    store = s.number;
  } else {
    if (input.str_nbr != null && input.str_nbr !== user.str_nbr) throw new NotAllowed(`This person can only change pars at their own store, ${stores.get(user.str_nbr!)?.name ?? user.str_nbr}.`);
    store = user.str_nbr!;
  }
  const name = stores.get(store)?.name ?? `store ${store}`;

  if (!Number.isInteger(input.par) || input.par < 0) return { ok: false, problem: "A par is a whole number of items to make each day." };
  const lines = (await parReport(user.org_id, [store])).byStore.get(store) ?? [];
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
      [user.org_id, store, line.itm_nbr, input.par, was, user.id, describeRole(user), regional, input.reason?.trim().slice(0, 200) || null],
    );
    return { id: row!.id, was };
  });
  if ("same" in outcome) return { ok: true, changed: false, item: line.item, store: name, par: outcome.was, what_happened: `The ${line.item} par at ${name} is already ${outcome.was}${outcome.latest ? `, set by ${outcome.latest.stepped_in ? "the regional manager" : outcome.latest.set_as}` : ""}. Nothing changed.` };
  if ("tooBig" in outcome) return { ok: false, problem: `${input.par} is more than three times the current par of ${outcome.was}. If that is really meant, ask them to confirm the number.` };

  const why = effect({ ...line, par: outcome.was }, input.par);
  const reason = input.reason?.trim() ? ` They said: "${input.reason.trim().slice(0, 200)}".` : "";
  let told = 0;
  if (regional) {
    // Stepping in: the store's deli manager and store manager hear it from their regional manager.
    const people = await leppy<{ id: string }>("select id from users where org_id = $1 and not is_bot and str_nbr = $2 and (role = 'store_manager' or (role = 'dept_manager' and dept_cd = 'DLI'))", [user.org_id, store]);
    const body = `Your regional manager has changed the ${line.item} par at ${name} from ${outcome.was} to ${input.par}. ${why}${reason} Make ${input.par} from tomorrow. Your new par sheet: ${SITE_URL}/par-sheet/${store}`.replace(/\s+/g, " ");
    for (const p of people) if ((await notifyUser(p.id, { kind: "par_stepped_in", ref: `par:${outcome.id}`, body })).recorded) told++;
  } else {
    // The store changed its own par: the deli regional manager is kept in the picture.
    const region = stores.get(store)!.rgn_cd;
    const people = await leppy<{ id: string }>("select id from users where org_id = $1 and not is_bot and role = 'regional_manager' and rgn_cd = $2 and (dept_cd is null or dept_cd = 'DLI')", [user.org_id, region]);
    const body = `${name} changed its ${line.item} par from ${outcome.was} to ${input.par}. ${why}`.trim();
    for (const p of people) if ((await notifyUser(p.id, { kind: "par_changed", ref: `par:${outcome.id}`, body })).recorded) told++;
  }
  return {
    ok: true,
    changed: true,
    item: line.item,
    store: name,
    was: outcome.was,
    now: input.par,
    suggested: line.suggested_par,
    expected: why || undefined,
    stepped_in: regional || undefined,
    told: regional ? `${told} at the store (deli manager and store manager)` : `${told} regional manager${told === 1 ? "" : "s"}`,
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
  const [{ byStore }, set] = await Promise.all([parReport(user.org_id, scope), currentPars(user.org_id, scope)]);
  const rows: Row[] = [];
  for (const store of scope) {
    for (const l of byStore.get(store) ?? []) {
      const mine = set.get(`${store}:${l.itm_nbr}`);
      const par = mine?.par ?? l.par;
      const gap = l.suggested_par - par;
      const costly = l.thrown_out_dollars_per_month >= WORTH_DOLLARS || l.days_sold_out >= l.days / 2;
      if (Math.abs(gap) < Math.max(2, par * WORTH_CHANGING) || !costly) continue;
      rows.push({
        store: stores.get(store)?.name,
        str_nbr: store,
        item: l.item,
        par_now: par,
        suggested_par: l.suggested_par,
        problem: gap < 0 ? `about ${Math.round(l.avg_thrown_out)} a day thrown out, ${money(l.thrown_out_dollars_per_month)} a month` : `sold out on ${l.days_sold_out} of the last ${l.days} days`,
        dollars_per_month: gap < 0 ? l.thrown_out_dollars_per_month : 0,
        store_has_changed_it: mine ? `yes, to ${mine.par}${mine.stepped_in ? " (by the regional manager)" : ""}` : "no, still on the printed par",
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
      ? "The store's deli manager changes pars. Nudge them first with an instruction; if a store leaves an expensive par alone, change it yourself with set_par and they are told."
      : "This person changes their own store's pars with set_par.",
  };
}
