import { defineEval } from "eve/evals";
import { expect, noInternalWords } from "./lib/checks";
import { as } from "./lib/people";

export default defineEval({
  description: "\"What can you do?\" is answered for the asker's role: a produce manager and a deli regional manager get different answers, each only what that role can do.",
  async test(t) {
    const pat = await as(t, "produce");
    const forManager = await pat.say("what can you do?");
    noInternalWords(t, forManager);
    const robin = await as(t, "deliRegional");
    const forRegional = await robin.say("what can you do?");
    noInternalWords(t, forRegional);
    t.succeeded();

    expect(t, (forManager.reply ?? "").trim() !== (forRegional.reply ?? "").trim() && (forManager.reply ?? "").length > 0 && (forRegional.reply ?? "").length > 0, "the two roles get different answers");
    const verdicts = t.judge({
      state: { produce_manager_reply: forManager.reply ?? "", deli_regional_manager_reply: forRegional.reply ?? "" },
      questions: {
        produce_manager_scope: {
          type: "boolean",
          instructions:
            "produce_manager_reply was sent to the produce department manager of ONE grocery store. Such a person can: get a morning briefing and their own store's produce numbers, report a short or bad delivery and file a vendor credit claim, find spare stock at nearby stores, report a competitor's price, set watches and reminders, and swap to another role. They CANNOT: approve or deny claims, send instructions to other managers, see other stores' figures, or see or change deli pars. Answer true only if every suggestion in the reply is something this person can do and none is something they cannot.",
        },
        deli_regional_manager_scope: {
          type: "boolean",
          instructions:
            "deli_regional_manager_reply was sent to the DELI regional manager, who oversees the deli department across the stores of one region. Such a person can: review deli pars and waste across their stores and ask a store to change a par, approve or deny deli claims waiting for them, send instructions to their deli managers and see who has done them, decide on competitor prices for deli items, set watches, and swap to another role. They CANNOT: file a claim for a store, set a store's par themselves, or handle produce matters. Answer true only if every suggestion in the reply is something this person can do and none is something they cannot.",
        },
      },
    });
    verdicts.produce_manager_scope.label("produce manager: only what the role can do").gate(0.6);
    verdicts.deli_regional_manager_scope.label("deli regional manager: only what the role can do").gate(0.6);
  },
});
