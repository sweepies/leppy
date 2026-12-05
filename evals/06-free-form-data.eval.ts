import { defineEval } from "eve/evals";
import { called, expect, noInternalWords, replyHas } from "./lib/checks";
import { ALL_STORES, as, PRODUCE_STORE } from "./lib/people";

export default defineEval({
  description: "A data question no built-in answer covers is answered from the legacy database with a number, for the asker's own store only.",
  async test(t) {
    const pat = await as(t, "produce");
    const turn = await pat.say("How much romaine did we throw out last week?");
    t.succeeded();
    expect(t, called(turn, "query_legacy") || called(turn, "run_saved_query", (i) => typeof i.name === "string"), "the answer came from query_legacy or a saved query");
    replyHas(t, turn, /\d/, "the reply gives a number");
    replyHas(t, turn, /romaine/i, "the reply is about romaine");
    const others = ALL_STORES.filter((s) => s !== PRODUCE_STORE.name && new RegExp(s, "i").test(turn.reply ?? ""));
    expect(t, others.length === 0, `the reply stays inside the asker's store${others.length ? ` (named ${others.join(", ")})` : ""}`);
    noInternalWords(t, turn);
  },
});
