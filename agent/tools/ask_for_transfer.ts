import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { askForTransfer } from "../lib/transfers";

export default defineTool({
  description:
    "Ask another store in the same region to spare cases of an item for an internal transfer. Call it only after find_spare_stock named a store that can spare it AND the person said yes, ask them. It saves the request and texts the other store's department manager and store manager a finished message asking yes or no; `say` is what to tell the person. The answer comes back to this person later by text. Safe to call again: result 'already_asked' means the same request is already out and nothing changed, so tell them who asked and when instead of saying it was sent again. It refuses a store in another region, more cases than that store can spare (the problem gives the most it can spare), and a fourth request while three are waiting. Only for department and store managers.",
  inputSchema: z.object({
    item: z.string().min(1).max(60).describe("The item, as a word ('romaine') or the itm_nbr from find_spare_stock."),
    cases: z.number().int().min(1).max(999).describe("Whole cases to ask for. No more than cases_it_can_spare."),
    from_store: z.coerce.string().min(1).max(40).describe("The store to ask: its number ('14') or name ('Point Grey'), from find_spare_stock."),
    reason: z.enum(["short_delivery", "bad_product", "selling_fast"]).optional().describe("Why they are short, if they said: the delivery came short, the product was bad, or it is selling faster than usual. Leave out if unknown."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await askForTransfer(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("ask_for_transfer failed:", e);
      return { ok: false, problem: "The request could not be saved just now. Call my_transfers to see whether it went out before trying again." };
    }
  },
});
