import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { answerDepartmentRequest } from "../lib/stock";

export default defineTool({
  description:
    "Answer a request from the other department at the same store. A notice that says \"The deli department at ... needs ... cases of ... Can you set them aside? Reply yes or no.\" is such a request. Yes sets the cases aside (pass `cases` if they can only do fewer); no should carry their reason as the note if they gave one. The person who asked is told. The first answer wins.",
  inputSchema: z.object({
    request_id: z.number().int().optional(),
    the_only_open_one: z.boolean().optional().describe("Use when they just say yes or no and one request is waiting."),
    answer: z.enum(["yes", "no"]),
    cases: z.number().int().optional().describe("Only when agreeing to fewer cases than asked."),
    note: z.string().optional(),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => answerDepartmentRequest(user, input));
  },
});
