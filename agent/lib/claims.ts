import { leppy, legacy, leppyTx, storyToday, type Row } from "./db";
import { NotAllowed, describeRole, regionalManagersFor, requireRole, type User } from "./identity";
import { notifyUser } from "./notify";
import { SITE_URL } from "./site";

// Vendor credit claims: a store files one per invoice, the regional manager
// for the claim's department approves or denies it, and an approved claim shows in the Accounts Payable
// inbox. Every write here is safe to repeat.

export const REASONS: Record<string, string> = { PQ: "poor quality", DA: "damaged", SS: "short shipped" };

// The most cases one line may claim when there is no purchase order to check against.
const MAX_CASES_WITHOUT_PO = 200;
const MAX_LINES = 10;

// ---------------------------------------------------------------------------
// Words: legacy names are upper-case and abbreviated; people read these.
// ---------------------------------------------------------------------------

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** 'FRESHYMART KITSILANO' reads as 'Kitsilano'. */
export function storeName(strNm: string): string {
  return titleCase(strNm.replace(/^FRESHYMART\s+/i, ""));
}

const ABBREVIATIONS: Record<string, string> = { hrts: "hearts", sndwch: "sandwich", pltr: "platter", lg: "large", calif: "california", spcy: "spicy", veg: "veggie" };

/** 'ROMAINE HRTS 3CT' reads as 'romaine hearts 3ct'. */
export function itemName(desc: string): string {
  return desc.toLowerCase().split(/\s+/).map((w) => ABBREVIATIONS[w] ?? w).join(" ");
}

/** The one word people use for an item: 'romaine', 'strawberry'. */
export function itemWord(desc: string): string {
  return desc.trim().toLowerCase().split(/\s+/)[0] ?? desc.toLowerCase();
}

export function money(n: number): string {
  const v = Math.round(n * 100) / 100;
  return `$${Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** 'PRD' reads as 'produce', 'DLI' as 'deli'. */
export function deptName(deptCd: string | null | undefined): string {
  return deptCd === "PRD" ? "produce" : deptCd === "DLI" ? "deli" : "department";
}

export function cases(n: number): string {
  return `${n} ${n === 1 ? "case" : "cases"}`;
}

/** A length of time in the largest sensible unit: '3 minutes', '2 hours', '4 days'. */
export function span(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (s < 90) return "a minute";
  if (s < 3600) return say(Math.round(s / 60), "minute");
  if (s < 86400) return say(Math.round(s / 3600), "hour");
  return say(Math.round(s / 86400), "day");
}

export function list(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

// ---------------------------------------------------------------------------
// Lookups in the legacy database. Stores, vendors and region names do not
// change during the demo, so each is read once.
// ---------------------------------------------------------------------------

export interface Store { number: number; name: string; rgn_cd: string }

let storeCache: Map<number, Store> | undefined;
export async function allStores(): Promise<Map<number, Store>> {
  if (storeCache) return storeCache;
  const rows = await legacy<{ str_nbr: string; str_nm: string; rgn_cd: string }>("select str_nbr, str_nm, rgn_cd from legacy.str_mstr order by str_nbr");
  return (storeCache = new Map(rows.map((r) => [Number(r.str_nbr), { number: Number(r.str_nbr), name: storeName(r.str_nm), rgn_cd: r.rgn_cd.trim() }])));
}

let vendorCache: Map<number, string> | undefined;
export async function allVendors(): Promise<Map<number, string>> {
  if (vendorCache) return vendorCache;
  const rows = await legacy<{ vnd_id: string; vnd_nm: string }>("select vnd_id, vnd_nm from legacy.vnd_mstr order by vnd_id");
  return (vendorCache = new Map(rows.map((r) => [Number(r.vnd_id), titleCase(r.vnd_nm)])));
}

let regionCache: Map<string, string> | undefined;
export async function regionNames(): Promise<Map<string, string>> {
  if (regionCache) return regionCache;
  const rows = await legacy<{ cd_val: string; cd_desc: string }>("select cd_val, cd_desc from legacy.cd_lkup where cd_typ = 'RGN'");
  return (regionCache = new Map(rows.map((r) => [r.cd_val.trim(), titleCase(r.cd_desc)])));
}

/** How to name a person to someone else: their name if they gave one, and their job. */
export function personLabel(p: { name?: string | null; role?: string | null; dept_cd?: string | null; str_nbr?: number | null; rgn_cd?: string | null } | null | undefined, stores: Map<number, Store>): string {
  if (!p || !p.role) return "someone";
  const dept = p.dept_cd === "PRD" ? "produce" : p.dept_cd === "DLI" ? "deli" : "department";
  const at = p.str_nbr ? ` at ${stores.get(Number(p.str_nbr))?.name ?? `store ${p.str_nbr}`}` : "";
  const job = p.role === "regional_manager" ? `the ${p.dept_cd ? `${dept} ` : ""}regional manager for ${p.rgn_cd}` : p.role === "store_manager" ? `the store manager${at}` : `the ${dept} manager${at}`;
  return p.name ? `${p.name}, ${job}` : job;
}

// ---------------------------------------------------------------------------
// Reading claims.
// ---------------------------------------------------------------------------

export interface ClaimLine { ln_nbr: number; reason_cd: string; itm_nbr: number; itm_desc: string; qty: number; price: number; note: string | null }

export interface Claim {
  id: string;
  rgn_cd: string;
  str_nbr: number;
  dept_cd: string;
  vnd_id: number;
  invoice_nbr: string | null;
  po_nbr: number | null;
  status: "pending_rm" | "sent" | "denied" | "credited";
  denial_reason: string | null;
  submitted_by: string;
  decided_by: string | null;
  waited_s: number;
  decided_s: number | null;
  claim_date: string;
  decided_date: string | null;
  decided_at: string | null;
  submitter: Row | null;
  decider: Row | null;
  lines: ClaimLine[];
  total: number;
}

const PERSON = (alias: string) => `case when ${alias}.id is null then null else json_build_object('id', ${alias}.id, 'name', ${alias}.name, 'role', ${alias}.role, 'dept_cd', ${alias}.dept_cd, 'str_nbr', ${alias}.str_nbr, 'rgn_cd', ${alias}.rgn_cd, 'is_bot', ${alias}.is_bot) end`;

/** Claims matching a condition on `c`, each with its lines, total and the people involved. */
export async function loadClaims(where: string, params: unknown[], tail = "order by c.submitted_at"): Promise<Claim[]> {
  const rows = await leppy<Row>(
    `select c.id, c.rgn_cd, c.str_nbr, c.dept_cd, c.vnd_id, c.invoice_nbr, c.po_nbr, c.status, c.denial_reason,
            c.submitted_by, c.decided_by, c.decided_at,
            extract(epoch from now() - c.submitted_at)::int as waited_s,
            extract(epoch from now() - c.decided_at)::int as decided_s,
            (c.submitted_at at time zone 'America/Vancouver')::date::text as claim_date,
            (c.decided_at at time zone 'America/Vancouver')::date::text as decided_date,
            ${PERSON("s")} as submitter, ${PERSON("d")} as decider,
            (select coalesce(json_agg(json_build_object('ln_nbr', l.ln_nbr, 'reason_cd', l.reason_cd, 'itm_nbr', l.itm_nbr,
                      'itm_desc', l.itm_desc, 'qty', l.qty, 'price', l.price, 'note', l.note) order by l.ln_nbr), '[]')
               from claim_lines l where l.claim_id = c.id) as lines
     from claims c
     left join users s on s.id = c.submitted_by
     left join users d on d.id = c.decided_by
     where ${where} ${tail}`,
    params,
  );
  return rows.map((r) => {
    const lines: ClaimLine[] = r.lines.map((l: Row) => ({ ...l, qty: Number(l.qty), price: Number(l.price) }));
    return { ...(r as Claim), lines, total: Math.round(lines.reduce((t, l) => t + l.qty * l.price, 0) * 100) / 100 };
  });
}

/** 'romaine hearts 3ct (3 cases short shipped and 2 cases poor quality); strawberry 1lb (1 case damaged)' */
export function describeLines(lines: ClaimLine[]): string {
  const byItem = new Map<number, ClaimLine[]>();
  for (const l of lines) byItem.set(l.itm_nbr, [...(byItem.get(l.itm_nbr) ?? []), l]);
  return [...byItem.values()]
    .map((ls) => `${itemName(ls[0]!.itm_desc)} (${list(ls.map((l) => `${cases(l.qty)} ${REASONS[l.reason_cd] ?? l.reason_cd}`))})`)
    .join("; ");
}

/**
 * Who decided a claim, in the job they held when they decided it. Only the
 * regional manager for the claim's own department and region can decide one,
 * so that is the job, whatever job the same person has swapped to since.
 */
export function whoDecided(c: Claim, stores: Map<number, Store>): string {
  return personLabel({ name: c.decider?.name, role: "regional_manager", dept_cd: c.dept_cd, rgn_cd: c.rgn_cd }, stores);
}

const STATUS_WORDS: Record<string, string> = { pending_rm: "waiting for the regional manager", sent: "approved and sent to AP", denied: "denied", credited: "credited by the vendor" };

/** A claim as tools return it: names instead of codes, dollars computed. */
export async function claimView(c: Claim): Promise<Row> {
  const [stores, vendors] = await Promise.all([allStores(), allVendors()]);
  return {
    claim_id: Number(c.id),
    store: stores.get(c.str_nbr)?.name ?? `store ${c.str_nbr}`,
    vendor: vendors.get(c.vnd_id) ?? `vendor ${c.vnd_id}`,
    invoice: c.invoice_nbr,
    po: c.po_nbr ?? undefined,
    status: STATUS_WORDS[c.status],
    lines: c.lines.map((l) => ({ item: itemName(l.itm_desc), itm_nbr: l.itm_nbr, reason: REASONS[l.reason_cd], cases: l.qty, case_cost: l.price, dollars: Math.round(l.qty * l.price * 100) / 100, note: l.note ?? undefined })),
    total_dollars: c.total,
    filed_by: personLabel(c.submitter, stores),
    filed: `${span(c.waited_s)} ago`,
    ...(c.status === "pending_rm" ? { waiting: span(c.waited_s) } : { decided_by: whoDecided(c, stores), decided: `${span(c.decided_s ?? 0)} ago`, denial_reason: c.denial_reason ?? undefined }),
  };
}

// ---------------------------------------------------------------------------
// Patterns: the same vendor and item claimed by two or more stores.
// ---------------------------------------------------------------------------

export interface Pattern {
  vnd_id: number;
  itm_nbr: number;
  itm_desc: string;
  vendor: string;
  item: string;
  stores: string[];
  store_numbers: number[];
  claims: number;
  cases: number;
  dollars: number;
  spoilage: { last_7_days_per_store_per_day: number; three_weeks_before_per_store_per_day: number; change: string } | null;
  sentence: string;
}

/** The legacy date number `days` before the demo's today. */
function daysAgo(days: number): number {
  const d = new Date(`${storyToday().date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return Number(d.toISOString().slice(0, 10).replaceAll("-", ""));
}

/**
 * Vendor items claimed by two or more stores in the last `days` days, in one
 * region or (rgn null) the whole chain, each with the item's spoilage trend.
 * `dept` keeps it to one department's claims, as a regional manager sees them.
 * Denied claims do not count.
 */
export async function claimPatterns(orgId: string, rgn: string | null, days = 7, dept: string | null = null): Promise<Pattern[]> {
  const [stores, vendors] = await Promise.all([allStores(), allVendors()]);
  const rows = await leppy<Row>(
    `select c.vnd_id, l.itm_nbr, min(l.itm_desc) as itm_desc, array_agg(distinct c.str_nbr) as stores,
            count(distinct c.id)::int as claims, sum(l.qty) as cases, sum(l.qty * l.price) as dollars
     from claims c join claim_lines l on l.claim_id = c.id
     where c.org_id = $1 and c.status <> 'denied' and c.submitted_at >= now() - make_interval(days => $2::int)
       and ($3::text is null or c.rgn_cd = $3)
       and ($4::text is null or c.dept_cd = $4)
     group by c.vnd_id, l.itm_nbr
     having count(distinct c.str_nbr) >= 2
     order by count(distinct c.str_nbr) desc, sum(l.qty * l.price) desc
     limit 20`,
    [orgId, days, rgn, dept],
  );
  if (!rows.length) return [];

  // Spoilage per store per day: the last 7 days against the 21 days before, over the stores in scope.
  const scope = [...stores.values()].filter((s) => !rgn || s.rgn_cd === rgn).map((s) => s.number);
  const recentFrom = daysAgo(7);
  const shrink = await legacy<{ itm_nbr: string; recent: string | null; before: string | null }>(
    `select itm_nbr, sum(shrk_amt) filter (where bus_dt >= $3) as recent, sum(shrk_amt) filter (where bus_dt < $3) as before
     from legacy.shrk_dly
     where itm_nbr = any($1::numeric[]) and str_nbr = any($2::numeric[]) and bus_dt >= $4 and bus_dt < $5
     group by itm_nbr`,
    [rows.map((r) => r.itm_nbr), scope, recentFrom, daysAgo(28), storyToday().yyyymmdd],
  );
  const trend = new Map(shrink.map((s) => [Number(s.itm_nbr), s]));

  return rows.map((r) => {
    const names = (r.stores as number[]).map((n) => stores.get(n)?.name ?? `store ${n}`);
    const vendor = vendors.get(r.vnd_id) ?? `vendor ${r.vnd_id}`;
    const t = trend.get(Number(r.itm_nbr));
    const recent = t ? Math.round((Number(t.recent ?? 0) / (scope.length * 7)) * 100) / 100 : 0;
    const before = t ? Math.round((Number(t.before ?? 0) / (scope.length * 21)) * 100) / 100 : 0;
    const change = before > 0 ? `${recent >= before ? "up" : "down"} ${Math.abs(Math.round((recent / before - 1) * 100))}%` : "no earlier spoilage to compare";
    const word = itemWord(r.itm_desc);
    const where = rgn ? "in your region" : "across the chain";
    let sentence = `${names.length} stores ${where} have claimed ${vendor.replace(/ Produce$/, "")} ${word} in the last ${days} days (${list(names)}): ${cases(Number(r.cases))}, ${money(Number(r.dollars))}.`;
    if (t && before > 0 && recent > before * 1.25) sentence += ` ${titleCase(word)} thrown out is ${money(recent)} a store a day this week against ${money(before)} in the three weeks before.`;
    return {
      vnd_id: r.vnd_id, itm_nbr: r.itm_nbr, itm_desc: r.itm_desc, vendor, item: itemName(r.itm_desc),
      stores: names, store_numbers: r.stores, claims: r.claims, cases: Number(r.cases), dollars: Math.round(Number(r.dollars) * 100) / 100,
      spoilage: t ? { last_7_days_per_store_per_day: recent, three_weeks_before_per_store_per_day: before, change } : null,
      sentence,
    };
  });
}

// ---------------------------------------------------------------------------
// Filing.
// ---------------------------------------------------------------------------

export interface FileInput {
  vnd_id: number;
  invoice_nbr: string;
  po_nbr?: number;
  lines: { itm_nbr: number; reason_cd: "PQ" | "DA" | "SS"; qty: number; note?: string }[];
  photo_refs?: string[];
}

const problem = (text: string, extra: Row = {}) => ({ ok: false as const, problem: text, ...extra });

/**
 * File a claim for the person's own store, or add to the open claim for the
 * same invoice. Prices come from the item master. Notifies the regional
 * managers for the claim's department in the region when the claim is new or
 * has changed, never otherwise.
 */
export async function fileClaim(user: User, input: FileInput): Promise<Row> {
  requireRole(user, "dept_manager", "store_manager");
  if (!user.str_nbr) throw new NotAllowed("A claim is filed for a store, and this person has no store.");
  const [stores, vendors] = await Promise.all([allStores(), allVendors()]);
  const store = stores.get(user.str_nbr);
  const storeLabel = store?.name ?? `store ${user.str_nbr}`;

  const invoice = input.invoice_nbr.trim().replace(/^#\s*/, "").toUpperCase();
  if (!invoice) return problem("The invoice number is missing. Ask for the number printed on the invoice.");

  const vendor = vendors.get(input.vnd_id);
  if (!vendor) return problem(`There is no vendor ${input.vnd_id}.`, { vendors: [...vendors].map(([vnd_id, name]) => ({ vnd_id, name })) });

  // The same item and reason listed twice in one call is one line.
  const wanted = new Map<string, FileInput["lines"][number]>();
  for (const l of input.lines) {
    const key = `${l.itm_nbr}:${l.reason_cd}`;
    const seen = wanted.get(key);
    if (seen && seen.qty !== l.qty) return problem(`Item ${l.itm_nbr} is listed twice as ${REASONS[l.reason_cd]} with different quantities (${seen.qty} and ${l.qty}). Ask which is right.`);
    wanted.set(key, seen ?? l);
  }
  const lines = [...wanted.values()];
  if (!lines.length) return problem("A claim needs at least one line: the item, what was wrong and how many cases.");

  const items = await legacy<{ itm_nbr: string; itm_desc: string; dept_cd: string; vnd_id: string; cs_cst_amt: string }>(
    "select itm_nbr, itm_desc, dept_cd, vnd_id, cs_cst_amt from legacy.itm_mstr where vnd_id = $1 or itm_nbr = any($2::numeric[])",
    [input.vnd_id, lines.map((l) => l.itm_nbr)],
  );
  const item = new Map(items.map((i) => [Number(i.itm_nbr), { desc: i.itm_desc, dept_cd: i.dept_cd.trim(), vnd_id: Number(i.vnd_id), cost: Number(i.cs_cst_amt) }]));
  const vendorItems = items.filter((i) => Number(i.vnd_id) === input.vnd_id).map((i) => ({ itm_nbr: Number(i.itm_nbr), item: itemName(i.itm_desc) }));

  for (const l of lines) {
    const it = item.get(l.itm_nbr);
    if (!it) return problem(`There is no item ${l.itm_nbr}.`, { items_from_this_vendor: vendorItems });
    if (it.vnd_id !== input.vnd_id) return problem(`${titleCase(itemName(it.desc))} does not come from ${vendor}; it comes from ${vendors.get(it.vnd_id) ?? `vendor ${it.vnd_id}`}.`, { items_from_this_vendor: vendorItems });
    if (user.role === "dept_manager" && it.dept_cd !== user.dept_cd) throw new NotAllowed(`${titleCase(itemName(it.desc))} is a ${it.dept_cd === "PRD" ? "produce" : "deli"} item, and this person is the ${user.dept_cd === "PRD" ? "produce" : "deli"} manager. They can only claim for their own department.`);
    if (!Number.isInteger(l.qty) || l.qty <= 0) return problem(`${l.qty} is not a number of cases for ${itemName(it.desc)}. Ask how many whole cases.`);
  }
  const depts = new Set(lines.map((l) => item.get(l.itm_nbr)!.dept_cd));
  if (depts.size > 1) return problem("These items belong to different departments. File one claim per department.");
  const deptCd = [...depts][0]!;

  // The purchase order: the one given, or the only one due today from this vendor at this store.
  let poNbr = input.po_nbr ?? null;
  let poNote: string | undefined;
  if (poNbr === null) {
    const due = await legacy<{ po_nbr: string }>("select po_nbr from legacy.po_hdr where str_nbr = $1 and vnd_id = $2 and exp_dlvr_dt = $3", [user.str_nbr, input.vnd_id, storyToday().yyyymmdd]);
    if (due.length === 1) poNbr = Number(due[0]!.po_nbr);
  }
  let ordered: Map<number, number> | null = null;
  if (poNbr !== null) {
    const [po] = await legacy<{ str_nbr: string; vnd_id: string }>("select str_nbr, vnd_id from legacy.po_hdr where po_nbr = $1", [poNbr]);
    if (!po) poNote = `PO ${poNbr} is not in the system, so quantities were not checked against it.`;
    else if (Number(po.str_nbr) !== user.str_nbr) return problem(`PO ${poNbr} belongs to ${stores.get(Number(po.str_nbr))?.name ?? "another store"}, not ${storeLabel}. Ask them to check the PO number.`);
    else if (Number(po.vnd_id) !== input.vnd_id) return problem(`PO ${poNbr} is an order from ${vendors.get(Number(po.vnd_id)) ?? "another vendor"}, not ${vendor}.`);
    else {
      const dtl = await legacy<{ itm_nbr: string; ord_qty: string }>("select itm_nbr, sum(ord_qty) as ord_qty from legacy.po_dtl where po_nbr = $1 group by itm_nbr", [poNbr]);
      ordered = new Map(dtl.map((d) => [Number(d.itm_nbr), Number(d.ord_qty)]));
    }
  }

  // Quantities must fit what was ordered, counting every line for the item on the claim.
  const checkQuantities = (all: { itm_nbr: number; qty: number }[]) => {
    const perItem = new Map<number, number>();
    for (const l of all) perItem.set(l.itm_nbr, (perItem.get(l.itm_nbr) ?? 0) + l.qty);
    for (const [nbr, qty] of perItem) {
      const name = itemName(item.get(nbr)?.desc ?? `item ${nbr}`);
      if (ordered) {
        const max = ordered.get(nbr);
        if (max === undefined) return `PO ${poNbr} has no ${name} on it. Ask them to check the item.`;
        if (qty > max) return `That makes ${cases(qty)} of ${name} on the claim, but PO ${poNbr} only ordered ${max}. Ask them to check the count.`;
      } else if (qty > MAX_CASES_WITHOUT_PO) return `${cases(qty)} of ${name} is more than a store receives in one delivery. Ask them to check the count.`;
    }
    return null;
  };

  type Outcome = { claimId: string; result: "filed" | "added_to_existing" | "updated_existing" | "already_filed"; report: Row[] } | { refuse: Row };

  const attempt = () =>
    leppyTx<Outcome>(async (q) => {
      // Two filings of one invoice take turns, so the second sees the first.
      await q("select pg_advisory_xact_lock(hashtext($1))", [`leppy.claim:${user.org_id}:${user.str_nbr}:${input.vnd_id}:${invoice}`]);
      const earlier = await q<{ id: string; status: string }>(
        "select id, status from claims where org_id = $1 and str_nbr = $2 and vnd_id = $3 and upper(invoice_nbr) = $4 order by (status = 'pending_rm') desc, submitted_at desc limit 1",
        [user.org_id, user.str_nbr, input.vnd_id, invoice],
      );

      if (!earlier[0]) {
        if (lines.length > MAX_LINES) return { refuse: problem(`The claim form holds ${MAX_LINES} lines and this has ${lines.length}.`) };
        const bad = checkQuantities(lines);
        if (bad) return { refuse: problem(bad) };
        const [c] = await q<{ id: string }>(
          `insert into claims (org_id, rgn_cd, str_nbr, dept_cd, vnd_id, invoice_nbr, po_nbr, photo_refs, submitted_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9) returning id`,
          [user.org_id, store?.rgn_cd ?? user.rgn_cd, user.str_nbr, deptCd, input.vnd_id, invoice, poNbr, JSON.stringify([...new Set(input.photo_refs ?? [])]), user.id],
        );
        let n = 0;
        for (const l of lines) {
          const it = item.get(l.itm_nbr)!;
          await q("insert into claim_lines (claim_id, ln_nbr, reason_cd, itm_nbr, itm_desc, qty, price, note) values ($1, $2, $3, $4, $5, $6, $7, $8)", [c!.id, ++n, l.reason_cd, l.itm_nbr, it.desc, l.qty, it.cost, l.note?.trim() || null]);
        }
        return { claimId: c!.id, result: "filed", report: lines.map((l) => ({ item: itemName(item.get(l.itm_nbr)!.desc), reason: REASONS[l.reason_cd], cases: l.qty, outcome: "added" })) };
      }

      if (earlier[0].status !== "pending_rm") {
        const [c] = await loadClaims("c.id = $1", [earlier[0].id]);
        const verb = c!.status === "denied" ? "denied" : "approved and sent to AP";
        return { refuse: problem(`Invoice ${invoice} from ${vendor} already has a claim from ${storeLabel}, and it was ${verb} by ${whoDecided(c!, stores)} ${span(c!.decided_s ?? 0)} ago. It cannot be filed again.${c!.status === "denied" && c!.denial_reason ? ` The reason given: ${c!.denial_reason}` : ""}`, { existing_claim: await claimView(c!) }) };
      }

      // An open claim exists for this invoice: add what is new, leave the rest.
      const claimId = earlier[0].id;
      const [existing] = await q<{ dept_cd: string; po_nbr: number | null }>("select dept_cd, po_nbr from claims where id = $1 for update", [claimId]);
      if (existing!.dept_cd !== deptCd) return { refuse: problem(`The open claim for invoice ${invoice} is a ${existing!.dept_cd === "PRD" ? "produce" : "deli"} claim. These items belong to another department.`) };
      if (input.po_nbr && existing!.po_nbr && input.po_nbr !== existing!.po_nbr) return { refuse: problem(`The open claim for invoice ${invoice} is against PO ${existing!.po_nbr}, not PO ${input.po_nbr}. Ask which PO is right.`) };
      const current = await q<{ ln_nbr: number; reason_cd: string; itm_nbr: number; qty: string }>("select ln_nbr, reason_cd, itm_nbr, qty from claim_lines where claim_id = $1 order by ln_nbr", [claimId]);
      const after = new Map(current.map((l) => [`${l.itm_nbr}:${l.reason_cd}`, { itm_nbr: l.itm_nbr, qty: Number(l.qty) }]));
      for (const l of lines) after.set(`${l.itm_nbr}:${l.reason_cd}`, { itm_nbr: l.itm_nbr, qty: l.qty });
      if (after.size > MAX_LINES) return { refuse: problem(`The claim form holds ${MAX_LINES} lines; the open claim has ${current.length} and this would make ${after.size}.`) };
      const bad = checkQuantities([...after.values()]);
      if (bad) return { refuse: problem(bad) };

      const report: Row[] = [];
      let next = Math.max(0, ...current.map((l) => l.ln_nbr));
      let added = 0;
      let changed = 0;
      for (const l of lines) {
        const it = item.get(l.itm_nbr)!;
        const base = { item: itemName(it.desc), reason: REASONS[l.reason_cd] };
        const had = current.find((x) => x.itm_nbr === l.itm_nbr && x.reason_cd === l.reason_cd);
        if (!had) {
          await q("insert into claim_lines (claim_id, ln_nbr, reason_cd, itm_nbr, itm_desc, qty, price, note) values ($1, $2, $3, $4, $5, $6, $7, $8)", [claimId, ++next, l.reason_cd, l.itm_nbr, it.desc, l.qty, it.cost, l.note?.trim() || null]);
          report.push({ ...base, cases: l.qty, outcome: "added" });
          added++;
        } else if (Number(had.qty) === l.qty) {
          report.push({ ...base, cases: l.qty, outcome: "already on the claim" });
        } else {
          await q("update claim_lines set qty = $3, note = coalesce($4, note) where claim_id = $1 and ln_nbr = $2", [claimId, had.ln_nbr, l.qty, l.note?.trim() || null]);
          report.push({ ...base, outcome: "quantity changed", old_cases: Number(had.qty), new_cases: l.qty });
          changed++;
        }
      }
      if (input.photo_refs?.length) {
        await q(
          "update claims set photo_refs = (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements(photo_refs || $2::jsonb) x) where id = $1",
          [claimId, JSON.stringify(input.photo_refs)],
        );
      }
      if (!existing!.po_nbr && poNbr !== null) await q("update claims set po_nbr = $2 where id = $1", [claimId, poNbr]);
      return { claimId, result: added ? "added_to_existing" : changed ? "updated_existing" : "already_filed", report };
    });

  let outcome: Outcome;
  try {
    outcome = await attempt();
  } catch (e) {
    // The unique index on open claims per invoice is the last guard; a second try then finds the open claim.
    if ((e as { code?: string }).code !== "23505") return problem("The claim could not be saved just now. Nothing was filed; try once more.");
    try {
      outcome = await attempt();
    } catch {
      return problem("The claim could not be saved just now. Nothing was filed; try once more.");
    }
  }
  if ("refuse" in outcome) return outcome.refuse;

  const [claim] = await loadClaims("c.id = $1", [outcome.claimId]);
  const view = await claimView(claim!);
  const patterns = await claimPatterns(user.org_id, claim!.rgn_cd, 7, claim!.dept_cd).catch(() => [] as Pattern[]);
  const pattern = patterns.find((p) => p.vnd_id === claim!.vnd_id && claim!.lines.some((l) => l.itm_nbr === p.itm_nbr));

  // The department's regional managers hear once about a new claim, and once
  // more each time its lines change. A produce claim never goes to the deli
  // regional manager: with nobody in the right role it waits.
  const managers = await regionalManagersFor(user.org_id, claim!.rgn_cd, claim!.dept_cd);
  let notified = 0;
  if (outcome.result !== "already_filed") {
    const changed = outcome.result !== "filed";
    const ref = changed ? `claim:${claim!.id}:${claim!.lines.map((l) => `${l.itm_nbr}${l.reason_cd}${l.qty}`).join(",")}` : `claim:${claim!.id}`;
    const body = `Claim ${claim!.id} from ${storeLabel}${changed ? ", changed" : ""}: ${vendor}, invoice ${invoice}, ${describeLines(claim!.lines)}, ${money(claim!.total)}.${pattern ? ` ${pattern.sentence}` : ""} Approve it?`;
    for (const m of managers) {
      const r = await notifyUser(m.id, { kind: "claim_pending", ref, body });
      if (r.recorded) notified++;
    }
  }

  const first = claim!.submitted_by !== user.id || outcome.result !== "filed" ? { first_filed_by: personLabel(claim!.submitter, stores), first_filed: `${span(claim!.waited_s)} ago` } : {};
  return {
    ok: true,
    result: outcome.result,
    what_happened:
      outcome.result === "filed" ? "A new claim was filed."
      : outcome.result === "already_filed" ? "This invoice already has an open claim with exactly these lines. Nothing was changed and nobody was notified again."
      : "This invoice already had an open claim. It was changed as listed in line_report; no second claim was created.",
    ...first,
    line_report: outcome.report,
    claim: view,
    pattern: pattern?.sentence,
    regional_managers_told: notified,
    waiting_on: managers.length ? "the regional manager's approval" : `a ${claim!.dept_cd === "DLI" ? "deli" : "produce"} regional manager: nobody holds that role in this region yet, so the claim waits until someone does`,
    note: poNote,
  };
}

// ---------------------------------------------------------------------------
// Deciding.
// ---------------------------------------------------------------------------

export interface DecideInput { claim_id?: number; all_pending?: boolean; item?: string; decision: "approve" | "deny"; reason?: string }

/** The link Accounts Payable opens for one approved claim's filled form. */
export function formLink(claimId: string | number): string {
  return `${SITE_URL}/ap/claims/${claimId}.xlsx`;
}

/**
 * Approve or deny pending claims of the regional manager's own department in
 * their own region. The update only touches claims still pending, so the first decision wins and a
 * repeat reports who decided and when.
 */
export async function decideClaims(user: User, input: DecideInput): Promise<Row> {
  requireRole(user, "regional_manager");
  const [stores, vendors] = await Promise.all([allStores(), allVendors()]);
  const reason = input.reason?.trim();
  if (input.decision === "deny" && !reason) return problem("A denial needs a reason the store can read. Ask the regional manager why.");
  if (!input.claim_id && !input.all_pending) return problem("Say which claim: a claim id, or all_pending true.");

  let ids: string[];
  if (input.claim_id) {
    const [c] = await loadClaims("c.org_id = $1 and c.id = $2", [user.org_id, input.claim_id]);
    if (!c) return problem(`There is no claim ${input.claim_id}.`);
    if (c.rgn_cd !== user.rgn_cd) throw new NotAllowed(`Claim ${c.id} is from ${stores.get(c.str_nbr)?.name ?? "a store"} in region ${c.rgn_cd}. This person is the ${describeRole(user)} and can only decide claims from their own region.`);
    if (c.dept_cd !== user.dept_cd) throw new NotAllowed(`Claim ${c.id} is a ${deptName(c.dept_cd)} claim. This person is the ${describeRole(user)} and can only decide ${deptName(user.dept_cd)} claims; the ${deptName(c.dept_cd)} regional manager decides this one.`);
    ids = [c.id];
  } else {
    const item = input.item?.trim();
    const pending = await leppy<{ id: string }>(
      `select c.id from claims c
       where c.org_id = $1 and c.rgn_cd = $2 and c.dept_cd = $4 and c.status = 'pending_rm'
         and ($3::text is null or exists (select 1 from claim_lines l where l.claim_id = c.id and (l.itm_desc ilike '%' || $3 || '%' or l.itm_nbr::text = $3)))
       order by c.submitted_at limit 40`,
      [user.org_id, user.rgn_cd, item || null, user.dept_cd],
    );
    if (!pending.length) return { ok: true, decided: [], nothing_pending: true, what_happened: `No ${deptName(user.dept_cd)} claims${item ? ` with ${item}` : ""} are waiting in this region. Nothing was changed.` };
    ids = pending.map((p) => p.id);
  }

  // The lock: only rows still pending change, whoever else is deciding at the same moment.
  const won = await leppy<{ id: string }>(
    input.decision === "approve"
      ? `update claims set status = 'sent', decided_by = $2, decided_at = now(), sent_to_ap_at = now(), form_ref = '/ap/claims/' || id || '.xlsx'
         where id = any($1::bigint[]) and status = 'pending_rm' and rgn_cd = $3 and dept_cd = $4 returning id`
      : `update claims set status = 'denied', decided_by = $2, decided_at = now(), denial_reason = $5
         where id = any($1::bigint[]) and status = 'pending_rm' and rgn_cd = $3 and dept_cd = $4 returning id`,
    input.decision === "approve" ? [ids, user.id, user.rgn_cd, user.dept_cd] : [ids, user.id, user.rgn_cd, user.dept_cd, reason],
  );
  const wonIds = new Set(won.map((w) => w.id));
  const claims = await loadClaims("c.id = any($1::bigint[])", [ids]);

  const decided: Row[] = [];
  const alreadyDecided: Row[] = [];
  for (const c of claims) {
    const store = stores.get(c.str_nbr)?.name ?? `store ${c.str_nbr}`;
    const vendor = vendors.get(c.vnd_id) ?? `vendor ${c.vnd_id}`;
    if (!wonIds.has(c.id)) {
      alreadyDecided.push({ claim_id: Number(c.id), store, status: STATUS_WORDS[c.status], decided_by: whoDecided(c, stores), decided: `${span(c.decided_s ?? 0)} ago`, denial_reason: c.denial_reason ?? undefined, same_person: c.decided_by === user.id });
      continue;
    }
    const what = `your claim against ${vendor}, invoice ${c.invoice_nbr}, ${describeLines(c.lines)}, ${money(c.total)}.`;
    const body = input.decision === "approve" ? `Approved and sent to AP: ${what}` : `Denied: ${what} Reason: ${reason}`;
    const told = await notifyUser(c.submitted_by, { kind: "claim_decided", ref: `claim:${c.id}`, body });
    decided.push({ claim_id: Number(c.id), store, vendor, invoice: c.invoice_nbr, total_dollars: c.total, lines: describeLines(c.lines), store_told: told.recorded, form: input.decision === "approve" ? formLink(c.id) : undefined });
  }

  const total = Math.round(decided.reduce((t, d) => t + d.total_dollars, 0) * 100) / 100;
  return {
    ok: true,
    decision: decided.length ? (input.decision === "approve" ? "approved and sent to AP" : "denied") : "nothing changed",
    decided,
    decided_count: decided.length,
    decided_total_dollars: total,
    already_decided: alreadyDecided.length ? alreadyDecided : undefined,
    what_happened: decided.length
      ? `${decided.length} ${decided.length === 1 ? "claim" : "claims"} ${input.decision === "approve" ? "approved and sent to AP" : "denied"}, ${money(total)}.${alreadyDecided.length ? ` ${alreadyDecided.length} had already been decided and did not change.` : ""}`
      : "Nothing was changed: already decided, see already_decided for who and when.",
    ap_inbox: input.decision === "approve" && decided.length ? `${SITE_URL}/ap` : undefined,
  };
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

/** '4 waiting, 3 are romaine, $392' */
export function waitingSummary(claims: Claim[]): string {
  if (!claims.length) return "Nothing waiting.";
  const total = claims.reduce((t, c) => t + c.total, 0);
  const counts = new Map<string, number>();
  for (const c of claims) for (const w of new Set(c.lines.map((l) => itemWord(l.itm_desc)))) counts.set(w, (counts.get(w) ?? 0) + 1);
  const [word, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  const common = word && claims.length > 1 && n! > 1 ? `, ${n === claims.length ? (n === 2 ? "both" : `all ${n}`) : n} are ${word}` : word && claims.length === 1 ? `, ${word}` : "";
  return `${claims.length} waiting${common}, ${money(total)}`;
}
