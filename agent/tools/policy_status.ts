import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { policyStatus } from "../lib/policies";

export default defineTool({
  description:
    "Two things for a regional manager or game master. (1) With `change` left out: what people have been ASKING the handbook in the last day in their department: the most-asked sections, how many different people asked, where the handbook did not say, and what is not in the handbook at all. Call it for \"what are my stores asking about?\", \"what's unclear?\", \"any questions about the policies?\", \"where is the handbook confusing?\". Lead with the `summary`, then one or two of the `say` lines. These are counts by job only: never say or guess who asked. (2) With `change` set ('latest', or words naming it such as 'markdown' or '2.5'): where a policy change they announced stands: who has acknowledged and who has not, by store, and how the check question went (how many answered, how many got it right, and the wrong answers given, which shows whether the wording is unclear). Call it for \"who's read the markdown change?\", \"did they get it?\", \"how did the check question go?\". Lead with the `summary`, then name the stores not yet acknowledged. A regional manager sees their own department only. For a department or store manager it returns the policy changes sent to them and which still wait for their 'got it': call it for \"any policy changes I've missed?\".",
  inputSchema: z.object({
    change: z.string().max(80).optional().describe("Leave out for what people have been asking. 'latest' for the most recent change announced, or a few words naming one: 'markdown', 'receiving 3.3', 'organic'."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await policyStatus(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "That could not be read just now. Try once more." };
    }
  },
});
