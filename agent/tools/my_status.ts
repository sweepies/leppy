import { defineTool } from "eve/tools";
import { z } from "zod";
import { allStores, regionNames } from "../lib/claims";
import { storyToday } from "../lib/db";
import { describeRole, requireUser } from "../lib/identity";
import { takeUnseen } from "../lib/notify";
import { openItemsFor } from "../lib/open-items";
import { wasteAlertFor } from "../lib/waste-audit";
import { checkWatches } from "../lib/watches";
import { welcomeFor } from "../lib/welcome";
import get_briefing from "./get_briefing";

export default defineTool({
  description:
    "Register someone new, collect the messages Leppy's server is holding for the person texting, and list what is waiting on them. Call it first when 'Who is texting right now' says they are new, or when a note from your own server in this turn says messages are waiting for them, or when they ask what is open, waiting or on their list, or send a bare 'yes', 'approve it' or 'done' and you cannot tell what it answers. Returns their role, store and region; `waiting_for_them` (each held message with whether it was already texted to them); `open_for_you`: everything waiting on THIS person's yes, no, decision or 'done' in the job they hold now, whether or not they were ever told (they may have taken the job after it was asked), each with `says` (one sentence to pass on) and `reply_with` (what they text to act; the number in `ref` is the one the answering tool takes); and any of their watches that is triggering. For someone new it returns `just_joined: true` with everything the welcome needs: their `briefing`, `store_tips`, and the `try_this` line to end on.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const { user, justJoined } = await requireUser(ctx);
    // Read what is waiting before marking them as seen, so the send budget resets after.
    const waiting = await takeUnseen(user.id);

    // Watches the person set that are triggering and not yet mentioned today,
    // and everything waiting on their answer in the job they hold now.
    // A newcomer also gets what their welcome needs: their briefing, the tips and
    // first thing to try, and anything their paperwork and the tills disagree on.
    const [stores, regions, watches, wasteAlert, welcome, briefing, open] = await Promise.all([
      allStores(),
      regionNames(),
      checkWatches(user),
      justJoined ? wasteAlertFor(user) : null,
      justJoined ? welcomeFor(user) : null,
      justJoined ? get_briefing.execute({ format: "text" }, ctx) : null,
      openItemsFor(user),
    ]);
    const inRegion = [...stores.values()].filter((s) => s.rgn_cd === user.rgn_cd);
    // A message just handed over in waiting_for_them already says it: the same record is not listed twice.
    const record = (ref: string) => ref.split(":").slice(0, 2).join(":");
    const justTold = new Set(waiting.filter((w) => w.ref).map((w) => record(w.ref!)));

    return {
      just_joined: justJoined,
      you_are: describeRole(user),
      role: user.role,
      department: user.dept_cd === "PRD" ? "produce" : user.dept_cd === "DLI" ? "deli" : null,
      store: user.str_nbr ? { number: user.str_nbr, name: stores.get(Number(user.str_nbr))?.name } : null,
      region: { code: user.rgn_cd, name: regions.get(user.rgn_cd), stores: user.role === "regional_manager" ? inRegion.map((s) => ({ number: s.number, name: s.name })) : undefined },
      name: user.name,
      game_master: user.is_gm,
      // The demo's story is always a delivery morning, whatever the real clock says.
      story_time: { date: storyToday().date, time: "09:45", note: "Treat this as now. Never mention the real time of day." },
      // For the welcome: tips from whoever held this job before, then the line to end on, word for word.
      ...(welcome ?? {}),
      briefing: briefing ?? undefined,
      watches_triggering: watches.length ? watches.map((w) => ({ watch: w.label, state: w.state })) : undefined,
      heads_up: wasteAlert ?? undefined,
      waiting_for_them: waiting.map((w) => ({ about: w.kind, ref: w.ref, message: w.body, already_texted: w.texted })),
      open_for_you: open.filter((o) => !justTold.has(o.ref)),
    };
  },
});
