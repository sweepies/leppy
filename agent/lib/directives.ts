import { leppy, leppyTx, storyToday, type Row } from "./db";
import { NotAllowed, describeRole, type User } from "./identity";
import { notifyUser } from "./notify";
import { allStores, deptName, personLabel, regionNames, span, type Store } from "./claims";

// Directives travel down the chain (a task, a goal, a policy) and roll-ups
// come back up. People join and swap roles all day, so the audience of a
// directive is never stored: it is whoever matches at the moment of asking.

/**
 * The condition that makes user `u` part of directive `d`'s audience right
 * now. Bots and regional managers are never in an audience, nor is the
 * sender. A department directive reaches that department's managers, and the
 * store managers too when the directive says so.
 */
export const IN_AUDIENCE = `
  u.org_id = d.org_id and not u.is_bot and u.role <> 'regional_manager'
  and u.id is distinct from d.created_by
  and (d.audience_rgn_cd is null or u.rgn_cd = d.audience_rgn_cd)
  and (d.audience_str_nbr is null or u.str_nbr = d.audience_str_nbr)
  and (d.audience_dept_cd is null or u.dept_cd = d.audience_dept_cd
       or (d.audience_store_managers and u.role = 'store_manager'))`;

/** A directive people can still act on: not cancelled and already started. */
const IS_OPEN = `d.cancelled_at is null and d.starts_on <= $TODAY::date`;

const SEND_GAP_SECONDS = 120;
const REPEAT_WINDOW_MINUTES = 10;

const problem = (text: string, extra: Row = {}) => ({ ok: false as const, problem: text, ...extra });

export interface Directive {
  id: string;
  org_id: string;
  kind: "task" | "goal" | "policy";
  body: string;
  created_by: string | null;
  audience_rgn_cd: string | null;
  audience_str_nbr: number | null;
  audience_dept_cd: string | null;
  audience_store_managers: boolean;
  due_on: string | null;
  urgent: boolean;
  cancelled_at: string | null;
  age_s: number;
}

const DIRECTIVE_COLUMNS = `d.id, d.org_id, d.kind, d.body, d.created_by, d.audience_rgn_cd, d.audience_str_nbr, d.audience_dept_cd,
  d.audience_store_managers, d.due_on::text as due_on, d.urgent, d.cancelled_at, extract(epoch from now() - d.created_at)::int as age_s`;

function shortDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** Who a directive is for, in words: 'produce managers in region W01'. */
export function audienceWords(d: Pick<Directive, "audience_rgn_cd" | "audience_str_nbr" | "audience_dept_cd" | "audience_store_managers">, stores: Map<number, Store>): string {
  const dept = d.audience_dept_cd === "PRD" ? "produce managers" : d.audience_dept_cd === "DLI" ? "deli managers" : "every manager";
  const who = d.audience_dept_cd && d.audience_store_managers ? `${dept} and store managers` : dept;
  const where = d.audience_str_nbr ? `at ${stores.get(d.audience_str_nbr)?.name ?? `store ${d.audience_str_nbr}`}` : d.audience_rgn_cd ? `in region ${d.audience_rgn_cd}` : "in all regions";
  return `${who} ${where}`;
}

/** The finished text a person in the audience receives. */
function noticeText(d: Pick<Directive, "kind" | "body" | "urgent" | "due_on">, from: string): string {
  const body = /[.!?]$/.test(d.body) ? d.body : `${d.body}.`;
  const due = d.due_on ? ` Due ${shortDate(d.due_on)}.` : "";
  // Text that already says how to answer is left as it is.
  const ask = /reply done/i.test(body) ? "" : d.kind === "task" ? " Reply done when it's finished." : " Reply got it once you've read it.";
  return `${d.urgent ? "URGENT. " : ""}From ${from}: ${body}${due}${ask}`;
}

/** Run a job for every entry, a few at a time, so a large audience is told quickly. */
async function inBatches<T, R>(items: T[], size: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(job))));
  return out;
}

/** Tell everyone in the directive's audience right now. Repeat-safe: a person is told once per directive. */
export async function announce(d: Directive, from: string): Promise<{ audience: number; texted: number; held_by_send_cap: number; not_reached_by_text: number }> {
  const people = await leppy<{ id: string }>(`select u.id from users u join directives d on d.id = $1 where ${IN_AUDIENCE} order by u.id`, [d.id]);
  const body = noticeText(d, from);
  const results = await inBatches(people, 6, (p) => notifyUser(p.id, { kind: "directive", ref: `directive:${d.id}`, body, urgent: d.urgent }).catch(() => ({ recorded: false, texted: false, reason: "failed" })));
  const texted = results.filter((r) => r.texted).length;
  const held = results.filter((r) => !r.texted && r.reason === "held until they next text").length;
  return { audience: people.length, texted, held_by_send_cap: held, not_reached_by_text: people.length - texted - held };
}

// ---------------------------------------------------------------------------
// Sending.
// ---------------------------------------------------------------------------

export interface SendInput {
  kind: "task" | "goal" | "policy";
  body: string;
  audience_department?: "produce" | "deli";
  audience_store?: number;
  include_store_managers?: boolean;
  due_on?: string;
  urgent?: boolean;
  all_regions?: boolean;
}

/**
 * Send a directive from a regional manager to their own department's managers
 * in their own region (and the store managers when asked), or from a game
 * master to all regions. One per sender every two minutes; the same
 * words again within ten minutes return the directive already sent.
 */
export async function sendDirective(user: User, input: SendInput): Promise<Row> {
  const regional = user.role === "regional_manager";
  if (!regional && !user.is_gm) throw new NotAllowed("Only a regional manager can send instructions down to stores.");
  const stores = await allStores();

  const body = input.body.trim().replace(/\s+/g, " ");
  if (body.length < 8) return problem("That is too short to send. Restate what the stores should do in one or two sentences.");

  // A regional manager addresses their own region only. A game master who is not one speaks for head office.
  const headOffice = !regional || (user.is_gm && input.all_regions === true);
  if (input.all_regions && !user.is_gm) throw new NotAllowed(`A regional manager can only address their own region, ${user.rgn_cd}.`);
  let rgn: string | null = headOffice ? null : user.rgn_cd;
  let str: number | null = null;
  if (input.audience_store != null) {
    const store = stores.get(input.audience_store);
    if (!store) return problem(`There is no store ${input.audience_store}.`, { stores: [...stores.values()].filter((s) => headOffice || s.rgn_cd === user.rgn_cd).map((s) => ({ number: s.number, name: s.name })) });
    if (!headOffice && store.rgn_cd !== user.rgn_cd) throw new NotAllowed(`${store.name} is in region ${store.rgn_cd}. This person is the regional manager for ${user.rgn_cd} and can only address their own stores.`);
    str = store.number;
    rgn = store.rgn_cd;
  }
  const asked = input.audience_department === "produce" ? "PRD" : input.audience_department === "deli" ? "DLI" : null;
  // A regional manager speaks to their own department: it is the default, and the other one is refused.
  if (!headOffice && asked && asked !== user.dept_cd) {
    throw new NotAllowed(`This person is the ${describeRole(user)}, so they can only send instructions to ${deptName(user.dept_cd)} managers (and store managers). The ${deptName(asked)} managers take theirs from the ${deptName(asked)} regional manager.`);
  }
  const dept = headOffice ? asked : user.dept_cd;
  // Store managers are only a separate choice when a department is named; with none, everyone is addressed.
  const storeManagersToo = dept !== null && input.include_store_managers === true;

  const today = storyToday().date;
  if (input.due_on) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.due_on) || Number.isNaN(Date.parse(`${input.due_on}T00:00:00Z`))) return problem("The due date is not a real date. Use YYYY-MM-DD.");
    if (input.due_on < today) return problem(`The due date ${input.due_on} is already past; today is ${today}.`);
  }

  type Outcome = { repeat: Directive } | { wait: number } | { created: Directive };
  let outcome: Outcome;
  try {
    outcome = await leppyTx<Outcome>(async (q) => {
      // One sender's directives take turns, so a double tap cannot slip past the checks below.
      await q("select pg_advisory_xact_lock(hashtext($1))", [`leppy.directive:${user.id}`]);
      const [same] = await q<Directive>(
        `select ${DIRECTIVE_COLUMNS} from directives d
         where d.created_by = $1 and d.cancelled_at is null and lower(d.body) = lower($2)
           and d.created_at > now() - make_interval(mins => $3) order by d.created_at desc limit 1`,
        [user.id, body, REPEAT_WINDOW_MINUTES],
      );
      if (same) return { repeat: same };
      const [last] = await q<{ age_s: number }>("select extract(epoch from now() - max(created_at))::int as age_s from directives where created_by = $1", [user.id]);
      if (last?.age_s != null && last.age_s < SEND_GAP_SECONDS) return { wait: SEND_GAP_SECONDS - last.age_s };
      const [d] = await q<Directive>(
        `insert into directives as d (org_id, kind, body, created_by, audience_rgn_cd, audience_str_nbr, audience_dept_cd, audience_store_managers, starts_on, due_on, urgent)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning ${DIRECTIVE_COLUMNS}`,
        [user.org_id, input.kind, body, user.id, rgn, str, dept, storeManagersToo, today, input.due_on ?? null, input.urgent ?? false],
      );
      return { created: d! };
    });
  } catch {
    return problem("The instruction could not be saved just now. Nothing was sent; try once more.");
  }

  if ("wait" in outcome) {
    return problem(`Nothing was sent. A sender can send one instruction every two minutes; they may send again in ${outcome.wait} seconds.`, { may_send_again_in_seconds: outcome.wait });
  }
  if ("repeat" in outcome) {
    const d = outcome.repeat;
    const roll = await rollUp(d, null, stores);
    return {
      ok: true,
      result: "repeat",
      what_happened: `The same instruction was already sent ${span(d.age_s)} ago. It was not sent again.`,
      directive_id: Number(d.id),
      sent_to: audienceWords(d, stores),
      counts: roll.counts,
    };
  }

  const d = outcome.created;
  const from = headOffice ? "head office" : user.name ? `${user.name}, your regional manager` : "your regional manager";
  const reach = await announce(d, from);
  return {
    ok: true,
    result: "sent",
    directive_id: Number(d.id),
    kind: d.kind,
    urgent: d.urgent,
    sent_to: audienceWords(d, stores),
    people_it_is_for: reach.audience,
    texted_now: reach.texted,
    held_back_by_send_cap: reach.held_by_send_cap,
    not_reached_by_text: reach.not_reached_by_text,
    note: reach.audience === 0 ? "Nobody holds those roles yet. People who join later will see it when they ask what they have to do." : reach.audience > reach.texted ? "Anyone not texted now hears it the next time they text Leppy." : undefined,
  };
}

// ---------------------------------------------------------------------------
// The receiving end.
// ---------------------------------------------------------------------------

const open = (sql: string, todayParam: number) => sql.replace("$TODAY", `$${todayParam}`);

/** Directives addressed to this person right now, oldest first, with their own answer to each. */
export async function directivesFor(user: User): Promise<(Directive & { my_status: "seen" | "done" | null; my_note: string | null; answered_s: number | null; sender: Row | null })[]> {
  return leppy(
    `select ${DIRECTIVE_COLUMNS}, a.status as my_status, a.note as my_note, extract(epoch from now() - a.updated_at)::int as answered_s,
            case when s.id is null then null else json_build_object('name', s.name, 'role', s.role, 'rgn_cd', s.rgn_cd, 'dept_cd', s.dept_cd) end as sender
     from directives d
     join users u on u.id = $1
     left join directive_acks a on a.directive_id = d.id and a.user_id = u.id
     left join users s on s.id = d.created_by
     where ${open(IS_OPEN, 2)} and ${IN_AUDIENCE}
       and d.created_at > now() - interval '30 days'
     order by d.created_at
     limit 40`,
    [user.id, storyToday().date],
  );
}

function directiveView(d: Directive & { my_status?: string | null; my_note?: string | null; answered_s?: number | null; sender?: Row | null }, stores: Map<number, Store>): Row {
  const today = storyToday().date;
  return {
    directive_id: Number(d.id),
    kind: d.kind,
    urgent: d.urgent || undefined,
    says: d.body,
    from: d.created_by === null ? "head office" : d.sender?.role === "regional_manager" ? personLabel(d.sender, stores).replace(/^the /, "") : "head office",
    sent: `${span(d.age_s)} ago`,
    due: d.due_on ?? undefined,
    overdue: d.due_on && d.due_on < today ? true : undefined,
    my_status: d.my_status === "done" ? "done" : d.my_status === "seen" ? "seen, not done" : "not answered",
    answered: d.answered_s != null ? `${span(d.answered_s)} ago` : undefined,
    my_note: d.my_note ?? undefined,
  };
}

export async function myDirectives(user: User): Promise<Row> {
  const stores = await allStores();
  const all = await directivesFor(user);
  const todo = all.filter((d) => d.my_status !== "done");
  const done = all.filter((d) => d.my_status === "done");
  return {
    ok: true,
    open_count: todo.length,
    open: todo.map((d) => directiveView(d, stores)),
    done_count: done.length,
    done: done.slice(-5).map((d) => directiveView(d, stores)),
    note: user.role === "regional_manager" ? "Instructions go down to stores, so a regional manager has none of their own. Use directive_status to see how the ones they sent are going." : undefined,
  };
}

export interface MarkInput { directive_id?: number; the_only_open_one?: boolean; status: "seen" | "done"; note?: string }

/**
 * Record this person's answer to a directive. Done stays done: marking it
 * again, or marking it seen afterwards, changes nothing and says when it was
 * done.
 */
export async function markDirective(user: User, input: MarkInput): Promise<Row> {
  const stores = await allStores();
  const mine = await directivesFor(user);
  let target = mine.find((d) => Number(d.id) === input.directive_id);

  if (!input.directive_id) {
    if (!input.the_only_open_one) return problem("Say which instruction: a directive id, or the_only_open_one true.");
    const todo = mine.filter((d) => d.my_status !== "done");
    // 'Done' for a task comes before 'done' for a goal or policy that only needs reading.
    const candidates = input.status === "done" && todo.some((d) => d.kind === "task") ? todo.filter((d) => d.kind === "task") : todo;
    if (candidates.length > 1) return problem("More than one instruction is open. Ask which one they mean.", { open: candidates.map((d) => directiveView(d, stores)) });
    if (candidates.length === 1) target = candidates[0];
    else {
      // Nothing open: a second 'done' most likely repeats the last one they finished.
      const last = mine.filter((d) => d.my_status === "done").sort((a, b) => (a.answered_s ?? 0) - (b.answered_s ?? 0))[0];
      if (!last) return problem("There are no open instructions for this person, so there is nothing to mark.");
      return { ok: true, result: "already_done", what_happened: `Nothing is open. "${last.body}" was already marked done ${span(last.answered_s ?? 0)} ago. Nothing was changed.`, directive: directiveView(last, stores) };
    }
  }

  if (!target) {
    const [d] = await leppy<{ cancelled_at: string | null }>("select cancelled_at from directives where id = $1 and org_id = $2", [input.directive_id, user.org_id]);
    if (!d) return problem(`There is no instruction ${input.directive_id}.`);
    if (d.cancelled_at) return problem(`Instruction ${input.directive_id} was cancelled, so there is nothing to mark.`);
    throw new NotAllowed(`Instruction ${input.directive_id} is not addressed to this person, so they cannot mark it.`);
  }

  const note = input.note?.trim() || null;
  let changed: Row[];
  try {
    changed = await leppy(
      `insert into directive_acks as a (directive_id, user_id, status, note) values ($1, $2, $3, $4)
       on conflict (directive_id, user_id) do update
         set status = excluded.status, note = coalesce(excluded.note, a.note), updated_at = now()
         where a.status = 'seen' and excluded.status = 'done'
       returning a.status`,
      [target.id, user.id, input.status, note],
    );
  } catch {
    return problem("That could not be saved just now. Try once more.");
  }
  const view = directiveView({ ...target, my_status: changed.length ? input.status : target.my_status, answered_s: changed.length ? 0 : target.answered_s }, stores);
  if (changed.length) {
    return { ok: true, result: input.status === "done" ? "marked_done" : "marked_seen", what_happened: input.status === "done" ? "Marked done. Their regional manager's roll-up shows it now." : "Marked as seen. It stays open until they say it is done.", directive: view };
  }
  const when = `${span(target.answered_s ?? 0)} ago`;
  return {
    ok: true,
    result: target.my_status === "done" ? "already_done" : "already_seen",
    what_happened: target.my_status === "done" ? `This was already marked done ${when}. Nothing was changed.` : `This was already marked as seen ${when}. Nothing was changed.`,
    directive: view,
  };
}

// ---------------------------------------------------------------------------
// The roll-up.
// ---------------------------------------------------------------------------

interface RollUp {
  counts: { audience: number; done: number; seen_not_done: number; no_response: number };
  by_store: Row[];
}

/**
 * Who is in a directive's audience right now and how each has answered,
 * grouped by store. `onlyRgn` narrows it to one region, and `onlyDept` to
 * one department's managers and the store managers.
 */
export async function rollUp(d: Directive, onlyRgn: string | null, stores: Map<number, Store>, onlyDept: string | null = null): Promise<RollUp> {
  const people = await leppy<Row>(
    `select u.id, u.name, u.role, u.dept_cd, u.str_nbr, u.rgn_cd, a.status, a.note, extract(epoch from now() - a.updated_at)::int as answered_s
     from directives d
     join users u on ${IN_AUDIENCE}
     left join directive_acks a on a.directive_id = d.id and a.user_id = u.id
     where d.id = $1 and ($2::text is null or u.rgn_cd = $2)
       and ($3::text is null or u.dept_cd = $3 or u.role = 'store_manager')
     order by u.str_nbr, u.role, u.dept_cd, u.id`,
    [d.id, onlyRgn, onlyDept],
  );
  const counts = {
    audience: people.length,
    done: people.filter((p) => p.status === "done").length,
    seen_not_done: people.filter((p) => p.status === "seen").length,
    no_response: people.filter((p) => !p.status).length,
  };
  // Names are listed while the audience fits in one text; beyond that, counts per store.
  const named = people.length <= 40;
  const job = (p: Row) => {
    const what = p.role === "store_manager" ? "store manager" : p.dept_cd === "PRD" ? "produce manager" : "deli manager";
    return p.name ? `${p.name} (${what})` : what;
  };
  const groups = new Map<number, Row[]>();
  for (const p of people) groups.set(p.str_nbr, [...(groups.get(p.str_nbr) ?? []), p]);
  const by_store = [...groups].map(([nbr, ps]) => {
    const done = ps.filter((p) => p.status === "done");
    const seen = ps.filter((p) => p.status === "seen");
    const none = ps.filter((p) => !p.status);
    const tally = (xs: Row[]) => {
      const m = new Map<string, number>();
      for (const x of xs) m.set(job(x), (m.get(job(x)) ?? 0) + 1);
      return [...m].map(([k, n]) => (n > 1 ? `${n} x ${k}` : k));
    };
    return {
      store: stores.get(nbr)?.name ?? `store ${nbr}`,
      people: ps.length,
      done: named ? tally(done) : done.length,
      seen_not_done: named ? tally(seen) : seen.length,
      no_response: named ? tally(none) : none.length,
      notes: named ? done.filter((p) => p.note).map((p) => `${job(p)}: ${p.note}`) : undefined,
    };
  });
  return { counts, by_store };
}

/**
 * The live roll-up of one directive, for its sender, a regional manager of
 * its region whose department it was sent to, or a game master.
 */
export async function directiveStatus(user: User, input: { directive_id?: number; latest?: boolean }): Promise<Row> {
  const regional = user.role === "regional_manager";
  if (!regional && !user.is_gm) {
    // Someone who sent a directive and then swapped roles may still look at their own.
    const [own] = await leppy("select 1 from directives where created_by = $1 limit 1", [user.id]);
    if (!own) throw new NotAllowed("Only the regional manager who sent an instruction can see how it is going. To see their own instructions, use my_directives.");
  }
  const stores = await allStores();
  let d: Directive | undefined;
  if (input.directive_id) {
    [d] = await leppy<Directive>(`select ${DIRECTIVE_COLUMNS} from directives d where d.org_id = $1 and d.id = $2`, [user.org_id, input.directive_id]);
    if (!d) return problem(`There is no instruction ${input.directive_id}.`);
    const mine = user.is_gm || d.created_by === user.id;
    if (!mine && !(regional && (d.audience_rgn_cd === null || d.audience_rgn_cd === user.rgn_cd))) throw new NotAllowed(`Instruction ${d.id} was sent to another region. This person can only see roll-ups for their own region, ${user.rgn_cd}.`);
    if (!mine && d.audience_dept_cd !== null && d.audience_dept_cd !== user.dept_cd) throw new NotAllowed(`Instruction ${d.id} was sent to ${deptName(d.audience_dept_cd)} managers. This person is the ${describeRole(user)} and can only see roll-ups for ${deptName(user.dept_cd)}.`);
  } else {
    // The latest one this person sent, or failing that the latest one they may see.
    [d] = await leppy<Directive>(
      `select ${DIRECTIVE_COLUMNS} from directives d
       where d.org_id = $1 and d.cancelled_at is null
         and ($4::boolean or d.created_by = $2 or ($5::boolean and (d.audience_rgn_cd is null or d.audience_rgn_cd = $3)
                                                   and (d.audience_dept_cd is null or d.audience_dept_cd = $6)))
       order by (d.created_by is not distinct from $2) desc, d.created_at desc limit 1`,
      [user.org_id, user.id, user.rgn_cd, user.is_gm, regional, user.dept_cd],
    );
    if (!d) return problem("No instruction has been sent yet, so there is nothing to report on.");
  }

  // A regional manager looking at a directive they did not send sees their own
  // region's people, and of an every-department one their own department's.
  const other = !user.is_gm && d.created_by !== user.id;
  const narrow = other && d.audience_rgn_cd === null ? user.rgn_cd : null;
  const narrowDept = other && regional && d.audience_dept_cd === null ? user.dept_cd : null;
  const roll = await rollUp(d, narrow, stores, narrowDept);
  const { audience, done, seen_not_done, no_response } = roll.counts;
  const [sender] = d.created_by ? await leppy<Row>("select name, role, rgn_cd, str_nbr, dept_cd from users where id = $1", [d.created_by]) : [];
  const regions = await regionNames();
  return {
    ok: true,
    directive_id: Number(d.id),
    kind: d.kind,
    urgent: d.urgent || undefined,
    says: d.body,
    from: d.created_by === null ? "head office" : d.created_by === user.id ? "this person" : personLabel(sender, stores),
    sent: `${span(d.age_s)} ago`,
    sent_to: audienceWords(d, stores),
    showing: narrow || narrowDept ? `only ${[narrowDept ? `${deptName(narrowDept)} managers and store managers` : "", narrow ? `${regions.get(narrow) ?? narrow} (region ${narrow})` : ""].filter(Boolean).join(" in ")}` : undefined,
    due: d.due_on ?? undefined,
    cancelled: d.cancelled_at ? true : undefined,
    counts: roll.counts,
    summary: audience === 0 ? "Nobody is in the audience right now." : `${done} of ${audience} done${seen_not_done ? `, ${seen_not_done} seen it but not done` : ""}${no_response ? `, ${no_response} not responded` : ""}.`,
    by_store: roll.by_store,
  };
}

// ---------------------------------------------------------------------------
// Head office: the recall.
// ---------------------------------------------------------------------------

/**
 * A task that follows from a decision and is sent by code on the decider's
 * behalf: for example a price change the stores must put on the shelf. It
 * goes to the decider's own department's managers and the store managers in
 * their region, and is tracked like any other instruction, so "who has done it?"
 * works. The same words from the same person are never sent twice.
 */
export async function relayTask(sender: User, input: { dept_cd: "PRD" | "DLI"; body: string }): Promise<{ directive_id: number; people: number; texted: number; repeat: boolean }> {
  const outcome = await leppyTx<{ d: Directive; repeat: boolean }>(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('leppy.relay'), $1::int)", [Number(sender.id)]);
    const [same] = await q<Directive>(
      `select ${DIRECTIVE_COLUMNS} from directives d
       where d.org_id = $1 and d.created_by = $2 and d.cancelled_at is null and lower(d.body) = lower($3)
       order by d.created_at desc limit 1`,
      [sender.org_id, sender.id, input.body],
    );
    if (same) return { d: same, repeat: true };
    const [d] = await q<Directive>(
      `insert into directives as d (org_id, kind, body, created_by, audience_rgn_cd, audience_dept_cd, audience_store_managers, starts_on)
       values ($1, 'task', $2, $3, $4, $5, true, $6) returning ${DIRECTIVE_COLUMNS}`,
      [sender.org_id, input.body, sender.id, sender.rgn_cd, input.dept_cd, storyToday().date],
    );
    return { d: d!, repeat: false };
  });
  if (outcome.repeat) return { directive_id: Number(outcome.d.id), people: 0, texted: 0, repeat: true };
  const reach = await announce(outcome.d, "your regional manager");
  return { directive_id: Number(outcome.d.id), people: reach.audience, texted: reach.texted, repeat: false };
}

/**
 * One urgent task from head office to every produce manager and store manager
 * in all regions. The same recall again within ten minutes returns the first.
 */
export async function recall(orgId: string, body: string): Promise<Row> {
  const stores = await allStores();
  const outcome = await leppyTx<{ d: Directive; repeat: boolean }>(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('leppy.recall'))");
    const [same] = await q<Directive>(
      `select ${DIRECTIVE_COLUMNS} from directives d
       where d.org_id = $1 and d.created_by is null and d.kind = 'task' and d.urgent and d.cancelled_at is null
         and lower(d.body) = lower($2) and d.created_at > now() - make_interval(mins => $3)
       order by d.created_at desc limit 1`,
      [orgId, body, REPEAT_WINDOW_MINUTES],
    );
    if (same) return { d: same, repeat: true };
    const [d] = await q<Directive>(
      `insert into directives as d (org_id, kind, body, created_by, audience_dept_cd, audience_store_managers, starts_on, urgent)
       values ($1, 'task', $2, null, 'PRD', true, $3, true) returning ${DIRECTIVE_COLUMNS}`,
      [orgId, body, storyToday().date],
    );
    return { d: d!, repeat: false };
  });
  const d = outcome.d;
  if (outcome.repeat) {
    const roll = await rollUp(d, null, stores);
    return { ok: true, result: "repeat", what_happened: `This recall already went out ${span(d.age_s)} ago. It was not sent again.`, directive_id: Number(d.id), says: d.body, sent_to: audienceWords(d, stores), counts: roll.counts };
  }
  const reach = await announce(d, "head office");
  return {
    ok: true,
    result: "sent",
    directive_id: Number(d.id),
    says: d.body,
    sent_to: audienceWords(d, stores),
    people_it_is_for: reach.audience,
    texted_now: reach.texted,
    held_back_by_send_cap: reach.held_by_send_cap,
    not_reached_by_text: reach.not_reached_by_text,
    note: "Use directive_status with this directive_id to watch who has pulled it.",
  };
}
