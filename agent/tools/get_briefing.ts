import { defineTool } from "eve/tools";
import { FORMAT_FIELD, answerWithCards, briefingCards, sentAsCards } from "../lib/cards";
import { z } from "zod";
import { legacy, leppy } from "../lib/db";
import { hhmm, legacyCatalog, pctVs, plainProblems, prettyItem, sandwichWaste, scopeOf, storyDay } from "../lib/legacy-data";
import { describeRole, requireUser, type User } from "../lib/identity";

const DEPT_NAME: Record<string, string> = { PRD: "produce", DLI: "deli" };
const money = (v: unknown) => Math.round(Number(v));

/** Yesterday's sales per store and department, against last year and budget. */
async function salesYesterday(stores: number[]) {
  const rows = await legacy("select str_nbr, dept_cd, sls_amt, ly_sls_amt, bdgt_amt from legacy.sls_dly_hdr where str_nbr = any($1::numeric[]) and bus_dt = $2 order by str_nbr, dept_cd", [stores, storyDay(-1).yyyymmdd]);
  return rows.map((r) => ({ store: Number(r.str_nbr), dept: String(r.dept_cd).trim(), sales: Number(r.sls_amt), last_year: r.ly_sls_amt === null ? null : Number(r.ly_sls_amt), budget: r.bdgt_amt === null ? null : Number(r.bdgt_amt) }));
}

type Sales = Awaited<ReturnType<typeof salesYesterday>>;

/** One sales line from any number of store and department rows. */
function salesLine(rows: Sales) {
  if (!rows.length) return null;
  const sales = rows.reduce((a, r) => a + r.sales, 0);
  const lastYear = rows.every((r) => r.last_year !== null) ? rows.reduce((a, r) => a + r.last_year!, 0) : null;
  const budget = rows.every((r) => r.budget !== null) ? rows.reduce((a, r) => a + r.budget!, 0) : null;
  return { sales: money(sales), last_year: lastYear === null ? null : money(lastYear), vs_last_year_pct: pctVs(sales, lastYear), budget: budget === null ? null : money(budget), vs_budget_pct: pctVs(sales, budget) };
}

/** Purchase orders due at a store on a day, for one department's items, with the three largest lines by cost. */
async function deliveries(store: number, day: number, dept: string) {
  const rows = await legacy(
    `select h.po_nbr, h.exp_dlvr_tm, h.stat_cd, v.vnd_nm, i.itm_desc, d.ord_qty, d.ord_qty * d.cs_cst_amt as ln_amt
     from legacy.po_hdr h
     join legacy.vnd_mstr v using (vnd_id)
     join legacy.po_dtl d using (po_nbr)
     join legacy.itm_mstr i using (itm_nbr)
     where h.str_nbr = $1 and h.exp_dlvr_dt = $2 and i.dept_cd = $3
     order by h.exp_dlvr_tm, h.po_nbr, ln_amt desc`,
    [store, day, dept],
  );
  const status = (await legacyCatalog()).decode.PO_STAT ?? {};
  const orders = new Map<number, { po_nbr: number; vendor: string; due: string | null; status: string; cases: number; cost: number; lines: number; biggest_lines: { item: string; cases: number; cost: number }[] }>();
  for (const r of rows) {
    const po = Number(r.po_nbr);
    if (!orders.has(po)) orders.set(po, { po_nbr: po, vendor: String(r.vnd_nm), due: hhmm(r.exp_dlvr_tm), status: (status[String(r.stat_cd).trim()] ?? String(r.stat_cd)).toLowerCase(), cases: 0, cost: 0, lines: 0, biggest_lines: [] });
    const o = orders.get(po)!;
    o.cases += Number(r.ord_qty);
    o.cost = money(o.cost + Number(r.ln_amt));
    o.lines += 1;
    if (o.biggest_lines.length < 3) o.biggest_lines.push({ item: prettyItem(String(r.itm_desc)), cases: Number(r.ord_qty), cost: money(r.ln_amt) });
  }
  return [...orders.values()];
}

/** Catering orders to be picked up at a store today that are not cancelled. */
async function cateringToday(store: number) {
  const rows = await legacy("select ord_nbr, cust_nm, pkup_tm, ord_desc, ord_amt, stat_cd from legacy.ctrg_ord where str_nbr = $1 and pkup_dt = $2 and stat_cd <> 'X' order by pkup_tm", [store, storyDay().yyyymmdd]);
  const status = (await legacyCatalog()).decode.CTRG_STAT ?? {};
  return rows.map((r) => ({ ord_nbr: Number(r.ord_nbr), customer: String(r.cust_nm), pickup: hhmm(r.pkup_tm), order: String(r.ord_desc), amount: Number(r.ord_amt), status: (status[String(r.stat_cd).trim()] ?? String(r.stat_cd)).toLowerCase() }));
}

/**
 * Open goals, tasks and policies addressed to this person: every audience
 * column is either empty (everyone at that level) or matches them. A manager
 * above a department or store also sees what was sent to the people under
 * them, marked with who it was for: a store manager both departments', a
 * regional manager their own department's. Their own directives and the ones they
 * have marked done are left out. The store-manager flag is read through
 * to_jsonb so the query also runs on a database that has no such column.
 */
async function openDirectives(user: User) {
  const rows = await leppy(
    `select d.id, d.kind, d.body, d.urgent, d.due_on::text as due_on, d.audience_str_nbr, d.audience_dept_cd, a.status,
            coalesce((to_jsonb(d) ->> 'audience_store_managers')::boolean, false) as store_managers_too
     from directives d
     left join directive_acks a on a.directive_id = d.id and a.user_id = $1
     where d.org_id = $2 and d.cancelled_at is null
       and d.starts_on <= $3::date and (d.due_on is null or d.due_on >= $3::date)
       and (d.audience_rgn_cd is null or d.audience_rgn_cd = $4)
       and (d.audience_str_nbr is null or $5::int is null or d.audience_str_nbr = $5::int)
       and (d.audience_dept_cd is null or $6::text is null or d.audience_dept_cd = $6::text)
       and d.created_by is distinct from $1
       and coalesce(a.status, '') <> 'done'
     order by d.urgent desc, d.due_on nulls last, d.id
     limit 6`,
    [user.id, user.org_id, storyDay().date, user.rgn_cd, user.str_nbr, user.dept_cd],
  );
  return rows.map((d) => {
    const dept = d.audience_dept_cd ? DEPT_NAME[d.audience_dept_cd] ?? d.audience_dept_cd : null;
    // A regional manager is never the audience: they see what their stores were sent.
    const theirs = user.role !== "regional_manager" && (!dept || user.dept_cd || d.store_managers_too);
    return {
      id: Number(d.id),
      kind: d.kind,
      text: d.body,
      due: d.due_on,
      urgent: d.urgent || undefined,
      seen_before: d.status === "seen" || undefined,
      for: theirs ? "you" : `${dept ? `${dept} managers` : "every manager"}${d.audience_str_nbr && !user.str_nbr ? ` at store ${d.audience_str_nbr}` : ""}`,
    };
  });
}

/** The deli's weekly sandwich goal and where the store stands against it. */
async function sandwichGoal(user: User, store: number, directives: Awaited<ReturnType<typeof openDirectives>>) {
  const waste = await sandwichWaste(user.org_id, [store], user.id);
  if (!waste) return null;
  // The target is read from the goal's own wording, e.g. "under 10% of what you make".
  const goal = directives.find((d) => d.kind === "goal" && /sandwich/i.test(d.text) && /\d+(\.\d+)?\s*%/.test(d.text));
  const target = goal ? Number(/(\d+(?:\.\d+)?)\s*%/.exec(goal.text)![1]) : null;
  return {
    goal: goal?.text ?? null,
    target_pct: target,
    last_7_days: { made: waste.made, thrown_out: waste.thrown_out, thrown_out_pct_of_made: waste.thrown_out_pct_of_made, thrown_out_dollars: waste.thrown_out_dollars },
    meeting_goal: target === null || waste.thrown_out_pct_of_made === null ? null : waste.thrown_out_pct_of_made < target,
    biggest_item: waste.biggest_item,
    // The store may already have acted on the item behind the waste.
    next: waste.biggest_item?.par_changed
      ? "The par for the biggest item has already been changed (biggest_item.par_changed): say so, and that these figures are from before the change. Do not suggest lowering it again; par_advice compares the new par with demand."
      : "par_advice says what to make instead.",
  };
}

export default defineTool({
  description:
    "The person's morning briefing as data, for their role. Produce manager: yesterday's produce sales against last year, today's deliveries with the biggest lines, tomorrow's deliveries. Deli manager: yesterday's deli sales against last year, today's catering orders, the weekly sandwich-waste goal and where they stand, and the item driving it with its par in force (par_changed is there when the store has already changed that par: the waste figures are from before the change, so do not suggest lowering it again). Store manager: both departments in brief. Regional manager: their own department's sales yesterday at each store in the region against last year, and that department's region total (a produce regional manager gets produce only, a deli regional manager deli only). Always includes open goals and directives addressed to them. Call it when someone says good morning, or asks for their briefing, what's on today, or how yesterday went. Turn it into two or three short sentences in one text: sales against last year first, then what is arriving or due today, then any goal or instruction and where they stand on it.",
  inputSchema: z.object({ format: z.enum(["cards", "text"]).default("cards").describe(FORMAT_FIELD) }),
  async execute({ format }, ctx) {
    const { user } = await requireUser(ctx);
    const briefing = await plainProblems(async () => {
      const scope = await scopeOf(user);
      const today = storyDay();
      const head = { ok: true, for: describeRole(user), today: today.date, sales_are_for: storyDay(-1).date };
      const [sales, directives] = await Promise.all([salesYesterday(scope.numbers), openDirectives(user)]);
      const missing = sales.length ? undefined : "No sales were posted for yesterday.";

      if (user.role === "regional_manager") {
        // A regional manager's figures are their own department's, store by store.
        const theirs = sales.filter((r) => r.dept === user.dept_cd);
        const stores = scope.stores.map((s) => ({ store: s.number, name: s.name, ...salesLine(theirs.filter((r) => r.store === s.number)) }));
        return {
          ...head,
          region: scope.rgn_cd,
          department: DEPT_NAME[user.dept_cd ?? ""] ?? null,
          sales_are: `${DEPT_NAME[user.dept_cd ?? ""] ?? "department"} sales only`,
          stores,
          region_total: salesLine(theirs),
          goals_and_directives: directives,
          missing: theirs.length ? undefined : "No sales were posted for yesterday.",
        };
      }

      const store = scope.numbers[0]!;
      const name = scope.stores[0]!.name;
      const dept = (d: string) => salesLine(sales.filter((r) => r.dept === d));

      if (user.role === "store_manager") {
        const [due, catering, goal] = await Promise.all([deliveries(store, today.yyyymmdd, "PRD"), cateringToday(store), sandwichGoal(user, store, directives)]);
        return {
          ...head,
          store: { number: store, name },
          store_sales_yesterday: salesLine(sales),
          produce: { sales_yesterday: dept("PRD"), deliveries_today: due.map((o) => ({ po_nbr: o.po_nbr, vendor: o.vendor, due: o.due, cases: o.cases, cost: o.cost, biggest_line: o.biggest_lines[0] })) },
          deli: {
            sales_yesterday: dept("DLI"),
            catering_today: catering.map((c) => ({ customer: c.customer, pickup: c.pickup, order: c.order, amount: c.amount })),
            sandwich_waste: goal && { target_pct: goal.target_pct, thrown_out_pct_of_made: goal.last_7_days.thrown_out_pct_of_made, thrown_out_dollars_last_7_days: goal.last_7_days.thrown_out_dollars, meeting_goal: goal.meeting_goal, biggest_item: goal.biggest_item?.item, biggest_item_par: goal.biggest_item?.par, biggest_item_par_changed: goal.biggest_item?.par_changed },
          },
          goals_and_directives: directives,
          missing,
        };
      }

      if (user.dept_cd === "DLI") {
        const [catering, goal] = await Promise.all([cateringToday(store), sandwichGoal(user, store, directives)]);
        return { ...head, store: { number: store, name }, deli_sales_yesterday: dept("DLI"), catering_today: catering, sandwich_waste: goal, goals_and_directives: directives, missing };
      }

      const [dueToday, dueTomorrow] = await Promise.all([deliveries(store, today.yyyymmdd, "PRD"), deliveries(store, storyDay(1).yyyymmdd, "PRD")]);
      return {
        ...head,
        store: { number: store, name },
        produce_sales_yesterday: dept("PRD"),
        deliveries_today: dueToday,
        deliveries_tomorrow: dueTomorrow.map((o) => ({ po_nbr: o.po_nbr, vendor: o.vendor, due: o.due, cases: o.cases, cost: o.cost, lines: o.lines })),
        goals_and_directives: directives,
        missing,
      };
    });
    return answerWithCards(ctx, format, briefing as object, briefingCards);
  },
  // Cards are the whole answer: no text follows them.
  endsTurn: sentAsCards,
});
