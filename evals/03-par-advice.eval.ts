import { defineEval } from "eve/evals";
import { called, DOLLARS, expect, noInternalWords, replyHas } from "./lib/checks";
import { as } from "./lib/people";

export default defineEval({
  description: "A deli manager asks what to make less of: par advice with a par, a sold figure and dollars per month.",
  async test(t) {
    const dee = await as(t, "deli");
    const turn = await dee.say("What should I make less of?");
    t.succeeded();
    expect(t, called(turn, "par_advice"), "par_advice was called and completed");
    replyHas(t, turn, /\bpar\b[^.]*\d|\d[^.]*\bpar\b/i, "the reply gives a par as a number");
    replyHas(t, turn, /\b(sold|sells?|selling)\b[^.]*\d|\d[^.]*\b(sold|sells?|selling)\b/i, "the reply gives a sold figure");
    replyHas(t, turn, DOLLARS, "the reply gives dollars");
    replyHas(t, turn, /month/i, "the dollars are per month");
    replyHas(t, turn, /turkey club/i, "it names the item costing the most at this store, the turkey club");
    noInternalWords(t, turn);
  },
});
