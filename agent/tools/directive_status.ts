import { defineTool } from "eve/tools";
import { z } from "zod";
import { directiveStatus } from "../lib/directives";
import { NotAllowed, requireUser } from "../lib/identity";

export default defineTool({
  description:
    "The live roll-up of an instruction that was sent down: who is in its audience right now, who is done, who has seen it but not finished, and who has not responded, grouped by store, with counts and a one-line summary. Call it when a regional manager asks who has done it, how the recall is going, or who has not answered. Use latest true for the most recent instruction they sent, or a directive_id. Works for the sender, the regional manager of that region whose department it was sent to, or a game master.",
  inputSchema: z.object({
    directive_id: z.number().int().optional().describe("The instruction to report on."),
    latest: z.boolean().optional().describe("True for the most recent instruction this person sent or can see. This is the default when no id is given."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await directiveStatus(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "The roll-up could not be read just now. Try again in a moment." };
    }
  },
});
