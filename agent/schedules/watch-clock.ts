import { defineSchedule } from "eve/schedules";
import { leppy, storyToday } from "../lib/db";
import type { User } from "../lib/identity";
import { notifyUser } from "../lib/notify";
import { checkWatches } from "../lib/watches";

// The clock for watches. Every minute it checks each person's watches and
// texts them about any that is tripping and that they have not been told
// about today. No model is involved: the text is the watch's own sentence.

async function tick(): Promise<void> {
  const owners = await leppy<User>(
    "select u.* from users u where not u.is_bot and exists (select 1 from watches w where w.owner_id = u.id and w.active)",
  );
  for (const owner of owners) {
    // checkWatches marks each watch it returns as told, so it comes back once a day at most.
    for (const hit of await checkWatches(owner)) {
      const state = hit.state.replace(/^Triggering now[^.]*\.\s*/, "");
      await notifyUser(owner.id, {
        kind: "watch",
        ref: `watch:${hit.id}:${storyToday().date}`,
        body: `Your watch "${hit.label}" just tripped. ${state} Text me if you want to do something about it.`,
      });
    }
  }
}

export default defineSchedule({
  cron: "* * * * *",
  async run({ waitUntil }) {
    waitUntil(tick().catch((e) => console.error("watch clock failed:", e)));
  },
});
