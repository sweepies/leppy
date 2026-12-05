import { defineTool } from "eve/tools";
import { FORMAT_FIELD, answerWithCards, parAdviceCards, sentAsCards } from "../lib/cards";
import { z } from "zod";
import { PAR_RULE, parReport, plainProblems, scopeOf, storeInScope, type ParLine } from "../lib/legacy-data";
import { NotAllowed, describeRole, requireUser } from "../lib/identity";

const sum = (lines: ParLine[], f: (l: ParLine) => number) => lines.reduce((a, l) => a + f(l), 0);

export default defineTool({
  description:
    "What the deli should make: for each sandwich and sushi item over the last 28 days, the par in force now (the store's own latest change, or the printed par), the average made, sold and thrown out per day, how many days it sold out, dollars thrown out per day and per month, and a suggested par with the reason, compared with the par in force. When an item has par_changed, the store has already changed that par and the made, sold and thrown-out figures are from before the change: say par_changed first, in those words, and never suggest again a change the store has just made (change 0 means the new par is right). Use it for 'where is my waste coming from', 'what should I make tomorrow', 'are my pars right'. For a deli or store manager it covers their store. For a deli regional manager it summarises every store in the region; pass str_nbr for one store's full detail. A produce manager or produce regional manager is refused: pars are the deli's.",
  inputSchema: z.object({
    str_nbr: z.number().int().optional().describe("Deli regional managers only: one store in their region to see in full. Leave out otherwise."),
    format: z.enum(["cards", "text"]).default("cards").describe(FORMAT_FIELD),
  }),
  async execute({ str_nbr, format }, ctx) {
    const { user } = await requireUser(ctx);
    if (user.role === "dept_manager" && user.dept_cd !== "DLI") throw new NotAllowed(`Pars are for the deli. This person is a ${describeRole(user)}; their store's deli manager or store manager can ask.`);
    // Across a region the deli is the deli regional manager's.
    if (user.role === "regional_manager" && user.dept_cd !== "DLI") throw new NotAllowed(`Pars are for the deli. This person is a ${describeRole(user)}; the region's deli regional manager can ask.`);
    const advice = await plainProblems(async () => {
      const scope = await scopeOf(user);
      const store = storeInScope(scope, str_nbr);
      const report = await parReport(user.org_id, store === null ? scope.numbers : [store], user.id);
      if (!report.byStore.size) return { ok: false, problem: "There are no production sheets for the last 28 days, so there is nothing to compare what was made against. Ask for a photo of the production sheet." };

      if (store !== null) {
        const items = report.byStore.get(store) ?? [];
        return {
          ok: true,
          store: scope.stores.find((s) => s.number === store),
          days: report.window,
          items,
          total_thrown_out_dollars_per_month: sum(items, (l) => l.thrown_out_dollars_per_month),
          total_saved_per_month_by_lowering_pars: sum(items, (l) => l.saves_dollars_per_month ?? 0),
          pars_changed_since_these_figures: items.filter((l) => l.par_changed).map((l) => `${l.item}: ${l.par_changed}`),
          rule: PAR_RULE,
        };
      }

      // A region: one line per item across the stores, then one line per store.
      const all = [...report.byStore.entries()].flatMap(([s, lines]) => lines.map((l) => ({ store: s, ...l })));
      const itemNumbers = [...new Set(all.map((l) => l.itm_nbr))];
      const items = itemNumbers
        .map((n) => {
          const lines = all.filter((l) => l.itm_nbr === n);
          const worst = lines.reduce((a, l) => (l.thrown_out_dollars_per_month > a.thrown_out_dollars_per_month ? l : a));
          return {
            itm_nbr: n,
            item: lines[0]!.item,
            stores: lines.length,
            par_total: sum(lines, (l) => l.par),
            suggested_par_total: sum(lines, (l) => l.suggested_par),
            avg_made_per_store: Math.round((sum(lines, (l) => l.avg_made) / lines.length) * 10) / 10,
            avg_sold_per_store: Math.round((sum(lines, (l) => l.avg_sold) / lines.length) * 10) / 10,
            avg_thrown_out_per_store: Math.round((sum(lines, (l) => l.avg_thrown_out) / lines.length) * 10) / 10,
            stores_selling_out_most_days: lines.filter((l) => l.days_sold_out / l.days > 0.5).length,
            thrown_out_dollars_per_month: sum(lines, (l) => l.thrown_out_dollars_per_month),
            saves_dollars_per_month: sum(lines, (l) => l.saves_dollars_per_month ?? 0),
            stores_that_changed_this_par: lines.filter((l) => l.par_changed).length || undefined,
            worst_store: worst.thrown_out_dollars_per_month > 0 ? { store: worst.store, name: scope.stores.find((x) => x.number === worst.store)?.name, thrown_out_dollars_per_month: worst.thrown_out_dollars_per_month, par: worst.par, suggested_par: worst.suggested_par, par_changed: worst.par_changed } : null,
          };
        })
        .sort((a, b) => b.thrown_out_dollars_per_month - a.thrown_out_dollars_per_month);
      const stores = [...report.byStore.entries()]
        .map(([s, lines]) => ({
          store: s,
          name: scope.stores.find((x) => x.number === s)?.name,
          thrown_out_dollars_per_month: sum(lines, (l) => l.thrown_out_dollars_per_month),
          saves_dollars_per_month: sum(lines, (l) => l.saves_dollars_per_month ?? 0),
          biggest_item: lines[0]?.item,
          pars_changed_since_these_figures: lines.filter((l) => l.par_changed).length || undefined,
        }))
        .sort((a, b) => b.thrown_out_dollars_per_month - a.thrown_out_dollars_per_month);
      return {
        ok: true,
        region: scope.rgn_cd,
        days: report.window,
        items,
        stores,
        region_thrown_out_dollars_per_month: sum(all, (l) => l.thrown_out_dollars_per_month),
        region_saved_per_month_by_lowering_pars: sum(all, (l) => l.saves_dollars_per_month ?? 0),
        rule: PAR_RULE,
        for_one_store: "Call again with str_nbr for a store's own pars.",
      };
    });
    return answerWithCards(ctx, format, advice as object, parAdviceCards);
  },
  // Cards are the whole answer: no text follows them.
  endsTurn: sentAsCards,
});
