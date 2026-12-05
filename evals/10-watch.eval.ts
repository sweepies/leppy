import { defineEval } from "eve/evals";
import { called, expect, noInternalWords } from "./lib/checks";
import { sql } from "./lib/db";
import { as } from "./lib/people";

export default defineEval({
  description: "\"Watch italian subs and tell me if they sell out 3 days in a row\" sets a sold-out-streak watch.",
  async test(t) {
    const dee = await as(t, "deli");
    await sql("delete from watches where owner_id = $1", [dee.userId]);
    const turn = await dee.say("watch italian subs and tell me if they sell out 3 days in a row");
    t.succeeded();
    expect(t, called(turn, "watch_for", (i) => i.kind === "sold_out_streak" && Number(i.days ?? 3) === 3), "watch_for was called for a sold-out streak of 3 days");
    const watches = await sql("select id from watches where owner_id = $1", [dee.userId]);
    expect(t, watches.length === 1, `one watch is on record (found ${watches.length})`);
    noInternalWords(t, turn);
  },
});
