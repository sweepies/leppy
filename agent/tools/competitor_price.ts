import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { reportCompetitorPrice } from "../lib/price-scout";

export default defineTool({
  description:
    "Report a competitor's shelf price that a department or store manager saw, such as 'Whole Foods has romaine 3ct at 3.49'. Call it as soon as you have the competitor's name, the item and their price; do not work out margins yourself. It finds the item, compares with our price and cost, and returns our_price, their_price, gap, margin_now_pct, margin_if_matched_pct and weekly_dollars_if_matched (margin given up each week across the region if we matched). It saves the report and sends it to the regional manager for the item's department, who decides to match or hold; tell the person it went to them and the one or two numbers that matter. Results to handle: result 'repeat' means this exact price was already reported (say who and when, and that nothing new was sent); 'price_changed' means it corrected the open report; a problem with choices means the item was unclear, so ask which one and call again with its itm_nbr; needs_confirmation means the price looks wrong, so ask the person to confirm it and call again with confirmed true only if they do. A department manager can only report items in their own department. It never changes our price.",
  inputSchema: z.object({
    competitor: z.string().min(2).max(40).describe("The competitor's name as the person said it, properly capitalised: 'Whole Foods', 'Save-On-Foods'."),
    item: z.string().min(2).max(60).describe("The item by name as the person said it ('romaine 3ct', 'bananas'), or its itm_nbr as digits after they picked from choices."),
    their_price: z.number().positive().max(10000).describe("The competitor's price in dollars for the same selling unit as ours: each, or per pound for items sold by weight. 3.49, not '3.49/lb'."),
    photo_attachment_id: z.string().max(200).optional().describe("The attachment id of a photo of the competitor's shelf tag, if they sent one. Kept as a reference only."),
    confirmed: z.boolean().optional().describe("True only after the tool asked for confirmation of an unusual price and the person confirmed it."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await reportCompetitorPrice(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("competitor_price failed:", e);
      return { ok: false, problem: "The price report could not be saved just now. Call price_reports to see whether it is there before trying again." };
    }
  },
});
