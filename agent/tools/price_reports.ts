import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { decidePriceReport, listPriceReports } from "../lib/price-scout";

export default defineTool({
  description:
    "List competitor price reports, or record a regional manager's decision on one. With no input: for a regional manager, the reports on items in their own department waiting for a decision in their region, oldest first, each with report_id, store, competitor, item, our_price, their_price, both margins and weekly_dollars_if_matched; for a store or department manager, their own store's reports and what was decided. Call it when someone asks what competitor prices are open or what happened to the one they sent. When a regional manager says match or hold about a competitor price, call it with decide: give the report_id from the list or from the ref of the message they were sent ('price:12' is report 12), or leave report_id out when they have only one waiting. Deciding tells the store. It is safe to call again: already_decided true means someone decided it first, so say who and when instead of saying it was done. It never changes a shelf price: after a match, say the new price goes to the pricing team. Only a regional manager can decide, and only for items in their own department in their own region: a produce item's report belongs to the produce regional manager, a deli item's to the deli regional manager.",
  inputSchema: z.object({
    decide: z
      .object({
        report_id: z.number().int().optional().describe("The report to decide. Leave out only when the regional manager has exactly one waiting."),
        decision: z.enum(["match", "hold"]).describe("'match' to take our price to the competitor's, 'hold' to keep our price."),
        note: z.string().max(200).optional().describe("The regional manager's reason, in words the store can read."),
      })
      .optional()
      .describe("Give this only when a regional manager has said match or hold. Leave out to list reports."),
  }),
  async execute({ decide }, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return decide ? await decidePriceReport(user, decide) : await listPriceReports(user);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("price_reports failed:", e);
      return { ok: false, problem: "The price reports could not be read just now. Try once more before saying anything was decided." };
    }
  },
});
