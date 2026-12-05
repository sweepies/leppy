import { legacy, leppy, leppyTx, storyToday, type Row } from "./db";
import { allStores, cases, itemName, itemWord, list, span, type Store } from "./claims";
import { NotAllowed, requireRole, type User } from "./identity";
import { wordScore } from "./invoices";
import { storyDay } from "./legacy-data";
import { notifyUser } from "./notify";

// Store-to-store transfers: a store that is short of an item asks a store in
// its own region that has more than it needs, and the two managers settle it
// over text. On-hand figures come from the legacy count and are never changed;
// what has been promised lives in Leppy's `transfers` table.

/** A store keeps enough for this many days of its own average sales before it can spare anything. */
export const KEEP_DAYS = 2;
/** Average daily sales are taken over this many days ending yesterday. */
export const SALES_DAYS = 14;
/** A store may have this many requests waiting for an answer at once. */
export const MAX_OPEN = 3;

const round1 = (n: number) => Math.round(n * 10) / 10;
const deptWord = (dept: string) => (dept === "PRD" ? "produce" : dept === "DLI" ? "deli" : "department");

/**
 * "3 minutes ago", for telling someone when a thing happened without naming a
 * time of day. The seconds are measured by the database, whose clock stamped the row.
 */
export function ago(seconds: number | string | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null;
  return `${span(Number(seconds))} ago`;
}

/** How long stock lasts, as a person says it: "about a day", "about 5 days". */
export function coverWords(days: number | null): string | null {
  if (days === null) return null;
  if (days < 0.75) return "less than a day";
  if (days < 1.25) return "about a day";
  if (days < 1.75) return "about a day and a half";
  return `about ${Math.round(days)} days`;
}

/** "about 5 days' worth", "about a day's worth". */
function worth(days: number | null): string | null {
  const words = coverWords(days);
  return words === null ? null : `${words}${words.endsWith("s") ? "'" : "'s"} worth`;
}

// ---------------------------------------------------------------------------
// Who may do what.
// ---------------------------------------------------------------------------

/** The store a department or store manager acts for. */
export function ownStore(user: User): number {
  requireRole(user, "dept_manager", "store_manager");
  if (user.str_nbr === null || user.str_nbr === undefined) throw new NotAllowed("This person has no store, so they cannot ask for or answer a transfer.");
  return Number(user.str_nbr);
}

/** A department manager deals only in their own department's items. A store manager deals in all of them. */
function coversDept(user: User, dept: string): boolean {
  return user.role === "store_manager" || (user.role === "dept_manager" && user.dept_cd === dept);
}

function requireDept(user: User, item: Item): void {
  if (!coversDept(user, item.dept_cd)) throw new NotAllowed(`${item.name} is a ${deptWord(item.dept_cd)} item. This person is the ${deptWord(user.dept_cd ?? "")} manager, so only the ${deptWord(item.dept_cd)} manager or the store manager can do that.`);
}

// ---------------------------------------------------------------------------
// Items.
// ---------------------------------------------------------------------------

export interface Item {
  itm_nbr: number;
  desc: string;
  /** 'romaine hearts 3ct' */
  name: string;
  /** 'romaine' */
  word: string;
  dept_cd: string;
  cs_pk_qty: number;
}

export type ItemFound = { ok: true; item: Item } | { ok: false; problem: string; choices?: { itm_nbr: number; item: string }[] };

/** Find the item a person means, by number or by the words they used. Two equally good matches come back as choices. */
export async function resolveItem(text: string): Promise<ItemFound> {
  const rows = await legacy("select itm_nbr, itm_desc, dept_cd, cs_pk_qty from legacy.itm_mstr where stat_cd = 'A' order by itm_nbr");
  const items: Item[] = rows.map((r) => ({
    itm_nbr: Number(r.itm_nbr),
    desc: String(r.itm_desc).trim(),
    name: itemName(String(r.itm_desc).trim()),
    word: itemWord(String(r.itm_desc)),
    dept_cd: String(r.dept_cd).trim(),
    cs_pk_qty: Number(r.cs_pk_qty),
  }));
  const asked = text.trim();
  if (/^\d+$/.test(asked)) {
    const byNumber = items.find((i) => i.itm_nbr === Number(asked));
    return byNumber ? { ok: true, item: byNumber } : { ok: false, problem: `There is no item number ${asked}.` };
  }
  // The legacy description and its spelled-out form are both tried: 'hearts' matches 'HRTS'.
  const scored = items
    .map((i) => ({ i, score: Math.max(wordScore(asked, i.desc), wordScore(asked, i.name)) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored[0]) return { ok: false, problem: `No item matches "${asked}". Ask which item they mean.`, choices: items.filter((i) => i.dept_cd === "PRD").map((i) => ({ itm_nbr: i.itm_nbr, item: i.name })) };
  const best = scored.filter((s) => s.score === scored[0]!.score);
  if (best.length > 1) return { ok: false, problem: `"${asked}" could be more than one item. Ask which one.`, choices: best.map((s) => ({ itm_nbr: s.i.itm_nbr, item: s.i.name })) };
  return { ok: true, item: scored[0].i };
}

// ---------------------------------------------------------------------------
// Stock: what a store has, what it needs, what it can spare.
// ---------------------------------------------------------------------------

export interface Position {
  str_nbr: number;
  /** Cases on hand at the last count. */
  on_hand: number;
  counted: number;
  /** Average cases sold per day. */
  daily: number;
  /** Days the cases on hand last at that rate, or null when the item has not sold. */
  cover: number | null;
  /** Cases already promised to other stores and not yet picked up. */
  promised: number;
  /** Whole cases it can give up and still keep KEEP_DAYS of its own sales. */
  spare: number;
}

type Query = <R extends Row = Row>(text: string, params?: unknown[]) => Promise<R[]>;

/** Cases each store has agreed to give and that have not been picked up yet. */
async function promisedBy(q: Query, orgId: string, itm: number, stores: number[]): Promise<Map<number, number>> {
  const rows = await q("select giving_str_nbr, sum(cases) as cases from transfers where org_id = $1 and itm_nbr = $2 and status = 'agreed' and giving_str_nbr = any($3::int[]) group by 1", [orgId, itm, stores]);
  return new Map(rows.map((r) => [Number(r.giving_str_nbr), Number(r.cases)]));
}

/** The position of each store that has a count for the item. A store with no count is absent. */
export async function positions(orgId: string, item: Item, stores: number[], q: Query = leppy): Promise<Map<number, Position>> {
  const [rows, promised] = await Promise.all([
    legacy(
      `select o.str_nbr, o.oh_cs_qty, o.lst_cnt_dt, coalesce(s.units, 0) as units
       from legacy.inv_oh o
       left join (select str_nbr, sum(unt_qty) as units from legacy.sls_dly_dtl
                  where itm_nbr = $1 and bus_dt between $2 and $3 group by str_nbr) s on s.str_nbr = o.str_nbr
       where o.itm_nbr = $1 and o.str_nbr = any($4::numeric[])`,
      [item.itm_nbr, storyDay(-SALES_DAYS).yyyymmdd, storyDay(-1).yyyymmdd, stores],
    ),
    promisedBy(q, orgId, item.itm_nbr, stores),
  ]);
  const out = new Map<number, Position>();
  for (const r of rows) {
    const store = Number(r.str_nbr);
    const onHand = Number(r.oh_cs_qty);
    const daily = Number(r.units) / SALES_DAYS / Math.max(1, item.cs_pk_qty);
    const out_ = promised.get(store) ?? 0;
    out.set(store, {
      str_nbr: store,
      on_hand: onHand,
      counted: Number(r.lst_cnt_dt),
      daily,
      cover: daily > 0 ? onHand / daily : null,
      promised: out_,
      spare: Math.max(0, Math.floor(onHand - KEEP_DAYS * daily - out_ + 1e-9)),
    });
  }
  return out;
}

/** The real people at a store who can answer for an item: its department's managers and the store managers. Never bots. */
async function answerers(orgId: string, store: number, dept: string): Promise<{ id: string; role: string }[]> {
  return leppy(
    `select id, role from users
     where org_id = $1 and str_nbr = $2 and not is_bot
       and (role = 'store_manager' or (role = 'dept_manager' and dept_cd = $3))
     order by role, id`,
    [orgId, store, dept],
  );
}

function positionView(p: Position) {
  return {
    cases_on_hand: p.on_hand,
    cases_sold_per_day: round1(p.daily),
    days_of_cover: p.cover === null ? null : round1(p.cover),
    lasts: coverWords(p.cover),
  };
}

const RULE = `A store can spare what it has beyond ${KEEP_DAYS} days of its own average sales (last ${SALES_DAYS} days), less anything it has already promised to another store.`;

/** Stores in the caller's region that can spare an item, best first, and the caller's own position. */
export async function findSpareStock(user: User, input: { item: string; cases_wanted?: number }): Promise<Row> {
  const mine = ownStore(user);
  const found = await resolveItem(input.item);
  if (!found.ok) return found;
  const item = found.item;
  requireDept(user, item);
  const stores = await allStores();
  const region = [...stores.values()].filter((s) => s.rgn_cd === stores.get(mine)?.rgn_cd);
  const pos = await positions(user.org_id, item, region.map((s) => s.number));
  if (!pos.size) return { ok: false, problem: `No on-hand count is kept for ${item.name}, so there is no way to tell which store has spare.` };
  const me = pos.get(mine);
  const [coming] = await leppy("select coalesce(sum(cases), 0) as cases from transfers where org_id = $1 and itm_nbr = $2 and status = 'agreed' and requesting_str_nbr = $3", [user.org_id, item.itm_nbr, mine]);
  const waiting = await leppy("select id, giving_str_nbr, cases from transfers where org_id = $1 and itm_nbr = $2 and status = 'asked' and requesting_str_nbr = $3 order by asked_at", [user.org_id, item.itm_nbr, mine]);

  const others = region.filter((s) => s.number !== mine && (pos.get(s.number)?.spare ?? 0) >= 1);
  const wanted = input.cases_wanted;
  const canSpare = await Promise.all(
    others.map(async (s) => {
      const p = pos.get(s.number)!;
      const people = await answerers(user.org_id, s.number, item.dept_cd);
      return {
        store: s.number,
        store_name: s.name,
        ...positionView(p),
        already_promised_to_others: p.promised || undefined,
        cases_it_can_spare: p.spare,
        covers_what_you_want: wanted ? p.spare >= wanted : undefined,
        someone_to_ask: people.length > 0,
        who: people.length ? list([...new Set(people.map((x) => (x.role === "store_manager" ? "store manager" : `${deptWord(item.dept_cd)} manager`)))]) : `nobody at ${s.name} is on Leppy right now, so an ask would wait unanswered`,
      };
    }),
  );
  canSpare.sort((a, b) => b.cases_it_can_spare - a.cases_it_can_spare || (b.days_of_cover ?? 0) - (a.days_of_cover ?? 0));

  return {
    ok: true,
    item: item.name,
    itm_nbr: item.itm_nbr,
    cases_wanted: wanted,
    you: me
      ? { store: mine, store_name: stores.get(mine)!.name, ...positionView(me), cases_already_agreed_and_coming: Number(coming!.cases) || undefined }
      : { store: mine, store_name: stores.get(mine)!.name, problem: `No on-hand count is kept for ${item.name} at this store.` },
    already_asked: waiting.length ? waiting.map((w) => ({ transfer_id: Number(w.id), store_name: stores.get(Number(w.giving_str_nbr))?.name, cases: Number(w.cases), status: "waiting for their answer" })) : undefined,
    can_spare: canSpare,
    nobody_can_spare: canSpare.length === 0,
    summary: canSpare.length
      ? `${canSpare[0]!.store_name} can spare ${cases(canSpare[0]!.cases_it_can_spare)} of ${item.word}: it has ${canSpare[0]!.cases_on_hand}${worth(canSpare[0]!.days_of_cover) ? `, ${worth(canSpare[0]!.days_of_cover)}` : ""}.`
      : `No other store in the region can spare ${item.word} right now: every one of them has ${KEEP_DAYS} days of its own sales or less.`,
    rule: RULE,
    next: canSpare.length ? "Tell them their own position and the best store, and ask if you should ask that store. Call ask_for_transfer only after they say yes." : "Say plainly that no store nearby can spare it.",
  };
}

// ---------------------------------------------------------------------------
// Reading transfers.
// ---------------------------------------------------------------------------

export interface Transfer {
  id: string;
  org_id: string;
  rgn_cd: string;
  requesting_str_nbr: number;
  giving_str_nbr: number;
  dept_cd: string;
  itm_nbr: number;
  itm_desc: string;
  cases: number;
  cases_asked: number;
  status: "asked" | "agreed" | "declined" | "cancelled" | "done";
  reason: string | null;
  note: string | null;
  asked_by: string;
  asked_at: string;
  answered_by: string | null;
  answered_at: string | null;
  closed_by: string | null;
  closed_at: string | null;
  /** Seconds since each moment, by the database's clock. */
  asked_s: number;
  answered_s: number | null;
  closed_s: number | null;
  asker: Row | null;
  answerer: Row | null;
  closer: Row | null;
}

const PERSON = (alias: string) => `(select jsonb_build_object('id', x.id, 'name', x.name, 'role', x.role, 'dept_cd', x.dept_cd, 'str_nbr', x.str_nbr, 'phone', x.phone) from users x where x.id = ${alias})`;
const SELECT = `select t.*, extract(epoch from now() - t.asked_at) as asked_s, extract(epoch from now() - t.answered_at) as answered_s, extract(epoch from now() - t.closed_at) as closed_s, ${PERSON("t.asked_by")} as asker, ${PERSON("t.answered_by")} as answerer, ${PERSON("t.closed_by")} as closer from transfers t`;

async function loadTransfer(q: Query, orgId: string, id: number | string): Promise<Transfer | undefined> {
  return (await q<Transfer>(`${SELECT} where t.org_id = $1 and t.id = $2`, [orgId, id]))[0];
}

/** How to name the person behind a record to the person asking: "you", or their job and the end of their number. */
function who(p: Row | null, me: User, stores: Map<number, Store>): string {
  if (!p?.id) return "someone who has since left";
  if (String(p.id) === String(me.id)) return "you";
  const at = p.str_nbr ? ` at ${stores.get(Number(p.str_nbr))?.name ?? `store ${p.str_nbr}`}` : "";
  const job = p.role === "store_manager" ? `the store manager${at}` : p.role === "dept_manager" ? `the ${deptWord(p.dept_cd)} manager${at}` : `a ${p.dept_cd ? `${deptWord(p.dept_cd)} ` : ""}regional manager`;
  return `${p.name ? `${p.name}, ` : ""}${job}`;
}

const STATUS_WORDS: Record<Transfer["status"], string> = {
  asked: "waiting for an answer",
  agreed: "agreed, waiting to be picked up",
  declined: "declined",
  cancelled: "cancelled",
  done: "picked up",
};

export function transferView(t: Transfer, me: User, stores: Map<number, Store>): Row {
  const mine = me.str_nbr === null ? null : Number(me.str_nbr);
  return {
    transfer_id: Number(t.id),
    direction: mine === t.requesting_str_nbr ? "coming to your store" : mine === t.giving_str_nbr ? "going out from your store" : "between two of your stores",
    item: itemName(t.itm_desc),
    cases: t.cases,
    cases_first_asked: t.cases_asked !== t.cases ? t.cases_asked : undefined,
    wanted_by: stores.get(t.requesting_str_nbr)?.name ?? `store ${t.requesting_str_nbr}`,
    given_by: stores.get(t.giving_str_nbr)?.name ?? `store ${t.giving_str_nbr}`,
    status: t.status,
    status_words: STATUS_WORDS[t.status],
    asked_by: who(t.asker, me, stores),
    asked: ago(t.asked_s),
    answered_by: t.answered_by || t.answered_at ? who(t.answerer, me, stores) : undefined,
    answered: ago(t.answered_s) ?? undefined,
    note: t.note ?? undefined,
    closed_by: t.closed_at ? who(t.closer, me, stores) : undefined,
    closed: ago(t.closed_s) ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Asking.
// ---------------------------------------------------------------------------

export type Reason = "short_delivery" | "bad_product" | "selling_fast";

/** Why the store is short, as the opening of the message to the other store. A claim filed today for the item says it best. */
async function whyShort(user: User, store: Store, item: Item, reason: Reason | undefined): Promise<{ sentence: string; reason: string }> {
  const lines = await leppy(
    `select l.reason_cd from claims c join claim_lines l on l.claim_id = c.id
     where c.org_id = $1 and c.str_nbr = $2 and l.itm_nbr = $3
       and (c.submitted_at at time zone 'America/Vancouver')::date = $4::date`,
    [user.org_id, store.number, item.itm_nbr, storyToday().date],
  );
  const codes = new Set(lines.map((l) => String(l.reason_cd)));
  const fromClaim: Reason | undefined = codes.has("SS") ? "short_delivery" : codes.size ? "bad_product" : undefined;
  const why = reason ?? fromClaim;
  const when = fromClaim && fromClaim === why ? " this morning" : "";
  if (why === "short_delivery") return { reason: why, sentence: `${store.name} was shorted on ${item.word}${when}` };
  if (why === "bad_product") return { reason: why, sentence: `${store.name} got bad ${item.word} in its delivery${when}` };
  if (why === "selling_fast") return { reason: why, sentence: `${store.name} is selling through its ${item.word} fast` };
  return { reason: "short", sentence: `${store.name} is short on ${item.word}` };
}

/** The giving store, by number or by name, among the stores of the caller's region. A store elsewhere is refused. */
function resolveGivingStore(stores: Map<number, Store>, mine: Store, asked: string): Store | { problem: string } {
  const text = asked.trim();
  const all = [...stores.values()];
  let hit: Store | undefined;
  if (/^\d+$/.test(text)) hit = stores.get(Number(text));
  else {
    const scored = all.map((s) => ({ s, score: wordScore(text, s.name) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    if (scored[0] && scored[1]?.score !== scored[0].score) hit = scored[0].s;
  }
  const inRegion = all.filter((s) => s.rgn_cd === mine.rgn_cd && s.number !== mine.number);
  if (!hit) return { problem: `"${text}" is not a store this person can ask. The stores in their region are ${list(inRegion.map((s) => `${s.name} (${s.number})`))}.` };
  if (hit.number === mine.number) return { problem: "A store cannot ask itself for a transfer." };
  if (hit.rgn_cd !== mine.rgn_cd) throw new NotAllowed(`${hit.name} is in another region. Transfers only run between stores in the same region: ${list(inRegion.map((s) => s.name))}.`);
  return hit;
}

export interface AskInput { item: string; cases: number; from_store: string; reason?: Reason }

/** Create a transfer request and tell the giving store's managers. A repeat returns the request that is already out. */
export async function askForTransfer(user: User, input: AskInput): Promise<Row> {
  const mineNbr = ownStore(user);
  const found = await resolveItem(input.item);
  if (!found.ok) return found;
  const item = found.item;
  requireDept(user, item);
  const stores = await allStores();
  const mine = stores.get(mineNbr);
  if (!mine) throw new NotAllowed("This person's store is not in the FreshyMart data.");
  const giving = resolveGivingStore(stores, mine, input.from_store);
  if ("problem" in giving) return { ok: false, problem: giving.problem };

  const pos = await positions(user.org_id, item, [mine.number, giving.number]);
  const theirs = pos.get(giving.number);
  const ours = pos.get(mine.number);
  if (!theirs) return { ok: false, problem: `No on-hand count is kept for ${item.name} at ${giving.name}, so there is no way to tell if it has spare.` };

  const why = await whyShort(user, mine, item, input.reason);

  // Everything from the limit check to the insert runs under one lock per
  // requesting store, so two people asking in the same second are counted in turn.
  const made = await leppyTx(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('leppy.transfers.ask'), $1::int)", [mine.number]);
    const open = await q<Transfer>(`${SELECT} where t.org_id = $1 and t.requesting_str_nbr = $2 and t.status = 'asked' order by t.asked_at`, [user.org_id, mine.number]);
    const same = open.find((t) => t.giving_str_nbr === giving.number && t.itm_nbr === item.itm_nbr);
    if (same) return { existing: same, open };
    if (theirs.spare < 1) return { problem: `${giving.name} cannot spare any ${item.word}: it has ${theirs.on_hand} cases${worth(theirs.cover) ? `, ${worth(theirs.cover)}` : ""}${theirs.promised ? `, and ${cases(theirs.promised)} already promised to another store` : ""}. Call find_spare_stock for a store that can.` };
    if (input.cases > theirs.spare) return { problem: `${giving.name} can spare at most ${cases(theirs.spare)} of ${item.word}, not ${input.cases}. Ask the person if ${theirs.spare} would do.`, most_it_can_spare: theirs.spare };
    if (open.length >= MAX_OPEN) return { problem: `This store already has ${MAX_OPEN} requests waiting for an answer, which is the limit. Cancel one with my_transfers first, or wait for an answer.`, open };
    const [row] = await q<{ id: string }>(
      `insert into transfers (org_id, rgn_cd, requesting_str_nbr, giving_str_nbr, dept_cd, itm_nbr, itm_desc, cases, cases_asked, reason, asked_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10)
       on conflict (org_id, requesting_str_nbr, giving_str_nbr, itm_nbr) where status = 'asked' do nothing
       returning id`,
      [user.org_id, mine.rgn_cd, mine.number, giving.number, item.dept_cd, item.itm_nbr, item.desc, input.cases, why.reason, user.id],
    );
    if (!row) return { problem: "That request could not be saved just now. Call my_transfers to see what is already out before trying again." };
    return { created: (await loadTransfer(q, user.org_id, row.id))!, why: why.sentence, open };
  });

  if ("problem" in made) return { ok: false, problem: made.problem, most_it_can_spare: "most_it_can_spare" in made ? made.most_it_can_spare : undefined, waiting: "open" in made && made.open ? made.open.map((t) => transferView(t, user, stores)) : undefined };

  if ("existing" in made && made.existing) {
    const t = made.existing;
    return {
      ok: true,
      result: "already_asked",
      nothing_changed: true,
      say: `${giving.name} was already asked for ${cases(t.cases)} of ${item.word} by ${who(t.asker, user, stores)}, ${ago(t.asked_s)}. They have not answered yet.${t.cases !== input.cases ? ` That request is for ${t.cases}, not ${input.cases}: to change the number, cancel it with my_transfers and ask again.` : ""}`,
      transfer: transferView(t, user, stores),
    };
  }

  const t = made.created;
  const people = await answerers(user.org_id, giving.number, item.dept_cd);
  const left = ours ? coverWords(ours.cover) : null;
  const body = `${made.why}${left ? ` and has ${left} left` : ""}. You have ${cases(theirs.on_hand)}${worth(theirs.cover) ? `, ${worth(theirs.cover)}` : ""}. Can you spare ${input.cases} for an internal transfer if they send a runner? Reply yes or no.`;
  let texted = 0;
  let held = 0;
  for (const p of people) {
    const sent = await notifyUser(p.id, { kind: "transfer_asked", ref: `transfer:${t.id}`, body });
    if (sent.texted) texted++;
    else if (sent.recorded) held++;
  }
  const otherOpen = made.open.filter((o) => o.itm_nbr === item.itm_nbr);
  return {
    ok: true,
    result: "asked",
    transfer: transferView(t, user, stores),
    message_sent: body,
    told: people.length,
    texted_now: texted,
    will_hear_when_they_next_text: held,
    nobody_to_ask: people.length === 0 ? `Nobody at ${giving.name} is on Leppy right now, so the request is saved but no one has been told. Say so; suggest phoning the store, or cancelling and asking another store.` : undefined,
    also_out_for_this_item: otherOpen.length ? otherOpen.map((o) => ({ transfer_id: Number(o.id), store_name: stores.get(o.giving_str_nbr)?.name, cases: o.cases, asked: ago(o.asked_s) })) : undefined,
    say: people.length
      ? `Asked ${giving.name} for ${cases(input.cases)} of ${item.word}. You will hear as soon as they answer.${otherOpen.length ? ` There is already a request out for ${item.word} to ${list(otherOpen.map((o) => stores.get(o.giving_str_nbr)?.name ?? `store ${o.giving_str_nbr}`))} as well.` : ""}`
      : undefined,
  };
}

// ---------------------------------------------------------------------------
// Answering.
// ---------------------------------------------------------------------------

export interface AnswerInput { transfer_id?: number; the_only_open_one?: boolean; answer: "yes" | "no"; cases?: number; note?: string }

/** Agree to or decline a request made of the caller's store. The first answer stands; a later one hears who gave it. */
export async function answerTransfer(user: User, input: AnswerInput): Promise<Row> {
  const mine = ownStore(user);
  const stores = await allStores();
  let id = input.transfer_id;
  if (id === undefined) {
    if (!input.the_only_open_one) return { ok: false, problem: "Give transfer_id, or the_only_open_one true when they just said yes or no." };
    const open = (await leppy<Transfer>(`${SELECT} where t.org_id = $1 and t.giving_str_nbr = $2 and t.status = 'asked' order by t.asked_at`, [user.org_id, mine])).filter((t) => coversDept(user, t.dept_cd));
    if (open.length > 1) return { ok: false, problem: "More than one request is waiting for this store. Ask which one they are answering.", waiting: open.map((t) => transferView(t, user, stores)) };
    if (!open[0]) {
      // Nothing is waiting: the usual cause is that the other manager at the store answered first.
      const [last] = (await leppy<Transfer>(`${SELECT} where t.org_id = $1 and t.giving_str_nbr = $2 and t.status <> 'asked' and t.asked_at > now() - interval '1 day' order by coalesce(t.answered_at, t.closed_at) desc nulls last limit 5`, [user.org_id, mine])).filter((t) => coversDept(user, t.dept_cd));
      if (!last) return { ok: false, problem: "No store is waiting on an answer from this store." };
      return alreadyAnswered(last, user, stores);
    }
    id = Number(open[0].id);
  }

  const before = await loadTransfer(leppy, user.org_id, id);
  if (!before) return { ok: false, problem: `There is no transfer ${id}. Call my_transfers to see the ones for this store.` };
  if (before.giving_str_nbr !== mine) throw new NotAllowed(`Only someone at ${stores.get(before.giving_str_nbr)?.name ?? "the giving store"} can answer that request. This person is at ${stores.get(mine)?.name ?? `store ${mine}`}.`);
  if (!coversDept(user, before.dept_cd)) throw new NotAllowed(`That request is for a ${deptWord(before.dept_cd)} item, so the ${deptWord(before.dept_cd)} manager or the store manager answers it.`);
  if (before.status !== "asked") return alreadyAnswered(before, user, stores);

  const agreed = input.answer === "yes";
  const give = agreed ? (input.cases ?? before.cases) : before.cases;
  if (agreed && give > before.cases) return { ok: false, problem: `They asked for ${cases(before.cases)}. Agree to that many or fewer.` };
  const note = input.note?.trim() || null;
  const item: Item = { itm_nbr: before.itm_nbr, desc: before.itm_desc, name: itemName(before.itm_desc), word: itemWord(before.itm_desc), dept_cd: before.dept_cd, cs_pk_qty: 1 };
  const [master] = await legacy("select cs_pk_qty from legacy.itm_mstr where itm_nbr = $1", [before.itm_nbr]);
  item.cs_pk_qty = Number(master?.cs_pk_qty ?? 1);

  // One lock per giving store: two agreements at the same moment are checked
  // against the same spare stock one after the other.
  const outcome = await leppyTx(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('leppy.transfers.answer'), $1::int)", [mine]);
    if (agreed) {
      const p = (await positions(user.org_id, item, [mine], q)).get(mine);
      if (p && give > p.spare) return { short: p };
    }
    // Only a request still waiting can be answered, so the first answer wins.
    const rows = await q(
      `update transfers set status = $1, cases = $2, note = $3, answered_by = $4, answered_at = now()
       where id = $5 and org_id = $6 and status = 'asked' returning id`,
      [agreed ? "agreed" : "declined", give, note, user.id, id, user.org_id],
    );
    return { won: rows.length === 1 };
  });

  if ("short" in outcome) {
    const p = outcome.short!;
    return {
      ok: false,
      problem: p.spare >= 1
        ? `This store can now spare only ${cases(p.spare)} of ${item.word}: it has ${p.on_hand}, needs ${round1(KEEP_DAYS * p.daily)} for its own next ${KEEP_DAYS} days${p.promised ? `, and has already promised ${p.promised} to another store` : ""}. Ask if they will agree to ${p.spare}, then call again with cases ${p.spare}, or answer no.`
        : `This store has no ${item.word} to spare any more: it has ${p.on_hand} cases${p.promised ? `, ${p.promised} already promised to another store` : ""}. The answer has to be no.`,
      most_you_can_spare: p.spare,
    };
  }
  const after = (await loadTransfer(leppy, user.org_id, id))!;
  if (!outcome.won) return alreadyAnswered(after, user, stores);

  const giver = stores.get(mine)?.name ?? `store ${mine}`;
  const askFor = user.role === "store_manager" ? "the store manager" : `the ${deptWord(before.dept_cd)} manager`;
  const body = agreed
    ? `${giver} ${give < before.cases_asked ? `can spare ${cases(give)} of ${item.word}, not the ${before.cases_asked} you asked for` : `will spare ${cases(give)} of ${item.word}`}. Send someone to pick them up; ask for ${askFor}.${note ? ` They said: "${note}".` : ""} Reply "picked up" when you have them.`
    : `${giver} can't spare ${item.word} right now.${note ? ` Their reason: "${note}".` : ""} Reply "find ${item.word}" and I'll check the other stores.`;
  const sent = await notifyUser(before.asked_by, { kind: "transfer_answered", ref: `transfer:${id}`, body });
  const asker = stores.get(before.requesting_str_nbr)?.name ?? `store ${before.requesting_str_nbr}`;
  return {
    ok: true,
    result: agreed ? "agreed" : "declined",
    transfer: transferView(after, user, stores),
    message_sent_to_asker: body,
    asker_texted_now: sent.texted,
    asker_will_hear_when_they_next_text: !sent.texted && sent.recorded,
    say: agreed ? `Done. ${asker} has been told you will spare ${cases(give)} of ${item.word} and that their runner should ask for ${askFor}.` : `Done. ${asker} has been told you can't spare any.`,
  };
}

function alreadyAnswered(t: Transfer, me: User, stores: Map<number, Store>): Row {
  const asker = stores.get(t.requesting_str_nbr)?.name ?? `store ${t.requesting_str_nbr}`;
  const word = itemWord(t.itm_desc);
  const say =
    t.status === "cancelled"
      ? `${asker} cancelled that request ${ago(t.closed_s)}, so there is nothing to answer.`
      : t.status === "done"
        ? `That transfer was agreed by ${who(t.answerer, me, stores)} and ${asker} has already picked up the ${cases(t.cases)} of ${word}.`
        : `That request was already answered: ${who(t.answerer, me, stores)} ${t.status === "agreed" ? `agreed to spare ${cases(t.cases)} of ${word}` : `said no${t.note ? ` ("${t.note}")` : ""}`} ${ago(t.answered_s)}. Nothing changed.`;
  return { ok: true, result: "already_answered", nothing_changed: true, say, transfer: transferView(t, me, stores) };
}

// ---------------------------------------------------------------------------
// Listing, marking picked up, cancelling.
// ---------------------------------------------------------------------------

export interface MineInput { mark_done?: number; cancel?: number }

export async function myTransfers(user: User, input: MineInput): Promise<Row> {
  const stores = await allStores();
  if (input.mark_done !== undefined && input.cancel !== undefined) return { ok: false, problem: "Give mark_done or cancel, not both." };
  const act = input.mark_done !== undefined ? "mark_done" : input.cancel !== undefined ? "cancel" : null;
  let acted: Row | undefined;
  if (act) {
    const id = (input.mark_done ?? input.cancel)!;
    const mine = ownStore(user);
    const t = await loadTransfer(leppy, user.org_id, id);
    if (!t) return { ok: false, problem: `There is no transfer ${id}.` };
    if (t.requesting_str_nbr !== mine) throw new NotAllowed(`Only ${stores.get(t.requesting_str_nbr)?.name ?? "the store that asked"} can ${act === "cancel" ? "cancel that request" : "mark that transfer picked up"}.`);
    if (!coversDept(user, t.dept_cd)) throw new NotAllowed(`That transfer is for a ${deptWord(t.dept_cd)} item, so the ${deptWord(t.dept_cd)} manager or the store manager handles it.`);
    const from = act === "cancel" ? "asked" : "agreed";
    const to = act === "cancel" ? "cancelled" : "done";
    const giver = stores.get(t.giving_str_nbr)?.name ?? `store ${t.giving_str_nbr}`;
    const word = itemWord(t.itm_desc);
    // The change applies only from the one state it makes sense in, so a repeat changes nothing.
    const rows = await leppy("update transfers set status = $1, closed_by = $2, closed_at = now() where id = $3 and org_id = $4 and status = $5 returning id", [to, user.id, id, user.org_id, from]);
    const now = (await loadTransfer(leppy, user.org_id, id))!;
    if (rows.length) {
      acted = { result: to === "done" ? "marked_picked_up" : "cancelled", say: to === "done" ? `Marked: the ${cases(t.cases)} of ${word} from ${giver} are picked up.` : `Cancelled the request to ${giver} for ${cases(t.cases)} of ${word}.`, transfer: transferView(now, user, stores) };
    } else if (now.status === to) {
      acted = { result: to === "done" ? "already_picked_up" : "already_cancelled", nothing_changed: true, say: `That was already ${to === "done" ? "marked picked up" : "cancelled"} by ${who(now.closer, user, stores)}, ${ago(now.closed_s)}.`, transfer: transferView(now, user, stores) };
    } else {
      const why =
        act === "mark_done"
          ? now.status === "asked" ? `${giver} has not answered yet, so there is nothing to pick up.` : `That request was ${STATUS_WORDS[now.status]}, so there is nothing to pick up.`
          : now.status === "agreed" ? `${giver} already agreed (${who(now.answerer, user, stores)}, ${ago(now.answered_s)}), so it can no longer be cancelled here. If the cases are not needed, phone ${giver}.`
          : `That request is already ${STATUS_WORDS[now.status]}, so there is nothing to cancel.`;
      return { ok: false, problem: why, transfer: transferView(now, user, stores) };
    }
  }

  // What the person may see: their store's transfers in either direction, or
  // for a regional manager their own department's items across the region.
  const where = ["t.org_id = $1"];
  const params: unknown[] = [user.org_id];
  if (user.role === "regional_manager") {
    params.push(user.rgn_cd);
    where.push(`t.rgn_cd = $${params.length}`);
    params.push(user.dept_cd);
    where.push(`t.dept_cd = $${params.length}`);
  } else {
    if (user.str_nbr === null) throw new NotAllowed("This person has no store, so there are no transfers to show them.");
    params.push(Number(user.str_nbr));
    where.push(`(t.requesting_str_nbr = $${params.length} or t.giving_str_nbr = $${params.length})`);
    if (user.role === "dept_manager") {
      params.push(user.dept_cd);
      where.push(`t.dept_cd = $${params.length}`);
    }
  }
  const rows = await leppy<Transfer>(
    `${SELECT} where ${where.join(" and ")}
       and (t.status in ('asked', 'agreed') or coalesce(t.closed_at, t.answered_at, t.asked_at) > now() - interval '2 days')
     order by (t.status in ('asked', 'agreed')) desc, t.asked_at desc limit 20`,
    params,
  );
  const mine = user.str_nbr === null ? null : Number(user.str_nbr);
  const open = rows.filter((t) => t.status === "asked" || t.status === "agreed");
  const toAnswer = open.filter((t) => t.status === "asked" && t.giving_str_nbr === mine);
  const toPickUp = open.filter((t) => t.status === "agreed" && t.requesting_str_nbr === mine);
  const waiting = open.filter((t) => t.status === "asked" && t.requesting_str_nbr === mine);
  const toHandOver = open.filter((t) => t.status === "agreed" && t.giving_str_nbr === mine);
  const parts = [
    toAnswer.length ? `${toAnswer.length} waiting for your yes or no` : "",
    toPickUp.length ? `${toPickUp.length} agreed and ready to pick up` : "",
    waiting.length ? `${waiting.length} you are waiting to hear back on` : "",
    toHandOver.length ? `${toHandOver.length} agreed, waiting for their runner` : "",
  ].filter(Boolean);
  return {
    ok: true,
    ...acted,
    scope: user.role === "regional_manager" ? `${deptWord(user.dept_cd ?? "")} items in region ${user.rgn_cd}` : `${stores.get(mine!)?.name ?? `store ${mine}`}${user.role === "dept_manager" ? `, ${deptWord(user.dept_cd ?? "")}` : ""}`,
    summary: user.role === "regional_manager" ? `${open.length} open in the region` : parts.length ? list(parts) : "Nothing open",
    open: open.map((t) => transferView(t, user, stores)),
    recent: rows.filter((t) => !open.includes(t)).map((t) => transferView(t, user, stores)),
  };
}
