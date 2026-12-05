import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy } from "../lib/db";
import { checkSelect, listSavedQueries, plainProblems, resolveParams, runScoped, savedQuery, scopeOf } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";

export default defineTool({
  description:
    "Run one of Leppy's saved queries against FreshyMart's legacy data, or list them. Use it for a question about store data that get_briefing and the other tools do not answer. The starter set covers yesterday's department sales against last year and budget, today's deliveries and catering, spoilage of an item by store across a region (romaine by default), deli sold and thrown out, and the lines of a purchase order. Call with no name to list what exists (name, description, parameters). If nothing saved answers the question, load the `sql` skill. Call with a name and parameter values to run it. Leave out str_nbr for a department or store manager (it is their store), and leave out rgn_cd and today: they are filled in. A regional manager must give str_nbr for a store query. Returns column names and rows (arrays in column order), at most 200.",
  inputSchema: z.object({
    name: z.string().optional().describe("The saved query's name. Leave out to list the saved queries."),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).default({}).describe("Parameter values by name, e.g. {\"str_nbr\": 12, \"itm_nbr\": 40001001}. Dates are YYYYMMDD numbers."),
  }),
  async execute({ name, params }, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(async () => {
      const scope = await scopeOf(user);
      if (!name) return { ok: true, saved_queries: await listSavedQueries(user.org_id), visible_stores: scope.numbers };

      const saved = await savedQuery(user.org_id, name.trim().toLowerCase());
      if (!saved) return { ok: false, problem: `There is no saved query called ${name}.`, saved_queries: (await listSavedQueries(user.org_id)).map((q) => q.name) };
      const resolved = resolveParams(scope, saved.params, params);
      if (!resolved.ok) return { ok: false, problem: resolved.problem, params: saved.params };
      // Saved SQL is checked again on the way out, in case a row was changed by hand.
      const checked = checkSelect(saved.sql, true);
      if (!checked.ok) return { ok: false, problem: `The saved query ${saved.name} is not usable: ${checked.problem}` };

      const result = await runScoped(scope, checked.sql, resolved.values, { plan: false });
      if (!result.ok) return { ...result, name: saved.name, params_used: resolved.used };
      await leppy("update saved_queries set run_count = run_count + 1, last_run_at = now() where org_id = $1 and name = $2", [user.org_id, saved.name]);
      return {
        ok: true,
        name: saved.name,
        answers: saved.description,
        params_used: resolved.used,
        columns: result.columns,
        rows: result.rows,
        row_count: result.row_count,
        truncated: result.truncated,
        note: result.truncated ? "Only the first 200 rows are shown." : result.row_count === 0 ? `No rows matched these parameters. ${scope.sentence}` : undefined,
      };
    });
  },
});
