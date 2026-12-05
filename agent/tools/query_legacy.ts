import { defineTool } from "eve/tools";
import { z } from "zod";
import { checkSelect, plainProblems, runScoped, scopeOf } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";

export default defineTool({
  // Rarely needed, so it stays out of the tool list: see agent/tools/shown_to.ts.
  deferred: true,
  description:
    "Run one read-only SQL SELECT against FreshyMart's legacy database, for a question about sales, items thrown out, deliveries, vendors or catering that no saved query answers. Check run_saved_query (with no name) first, and call legacy_tables once first to learn the tables. Returns column names and rows (rows are arrays in column order), at most 200, already limited to the stores this person may see. If the SQL is wrong it returns the database's error message: fix the SQL and call again. If the answer is one people will ask again, save it with save_query.",
  inputSchema: z.object({
    sql: z.string().min(1).describe("One PostgreSQL SELECT or WITH ... SELECT. No semicolons, no comments, no $1 parameters. Dates are numbers like 20261205."),
  }),
  async execute({ sql }, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(async () => {
      const scope = await scopeOf(user);
      const checked = checkSelect(sql, false);
      if (!checked.ok) return { ok: false, problem: checked.problem };
      const result = await runScoped(scope, checked.sql);
      if (!result.ok) return { ...result, visible_stores: scope.numbers };
      return {
        ...result,
        note: result.truncated
          ? "Only the first 200 rows are shown. Aggregate or narrow the query rather than reading more."
          : result.row_count === 0
            ? `No rows matched. ${scope.sentence} History runs for the 28 days ending yesterday.`
            : undefined,
        visible_stores: scope.numbers,
      };
    });
  },
});
