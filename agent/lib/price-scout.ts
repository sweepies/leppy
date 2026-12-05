import { allStores, itemName, money, regionNames, span } from "./claims";
import { leppy, legacy, leppyTx, type Row } from "./db";
import { relayTask } from "./directives";
import { NotAllowed, describeRole, regionalManagersFor, requireRole, type User } from "./identity";
import { storyDay } from "./legacy-data";
import { notifyUser } from "./notify";

// Competitor prices: a manager sees a competitor's price and texts it, Leppy
// works out what matching would cost across the region, and the regional
// manager for the item's department decides. Leppy never changes a price: the legacy database is
// read-only and the decision goes to pricing.

// A price outside a quarter to four times ours is probably a different pack
// size or a typo, so the person is asked to confirm it.
const LOWEST_BELIEVABLE = 0.25;
const HIGHEST_BELIEVABLE = 4;
const REPEAT_HOURS = 24;
const SALES_DAYS = 28;

const DEPT_WORD: Record<string, string> = { PRD: "produce", DLI: "deli" };
const MATCH_NOTE = "The price change has gone to the stores as a task: their managers change the shelf tags and reply done. Say how many people it went to. Head office pricing updates the price file; Leppy does not write to it.";
const HOLD_NOTE = "Recorded. Nothing changes on the shelf.";

const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places;

function jobOf(u: Pick<User, "role" | "dept_cd">): string {
  if (u.role === "store_manager") return "store manager";
  if (u.role === "regional_manager") return `${u.dept_cd ? `${DEPT_WORD[u.dept_cd]} ` : ""}regional manager`;
  return `${DEPT_WORD[u.dept_cd ?? ""] ?? "department"} manager`;
}

/** Lower case with punctuation removed, so "Whole Foods" and "whole-foods" are one competitor. */
function keyOf(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Finding the item the person means.
// ---------------------------------------------------------------------------

interface Item { itm_nbr: number; desc: string; name: string; dept_cd: string; uom_cd: string; our_price: number; unit_cost: number }

async function activeItems(): Promise<Item[]> {
  const rows = await legacy(
    "select itm_nbr, itm_desc, dept_cd, uom_cd, rtl_prc_amt, cs_cst_amt / nullif(cs_pk_qty, 0) as unit_cost from legacy.itm_mstr where stat_cd = 'A' order by itm_nbr",
  );
  return rows.map((r) => ({
    itm_nbr: Number(r.itm_nbr),
    desc: String(r.itm_desc).trim(),
    name: itemName(String(r.itm_desc).trim()),
    dept_cd: String(r.dept_cd).trim(),
    uom_cd: String(r.uom_cd).trim(),
    our_price: Number(r.rtl_prc_amt),
    unit_cost: Number(r.unit_cost),
  }));
}

const FILLER = new Set(["the", "a", "an", "of", "for", "pack", "pk", "bag", "each", "ea", "per", "lb", "lbs", "pound", "fresh", "organic"]);

/** 'tomatoes' and 'tomato', 'strawberries' and 'strawberry' are the same word. */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && w.endsWith("oes")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

function words(s: string): string[] {
  return keyOf(s).split(" ").filter((w) => w && !FILLER.has(w)).map(stem);
}

/**
 * How well an item's name carries the asked words: two for each whole word,
 * one for each word the name only starts ('roma' is the tomato, not romaine).
 */
function score(asked: string[], item: Item): number {
  const have = [...new Set([...words(item.name), ...words(item.desc)])];
  return asked.reduce((t, a) => t + (have.includes(a) ? 2 : a.length >= 3 && have.some((h) => h.startsWith(a)) ? 1 : 0), 0);
}

function best(asked: string[], items: Item[]): Item[] {
  const scored = items.map((i) => ({ i, s: score(asked, i) })).filter((x) => x.s > 0);
  const top = Math.max(0, ...scored.map((x) => x.s));
  return scored.filter((x) => x.s === top).map((x) => x.i);
}

const choice = (i: Item) => ({ itm_nbr: i.itm_nbr, item: i.name, our_price: i.our_price });

/**
 * The one item a person means, by number or by name. A department manager's
 * own department is searched first, and an item in another department is
 * refused. Several equally good matches come back as choices.
 */
async function resolveItem(user: User, asked: string): Promise<{ item: Item } | { ok: false; problem: string; choices?: Row[] }> {
  const items = await activeItems();
  const mine = user.role === "dept_manager" ? items.filter((i) => i.dept_cd === user.dept_cd) : items;
  const refuse = (i: Item) => new NotAllowed(`${i.name} is a ${DEPT_WORD[i.dept_cd] ?? i.dept_cd} item, and a ${jobOf(user)} can only report prices for their own department. The ${DEPT_WORD[i.dept_cd] ?? "other department's"} manager or the store manager can report it.`);

  const digits = asked.trim().match(/^#?(\d{5,8})$/)?.[1];
  if (digits) {
    const hit = items.find((i) => i.itm_nbr === Number(digits));
    if (!hit) return { ok: false, problem: `There is no active item number ${digits}. Ask which item they mean.`, choices: mine.map(choice) };
    if (!mine.includes(hit)) throw refuse(hit);
    return { item: hit };
  }

  const want = words(asked);
  if (!want.length) return { ok: false, problem: "Which item? Ask for the item's name.", choices: mine.map(choice) };
  let hits = best(want, mine);
  if (!hits.length && mine.length !== items.length) {
    const elsewhere = best(want, items);
    if (elsewhere.length) throw refuse(elsewhere[0]!);
  }
  if (!hits.length) return { ok: false, problem: `No item matches "${asked.trim()}". Ask which of these they mean.`, choices: mine.map(choice) };
  // An exact name beats longer names that merely contain it.
  const exact = hits.filter((i) => words(i.name).length === want.length);
  if (exact.length === 1) hits = exact;
  if (hits.length > 1) return { ok: false, problem: `"${asked.trim()}" could be more than one item. Ask which one, then call again with its itm_nbr.`, choices: hits.slice(0, 8).map(choice) };
  return { item: hits[0]! };
}

// ---------------------------------------------------------------------------
// The figures.
// ---------------------------------------------------------------------------

interface Report {
  id: string;
  rgn_cd: string;
  str_nbr: number;
  dept_cd: string;
  itm_nbr: number;
  itm_desc: string;
  uom_cd: string;
  competitor: string;
  competitor_key: string;
  their_price: number;
  previous_price: number | null;
  our_price: number;
  unit_cost: number;
  weekly_units: number;
  photo_ref: string | null;
  reported_by: string;
  reported_role: string;
  updated_by: string | null;
  status: "open" | "matched" | "held";
  decided_by: string | null;
  decision_note: string | null;
  age_s: number;
  fresh_s: number;
  decided_s: number | null;
  decider: { name: string | null; role: string; rgn_cd: string } | null;
}

const REPORT_SELECT = `select r.id, r.rgn_cd, r.str_nbr, r.dept_cd, r.itm_nbr, r.itm_desc, r.uom_cd, r.competitor, r.competitor_key,
    r.their_price::float, r.previous_price::float, r.our_price::float, r.unit_cost::float, r.weekly_units::float,
    r.photo_ref, r.reported_by, r.reported_role, r.updated_by, r.status, r.decided_by, r.decision_note,
    extract(epoch from now() - r.reported_at)::float as age_s,
    extract(epoch from now() - coalesce(r.updated_at, r.reported_at))::float as fresh_s,
    extract(epoch from now() - r.decided_at)::float as decided_s,
    case when d.id is null then null else json_build_object('name', d.name, 'role', d.role, 'rgn_cd', d.rgn_cd) end as decider
  from price_reports r left join users d on d.id = r.decided_by`;

interface Figures {
  our_price: number;
  their_price: number;
  our_cost_each: number;
  /** Ours minus theirs: positive when the competitor is cheaper. */
  gap: number;
  margin_now_pct: number;
  margin_if_matched_pct: number;
  weekly_units_region: number;
  /** Margin dollars a week given up across the region by matching; negative when matching would raise our price. */
  weekly_dollars_if_matched: number;
}

function figures(r: Pick<Report, "our_price" | "their_price" | "unit_cost" | "weekly_units">): Figures {
  const pct = (price: number) => round((100 * (price - r.unit_cost)) / price);
  return {
    our_price: r.our_price,
    their_price: r.their_price,
    our_cost_each: round(r.unit_cost, 2), // per selling unit, not per case
    gap: round(r.our_price - r.their_price, 2),
    margin_now_pct: pct(r.our_price),
    margin_if_matched_pct: pct(r.their_price),
    weekly_units_region: round(r.weekly_units),
    weekly_dollars_if_matched: round((r.our_price - r.their_price) * r.weekly_units),
  };
}

/** '$3.49', or '$1.49 a lb' for an item sold by weight. */
function price(n: number, uom: string): string {
  return `${money(n)}${uom === "LB" ? " a lb" : ""}`;
}

/** What matching would do, as the sentences a regional manager reads. */
function matchSentences(r: Report, region: string): string {
  const f = figures(r);
  const cost = price(f.our_cost_each, r.uom_cd);
  const week = f.weekly_units_region > 0 ? `, about ${money(Math.abs(f.weekly_dollars_if_matched))}${f.gap < 0 ? " more" : ""} a week across ${region}` : "";
  if (f.gap < 0) return `We're already lower at ${price(f.our_price, r.uom_cd)} and it costs us ${cost}. Going up to their price lifts the margin from ${f.margin_now_pct}% to ${f.margin_if_matched_pct}%${week} if sales hold. Raise to match? Reply match or hold.`;
  const lead = `We're at ${price(f.our_price, r.uom_cd)} and it costs us ${cost}.`;
  if (r.their_price <= r.unit_cost) return `${lead} Matching means selling at or below cost: the margin goes from ${f.margin_now_pct}% to ${f.margin_if_matched_pct}%${week}. Match it? Reply match or hold.`;
  return `${lead} Matching drops the margin from ${f.margin_now_pct}% to ${f.margin_if_matched_pct}%${week}. Match it? Reply match or hold.`;
}

/** Average units a week the region sold of an item over the last 28 days of sales. */
async function weeklyUnits(rgnCd: string, itmNbr: number): Promise<number> {
  const stores = [...(await allStores()).values()].filter((s) => s.rgn_cd === rgnCd).map((s) => s.number);
  const [row] = await legacy<{ units: string | null }>(
    "select sum(unt_qty) as units from legacy.sls_dly_dtl where itm_nbr = $1 and str_nbr = any($2::numeric[]) and bus_dt between $3 and $4",
    [itmNbr, stores, storyDay(-SALES_DAYS).yyyymmdd, storyDay(-1).yyyymmdd],
  );
  return round(Number(row?.units ?? 0) / (SALES_DAYS / 7), 2);
}

const STATUS_WORDS: Record<Report["status"], string> = { open: "waiting for the regional manager", matched: "matching their price", held: "holding our price" };

/** Who decided, as someone else hears it: a store has one regional manager, a regional manager may have a colleague. */
function decidedBy(r: Report, reader: User): string {
  const job = reader.role === "regional_manager" ? "another regional manager" : "the regional manager";
  return r.decider?.name ? `${r.decider.name}, ${job}` : job;
}

async function reportView(r: Report, reader: User): Promise<Row> {
  const stores = await allStores();
  const f = figures(r);
  return {
    report_id: Number(r.id),
    store: stores.get(Number(r.str_nbr))?.name ?? `store ${r.str_nbr}`,
    competitor: r.competitor,
    item: itemName(r.itm_desc),
    itm_nbr: Number(r.itm_nbr),
    sold_by: r.uom_cd === "LB" ? "pound" : "each",
    ...f,
    changed_from: r.previous_price ?? undefined,
    reported_by: r.reported_by === reader.id ? "you" : `the ${r.reported_role}`,
    reported: `${span(r.age_s)} ago`,
    has_photo: r.photo_ref ? true : undefined,
    status: STATUS_WORDS[r.status],
    decided_by: r.status === "open" ? undefined : r.decided_by === reader.id ? "you" : decidedBy(r, reader),
    decided_when: r.decided_s === null ? undefined : `${span(r.decided_s)} ago`,
    decision_note: r.decision_note ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Reporting a price.
// ---------------------------------------------------------------------------

export interface PriceInput { competitor: string; item: string; their_price: number; photo_attachment_id?: string; confirmed?: boolean }

export async function reportCompetitorPrice(user: User, input: PriceInput): Promise<Row> {
  requireRole(user, "dept_manager", "store_manager");
  const competitor = input.competitor.replace(/\s+/g, " ").trim();
  const competitorKey = keyOf(competitor);
  if (competitorKey.length < 2) return { ok: false, problem: "Which competitor? Ask for the store's name." };
  if (competitorKey.includes("freshymart")) return { ok: false, problem: "That is our own store, not a competitor. Ask which competitor's price they saw." };
  const theirs = round(Number(input.their_price), 2);
  if (!Number.isFinite(theirs) || theirs <= 0) return { ok: false, problem: "The competitor's price has to be more than zero. Ask what price they saw." };

  const found = await resolveItem(user, input.item);
  if (!("item" in found)) return found;
  const item = found.item;

  if (!input.confirmed && (theirs < item.our_price * LOWEST_BELIEVABLE || theirs > item.our_price * HIGHEST_BELIEVABLE)) {
    const way = theirs < item.our_price ? "less than a quarter of" : "more than four times";
    return {
      ok: false,
      needs_confirmation: true,
      problem: `That price looks off: we sell ${item.name} at ${price(item.our_price, item.uom_cd)} and ${money(theirs)} is ${way} that. Nothing was saved. Ask them to confirm the price and that it is for the same size${item.uom_cd === "LB" ? ", per pound" : ""}. If they confirm, call again with confirmed true.`,
    };
  }
  if (theirs === item.our_price) return { ok: true, saved: false, same_as_ours: true, item: item.name, our_price: item.our_price, say: `${competitor} is at the same price as us on ${item.name}, ${price(item.our_price, item.uom_cd)}. There is nothing to match, so nothing was sent.` };

  const stores = await allStores();
  const store = stores.get(Number(user.str_nbr));
  const rgnCd = store?.rgn_cd ?? user.rgn_cd;
  const storeName = store?.name ?? `store ${user.str_nbr}`;
  // "North Shore And Burnaby" reads better with a small "and".
  const region = ((await regionNames()).get(rgnCd) ?? `region ${rgnCd}`).replace(/ And /g, " and ");
  const units = await weeklyUnits(rgnCd, item.itm_nbr);

  const outcome = await leppyTx(async (q) => {
    // Reports of one item at one competitor from one store take turns, so a double tap finds the first row.
    await q("select pg_advisory_xact_lock(hashtext($1))", [`price_reports:${user.org_id}:${user.str_nbr}:${item.itm_nbr}:${competitorKey}`]);
    const [latest] = await q<{ id: string; status: string; their_price: number; recent: boolean }>(
      `select id, status, their_price::float, coalesce(updated_at, reported_at) > now() - interval '${REPEAT_HOURS} hours' as recent
       from price_reports where org_id = $1 and str_nbr = $2 and itm_nbr = $3 and competitor_key = $4
       order by (status = 'open') desc, coalesce(updated_at, reported_at) desc limit 1`,
      [user.org_id, user.str_nbr, item.itm_nbr, competitorKey],
    );
    // The same price again: an open report stays one report however old, a decided one for a day.
    if (latest && latest.their_price === theirs && (latest.status === "open" || latest.recent)) return { result: "repeat" as const, id: latest.id };
    if (latest && latest.status === "open") {
      await q(
        `update price_reports set previous_price = their_price, their_price = $2, our_price = $3, unit_cost = $4, weekly_units = $5,
           photo_ref = coalesce($6, photo_ref), updated_by = $7, updated_at = now() where id = $1`,
        [latest.id, theirs, item.our_price, item.unit_cost, units, input.photo_attachment_id ?? null, user.id],
      );
      return { result: "price_changed" as const, id: latest.id };
    }
    const [row] = await q<{ id: string }>(
      `insert into price_reports (org_id, rgn_cd, str_nbr, dept_cd, itm_nbr, itm_desc, uom_cd, competitor, competitor_key, their_price, our_price, unit_cost, weekly_units, photo_ref, reported_by, reported_role)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) returning id`,
      [user.org_id, rgnCd, user.str_nbr, item.dept_cd, item.itm_nbr, item.desc, item.uom_cd, competitor, competitorKey, theirs, item.our_price, item.unit_cost, units, input.photo_attachment_id ?? null, user.id, jobOf(user)],
    );
    return { result: "reported" as const, id: row!.id };
  });

  const [report] = await leppy<Report>(`${REPORT_SELECT} where r.id = $1`, [outcome.id]);
  const view = await reportView(report!, user);

  if (outcome.result === "repeat") {
    const decided = report!.status === "open" ? "It is still waiting for the regional manager." : `The regional manager already decided: ${STATUS_WORDS[report!.status]}.`;
    return { ok: true, result: "repeat", saved: false, ...view, say: `That price is already reported: ${view.reported_by} sent it ${view.reported}. ${decided} Nothing new was sent.` };
  }

  // Other stores in the region that have this competitor and item open, or reported it in the last day.
  const others = await leppy<{ str_nbr: number; their_price: number }>(
    `select distinct on (str_nbr) str_nbr, their_price::float from price_reports
     where org_id = $1 and rgn_cd = $2 and itm_nbr = $3 and competitor_key = $4 and str_nbr <> $5
       and (status = 'open' or reported_at > now() - interval '${REPEAT_HOURS} hours')
     order by str_nbr, reported_at desc`,
    [user.org_id, rgnCd, item.itm_nbr, competitorKey, user.str_nbr],
  );
  const alsoSeen = others.map((o) => ({ store: stores.get(Number(o.str_nbr))?.name ?? `store ${o.str_nbr}`, their_price: o.their_price }));
  const too = alsoSeen.length
    ? ` ${alsoSeen.map((o) => o.store).join(" and ")} saw it too${alsoSeen.every((o) => o.their_price === theirs) ? "" : `, at ${alsoSeen.map((o) => money(o.their_price)).join(" and ")}`}.`
    : "";

  const r = report!;
  const what = itemName(r.itm_desc);
  const opening = outcome.result === "price_changed"
    ? `${storeName} corrected the ${r.competitor} price on ${what}: ${price(r.their_price, r.uom_cd)}, changed from ${money(r.previous_price ?? 0)}.`
    : `${storeName} spotted ${r.competitor} selling ${what} at ${price(r.their_price, r.uom_cd)}.`;
  const body = `${opening}${too} ${matchSentences(r, region)}`;
  // The item's department's regional manager hears once about a report and
  // once more for each new price on it. With nobody in that role it waits.
  const ref = outcome.result === "price_changed" ? `price:${r.id}:${r.their_price.toFixed(2)}` : `price:${r.id}`;
  const managers = await regionalManagersFor(user.org_id, rgnCd, r.dept_cd);
  let told = 0;
  for (const m of managers) if ((await notifyUser(m.id, { kind: "price_report", ref, body })).recorded) told++;

  return {
    ok: true,
    result: outcome.result,
    saved: true,
    ...view,
    region,
    also_seen_at: alsoSeen.length ? alsoSeen : undefined,
    regional_managers_told: told,
    sent_to_regional_manager: body,
    say: told
      ? `Sent to the regional manager for ${region} to decide. The person hears back when they do.`
      : `Saved. It is waiting in the list for the regional manager of ${region}, who sees it when they next ask what is open.`,
  };
}

// ---------------------------------------------------------------------------
// Listing and deciding.
// ---------------------------------------------------------------------------

/** A regional manager's open reports for items in their department, oldest first; a store's own reports, newest first. */
export async function listPriceReports(user: User): Promise<Row> {
  if (user.role === "regional_manager") {
    const open = await leppy<Report>(`${REPORT_SELECT} where r.org_id = $1 and r.rgn_cd = $2 and r.dept_cd = $3 and r.status = 'open' order by r.reported_at, r.id limit 40`, [user.org_id, user.rgn_cd, user.dept_cd]);
    const views = await Promise.all(open.map((r) => reportView(r, user)));
    const dollars = views.reduce((t, v) => t + Math.max(0, Number(v.weekly_dollars_if_matched)), 0);
    return {
      ok: true,
      open: views,
      summary: open.length ? `${open.length} competitor ${open.length === 1 ? "price" : "prices"} waiting. Matching all of them gives up about ${money(dollars)} of margin a week.` : `No competitor prices on ${DEPT_WORD[user.dept_cd ?? ""] ?? "their department's"} items are waiting for a decision.`,
    };
  }
  const mine = await leppy<Report>(`${REPORT_SELECT} where r.org_id = $1 and r.str_nbr = $2 order by r.reported_at desc, r.id desc limit 20`, [user.org_id, user.str_nbr]);
  return {
    ok: true,
    reports: await Promise.all(mine.map((r) => reportView(r, user))),
    summary: mine.length ? `${mine.length} reported from this store, ${mine.filter((r) => r.status === "open").length} still waiting for the regional manager.` : "This store has not reported any competitor prices.",
  };
}

export interface DecideInput { report_id?: number; decision: "match" | "hold"; note?: string }

/**
 * Record a regional manager's decision on an open report for an item in
 * their department, in their region, and tell the store. The first decision wins: a second one changes nothing and
 * hears who decided and when.
 */
export async function decidePriceReport(user: User, input: DecideInput): Promise<Row> {
  requireRole(user, "regional_manager");
  let report: Report | undefined;
  if (input.report_id !== undefined) {
    [report] = await leppy<Report>(`${REPORT_SELECT} where r.org_id = $1 and r.id = $2`, [user.org_id, input.report_id]);
    if (!report) return { ok: false, problem: `There is no price report ${input.report_id}. Call price_reports with no input to see what is open.` };
    if (report.rgn_cd !== user.rgn_cd) throw new NotAllowed("That price report is from a store outside this regional manager's region, so they cannot decide it.");
    if (report.dept_cd !== user.dept_cd) throw new NotAllowed(`That price report is for ${itemName(report.itm_desc)}, a ${DEPT_WORD[report.dept_cd] ?? report.dept_cd} item. This person is the ${describeRole(user)}, so the ${DEPT_WORD[report.dept_cd] ?? "other"} regional manager decides it.`);
  } else {
    // "Match" with no number means the one open report, when there is exactly one.
    const open = await leppy<Report>(`${REPORT_SELECT} where r.org_id = $1 and r.rgn_cd = $2 and r.dept_cd = $3 and r.status = 'open' order by r.reported_at, r.id limit 40`, [user.org_id, user.rgn_cd, user.dept_cd]);
    if (!open.length) return { ok: false, problem: `No competitor prices on ${DEPT_WORD[user.dept_cd ?? ""] ?? "their department's"} items are waiting for a decision in this region.` };
    if (open.length > 1) return { ok: false, problem: "More than one competitor price is waiting. Ask which one they mean, then call again with its report_id.", choices: await Promise.all(open.map((r) => reportView(r, user))) };
    report = open[0]!;
  }

  const status = input.decision === "match" ? "matched" : "held";
  const note = input.note?.replace(/\s+/g, " ").trim() || null;
  const won = await leppy("update price_reports set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1 and status = 'open' returning id", [report.id, status, user.id, note]);
  const [after] = await leppy<Report>(`${REPORT_SELECT} where r.id = $1`, [report.id]);
  const view = await reportView(after!, user);
  if (!won.length) {
    return {
      ok: true,
      decided: false,
      already_decided: true,
      same_person: after!.decided_by === user.id,
      ...view,
      say: `Nothing changed: ${view.decided_by} already decided this ${view.decided_when}, ${STATUS_WORDS[after!.status]}.`,
    };
  }

  const r = after!;
  const what = itemName(r.itm_desc);
  const extra = note ? ` Their note: ${/[.!?]$/.test(note) ? note : `${note}.`}` : "";
  const body = status === "matched"
    ? `Your regional manager is matching ${r.competitor} on ${what}: new price ${price(r.their_price, r.uom_cd)} from tomorrow.${extra}`
    : `Your regional manager is holding ${what} at ${price(r.our_price, r.uom_cd)}, not matching ${r.competitor} at ${price(r.their_price, r.uom_cd)}.${extra}`;
  // The person who reported it hears, and so does whoever last corrected the price.
  let told = 0;
  for (const id of new Set([r.reported_by, r.updated_by].filter((x): x is string => !!x))) {
    if ((await notifyUser(id, { kind: "price_decided", ref: `price:${r.id}`, body })).recorded) told++;
  }
  // A match is work for the stores: every store in the region changes its
  // shelf tags. The item's department managers and the store managers get it
  // as a task, and "who has changed the price?" then has an answer.
  let priceChange: { people: number; texted: number } | undefined;
  if (status === "matched") {
    const dept = r.dept_cd === "DLI" ? "DLI" : "PRD";
    const task = await relayTask(user, {
      dept_cd: dept,
      body: `Price change: ${what} goes to ${price(r.their_price, r.uom_cd)} from tomorrow morning, matching ${r.competitor}. Change the shelf tags and the scale or till price before opening.`,
    });
    priceChange = { people: task.people, texted: task.texted };
  }
  return {
    ok: true,
    decided: true,
    decision: input.decision,
    ...view,
    store_told: told > 0,
    sent_to_store: body,
    price_change_task: priceChange
      ? { sent_to: `the ${r.dept_cd === "DLI" ? "deli" : "produce"} managers and store managers in the region`, people: priceChange.people, how_to_follow_up: "Ask who has changed the price: directive_status with latest true." }
      : undefined,
    pricing: status === "matched" ? MATCH_NOTE : HOLD_NOTE,
  };
}
