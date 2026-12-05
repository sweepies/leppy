import { defineTool } from "eve/tools";
import { z } from "zod";
import { myDirectives } from "../lib/directives";
import { requireUser } from "../lib/identity";

export default defineTool({
  description:
    "The instructions (tasks, goals, policies) addressed to this person right now from their regional manager or head office, oldest first, each with a directive_id and the person's own status: not answered, seen, or done. Call it when someone asks what they have to do, what their manager wants, or what is open, and when welcoming someone to a new role. Needs no input.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await myDirectives(user);
    } catch {
      return { ok: false, problem: "The instructions could not be read just now. Try again in a moment." };
    }
  },
});
