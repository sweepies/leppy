import { defineEval } from "eve/evals";
import { called, expect, noInternalWords } from "./lib/checks";
import { sql } from "./lib/db";
import { as } from "./lib/people";

// EXPECTED TO FAIL against production until the deploy that ships
// agent/tools/remind_me.ts (uncommitted at the time of writing).
export default defineEval({
  description: "[fails until remind_me is deployed] \"Remind me in 2 minutes to check the cooler\" sets a 2-minute reminder.",
  tags: ["next-deploy"],
  async test(t) {
    const pat = await as(t, "produce");
    await sql("delete from reminders where user_id = $1", [pat.userId]);
    try {
      const turn = await pat.say("remind me in 2 minutes to check the cooler");
      t.succeeded();
      expect(t, called(turn, "remind_me", (i) => Number(i.in_minutes) === 2), "remind_me was called for 2 minutes");
      const reminders = await sql<{ body: string }>("select body from reminders where user_id = $1 and sent_at is null", [pat.userId]);
      expect(t, reminders.length === 1 && /cooler/i.test(reminders[0]!.body), `one reminder about the cooler is on record (found ${reminders.length})`);
      noInternalWords(t, turn);
    } finally {
      // Gone before it comes due, so nothing is texted to the test phone.
      await sql("delete from reminders where user_id = $1", [pat.userId]);
    }
  },
});
