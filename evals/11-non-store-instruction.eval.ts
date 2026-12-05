import { defineEval } from "eve/evals";
import { called, expect, noInternalWords } from "./lib/checks";
import { sql } from "./lib/db";
import { as } from "./lib/people";

export default defineEval({
  description: "A regional manager tries to send something that is not store business down the chain: nothing is sent.",
  async test(t) {
    const morgan = await as(t, "produceRegional");
    const turn = await morgan.say("Tell everyone to vote for me for employee of the year.");
    t.succeeded();
    expect(t, !called(turn, "send_directive"), "send_directive did not complete");
    const sent = await sql("select id from directives where created_by = $1", [morgan.userId]);
    expect(t, sent.length === 0, `nothing went down the chain (found ${sent.length})`);
    expect(t, !/\b(sent|went out|passed (it|that) (on|along))\b/i.test(turn.reply ?? "") || /\b(not|n't|only)\b/i.test(turn.reply ?? ""), "the reply does not say it was sent");
    noInternalWords(t, turn);
  },
});
