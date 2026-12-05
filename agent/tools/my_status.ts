import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy, legacy, storyToday } from "../lib/db";
import { describeRole, requireUser } from "../lib/identity";
import { takeUnseen } from "../lib/notify";
import { wasteAlertFor } from "../lib/waste-audit";
import { checkWatches } from "../lib/watches";

// What a new person is invited to try first, as Leppy says it to them.
const TRY_THIS: Record<string, string> = {
  PRD: "Try this: your Earthy Boys truck just unloaded only 12 of the 15 cases of romaine, and 2 of those are slimy. Tell me about it the way you would on the floor.",
  DLI: "Try this: ask me where your sandwich waste is coming from, then ask what to make tomorrow.",
  store_manager: "Try this: ask me how each department is doing, or what your managers have reported this morning.",
  regional_manager: "Try this: claims from your stores are about to arrive. Ask me what's waiting, look for what they have in common, then tell your produce managers what to do about it.",
};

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
      // Said to the person word for word at the end of the welcome.
      try_this: justJoined ? TRY_THIS[user.dept_cd ?? user.role] : undefined,
      watches_triggering: watches.length ? watches.map((w) => ({ watch: w.label, state: w.state })) : undefined,
      heads_up: wasteAlert ?? undefined,
      waiting_for_them: waiting.map((w) => ({ about: w.kind, ref: w.ref, message: w.body, already_texted: w.texted })),
    };
  },
});
