import { defineTool } from "eve/tools";
import { z } from "zod";
import { dataDictionary, plainProblems, scopeOf, storyDay } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";

export default defineTool({
  // Rarely needed, so it stays out of the tool list: see agent/tools/shown_to.ts.
  deferred: true,
  description:
    "The data dictionary of FreshyMart's legacy database: every table and column with what its cryptic name means, the date and code conventions, the code values, today's date as the database writes it, and which stores this person may ask about. Call it once before writing SQL for query_legacy or save_query. Not needed for run_saved_query, get_briefing or par_advice.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(async () => {
      const scope = await scopeOf(user);
      const dict = await dataDictionary();
      return {
        ok: true,
        // Dates the model would otherwise have to work out from a numeric column.
        dates: { today: storyDay().yyyymmdd, yesterday: storyDay(-1).yyyymmdd, seven_days_ago: storyDay(-7).yyyymmdd, twenty_eight_days_ago: storyDay(-28).yyyymmdd, note: "History ends yesterday. Never use current_date or now(): write these numbers into the SQL." },
        visible_stores: scope.stores,
        scope: `${scope.sentence} Every table is already limited to those stores, so other stores do not appear and chain-wide totals are not available.`,
        how_to_write: "PostgreSQL. One SELECT. Use the table names as they are, with no schema prefix. Round dollars to 2 places. Return at most 40 rows: aggregate rather than list days.",
        ...dict,
      };
    });
  },
});
