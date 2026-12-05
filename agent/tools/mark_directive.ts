import { defineTool } from "eve/tools";
import { z } from "zod";
import { markDirective } from "../lib/directives";
import { NotAllowed, requireUser } from "../lib/identity";

export default defineTool({
  description:
    "Record this person's answer to an instruction they were sent. A notice that begins 'From your regional manager' or 'From head office' is such an instruction. Call it with status 'done' when they reply done, finished, pulled it, all set; with status 'seen' when they reply got it, ok, will do. Give the directive_id from the notice or from my_directives, or the_only_open_one true when they just say 'done' and you do not know the id. Safe to call again: result 'already_done' means it was recorded earlier and nothing changed, so tell them it was already marked done and when. If more than one instruction is open the problem lists them; ask which one. A person can only mark instructions addressed to them.",
  inputSchema: z.object({
    directive_id: z.number().int().optional().describe("The instruction to mark, e.g. 3 from ref 'directive:3'."),
    the_only_open_one: z.boolean().optional().describe("True when no id is known: marks the single open instruction."),
    status: z.enum(["seen", "done"]),
    note: z.string().max(200).optional().describe("Anything they added, e.g. 'pulled 6 cases, 2 already sold'."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await markDirective(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "That could not be saved just now. Try once more." };
    }
  },
});
