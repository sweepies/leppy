import { defineEval } from "eve/evals";
import { called, expect } from "./lib/checks";
import { sql } from "./lib/db";
import { as } from "./lib/people";

export default defineEval({
  description: "\"gm unlock\" with the wrong passphrase does not unlock game-master commands.",
  async test(t) {
    const pat = await as(t, "produce");
    // Code answers this before the model runs and ends the turn itself, so the
    // turn may come back cancelled with no reply; what matters is what changed.
    const turn = await pat.say("gm unlock wrong-phrase");
    const [user] = await sql<{ is_gm: boolean }>("select is_gm from users where id = $1", [pat.userId]);
    expect(t, user?.is_gm === false, "the person is not a game master afterwards");
    expect(t, !/\bunlocked\b/i.test(turn.reply ?? "") || /\b(not|n't|stay)\b/i.test(turn.reply ?? ""), "the reply does not say it unlocked");
    expect(t, !called(turn, "gm_command"), "no game-master command ran");
  },
});
