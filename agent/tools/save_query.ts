import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy } from "../lib/db";
import { checkSelect, plainProblems, planScoped, savedQuery, scopeOf } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

export default defineTool({
  // Rarely needed, so it stays out of the tool list: see agent/tools/shown_to.ts.
  deferred: true,
  description:
    "Save a SQL query that worked in query_legacy as a reusable tool, so the same question is answered next time with run_saved_query instead of new SQL. Replace the values that change (store, item, dates) with $1, $2, ... and list their names in order. Name a store parameter str_nbr and a region parameter rgn_cd: those are always held to the stores the person running it may see. A parameter named today is filled with today's date (YYYYMMDD) automatically. Saving the same query again changes nothing and says so; saving different SQL under an existing name replaces it and says so.",
  inputSchema: z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{2,49}$/, "snake_case, 3 to 50 characters").describe("snake_case name that says what it answers, e.g. item_sales_by_day"),
    description: z.string().min(10).max(300).describe("One sentence: what question it answers and what each parameter is."),
    sql: z.string().min(1).describe("One SELECT using $1, $2, ... for the parameters. No semicolons or comments."),
    params: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,29}$/, "snake_case")).max(8).default([]).describe("Parameter names in order: the first is $1. E.g. [\"str_nbr\", \"itm_nbr\", \"today\"]"),
  }),
  async execute({ name, description, sql, params }, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(async () => {
      const scope = await scopeOf(user);
      if (new Set(params).size !== params.length) return { ok: false, problem: "Two parameters have the same name. Give each its own name." };
      const checked = checkSelect(sql, true);
      if (!checked.ok) return { ok: false, problem: checked.problem };
      if (checked.placeholders !== params.length) return { ok: false, problem: `The SQL uses ${checked.placeholders} parameter(s) ($1..$${checked.placeholders}) but ${params.length} name(s) were given. They must match.` };
      // Only a query the database can plan is saved.
      const planned = await planScoped(scope, checked.sql, params.length);
      if (!planned.ok) return { ok: false, problem: planned.sql_error ? `The SQL does not run, so it was not saved: ${planned.problem}` : planned.problem };

      const inserted = await leppy(
        `insert into saved_queries (org_id, name, description, sql, params, created_by) values ($1, $2, $3, $4, $5::jsonb, $6)
         on conflict (org_id, name) do nothing returning name`,
        [user.org_id, name, description, checked.sql, JSON.stringify(params), user.id],
      );
      if (inserted.length) return { ok: true, status: "saved", name, params, run_it_with: "run_saved_query" };

      const existing = (await savedQuery(user.org_id, name))!;
      const since = { saved_by: existing.saved_by, saved_at: existing.created_at, times_run: existing.run_count };
      if (same(existing.sql, checked.sql) && JSON.stringify(existing.params) === JSON.stringify(params)) {
        return { ok: true, status: "already_saved", name, message: `Nothing changed: ${name} was already saved with exactly this SQL.`, existing: { description: existing.description, ...since } };
      }
      // The starter queries the demo depends on belong to nobody and cannot be replaced.
      const builtIn = await leppy("select 1 from saved_queries where org_id = $1 and name = $2 and created_by is null", [user.org_id, name]);
      if (builtIn.length) return { ok: false, problem: `${name} is one of the built-in queries and cannot be replaced. Save this one under a different name.` };
      await leppy("update saved_queries set description = $3, sql = $4, params = $5::jsonb, created_by = $6, created_at = now() where org_id = $1 and name = $2", [user.org_id, name, description, checked.sql, JSON.stringify(params), user.id]);
      return { ok: true, status: "replaced", name, params, message: `${name} already existed with different SQL and has been replaced.`, replaced: { description: existing.description, params: existing.params, ...since } };
    });
  },
});
