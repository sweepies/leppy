import { leppy, storyToday } from "./db";
import { demoOrgId, type User } from "./identity";
import { notifyUser } from "./notify";
import { escalateStaleParRequests } from "./pars";
import { tickPolicyChecks } from "./policies";
import { tickReminders } from "./reminders";
import { checkWatches } from "./watches";

// The clock for watches. A tick checks each person's watches and texts them
// about any that is tripping and that they have not been told about today.
// No model is involved: the text is the watch's own sentence.
//
// Vercel's Hobby plan only allows a scheduled job once a day, so the tick is
// driven two ways instead: every message anyone sends Leppy (agent/hooks), and
// a public GET /tick that anything can call once a minute. Whoever calls, the
// work runs at most once every 55 seconds.

async function due(): Promise<boolean> {
  const rows = await leppy(
    `insert into settings (org_id, key, value) values ($1, 'watch_clock', 'true'::jsonb)
     on conflict (org_id, key) do update set updated_at = now()
       where settings.updated_at < now() - interval '55 seconds'
     returning 1`,
    [await demoOrgId()],
  );
  return rows.length > 0;
}

/** Run the clock if it has not run in the last minute. Never throws. */
export async function tickWatches(): Promise<{ ran: boolean; texted: number }> {
  // Reminders are due to the second, and sending one is a single cheap update,
  // so they go out on every tick rather than once a minute.
  await tickReminders();
  try {
    if (!(await due())) return { ran: false, texted: 0 };
    let texted = 0;
    const owners = await leppy<User>(
      "select u.* from users u where not u.is_bot and exists (select 1 from watches w where w.owner_id = u.id and w.active)",
    );
    for (const owner of owners) {
      // checkWatches marks each watch it returns as told, so it comes back once a day at most.
      for (const hit of await checkWatches(owner)) {
        const res = await notifyUser(owner.id, {
          kind: "watch",
          ref: `watch:${hit.id}:${storyToday().date}`,
          body: `Your watch "${hit.label}" just tripped. ${hit.state} Text me if you want to do something about it.`,
        });
        if (res.texted) texted++;
      }
    }
    // The same tick moves par requests along: one the deli manager has sat on goes to the store manager.
    await escalateStaleParRequests();
    // And asks the check question of anyone who acknowledged a policy change a couple of minutes ago.
    await tickPolicyChecks();
    return { ran: true, texted };
  } catch (e) {
    console.error("watch clock failed:", e);
    return { ran: false, texted: 0 };
  }
}
