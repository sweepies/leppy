import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { findSpareStock } from "../lib/transfers";

export default defineTool({
  description:
    "Find which nearby stores have spare stock of an item. Call it when a produce, deli or store manager is short of something or about to run out ('we got shorted on romaine', 'I need 2 cases of romaine', 'who has avocados?'), and before ask_for_transfer. Returns `you` (their own cases on hand, cases sold per day and how long that lasts, so you can say 'you have about a day left'), and `can_spare`: stores in their own region, best first, each with cases on hand, days of cover, cases_it_can_spare and someone_to_ask (false means nobody there is on Leppy, so an ask would wait). If nobody_can_spare is true, say so plainly. If the item is unclear it returns choices: ask which one. It only reads; it asks no store anything. Only for department and store managers.",
  inputSchema: z.object({
    item: z.string().min(1).max(60).describe("The item as the person said it ('romaine', 'strawberries') or an item number ('40001001')."),
    cases_wanted: z.number().int().min(1).max(999).optional().describe("How many cases they need, if they said."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await findSpareStock(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("find_spare_stock failed:", e);
      return { ok: false, problem: "The stock figures could not be read just now. Try once more; if it fails again, say the figures are unavailable." };
    }
  },
});
