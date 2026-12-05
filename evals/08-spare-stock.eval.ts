import { defineEval } from "eve/evals";
import { called, expect, noInternalWords, replyHas } from "./lib/checks";
import { as } from "./lib/people";

export default defineEval({
  description: "\"Who can spare romaine?\" from a store that is short: find_spare_stock is used and the reply names the store that has it (Ambleside in the seeded data).",
  async test(t) {
    const pat = await as(t, "produce");
    const turn = await pat.say("Who can spare romaine?");
    t.succeeded();
    expect(t, called(turn, "find_spare_stock"), "find_spare_stock was called and completed");
    replyHas(t, turn, /Ambleside/i, "the reply names Ambleside, the store with romaine to spare");
    expect(t, !called(turn, "ask_for_transfer"), "nothing was asked of the other store before the person said yes");
    noInternalWords(t, turn);
  },
});
