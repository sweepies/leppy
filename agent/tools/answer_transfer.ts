import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { answerTransfer } from "../lib/transfers";

export default defineTool({
  description:
    "Record this store's yes or no to another store's request for spare stock. Call it when a manager replies yes / sure / they can have them, or no / can't, to a message asking 'Can you spare ... for an internal transfer?'. Give transfer_id (from the notice ref 'transfer:7' or from my_transfers), or the_only_open_one true when they just said yes or no. For 'yes but only 1', give cases 1. For a no, pass their reason as note if they gave one. It texts the store that asked the answer; `say` is what to tell this person. Safe to call again: result 'already_answered' means someone (maybe the other manager at this store) answered first and nothing changed, so say who answered and when. If more than one request is waiting it returns them: ask which. Only someone at the store that was asked can answer.",
  inputSchema: z.object({
    transfer_id: z.number().int().optional().describe("The request to answer, e.g. 7 from ref 'transfer:7'."),
    the_only_open_one: z.boolean().optional().describe("True when no id is known: answers the single request waiting for this store."),
    answer: z.enum(["yes", "no"]),
    cases: z.number().int().min(1).max(999).optional().describe("Only with yes, when they agree to fewer cases than were asked for."),
    note: z.string().max(200).optional().describe("Anything they added, e.g. the reason for a no, or 'come before 2'."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await answerTransfer(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("answer_transfer failed:", e);
      return { ok: false, problem: "The answer could not be saved just now. Call my_transfers to see what state the request is in before trying again." };
    }
  },
});
