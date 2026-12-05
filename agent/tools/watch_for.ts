import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireUser } from "../lib/identity";
import { plainProblems } from "../lib/legacy-data";
import { WATCH_KINDS, createWatch } from "../lib/watches";

export default defineTool({
  description:
    "Set a standing watch when a person says 'watch X', 'tell me if', 'tell me any time', 'let me know when', 'keep an eye on'. Turn their sentence into one of four kinds: sold_out_streak (a deli item sells out N days in a row: needs item, days), thrown_out_over (more than $X of an item thrown out in the last N days: needs item, dollars, days; 'in a week' is days 7), thrown_out_up (an item's thrown out is up more than P percent in the last 7 days against the 3 weeks before: needs item, percent), dept_sales_below_last_year (a department's sales yesterday were more than P percent below the same day last year: needs percent, and department for a store manager). A department manager and a regional manager watch their own department only: an item or sales of the other department is refused. It covers the person's own store, or every store in a regional manager's region. It checks the watch at once and returns where it stands now and what it would have done over the last 14 days: tell the person both. If the same watch already exists it says so and creates nothing. If a number the kind needs is missing, ask for that one number before calling. If it returns could_be, ask which item they mean. A person can have 5 watches: at the limit, ask which one to drop. If what they want fits none of the four kinds, do not call this: say what you can watch.",
  inputSchema: z.object({
    kind: z.enum(WATCH_KINDS).describe("Which of the four checks fits what they asked."),
    item: z.string().max(60).optional().describe("The item in their words ('italian subs', 'romaine') or its item number. Needed for every kind except dept_sales_below_last_year."),
    days: z.number().int().optional().describe("sold_out_streak: days in a row, 3 if they did not say. thrown_out_over: how many days the dollars are added up over, 7 for 'a week'."),
    dollars: z.number().optional().describe("thrown_out_over only: the dollar amount that is too much."),
    percent: z.number().optional().describe("thrown_out_up: percent increase that is too much. dept_sales_below_last_year: percent below last year that is too much."),
    department: z.enum(["produce", "deli", "all"]).optional().describe("dept_sales_below_last_year only, for a store manager: which department's sales, or all. A department manager and a regional manager always watch their own."),
    str_nbr: z.number().int().optional().describe("Regional managers only: one store in their region to watch. Leave out to watch every store in the region."),
    label: z.string().min(1).max(120).describe("The watch in the person's own words, short, including what they want to be told: 'italian subs sold out 3 days running: bump the par'."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => createWatch(user, input));
  },
});
