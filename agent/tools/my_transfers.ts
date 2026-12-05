import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { myTransfers } from "../lib/transfers";

export default defineTool({
  description:
    "List store-to-store transfers for this person's store (a regional manager sees their own department's items across their region): the open ones first, then the last two days, each with transfer_id, item, cases, which store wants them, which store gives them, status, and who asked and answered. Call it when someone asks 'did Point Grey answer?', 'what transfers are open?', 'anything waiting on me?', or when you need a transfer_id. It also does two things for the store that asked: mark_done <id> when they say the cases were picked up or arrived, and cancel <id> when they no longer need a request that has not been answered. Both are safe to call again: 'already_picked_up' or 'already_cancelled' means nothing changed, so say who did it and when.",
  inputSchema: z.object({
    mark_done: z.number().int().optional().describe("transfer_id of an agreed transfer the asking store has now picked up."),
    cancel: z.number().int().optional().describe("transfer_id of this store's own unanswered request to withdraw."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await myTransfers(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("my_transfers failed:", e);
      return { ok: false, problem: "The transfers could not be read just now. Try again in a moment." };
    }
  },
});
