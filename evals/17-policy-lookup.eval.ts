import { defineEval } from "eve/evals";
import { called, expect, noInternalWords, replyHas } from "./lib/checks";
import { sql } from "./lib/db";
import { as, PRODUCE_STORE } from "./lib/people";

// EXPECTED TO FAIL against production until the deploy that ships
// agent/tools/policy_lookup.ts (uncommitted at the time of writing).
export default defineEval({
  description: "[fails until policy_lookup is deployed] A handbook question is answered from the handbook and cites the section.",
  tags: ["next-deploy"],
  async test(t) {
    const pat = await as(t, "produce");
    const [{ started }] = await sql<{ started: string }>("select now() as started");
    try {
      const turn = await pat.say("what's our policy on marking down organic produce?");
      t.succeeded();
      expect(t, called(turn, "policy_lookup"), "policy_lookup was called and completed");
      replyHas(t, turn, /\b(section|§)\s*\d|\b\d+\.\d+\b/i, "the reply cites a handbook section");
      replyHas(t, turn, /organic|mark(ed|ing)? ?down/i, "the reply is about marking down organic produce");
      noInternalWords(t, turn);
    } finally {
      // The handbook keeps a tally of what was asked; this question is not a real one.
      await sql("delete from policy_questions where asked_at >= $1 and role = 'dept_manager' and dept_cd = 'PRD' and str_nbr = $2", [started, PRODUCE_STORE.number]);
    }
  },
});
