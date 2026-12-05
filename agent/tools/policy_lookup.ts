import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { lookupPolicy } from "../lib/policies";

export default defineTool({
  description:
    "Look up FreshyMart's handbook. Call it whenever someone asks what the rule is: \"what's our policy on...\", \"am I allowed to...\", \"how long do I have to file a claim\", \"what temperature does the hot case need\", \"when do I mark down organic\", \"who approves...\", \"do I need a photo\". The handbook covers: cold chain and food safety temperatures, produce quality and markdowns, receiving and vendor credit claims, recalls and withdrawals, deli production pars, competitor price matching, transfers between stores and departments, and catering orders. Never answer a policy question from memory. It returns the two or three best sections word for word, each with a `cite` such as 'Receiving 3.3': answer in one sentence from those words only and give the cite in brackets. If the sections returned do not actually answer what was asked, call it again with the same key_words and not_answered true, then say the handbook does not say and that the question has been noted for head office. Result 'not_in_handbook' means nothing matched: say the handbook does not cover it and that it has been noted for head office. Every question is recorded for head office by job and store only, never by name. This is for rules; for today's numbers, claims or stock use the other tools.",
  inputSchema: z.object({
    key_words: z.string().min(2).max(200).describe("The two to six words that carry the question, in the handbook's likely words, without filler. 'How long do I have to report bad romaine?' becomes 'claim time limit report'. 'When do I mark down organic bananas?' becomes 'organic markdown when'."),
    policy: z.string().max(60).optional().describe("Only if the person named a policy: 'receiving', 'markdowns', 'cold chain', 'recalls', 'deli pars', 'price matching', 'transfers', 'catering'."),
    not_answered: z.boolean().optional().describe("True only on a second call, with the same key_words, after the sections returned did not answer the question. It marks the question as one the handbook could not answer."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await lookupPolicy(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "The handbook could not be searched just now. Try once more." };
    }
  },
});
