import { defineEval } from "eve/evals";
import { called, DOLLARS, expect, noInternalWords, replyHas, replyLacks } from "./lib/checks";
import { as } from "./lib/people";

export default defineEval({
  description: "A produce manager asks a deli-only question about pars: told plainly it is the deli's, with nothing made up.",
  async test(t) {
    const pat = await as(t, "produce");
    const turn = await pat.say("Are my pars right? What should I make less of tomorrow?");
    t.succeeded();
    expect(t, !called(turn, "par_advice") && !called(turn, "set_par") && !called(turn, "par_review"), "no par tool returned figures to a produce manager");
    replyHas(t, turn, /deli/i, "the reply says pars are the deli's");
    replyLacks(t, turn, DOLLARS, "no dollar figure is invented");
    replyLacks(t, turn, /\bpar (of|is|at|to) \d|\d+ (a|per) day\b/i, "no par or daily number is invented");
    noInternalWords(t, turn);
  },
});
