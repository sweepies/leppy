import { allStores, allVendors, cases, itemWord, list, loadClaims, money, span } from "./claims";
import { leppy } from "./db";
import { directivesFor } from "./directives";
import type { User } from "./identity";
import { openParRequestsFor } from "./pars";
import { listPriceReports } from "./price-scout";
import { myTransfers } from "./transfers";

// What is waiting on one person's action right now.
//
// Requests are announced to whoever holds a job at the moment they are made.
// People join and swap jobs all day, so the person who holds it now may never
// have been told. This reads the open requests themselves, for the job the
// person holds at this moment, so nothing depends on who was texted.
//
// Each area decides who may act: its own listing or query helper is called
// here, and only requests between departments, which have no listing of
// their own, are read directly with the rule their answer function applies.

export interface OpenItem {
  /** par_request, transfer, dept_request, claim, price_report or instruction. */
  kind: string;
  /** The record, as the tools name it: "claim:7", "transfer:12". The number is what the answering tool takes. */
  ref: string;
  /** One finished sentence saying what is being asked of them. */
  says: string;
  /** What they would text to act on it. */
  reply_with: string;
}

export const MAX_OPEN_ITEMS = 8;

/** An item with the order it is listed in: lower is more urgent, then the longest waiting first. */
type Ranked = OpenItem & { rank: number; age_s: number };

const DEPT: Record<string, string> = { PRD: "produce", DLI: "deli" };
const waited = (seconds: number) => `${span(seconds)} ago`;
const short = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A regional manager's par requests for the store: the deli manager's to answer, or the store manager's once escalated. */
async function parRequests(user: User): Promise<Ranked[]> {
  const deli = user.role === "dept_manager";
  return (await openParRequestsFor(user)).map((r) => {
    const ask = `to change the ${r.item} par from ${r.from} to ${r.to}`;
    const says = !r.escalated
      ? `Your regional manager asked ${waited(r.age_s)} ${ask}.`
      : deli
        ? `Your regional manager asked ${waited(r.age_s)} ${ask}; it has gone to your store manager as well.`
        : `Your regional manager's request ${ask} has come to you as store manager, because the deli has not made the change.`;
    return { kind: "par_request", ref: `par_request:${r.id}`, says, reply_with: "yes, or say why not", rank: r.escalated && !deli ? 1 : 4, age_s: r.age_s };
  });
}

/** Requests from other stores that this person's store has not answered, for the departments they cover. */
async function transfers(user: User): Promise<Ranked[]> {
  // myTransfers applies the store and department rules; the ones to answer are those going out and still asked.
  const mine = await myTransfers(user, {});
  const open: Record<string, any>[] = Array.isArray(mine.open) ? mine.open : [];
  return open
    .filter((t) => t.status === "asked" && t.direction === "going out from your store")
    .map((t, i) => ({
      kind: "transfer",
      ref: `transfer:${t.transfer_id}`,
      says: `${t.wanted_by} asked ${t.asked} if your store can spare ${cases(Number(t.cases))} of ${t.item}.`,
      reply_with: "yes or no",
      rank: 2,
      // The listing is newest first, so the last one has waited longest.
      age_s: i,
    }));
}

/** Requests from the other department at the same store, for the department manager who holds the item. */
async function deptRequests(user: User): Promise<Ranked[]> {
  // The same rule answerDepartmentRequest applies to a department manager: the request is to their department, at their store.
  const rows = await leppy(
    `select id, itm_name, cases, needed_for, from_dept, extract(epoch from now() - created_at)::int as age_s
     from dept_requests where org_id = $1 and str_nbr = $2 and to_dept = $3 and status = 'asked' order by created_at limit ${MAX_OPEN_ITEMS}`,
    [user.org_id, user.str_nbr, user.dept_cd],
  );
  return rows.map((r) => ({
    kind: "dept_request",
    ref: `dept_request:${r.id}`,
    says: `${r.from_dept === "PRD" ? "Produce" : "The deli"} at your store asked ${waited(Number(r.age_s))} for ${cases(Number(r.cases))} of ${r.itm_name}${r.needed_for ? ` for ${r.needed_for}` : ""}.`,
    reply_with: "yes or no",
    rank: 3,
    age_s: Number(r.age_s),
  }));
}

/** Instructions addressed to this person: a task until it is done, a goal or policy until they have read it. */
async function instructions(user: User): Promise<Ranked[]> {
  const today = (await directivesFor(user)).filter((d) => (d.kind === "task" ? d.my_status !== "done" : d.my_status === null));
  return today.map((d) => {
    const from = d.created_by !== null && d.sender?.role === "regional_manager" ? "your regional manager" : "head office";
    const what = d.kind === "task" ? "task" : d.kind === "goal" ? "goal" : "policy change";
    const lead = d.urgent ? `Urgent ${what} from ${from}` : `${what.charAt(0).toUpperCase()}${what.slice(1)} from ${from}`;
    return {
      kind: "instruction",
      ref: `directive:${d.id}`,
      says: `${lead}, sent ${waited(d.age_s)}: "${short(d.body.trim().replace(/\s+/g, " "))}"`,
      reply_with: d.kind === "task" ? "done" : "got it",
      rank: d.urgent ? 0 : d.kind === "task" ? 6 : 8,
      age_s: d.age_s,
    };
  });
}

/** Claims from the region's stores waiting for this regional manager's decision, in their own department. */
async function claims(user: User): Promise<Ranked[]> {
  const [pending, stores, vendors] = await Promise.all([
    loadClaims("c.org_id = $1 and c.rgn_cd = $2 and c.dept_cd = $3 and c.status = 'pending_rm'", [user.org_id, user.rgn_cd, user.dept_cd], `order by c.submitted_at limit ${MAX_OPEN_ITEMS}`),
    allStores(),
    allVendors(),
  ]);
  return pending.map((c) => ({
    kind: "claim",
    ref: `claim:${c.id}`,
    says: `Claim ${c.id} from ${stores.get(c.str_nbr)?.name ?? "one of your stores"}, ${money(c.total)} against ${vendors.get(c.vnd_id) ?? "a vendor"} for ${list([...new Set(c.lines.map((l) => itemWord(l.itm_desc)))])}, has waited ${span(c.waited_s)} for your decision.`,
    reply_with: `approve claim ${c.id}, or deny it and say why`,
    rank: 5,
    age_s: c.waited_s,
  }));
}

/** Competitor prices the region's stores reported that this regional manager has not decided, in their own department. */
async function priceReports(user: User): Promise<Ranked[]> {
  // listPriceReports gives a regional manager the open reports for their region and department, oldest first.
  const mine = await listPriceReports(user);
  const open: Record<string, any>[] = Array.isArray(mine.open) ? mine.open : [];
  return open.map((r, i) => ({
    kind: "price_report",
    ref: `price:${r.report_id}`,
    says: `${r.store} saw ${r.competitor} selling ${r.item} at ${money(Number(r.their_price))}${r.sold_by === "pound" ? " a lb" : ""} against our ${money(Number(r.our_price))}, ${r.reported}.`,
    reply_with: "match or hold",
    rank: 7,
    age_s: open.length - i,
  }));
}

/** A source that cannot be read leaves its items out; the rest still come back. */
async function quietly(what: string, read: () => Promise<Ranked[]>): Promise<Ranked[]> {
  try {
    return await read();
  } catch (e) {
    console.error(`open items: ${what} could not be read:`, e);
    return [];
  }
}

/**
 * Everything waiting on this person's action in the job they hold right now,
 * most urgent first, at most MAX_OPEN_ITEMS. Never throws.
 */
export async function openItemsFor(user: User): Promise<OpenItem[]> {
  const sources: Promise<Ranked[]>[] = [];
  if (user.role === "regional_manager") {
    // A regional manager decides for one department across the region. Instructions never go up to them.
    if (user.dept_cd) sources.push(quietly("claims", () => claims(user)), quietly("price reports", () => priceReports(user)));
  } else if (user.str_nbr != null) {
    sources.push(quietly("par requests", () => parRequests(user)), quietly("transfers", () => transfers(user)), quietly("instructions", () => instructions(user)));
    if (user.role === "dept_manager" && user.dept_cd) sources.push(quietly("department requests", () => deptRequests(user)));
  }
  const all = (await Promise.all(sources)).flat();
  all.sort((a, b) => a.rank - b.rank || b.age_s - a.age_s);
  return all.slice(0, MAX_OPEN_ITEMS).map(({ kind, ref, says, reply_with }) => ({ kind, ref, says, reply_with }));
}
