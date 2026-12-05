import { legacy } from "./db";
import { deliDays, scopeOf, storeInScope, storyDay, type DeliDay } from "./legacy-data";
import { storeName } from "./claims";
import { NotAllowed, describeRole, type User } from "./identity";

// Unaccounted deli product. The paper production sheets say how many were
// made; the legacy system says how many were sold and how many were logged as
// thrown out. Made should equal sold plus thrown out. Where it does not,
// product is leaving without being recorded, and neither system shows it alone.

export const DEFAULT_DAYS = 14;
// A gap is material when it is at least this many a day and this share of what was made.
const MATERIAL_PER_DAY = 2;
const MATERIAL_SHARE = 0.1;
// Fewer days of sheets than this is too little to call a pattern.
const MIN_DAYS = 3;

const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places;

export const INNOCENT_EXPLANATIONS = [
  "product thrown out at close without being logged",
  "staff meals or samples not written down",
  "items rung up under the wrong code at the till",
];

export const HOW_TO_SAY =
  "This is a gap between two sets of records, not a finding about anyone. Never suggest theft or blame a person or a shift. Say what the numbers show, give the three usual explanations (thrown out without being logged, staff meals or samples not written down, rung up under the wrong code), and suggest logging every one thrown out for a week to see which it is.";

export interface WasteLine {
  itm_nbr: number;
  item: string;
  days: number;
  made: number;
  sold: number;
  logged_thrown_out: number;
  /** made - sold - logged thrown out. Negative means more was sold or logged than the sheets say was made. */
  unaccounted: number;
  unaccounted_per_day: number;
  unaccounted_pct_of_made: number | null;
  unaccounted_dollars_per_day: number;
  unaccounted_dollars_per_month: number;
  material: boolean;
}

export interface StoreAudit {
  store: number;
  name: string;
  items: WasteLine[];
  flagged: WasteLine[];
}

function wasteLine(name: string, unitCost: number, days: DeliDay[]): WasteLine {
  const n = days.length;
  const sum = (f: (d: DeliDay) => number) => days.reduce((a, d) => a + f(d), 0);
  const made = sum((d) => d.made);
  const sold = sum((d) => d.sold);
  const thrown = sum((d) => d.thrown);
  const gap = made - sold - thrown;
  const perDay = gap / n;
  return {
    itm_nbr: days[0]!.itm_nbr,
    item: name,
    days: n,
    made: round(made),
    sold: round(sold),
    logged_thrown_out: round(thrown),
    unaccounted: round(gap),
    unaccounted_per_day: round(perDay, 1),
    unaccounted_pct_of_made: made ? round((100 * gap) / made, 1) : null,
    unaccounted_dollars_per_day: round(perDay * unitCost, 2),
    unaccounted_dollars_per_month: round(perDay * unitCost * 30),
    material: n >= MIN_DAYS && perDay >= MATERIAL_PER_DAY && made > 0 && gap / made >= MATERIAL_SHARE,
  };
}

/** Made against sold and logged thrown out, per deli item at each store, over the days ending yesterday. */
export async function auditStores(orgId: string, stores: { number: number; name: string }[], days = DEFAULT_DAYS): Promise<{ window: { from: string; to: string; days: number }; audits: StoreAudit[]; notChecked: string[] }> {
  const from = storyDay(-days);
  const to = storyDay(-1);
  const { days: rows, items } = await deliDays(
    orgId,
    stores.map((s) => s.number),
    from,
    to,
  );
  // Catering platters are made to order and sold through catering orders, so
  // the tills never show them and there is nothing to set the sheets against.
  const made = [...new Set(rows.map((d) => d.itm_nbr))];
  const atTills = made.length ? new Set((await legacy("select distinct itm_nbr from legacy.sls_dly_dtl where itm_nbr = any($1::numeric[])", [made])).map((r) => Number(r.itm_nbr))) : new Set<number>();
  const notChecked = made.filter((n) => !atTills.has(n)).map((n) => items.get(n)?.name ?? String(n));
  const groups = new Map<string, DeliDay[]>();
  for (const d of rows) {
    if (!atTills.has(d.itm_nbr)) continue;
    const k = `${d.str_nbr}:${d.itm_nbr}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(d);
  }
  const audits = new Map<number, StoreAudit>();
  for (const g of groups.values()) {
    const first = g[0]!;
    const item = items.get(first.itm_nbr);
    const line = wasteLine(item?.name ?? String(first.itm_nbr), item?.unit_cost ?? 0, g);
    if (!audits.has(first.str_nbr)) audits.set(first.str_nbr, { store: first.str_nbr, name: storeName(stores.find((s) => s.number === first.str_nbr)?.name ?? ""), items: [], flagged: [] });
    audits.get(first.str_nbr)!.items.push(line);
  }
  for (const a of audits.values()) {
    a.items.sort((x, y) => y.unaccounted_dollars_per_month - x.unaccounted_dollars_per_month);
    a.flagged = a.items.filter((l) => l.material);
  }
  return { window: { from: from.date, to: to.date, days }, audits: [...audits.values()], notChecked };
}

/** "turkey club sandwich" becomes "turkey club sandwiches"; names ending in a pack size stay as they are. */
function plural(item: string): string {
  if (!/[a-z]{3,}$/.test(item) || /(large|s)$/.test(item)) return item;
  return /(ch|sh|x)$/.test(item) ? `${item}es` : `${item}s`;
}

/** "about 6 turkey club sandwiches a day (15% of what was made, about $17 a day, $505 a month at cost)". */
function gapPhrase(l: WasteLine): string {
  return `about ${Math.round(l.unaccounted_per_day)} ${plural(l.item)} a day (${Math.round(l.unaccounted_pct_of_made ?? 0)}% of what was made, $${l.unaccounted_dollars_per_day.toFixed(2)} a day, about $${l.unaccounted_dollars_per_month} a month at cost)`;
}

/** Produce has no production sheets, so there is nothing to set against the tills. */
function refuseProduce(user: User): void {
  if (user.role === "dept_manager" && user.dept_cd !== "DLI")
    throw new NotAllowed(`This check compares the deli's production sheets against the tills, so it is for the deli. This person is a ${describeRole(user)}; their store's deli manager or store manager can ask.`);
  // Across a region the deli is the deli regional manager's.
  if (user.role === "regional_manager" && user.dept_cd !== "DLI")
    throw new NotAllowed(`This check compares the deli's production sheets against the tills, so it is for the deli. This person is a ${describeRole(user)}; the region's deli regional manager can ask.`);
}

/** The audit as the waste_audit tool returns it: one store in full, or a region's stores with a material gap. */
export async function wasteAudit(user: User, askedStore?: number, days = DEFAULT_DAYS) {
  refuseProduce(user);
  const scope = await scopeOf(user);
  const store = storeInScope(scope, askedStore);
  const stores = store === null ? scope.stores : scope.stores.filter((s) => s.number === store);
  const { window, audits, notChecked } = await auditStores(user.org_id, stores, days);
  const not_checked = notChecked.length ? `Not checked, because they are sold through catering orders and not the tills: ${notChecked.join(", ")}.` : undefined;
  if (!audits.length) return { ok: false as const, problem: `There are no production sheets for the last ${days} days, so there is nothing to compare what was made against. Ask for a photo of the production sheet.` };

  if (store !== null) {
    const a = audits[0]!;
    return {
      ok: true as const,
      store: { number: a.store, name: a.name },
      days: window,
      items: a.items,
      flagged_items: a.flagged.map((l) => l.item),
      summary: a.flagged.length
        ? `At ${a.name}, the production sheets, the tills and the thrown-out log do not add up for ${a.flagged.map(gapPhrase).join("; ")}. Everything else balances.`
        : `At ${a.name}, what was made matches what was sold plus what was logged as thrown out for every item. Nothing is unaccounted for.`,
      usual_explanations: a.flagged.length ? INNOCENT_EXPLANATIONS : undefined,
      how_to_say_it: a.flagged.length ? HOW_TO_SAY : undefined,
      not_checked,
      rule: `An item is flagged when the unaccounted amount is at least ${MATERIAL_PER_DAY} a day and at least ${MATERIAL_SHARE * 100}% of what was made. Dollars are at cost.`,
    };
  }

  const withGaps = audits
    .filter((a) => a.flagged.length)
    .map((a) => ({
      store: a.store,
      name: a.name,
      unaccounted_dollars_per_month: a.flagged.reduce((t, l) => t + l.unaccounted_dollars_per_month, 0),
      items: a.flagged,
      line: `Store ${a.store} (${a.name}): ${a.flagged.map(gapPhrase).join("; ")}.`,
    }))
    .sort((x, y) => y.unaccounted_dollars_per_month - x.unaccounted_dollars_per_month);
  const balanced = audits.filter((a) => !a.flagged.length);
  return {
    ok: true as const,
    region: scope.rgn_cd,
    days: window,
    stores_with_a_gap: withGaps,
    other_stores: balanced.length
      ? `${withGaps.length ? "All other stores balance" : "Every store balances"}: ${balanced.map((a) => `${a.store} (${a.name})`).join(", ")}. What they made matches what they sold plus what they logged as thrown out.`
      : undefined,
    region_unaccounted_dollars_per_month: withGaps.reduce((t, s) => t + s.unaccounted_dollars_per_month, 0),
    usual_explanations: withGaps.length ? INNOCENT_EXPLANATIONS : undefined,
    how_to_say_it: withGaps.length ? HOW_TO_SAY : undefined,
    not_checked,
    rule: `An item is flagged when the unaccounted amount is at least ${MATERIAL_PER_DAY} a day and at least ${MATERIAL_SHARE * 100}% of what was made. Dollars are at cost.`,
    for_one_store: "Call again with str_nbr for every item at one store.",
  };
}

/**
 * One sentence for the briefing when deli product is going unaccounted for in
 * what this person can see, or null when everything balances, the person
 * looks after produce (at a store or across a region), or the figures cannot
 * be read.
 */
export async function wasteAlertFor(user: User): Promise<string | null> {
  if (user.role !== "store_manager" && user.dept_cd !== "DLI") return null;
  try {
    const scope = await scopeOf(user);
    const { audits } = await auditStores(user.org_id, scope.stores);
    const gaps = audits.flatMap((a) => a.flagged.map((l) => ({ a, l }))).sort((x, y) => y.l.unaccounted_dollars_per_month - x.l.unaccounted_dollars_per_month);
    const top = gaps[0];
    if (!top) return null;
    const where = scope.level === "region" ? `at store ${top.a.store} (${top.a.name})` : "at your store";
    const more = gaps.length > 1 ? ` (and ${gaps.length - 1} more like it)` : "";
    return `Heads-up: about ${Math.round(top.l.unaccounted_per_day)} ${plural(top.l.item)} a day ${where} are made but neither sold nor logged as thrown out, about $${top.l.unaccounted_dollars_per_month} a month${more}. Usually that is unlogged waste, staff meals or the wrong code at the till.`;
  } catch (e) {
    console.error("waste alert failed:", e);
    return null;
  }
}
