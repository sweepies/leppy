import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { answerPolicyCheck } from "../lib/policies";

export default defineTool({
  description:
    "Record a person's reply to a policy change. Two uses. (1) They reply \"got it\", \"ok\", \"read it\", \"understood\" to a message that began 'Policy change from': call with acknowledge true. It records that they have read every policy change sent to them. Result 'nothing_waiting' means no policy change is open for them: if they were answering an instruction, use mark_directive instead. (2) They answer a message that began 'Quick check on the ... change:', or send a short answer to a question you did not ask (\"the 2pm walk\", \"40%\", \"within 24 hours\"): call with `answer` set to their own words and nothing else. The result 'compare' gives you the question and the correct answer; decide whether their answer means the same thing, then call again with the same answer, the change_id and matches true or false. Only that second call records it. Then tell them: right, in a few words; or, kindly, that it is not quite that, with the correct answer and the section to read from `say`. One answer per person per change: 'already_answered' means nothing changed, say so. 'nothing_waiting' on an answer means no check question is open, so treat their message as an ordinary one.",
  inputSchema: z.object({
    acknowledge: z.boolean().optional().describe("True when they reply got it / ok / read it to a 'Policy change from' message."),
    answer: z.string().max(300).optional().describe("Their answer to the check question, in their own words exactly as they wrote it."),
    matches: z.boolean().optional().describe("Second call only, after the result 'compare': true if their answer means the same as the correct answer, false if not."),
    change_id: z.number().int().optional().describe("Second call only: the change_id from the 'compare' result."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    if (!input.acknowledge && !input.answer) return { ok: false, problem: "Pass acknowledge true for 'got it', or answer with the person's words for a check question." };
    try {
      return await answerPolicyCheck(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "That could not be saved just now. Try once more." };
    }
  },
});
