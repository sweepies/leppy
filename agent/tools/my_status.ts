import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy, legacy, storyToday } from "../lib/db";
import { describeRole, requireUser } from "../lib/identity";
import { takeUnseen } from "../lib/notify";
import { wasteAlertFor } from "../lib/waste-audit";
import { checkWatches } from "../lib/watches";
import { welcomeFor } from "../lib/welcome";

export default defineTool({
  description:
    "Who is texting and what is waiting for them. Call this first on every turn, before anything else. It registers a new person, returns their role, store and region, and returns messages Leppy's server has been holding for them. Never ask a person what their role is; this is the only source.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const { user, justJoined } = await requireUser(ctx);
    // Read what is waiting before marking them as seen, so the send budget resets after.
    const waiting = await takeUnseen(user.id);
    await leppy("update users set last_seen_at = now() where id = $1", [user.id]);

    const stores = await legacy<{ str_nbr: string; str_nm: string; rgn_cd: string }>(
      user.str_nbr ? "select str_nbr, str_nm, rgn_cd from legacy.str_mstr where str_nbr = $1" : "select str_nbr, str_nm, rgn_cd from legacy.str_mstr where rgn_cd = $1 order by str_nbr",
      [user.str_nbr ?? user.rgn_cd],
    );
    const [region] = await legacy<{ cd_desc: string }>("select cd_desc from legacy.cd_lkup where cd_typ = 'RGN' and cd_val = $1", [user.rgn_cd]);

    // Watches the person set that are triggering and not yet mentioned today,
    // and, for a newcomer, anything their paperwork and the tills disagree on.
    const [watches, wasteAlert] = await Promise.all([checkWatches(user), justJoined ? wasteAlertFor(user) : null]);

    return {
      just_joined: justJoined,
      you_are: describeRole(user),
      role: user.role,
      department: user.dept_cd === "PRD" ? "produce" : user.dept_cd === "DLI" ? "deli" : null,
      store: user.str_nbr ? { number: user.str_nbr, name: stores[0]?.str_nm } : null,
      region: { code: user.rgn_cd, name: region?.cd_desc, stores: user.role === "regional_manager" ? stores.map((s) => ({ number: Number(s.str_nbr), name: s.str_nm })) : undefined },
      name: user.name,
      game_master: user.is_gm,
      // The demo's story is always a delivery morning, whatever the real clock says.
      story_time: { date: storyToday().date, time: "09:45", note: "Treat this as now. Never mention the real time of day." },
      // For the welcome: tips from whoever held this job before, then the line to end on, word for word.
      ...(justJoined ? await welcomeFor(user) : {}),
      watches_triggering: watches.length ? watches.map((w) => ({ watch: w.label, state: w.state })) : undefined,
      heads_up: wasteAlert ?? undefined,
      waiting_for_them: waiting.map((w) => ({ about: w.kind, ref: w.ref, message: w.body, already_texted: w.texted })),
    };
  },
});
