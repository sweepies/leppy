import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { answerParRequest } from "../lib/pars";

export default defineTool({
  description:
    "For a deli manager or store manager: answer their regional manager's request to change a par. A notice that says \"Your regional manager is asking you to change the ... par\" or \"As store manager, reply yes to change it\" is such a request. \"Yes\", \"ok\", \"do it\" means answer yes, which changes the par in their name. \"No\" needs their reason first: ask for it, then answer no with it as the note. The first answer from the store wins.",
  inputSchema: z.object({
    request_id: z.number().int().optional().describe("The request, if known."),
    the_only_open_one: z.boolean().optional().describe("Use when they just say yes or no and one request is waiting."),
    answer: z.enum(["yes", "no"]),
    note: z.string().optional().describe("Their reason. Required for no."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => answerParRequest(user, input));
  },
});
