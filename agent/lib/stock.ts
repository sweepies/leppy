import { allStores } from "./claims";
import { leppy, legacy, storyToday, type Row } from "./db";
import { describeRole, NotAllowed, type User } from "./identity";
import { notifyUser } from "./notify";
import { positions, resolveItem, type Item } from "./transfers";

// Stock questions that are not a store asking another store for a transfer:
//   a regional manager looking across their stores ("does Point Grey have
//   extra romaine for Kerrisdale?"), and
//   one department asking the other at the same store ("the deli needs six
//   cases of romaine for a catering order").

const DEPT: Record<string, string> = { PRD: "produce", DLI: "deli" };
const round1 = (n: number) => Math.round(n * 10) / 10;
const plural = (n: number, word = "case") => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Cases of an item due at a store today on open purchase orders. */
async function dueToday(store: number, item: Item): Promise<number> {
  const [r] = await legacy<{ cases: string }>(
    "select coalesce(sum(d.ord_qty), 0) as cases from legacy.po_hdr h join legacy.po_dtl d using (po_nbr) where h.str_nbr = $1 and h.exp_dlvr_dt = $2 and h.stat_cd = 'O' and d.itm_nbr = $3",
    [store, storyToday().yyyymmdd, item.itm_nbr],
  );
  return Number(r?.cases ?? 0);
}

/**
 * Where an item stands at every store in a regional manager's region: cases on
 * hand, how long that lasts, and how many each store could spare. For the
 * regional manager of the item's department, or a game master.
 */
export async function regionStock(user: User, input: { item: string }): Promise<Row> {
  if (user.role !== "regional_manager" && !user.is_gm) throw new NotAllowed("This view across stores is for a regional manager. Someone at a store asks who can spare stock with find_spare_stock.");
  const found = await resolveItem(input.item);
  if (!found.ok) return found;
  const item = found.item;
  if (user.role === "regional_manager" && user.dept_cd && user.dept_cd !== item.dept_cd)
    throw new NotAllowed(`${item.name} is a ${DEPT[item.dept_cd] ?? "department"} item. This person is the ${describeRole(user)}; the ${DEPT[item.dept_cd]} regional manager looks after it.`);
  const stores = await allStores();
  const region = [...stores.values()].filter((s) => s.rgn_cd === user.rgn_cd);
  const pos = await positions(user.org_id, item, region.map((s) => s.number));
  if (!pos.size) return { ok: false, problem: `No on-hand count is kept for ${item.name}.` };
  const rows = region
    .filter((s) => pos.has(s.number))
    .map((s) => {
      const p = pos.get(s.number)!;
      return { store: s.name, str_nbr: s.number, cases_on_hand: p.on_hand, cases_sold_per_day: round1(p.daily), days_it_lasts: p.cover === null ? null : round1(p.cover), could_spare: Math.max(0, p.spare), promised_to_other_stores: p.promised || undefined };
    })
    .sort((a, b) => (a.days_it_lasts ?? 99) - (b.days_it_lasts ?? 99));
  const shortest = rows[0]!;
  const spare = [...rows].sort((a, b) => b.could_spare - a.could_spare)[0]!;
  return {
    ok: true,
    item: item.name,
    stores: rows,
    summary: spare.could_spare >= 1
      ? `${spare.store} has ${spare.cases_on_hand} cases of ${item.word}, about ${spare.days_it_lasts} days' worth, and could spare ${plural(spare.could_spare)}. ${shortest.store} is lowest with ${shortest.cases_on_hand}, about ${shortest.days_it_lasts} days.`
      : `No store has ${item.word} to spare. ${shortest.store} is lowest with ${shortest.cases_on_hand} cases, about ${shortest.days_it_lasts} days.`,
    what_they_can_do: "A regional manager does not move stock. The store that is short asks the other store through Leppy; they can tell that store's manager to ask.",
  };
}

/**
 * One department asks the other at the same store for cases of an item. It
 * checks what the store has, then asks the item's department manager.
 */
export async function askOtherDepartment(user: User, input: { item: string; cases: number; needed_for?: string }): Promise<Row> {
  if (user.role !== "dept_manager" || user.str_nbr == null || !user.dept_cd) throw new NotAllowed("One department asks another at the same store. This is for a department manager.");
  const found = await resolveItem(input.item);
  if (!found.ok) return found;
  const item = found.item;
  if (item.dept_cd === user.dept_cd) return { ok: false, problem: `${item.name} is this person's own department's item. There is nobody else to ask at the store; for more, ask another store with find_spare_stock.` };
  if (!Number.isInteger(input.cases) || input.cases < 1 || input.cases > 200) return { ok: false, problem: "Say how many cases they need, as a whole number." };
  const stores = await allStores();
  const name = stores.get(user.str_nbr)?.name ?? `store ${user.str_nbr}`;
  const [pos, due] = await Promise.all([positions(user.org_id, item, [user.str_nbr]), dueToday(user.str_nbr, item)]);
  const p = pos.get(user.str_nbr);
  const onHand = p?.on_hand ?? null;
  const daily = p ? round1(p.daily) : null;
  // Enough means: what is here plus what arrives today covers this and two days of the department's own sales.
  const enough = onHand === null ? null : onHand + due - input.cases >= (p!.daily ?? 0) * 2;
  const position = onHand === null ? `There is no count on hand for ${item.word}.` : `You have ${plural(onHand)} on hand${due ? ` and ${due} due in today` : ""}, and sell about ${daily} a day.`;

  // The same facts as the asker reads them.
  const theirs = position.replace(/^You have/, `${item.dept_cd === "PRD" ? "Produce has" : "The deli has"}`).replace(", and sell about", ", and sells about");
  const [open] = await leppy("select id, cases, extract(epoch from now() - created_at)::int as age_s from dept_requests where org_id = $1 and str_nbr = $2 and itm_nbr = $3 and from_dept = $4 and status = 'asked'", [user.org_id, user.str_nbr, item.itm_nbr, user.dept_cd]);
  if (open) return { ok: true, asked: false, request_id: Number(open.id), what_happened: `The ${DEPT[item.dept_cd]} department has already been asked for ${plural(Number(open.cases))} of ${item.word} and has not answered yet. It was not asked again.`, store_position: theirs };

  const reason = input.needed_for?.trim().slice(0, 120) || null;
  const [row] = await leppy<{ id: string }>(
    "insert into dept_requests (org_id, str_nbr, itm_nbr, itm_name, cases, needed_for, from_dept, to_dept, asked_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id",
    [user.org_id, user.str_nbr, item.itm_nbr, item.name, input.cases, reason, user.dept_cd, item.dept_cd, user.id],
  );
  if (!row) return { ok: true, asked: false, what_happened: `The ${DEPT[item.dept_cd]} department was just asked about ${item.word}. It was not asked again.` };
  const people = await leppy<{ id: string }>("select id from users where org_id = $1 and not is_bot and str_nbr = $2 and role = 'dept_manager' and dept_cd = $3", [user.org_id, user.str_nbr, item.dept_cd]);
  const body = `The ${DEPT[user.dept_cd]} department at ${name} needs ${plural(input.cases)} of ${item.word}${reason ? ` for ${reason}` : ""}. ${position} Can you set ${input.cases === 1 ? "it" : "them"} aside? Reply yes or no.`;
  let told = 0;
  for (const x of people) if ((await notifyUser(x.id, { kind: "dept_request", ref: `dept_request:${row.id}`, body })).recorded) told++;
  return {
    ok: true,
    asked: true,
    request_id: Number(row.id),
    item: item.name,
    cases: input.cases,
    store_position: theirs,
    looks_like_enough: enough,
    sent_to: told ? `the ${DEPT[item.dept_cd]} manager at ${name}` : `nobody yet: no one holds the ${DEPT[item.dept_cd]} manager job at ${name}`,
    if_not_enough: enough === false ? "The store may not cover it. Another store may have spare: the produce or store manager can ask with find_spare_stock." : undefined,
  };
}

/** The item's department answers a request from the other department. First answer wins. */
export async function answerDepartmentRequest(user: User, input: { request_id?: number; the_only_open_one?: boolean; answer: "yes" | "no"; cases?: number; note?: string }): Promise<Row> {
  if (user.str_nbr == null || (user.role !== "dept_manager" && user.role !== "store_manager")) throw new NotAllowed("A request between departments is answered at the store, by the department that holds the item.");
  const open = (await leppy("select * from dept_requests where org_id = $1 and str_nbr = $2 and status = 'asked' order by created_at", [user.org_id, user.str_nbr])).filter((r) => user.role === "store_manager" || r.to_dept === user.dept_cd);
  const r = input.request_id != null ? open.find((x) => Number(x.id) === input.request_id) : open.length === 1 ? open[0] : undefined;
  if (!r) {
    if (input.request_id != null) return { ok: true, changed: false, what_happened: "That request is not waiting any more, or is not for this person to answer. Nothing changed." };
    return open.length ? { ok: false, problem: "More than one request is waiting. Ask which.", waiting: open.map((x) => ({ request_id: Number(x.id), item: x.itm_name, cases: Number(x.cases), needed_for: x.needed_for })) } : { ok: false, problem: "No request from another department is waiting." };
  }
  const yes = input.answer === "yes";
  const agreed = yes ? Math.min(Number(r.cases), input.cases ?? Number(r.cases)) : null;
  if (yes && (agreed! < 1 || !Number.isInteger(agreed))) return { ok: false, problem: "Say how many cases they can set aside." };
  const note = input.note?.trim().slice(0, 160) || null;
  const claimed = await leppy("update dept_requests set status = $2, agreed_cases = $3, answered_by = $4, answer_note = $5, answered_at = now() where id = $1 and status = 'asked' returning id", [r.id, yes ? "agreed" : "declined", agreed, user.id, note]);
  if (!claimed.length) return { ok: true, changed: false, what_happened: "Someone else answered that request first. Nothing changed." };
  const word = String(r.itm_name);
  const body = yes
    ? `${DEPT[r.to_dept] === "produce" ? "Produce" : "The deli"} has set aside ${plural(agreed!)} of ${word} for you${agreed! < Number(r.cases) ? `, not the ${r.cases} you asked for` : ""}.${note ? ` They said: "${note}".` : ""}`
    : `${DEPT[r.to_dept] === "produce" ? "Produce" : "The deli"} cannot spare the ${word} you asked for.${note ? ` They said: "${note}".` : ""} Another store may have some.`;
  await notifyUser(r.asked_by, { kind: "dept_request_answered", ref: `dept_request:${r.id}:${input.answer}`, body });
  return { ok: true, changed: true, answer: input.answer, item: word, cases: agreed ?? undefined, told: `the ${DEPT[r.from_dept]} manager who asked` };
}
