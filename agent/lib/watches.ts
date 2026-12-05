import { legacy, leppy, leppyTx, storyToday } from "./db";
import { allStores, list, storeName } from "./claims";
import { NotAllowed, describeRole, type User } from "./identity";
import { deliDays, prettyItem, scopeOf, storeInScope, storyDay, type Scope } from "./legacy-data";

// Watches: standing rules a manager sets in plain words. The model picks one
// of a fixed set of checks and its numbers; every check is a query written
// here, limited in code to the stores the owner may see at the time it runs.
// Nothing runs on a timer: a watch is checked when it is created, when the
// person lists their watches, and when checkWatches is called on their turn.

export const WATCH_KINDS = ["sold_out_streak", "thrown_out_over", "thrown_out_up", "dept_sales_below_last_year"] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];

export const MAX_ACTIVE = 5;
// How far back a new watch is replayed so the person sees what it would have done.
const REPLAY_DAYS = 14;

type Dept = "PRD" | "DLI";

/** The numbers of a watch as stored. Every kind writes the same keys every time, so equal watches compare equal. */
export type WatchParams =
  | { itm_nbr: number; days: number; str_nbr: number | null }
  | { itm_nbr: number; dollars: number; days: number; str_nbr: number | null }
  | { itm_nbr: number; percent: number; str_nbr: number | null }
  | { dept: Dept | "ALL"; percent: number; str_nbr: number | null };

export interface WatchRow {
  id: string;
  org_id: string;
  owner_id: string;
  kind: WatchKind;
  params: Record<string, any>;
  label: string;
  created_at: Date;
  last_checked_at: Date | null;
  last_triggered_at: Date | null;
  active: boolean;
}

export type Problem = { ok: false; problem: string; [k: string]: unknown };
const problem = (text: string, extra: Record<string, unknown> = {}): Problem => ({ ok: false, problem: text, ...extra });

const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places;
const money = (n: number) => `$${n.toFixed(2)}`;
/** Dollars as a person texts them: "$82", "$1,240", "$7.50". */
const usd = (n: number) => (Number.isInteger(n) || n >= 20 ? `$${Math.round(n).toLocaleString("en-US")}` : `$${n.toFixed(2)}`);
/** An amount next to the limit it is judged against: cents are kept when rounding would make the two look equal. */
const usdAgainst = (n: number, limit: number) => (usd(n) === usd(limit) && n !== limit ? `$${n.toFixed(2)}` : usd(n));
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const deptWord = (d: string) => (d === "PRD" ? "produce" : d === "DLI" ? "deli" : "store");

// ---------------------------------------------------------------------------
// Items: the person's words against the item master.
// ---------------------------------------------------------------------------

export interface Item {
  itm_nbr: number;
  name: string;
  dept_cd: Dept;
}

const SKIP_WORDS = new Set(["the", "my", "our", "a", "an", "of", "all", "any", "store"]);

/** Singular, lower-case form of a word, so "subs" meets "sub" and "strawberries" meets "strawberry". */
function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ch|sh|x|o)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !SKIP_WORDS.has(w))
    .map(stem);

/** How well a word the person used fits a word in a name: 2 for the same word, 1 for its beginning ("veg" for "veggie"), 0 otherwise. */
const wordFit = (asked: string, own: string) => (asked === own ? 2 : asked.length >= 3 && own.startsWith(asked) ? 1 : 0);
const wordsMatch = (asked: string, own: string) => wordFit(asked, own) > 0;

export type ItemMatch = { ok: true; item: Item } | Problem;

/**
 * Find the one item a person means by a name or a number. Several candidates
 * means the person has to choose. The words of someone with a department (a
 * department manager, a regional manager) are read against it first.
 */
export async function resolveItem(text: string, ownDept?: Dept | null): Promise<ItemMatch> {
  const rows = await legacy("select itm_nbr, itm_desc, dept_cd from legacy.itm_mstr where stat_cd = 'A' order by itm_nbr");
  const items: Item[] = rows.map((r) => ({ itm_nbr: Number(r.itm_nbr), name: prettyItem(String(r.itm_desc)), dept_cd: String(r.dept_cd).trim() as Dept }));
  const asked = text.trim();
  if (/^\d{6,8}$/.test(asked)) {
    const item = items.find((i) => i.itm_nbr === Number(asked));
    return item ? { ok: true, item } : problem(`There is no item numbered ${asked}.`);
  }
  const query = words(asked);
  if (!query.length) return problem("Say which item to watch.");
  const scored = items.map((item) => {
    const own = words(item.name);
    return { item, score: query.reduce((t, q) => t + Math.max(...own.map((w) => wordFit(q, w))), 0), whole: own.length === query.length };
  });
  const best = Math.max(...scored.map((s) => s.score));
  if (best === 0) return problem(`No item matches "${asked}". Ask which they mean.`, { items: items.filter((i) => !ownDept || i.dept_cd === ownDept).map((i) => i.name) });
  let candidates = scored.filter((s) => s.score === best);
  if (ownDept && candidates.some((c) => c.item.dept_cd === ownDept)) candidates = candidates.filter((c) => c.item.dept_cd === ownDept);
  // "turkey club sandwich" names one item in full even though "sandwich" is also in the platter's name.
  if (candidates.length > 1 && candidates.some((c) => c.whole && c.score === 2 * query.length)) candidates = candidates.filter((c) => c.whole);
  if (candidates.length > 1)
    return problem(`"${asked}" could be more than one item. Ask which one they mean, then call again with that item's number.`, { could_be: candidates.map((c) => ({ itm_nbr: c.item.itm_nbr, item: c.item.name })) });
  return { ok: true, item: candidates[0]!.item };
}

// ---------------------------------------------------------------------------
// Turning the model's input into a stored watch.
// ---------------------------------------------------------------------------

export interface WatchInput {
  kind: WatchKind;
  item?: string;
  days?: number;
  dollars?: number;
  percent?: number;
  department?: "produce" | "deli" | "all";
  str_nbr?: number;
  label: string;
}

/** Check the input for its kind and the person's scope, and give back the numbers to store. */
async function buildParams(user: User, scope: Scope, input: WatchInput): Promise<{ ok: true; params: WatchParams } | Problem> {
  // Only a regional manager names a store; everyone else is watching their own.
  const pinned = scope.level === "region" ? storeInScope(scope, input.str_nbr) : (storeInScope(scope, input.str_nbr), null);

  if (input.kind === "dept_sales_below_last_year") {
    if (input.percent === undefined) return problem("Ask by how many percent below last year sales have to be before they hear about it.");
    if (input.percent < 0 || input.percent > 100) return problem("The percent below last year has to be between 0 and 100.");
    let dept: Dept | "ALL";
    if (user.dept_cd) {
      // A department manager and a regional manager each watch their own department.
      dept = user.dept_cd;
      const asked = input.department === "produce" ? "PRD" : input.department === "deli" ? "DLI" : null;
      if (asked && asked !== dept)
        throw new NotAllowed(`This person is a ${describeRole(user)}, so they can only watch ${deptWord(dept)} sales. ${user.role === "regional_manager" ? `The ${deptWord(asked)} regional manager` : "Their store manager"} can watch the other department.`);
    } else {
      dept = input.department === "produce" ? "PRD" : input.department === "deli" ? "DLI" : "ALL";
    }
    return { ok: true, params: { dept, percent: round(input.percent, 1), str_nbr: pinned } };
  }

  if (!input.item?.trim()) return problem("Ask which item to watch.");
  const found = await resolveItem(input.item, user.dept_cd);
  if (!found.ok) return found;
  const item = found.item;
  // Only a store manager, who has no department of their own, watches both.
  if (user.dept_cd && item.dept_cd !== user.dept_cd)
    throw new NotAllowed(`${item.name} is a ${deptWord(item.dept_cd)} item and this person is a ${describeRole(user)}. They can only watch items in their own department.`);

  if (input.kind === "sold_out_streak") {
    if (item.dept_cd !== "DLI")
      return problem(`Selling out can only be watched for deli items made in store, because it compares what was made with what was sold. ${item.name} is produce, which is ordered in, not made. Offer instead to watch how much ${item.name} is thrown out.`);
    const days = input.days ?? 3;
    if (days < 1 || days > 14) return problem("The number of days in a row has to be between 1 and 14.");
    return { ok: true, params: { itm_nbr: item.itm_nbr, days, str_nbr: pinned } };
  }
  if (input.kind === "thrown_out_over") {
    if (input.dollars === undefined) return problem("Ask how many dollars thrown out is too much.");
    if (input.dollars <= 0 || input.dollars > 100000) return problem("The dollar amount has to be more than 0.");
    const days = input.days ?? 7;
    if (days < 1 || days > 28) return problem("The number of days has to be between 1 and 28.");
    return { ok: true, params: { itm_nbr: item.itm_nbr, dollars: round(input.dollars, 2), days, str_nbr: pinned } };
  }
  if (input.percent === undefined) return problem("Ask by how many percent thrown out has to go up before they hear about it.");
  if (input.percent <= 0 || input.percent > 1000) return problem("The percent has to be between 1 and 1000.");
  return { ok: true, params: { itm_nbr: item.itm_nbr, percent: round(input.percent, 1), str_nbr: pinned } };
}

// ---------------------------------------------------------------------------
// The checks. Each loads what it needs once, then answers for any day.
// ---------------------------------------------------------------------------

/** What a check found at one store as of one day, or null when there is no data to judge by. */
interface Finding {
  triggered: boolean;
  /** The figure the check judges: days sold out in a row, dollars thrown out, percent change. */
  n: number;
  /** The figure it is set against, where there is one: a typical week's dollars, last year's sales. */
  against?: number;
  /** The day's dollars or units behind a percent, for the sentence. */
  amount?: number;
  made?: number;
  sold?: number;
  thrown?: number;
}
type CheckAt = (store: number, offset: number) => Finding | null;

/** One store's finding, with the store's name as people say it. */
interface Seen {
  name: string;
  f: Finding;
}

interface Loaded {
  stores: { number: number; name: string }[];
  /** Whether sentences name the store. Only a regional manager, who has several, needs it named. */
  named: boolean;
  /** What is being watched, for the no-figures sentence: "italian subs", "produce sales". */
  subject: string;
  at: CheckAt;
  /**
   * The one sentence texted to the owner. `seen` is the stores that tripped
   * when `hit` is true, and otherwise every store with figures.
   */
  say: (seen: Seen[], hit: boolean) => string;
}

// Produce the legacy item file names noun first ("TOMATO ROMA"), and that is counted rather than weighed out.
const COUNTED_PRODUCE = new Set(["apple", "avocado", "banana", "lemon", "lime", "orange", "pepper", "potato", "strawberry", "tomato"]);

const pluralWord = (w: string) => (/s$/.test(w) ? w : /[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}ies` : /(ch|sh|x)$/.test(w) || w === "tomato" || w === "potato" ? `${w}es` : `${w}s`);

/**
 * An item as it is said in a sentence, without its pack size. Deli items are
 * counted, so they are plural ("italian subs", "california rolls", "large
 * sandwich platters"). Produce is plural where it is counted, with the
 * variety first ("roma tomatoes", "strawberries"), and otherwise as it is
 * ("romaine hearts", "iceberg lettuce").
 */
function itemWords(item: Item): string {
  const name = item.name.replace(/\s+\d+\s?(pc|ct|lb|oz|pk)$/, "");
  const parts = name.split(" ");
  if (item.dept_cd !== "DLI") {
    if (!COUNTED_PRODUCE.has(parts[0]!)) return name;
    return [...parts.slice(1), pluralWord(parts[0]!)].join(" ");
  }
  const said = name.replace(/ sub sandwich$/, " sub").replace(/^(.*) large$/, "large $1").split(" ");
  return [...said.slice(0, -1), pluralWord(said[said.length - 1]!)].join(" ");
}

/** " at Point Grey, Kerrisdale and Marpole", or nothing for someone with one store of their own. */
const atStores = (named: boolean, seen: Seen[]) => (named ? ` at ${list(seen.map((x) => x.name))}` : "");
const storeCount = (n: number) => `${n} ${n === 1 ? "store" : "stores"}`;
/** "down 12% on", "up 3% on" or "level with", ready for what it is compared with. */
const upDown = (pct: number) => (pct < 0 ? `down ${-pct}% on` : pct > 0 ? `up ${pct}% on` : "level with");
/** "more than 10% down", or plain "down" for a watch set at any fall at all. */
const moreThanDown = (percent: number) => (percent > 0 ? `more than ${percent}% down` : "down");

const ymd = (offset: number) => storyDay(offset).yyyymmdd;

/** The stores a watch reads right now: the owner's scope, narrowed to a pinned store that is still inside it. */
async function watchStores(user: User, params: Record<string, any>): Promise<{ scope: Scope; stores: { number: number; name: string }[] } | { unavailable: string }> {
  const scope = await scopeOf(user);
  if (params.str_nbr === null || params.str_nbr === undefined) return { scope, stores: scope.stores };
  const store = scope.stores.find((s) => s.number === Number(params.str_nbr));
  if (!store) return { unavailable: `It watches ${(await allStores()).get(Number(params.str_nbr))?.name ?? "a store"}, which they cannot see in their current role.` };
  return { scope, stores: [store] };
}

async function itemOf(itmNbr: number): Promise<Item | undefined> {
  const [r] = await legacy("select itm_nbr, itm_desc, dept_cd from legacy.itm_mstr where itm_nbr = $1", [itmNbr]);
  return r ? { itm_nbr: Number(r.itm_nbr), name: prettyItem(String(r.itm_desc)), dept_cd: String(r.dept_cd).trim() as Dept } : undefined;
}

/** Dollars thrown out per store and day for one item, and the first day the store has any figures. */
async function thrownOut(stores: number[], itmNbr: number, back: number) {
  const [rows, firsts] = await Promise.all([
    legacy("select str_nbr, bus_dt, sum(shrk_amt) as amt from legacy.shrk_dly where str_nbr = any($1::numeric[]) and itm_nbr = $2 and bus_dt between $3 and $4 group by 1, 2", [stores, itmNbr, ymd(-back), ymd(-1)]),
    legacy("select str_nbr, min(bus_dt) as first from legacy.sls_dly_dtl where str_nbr = any($1::numeric[]) group by 1", [stores]),
  ]);
  const amt = new Map(rows.map((r) => [`${Number(r.str_nbr)}:${Number(r.bus_dt)}`, Number(r.amt)]));
  const first = new Map(firsts.map((r) => [Number(r.str_nbr), Number(r.first)]));
  /** Dollars over the `days` days ending at `offset`, and how many of those days the store has figures for. */
  return (store: number, offset: number, days: number) => {
    let total = 0;
    let covered = 0;
    for (let o = offset - days + 1; o <= offset; o++) {
      const day = ymd(o);
      if (first.has(store) && day >= first.get(store)!) covered++;
      total += amt.get(`${store}:${day}`) ?? 0;
    }
    return { total, covered };
  };
}

async function load(user: User, kind: WatchKind, params: Record<string, any>): Promise<Loaded | { unavailable: string }> {
  const where = await watchStores(user, params);
  if ("unavailable" in where) return where;
  const stores = where.stores;
  const named = where.scope.level === "region";
  const numbers = stores.map((s) => s.number);

  if (kind === "dept_sales_below_last_year") {
    const dept = String(params.dept);
    if (user.dept_cd && dept !== user.dept_cd) return { unavailable: `It watches ${deptWord(dept)} sales, which they cannot see in their current role.` };
    const percent = Number(params.percent);
    const rows = await legacy(
      `select str_nbr, bus_dt, sum(sls_amt) as sales, sum(ly_sls_amt) as last_year from legacy.sls_dly_hdr
       where str_nbr = any($1::numeric[]) and bus_dt between $2 and $3 and ($4 = 'ALL' or dept_cd = $4) group by 1, 2`,
      [numbers, ymd(-REPLAY_DAYS), ymd(-1), dept],
    );
    const by = new Map(rows.map((r) => [`${Number(r.str_nbr)}:${Number(r.bus_dt)}`, { sales: Number(r.sales), ly: Number(r.last_year) }]));
    const sales = `${capital(deptWord(dept))} sales`;
    return {
      stores,
      named,
      subject: `${deptWord(dept)} sales`,
      at: (store, offset) => {
        const d = by.get(`${store}:${ymd(offset)}`);
        if (!d || !d.ly) return null;
        const change = round((100 * (d.sales - d.ly)) / d.ly, 1);
        return { triggered: change < -percent, n: change, amount: d.sales, against: d.ly };
      },
      say: (seen, hit) => {
        if (seen.length === 1) {
          const f = seen[0]!.f;
          return `${sales}${atStores(named, seen)} were ${usd(round(f.amount!))} yesterday, ${upDown(f.n)} the same day last year (${usd(round(f.against!))}).`;
        }
        const worst = [...seen].sort((a, b) => a.f.n - b.f.n);
        if (hit) return `${sales} yesterday were ${moreThanDown(percent)} on last year at ${storeCount(seen.length)}: ${list(worst.map((x) => `${x.name} down ${-x.f.n}%`))}.`;
        return `${sales} yesterday were not ${moreThanDown(percent)} on last year at any of your ${storeCount(seen.length)}; the weakest was ${worst[0]!.name}, ${upDown(worst[0]!.f.n).replace(/ (on|with)$/, "")}.`;
      },
    };
  }

  const item = await itemOf(Number(params.itm_nbr));
  if (!item) return { unavailable: `Item ${params.itm_nbr} is no longer in the item list.` };
  if (user.dept_cd && item.dept_cd !== user.dept_cd) return { unavailable: `It watches ${item.name}, a ${deptWord(item.dept_cd)} item, which is outside their department in their current role.` };
  const items = itemWords(item);

  if (kind === "sold_out_streak") {
    const need = Number(params.days);
    const back = REPLAY_DAYS + 14;
    const { days } = await deliDays(user.org_id, numbers, storyDay(-back), storyDay(-1), [item.itm_nbr]);
    const by = new Map(days.map((d) => [`${d.str_nbr}:${d.date}`, d]));
    // A run that reaches the start of the figures is said as weeks: it is at least that long.
    const run = (n: number) => (n >= back ? "every day for the last four weeks" : n === 1 ? "yesterday" : `${n} days in a row`);
    return {
      stores,
      named,
      subject: items,
      at: (store, offset) => {
        const last = by.get(`${store}:${storyDay(offset).date}`);
        if (!last) return null;
        // Sold out: everything made was sold and none was logged as thrown out.
        let streak = 0;
        for (let o = offset; o >= -back; o--) {
          const d = by.get(`${store}:${storyDay(o).date}`);
          if (!d || d.made <= 0 || d.thrown > 0 || d.sold < d.made) break;
          streak++;
        }
        return { triggered: streak >= need, n: streak, made: last.made, sold: last.sold, thrown: last.thrown };
      },
      say: (seen, hit) => {
        const longest = [...seen].sort((a, b) => b.f.n - a.f.n);
        const top = longest[0]!;
        if (hit) {
          // The same run everywhere reads as one clause; different runs are given store by store, longest first.
          if (longest.every((x) => x.f.n === top.f.n || (x.f.n >= back && top.f.n >= back))) return `${capital(items)} ${top.f.n === 1 ? "sold out" : "have sold out"} ${run(top.f.n)}${atStores(named, seen)}.`;
          return `${capital(items)} have sold out ${list(longest.map((x, i) => `${x.f.n >= back ? `${back} or more` : x.f.n}${i === 0 ? " days in a row" : ""} at ${x.name}`))}.`;
        }
        if (seen.length === 1) {
          const f = top.f;
          if (f.n > 0) return `${capital(items)} ${f.n === 1 ? "sold out" : "have sold out"} ${run(f.n)}${atStores(named, seen)}, short of the ${need} in a row you asked about.`;
          return `${capital(items)} did not sell out yesterday${atStores(named, seen)}: ${f.made} made, ${f.sold} sold, ${f.thrown} thrown out.`;
        }
        if (need === 1) return `${capital(items)} did not sell out yesterday at any of your ${storeCount(seen.length)}.`;
        return `${capital(items)} have not sold out ${need} days in a row at any of your ${storeCount(seen.length)}${top.f.n > 0 ? `; the longest run is ${top.f.n} at ${top.name}` : ""}.`;
      },
    };
  }

  if (kind === "thrown_out_over") {
    const days = Number(params.days);
    const limit = Number(params.dollars);
    const sumOver = await thrownOut(numbers, item.itm_nbr, REPLAY_DAYS + days);
    const period = days === 1 ? "yesterday" : days === 7 ? "in the last week" : `in the last ${days} days`;
    return {
      stores,
      named,
      subject: `${items} thrown out`,
      at: (store, offset) => {
        const { total, covered } = sumOver(store, offset, days);
        if (!covered) return null;
        return { triggered: total > limit, n: total };
      },
      say: (seen, hit) => {
        const most = [...seen].sort((a, b) => b.f.n - a.f.n);
        if (seen.length === 1) {
          const n = most[0]!.f.n;
          if (n <= 0) return `No ${items} thrown out${atStores(named, seen)} ${period}.`;
          return `${usdAgainst(n, limit)} of ${items} was thrown out${atStores(named, seen)} ${period}, ${hit ? "over" : "under"} your ${usd(limit)} limit.`;
        }
        if (hit) return `More than ${usd(limit)} of ${items} was thrown out ${period} at ${storeCount(seen.length)}: ${list(most.map((x) => `${x.name} ${usdAgainst(x.f.n, limit)}`))}.`;
        return `${capital(items)} thrown out ${period} stayed under your ${usd(limit)} limit at all ${storeCount(seen.length)}; the most was ${usdAgainst(most[0]!.f.n, limit)} at ${most[0]!.name}.`;
      },
    };
  }

  // thrown_out_up: the last 7 days against a typical week of the 3 weeks before.
  const percent = Number(params.percent);
  const sumOver = await thrownOut(numbers, item.itm_nbr, REPLAY_DAYS + 28);
  return {
    stores,
    named,
    subject: `${items} thrown out`,
    at: (store, offset) => {
      const recent = sumOver(store, offset, 7);
      const before = sumOver(store, offset - 7, 21);
      // Less than a week of earlier figures is too little to compare against.
      if (recent.covered < 7 || before.covered < 7) return null;
      const typical = (before.total / before.covered) * 7;
      // With nothing thrown out before, any amount now is a rise with no percent to give.
      if (typical <= 0) return { triggered: recent.total > 0, n: recent.total > 0 ? Infinity : 0, amount: recent.total, against: 0 };
      return { triggered: round((100 * (recent.total - typical)) / typical) > percent, n: round((100 * (recent.total - typical)) / typical), amount: recent.total, against: typical };
    },
    say: (seen, hit) => {
      const most = [...seen].sort((a, b) => b.f.n - a.f.n);
      const rise = (f: Finding) => (f.n === Infinity ? "from nothing" : `up ${f.n}%`);
      if (seen.length === 1) {
        const f = most[0]!.f;
        if (f.amount! <= 0) return `No ${items} thrown out${atStores(named, seen)} in the last week.`;
        const against = f.n === Infinity ? "against none in the weeks before" : `${upDown(f.n)} a typical week (${usd(f.against!)})`;
        return `${usd(f.amount!)} of ${items} was thrown out${atStores(named, seen)} in the last week, ${against}.`;
      }
      if (hit) return `${capital(storeCount(seen.length))} threw out over ${percent}% more ${items} than in a typical week: ${list(most.map((x) => `${x.name} ${rise(x.f)} (${usd(x.f.amount!)})`))}.`;
      return `No store threw out over ${percent}% more ${items} than in a typical week${most[0]!.f.n > 0 ? `; the biggest rise was ${most[0]!.f.n}% at ${most[0]!.name}` : "; every store is level or down"}.`;
    },
  };
}

export interface WatchState {
  /** False when the watch cannot be checked in the person's current role. */
  available: boolean;
  triggering: boolean;
  /** One sentence on where it stands as of yesterday, the last full day of figures, as a colleague would text it. */
  now: string;
  /** What it would have done over the last 14 days. Only filled when asked for. */
  replay?: string;
}

const ago = (offset: number) => (offset === -1 ? "yesterday" : `${-offset} days ago`);

/** Run a watch against the figures as they stand, and optionally replay it over the last 14 days. */
export async function evaluate(user: User, kind: WatchKind, params: Record<string, any>, withReplay = false): Promise<WatchState> {
  const loaded = await load(user, kind, params);
  if ("unavailable" in loaded) return { available: false, triggering: false, now: `This watch is paused. ${loaded.unavailable}` };

  const seen: Seen[] = loaded.stores.flatMap((s) => {
    const f = loaded.at(s.number, -1);
    return f ? [{ name: storeName(s.name), f }] : [];
  });
  const hits = seen.filter((x) => x.f.triggered);
  const now = !seen.length ? `There are no figures for ${loaded.subject} yesterday, so there is nothing to check yet.` : hits.length ? loaded.say(hits, true) : loaded.say(seen, false);

  let replay: string | undefined;
  if (withReplay) {
    let judged = 0;
    const hitDays: number[] = [];
    for (let o = -1; o >= -REPLAY_DAYS; o--) {
      const day = loaded.stores.map((s) => loaded.at(s.number, o)).filter((f) => f !== null);
      if (!day.length) continue;
      judged++;
      if (day.some((f) => f!.triggered)) hitDays.push(o);
    }
    const span = judged === REPLAY_DAYS ? `the last ${REPLAY_DAYS} days` : `the ${judged} of the last ${REPLAY_DAYS} days there are enough figures for`;
    replay = !judged
      ? "There is not enough history to say what it would have done over the last 14 days."
      : hitDays.length
        ? `This would have triggered on ${hitDays.length} of ${span}, most recently ${ago(hitDays[0]!)}.`
        : `This would not have triggered on any of ${span}.`;
  }
  return { available: true, triggering: hits.length > 0, now, replay };
}

// ---------------------------------------------------------------------------
// Storing, listing and removing.
// ---------------------------------------------------------------------------

/** A watch's numbers in words, built in code so it never depends on the label. */
async function describe(kind: WatchKind, params: Record<string, any>): Promise<string> {
  const where = params.str_nbr ? ` at ${(await allStores()).get(Number(params.str_nbr))?.name ?? `store ${params.str_nbr}`}` : "";
  if (kind === "dept_sales_below_last_year") return `${deptWord(String(params.dept))} sales more than ${params.percent}% below the same day last year${where}`;
  const name = (await itemOf(Number(params.itm_nbr)))?.name ?? `item ${params.itm_nbr}`;
  if (kind === "sold_out_streak") return `${name} sells out ${params.days} ${params.days === 1 ? "day" : "days in a row"}${where}`;
  if (kind === "thrown_out_over") return `more than ${money(Number(params.dollars))} of ${name} thrown out in ${params.days} ${params.days === 1 ? "day" : "days"}${where}`;
  return `${name} thrown out up more than ${params.percent}% in the last 7 days against the 3 weeks before${where}`;
}

const vancouverDay = (t: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Vancouver" }).format(new Date(t));

/** Record that the owner has been told today, unless they already were. True when this call was the first to tell them. */
async function stampTold(id: string): Promise<boolean> {
  const rows = await leppy(
    `update watches set last_triggered_at = now(), last_checked_at = now()
     where id = $1 and active and (last_triggered_at is null or (last_triggered_at at time zone 'America/Vancouver')::date < $2::date) returning id`,
    [id, storyToday().date],
  );
  return rows.length > 0;
}

async function summary(w: WatchRow, state: WatchState) {
  return {
    id: Number(w.id),
    label: w.label,
    watches_for: await describe(w.kind, w.params),
    set_on: vancouverDay(w.created_at),
    triggering_now: state.triggering,
    state: state.now,
  };
}

/** Create a watch, or report the one that already exists. Runs the check at once and replays it over the last 14 days. */
export async function createWatch(user: User, input: WatchInput) {
  const scope = await scopeOf(user);
  const built = await buildParams(user, scope, input);
  if (!built.ok) return built;
  const params = built.params;
  const label = input.label.trim().replace(/\s+/g, " ").slice(0, 120) || (await describe(input.kind, params));
  const state = await evaluate(user, input.kind, params, true);

  const saved = await leppyTx(async (q) => {
    // The lock makes two sends of the same text, or six at once, queue up behind each other.
    await q("select id from users where id = $1 for update", [user.id]);
    const active = await q<WatchRow>("select * from watches where owner_id = $1 and active order by created_at", [user.id]);
    const same = active.find((w) => w.kind === input.kind && sameParams(w.params, params));
    if (same) return { existing: same };
    if (active.length >= MAX_ACTIVE) return { full: active };
    const [row] = await q<WatchRow>(
      // A new watch has told nobody anything yet, even if it is already
      // tripping: the clock (agent/schedules/watch-clock.ts) sends the first text.
      `insert into watches (org_id, owner_id, kind, params, label, last_checked_at)
       values ($1, $2, $3, $4::jsonb, $5, now()) returning *`,
      [user.org_id, user.id, input.kind, JSON.stringify(params), label],
    );
    return { created: row! };
  });

  if ("full" in saved)
    return problem(`This person already has ${MAX_ACTIVE} watches, which is the most one person can have. Ask which one to remove first.`, {
      their_watches: saved.full!.map((w) => ({ id: Number(w.id), label: w.label })),
    });
  if ("existing" in saved) {
    const w = saved.existing!;
    if (state.triggering) await stampTold(w.id);
    return {
      ok: true as const,
      already_exists: true,
      note: `They already set this watch on ${vancouverDay(w.created_at)} as "${w.label}". Nothing new was created. Say so, and say where it stands now.`,
      watch: await summary(w, state),
      over_the_last_14_days: state.replay,
    };
  }
  return {
    ok: true as const,
    created: true,
    watch: await summary(saved.created!, state),
    over_the_last_14_days: state.replay,
    how_they_hear: "Leppy checks it whenever they text and tells them when it triggers, at most once a day. Say that plainly; do not promise a text at a set time.",
    active_watches: await activeCount(user.id),
    most_allowed: MAX_ACTIVE,
  };
}

function sameParams(a: Record<string, any>, b: Record<string, any>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => (a[k] ?? null) === (b[k] ?? null));
}

async function activeCount(ownerId: string): Promise<number> {
  const [r] = await leppy("select count(*)::int as n from watches where owner_id = $1 and active", [ownerId]);
  return Number(r?.n ?? 0);
}

/** The person's active watches, each checked against the figures now. Telling them counts as today's report. */
export async function listWatches(user: User) {
  const rows = await leppy<WatchRow>("select * from watches where owner_id = $1 and active order by created_at", [user.id]);
  const watches = await Promise.all(
    rows.map(async (w) => {
      const state = await evaluate(user, w.kind, w.params);
      if (state.triggering) await stampTold(w.id);
      return summary(w, state);
    }),
  );
  if (rows.length) await leppy("update watches set last_checked_at = now() where id = any($1::bigint[])", [rows.map((w) => w.id)]);
  return {
    ok: true as const,
    watches,
    count: watches.length,
    most_allowed: MAX_ACTIVE,
    note: watches.length ? undefined : "They have no watches. Offer one in their words, for example: tell me if italian subs sell out 3 days in a row.",
  };
}

/** Switch off one of the person's watches, named by its id or by words from its label. Safe to repeat. */
export async function removeWatch(user: User, which: string) {
  const asked = which.trim();
  const rows = await leppy<WatchRow>("select * from watches where owner_id = $1 order by active desc, created_at desc limit 60", [user.id]);
  const byId = /^#?\d+$/.test(asked) ? rows.filter((w) => w.id === asked.replace("#", "")) : [];
  let matches = byId;
  if (!matches.length) {
    const query = words(asked);
    const described = await Promise.all(rows.map(async (w) => ({ w, text: words(`${w.label} ${await describe(w.kind, w.params)}`) })));
    matches = query.length ? described.filter((d) => query.every((qw) => d.text.some((t) => wordsMatch(qw, t)))).map((d) => d.w) : [];
  }
  const active = matches.filter((w) => w.active);
  const current = rows.filter((w) => w.active).map((w) => ({ id: Number(w.id), label: w.label }));
  if (active.length > 1) return problem(`"${asked}" matches more than one of their watches. Ask which one, then call again with its id.`, { could_be: active.map((w) => ({ id: Number(w.id), label: w.label })) });
  if (active.length === 1) {
    const w = active[0]!;
    await leppy("update watches set active = false where id = $1 and owner_id = $2", [w.id, user.id]);
    return { ok: true as const, removed: { id: Number(w.id), label: w.label }, watches_left: current.filter((c) => c.id !== Number(w.id)) };
  }
  if (matches.length) return { ok: true as const, already_removed: { id: Number(matches[0]!.id), label: matches[0]!.label }, note: "That watch was already removed. Nothing changed.", watches_left: current };
  return problem(`None of their watches matches "${asked}".`, { their_watches: current });
}

/**
 * The person's watches that are triggering right now and that they have not
 * been told about today. Each one returned is marked as told, so it comes back
 * once a day at most. Never throws: a failure reads as nothing to report.
 */
export async function checkWatches(user: User): Promise<{ id: number; label: string; watches_for: string; state: string }[]> {
  try {
    const today = storyToday().date;
    const rows = await leppy<WatchRow>("select * from watches where owner_id = $1 and active order by created_at", [user.id]);
    if (!rows.length) return [];
    // Each watch is its own set of queries, so they are checked together.
    const checked = await Promise.all(
      rows.map(async (w) => {
        // Skip the figures entirely for a watch already reported today.
        if (w.last_triggered_at && vancouverDay(w.last_triggered_at) >= today) return null;
        const state = await evaluate(user, w.kind, w.params);
        if (state.triggering && (await stampTold(w.id))) return { id: Number(w.id), label: w.label, watches_for: await describe(w.kind, w.params), state: state.now };
        await leppy("update watches set last_checked_at = now() where id = $1", [w.id]);
        return null;
      }),
    );
    const out = checked.filter((c) => c !== null);
    return out;
  } catch (e) {
    console.error("checkWatches failed:", e);
    return [];
  }
}
