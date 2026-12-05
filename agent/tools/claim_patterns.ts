import { defineTool } from "eve/tools";
import { z } from "zod";
import { claimPatterns } from "../lib/claims";
import { NotAllowed, requireUser } from "../lib/identity";

export default defineTool({
  description:
    "Find what recent vendor credit claims have in common: the same vendor's item claimed by two or more stores. For a regional manager it covers their own department's claims in their region; for a game master, every region and both departments. Each pattern has the stores, cases, dollars, and whether that item's spoilage per store per day rose in the last 7 days against the 3 weeks before. Call it when a regional manager asks what the claims have in common, whether something is a pattern, or what is going on with a vendor or item. Returns an empty list when no item was claimed by two stores.",
  inputSchema: z.object({
    days: z.number().int().min(1).max(60).default(7).describe("How many days back to look. Default 7."),
  }),
  async execute({ days }, ctx) {
    const { user } = await requireUser(ctx);
    if (user.role !== "regional_manager" && !user.is_gm) throw new NotAllowed("Only a regional manager can look across stores for claim patterns.");
    // A regional manager sees their own region even when they are also a game master.
    const rgn = user.role === "regional_manager" ? user.rgn_cd : null;
    const dept = user.role === "regional_manager" ? user.dept_cd : null;
    try {
      const patterns = await claimPatterns(user.org_id, rgn, days, dept);
      return {
        ok: true,
        scope: rgn ? `${dept === "DLI" ? "deli" : "produce"} claims in region ${rgn}` : "all regions",
        days,
        count: patterns.length,
        patterns: patterns.map((p) => ({ vendor: p.vendor, item: p.item, stores: p.stores, claims: p.claims, cases: p.cases, dollars: p.dollars, spoilage_dollars: p.spoilage, in_words: p.sentence })),
        note: patterns.length ? undefined : `No vendor item was claimed by two or more stores in the last ${days} days.`,
      };
    } catch {
      return { ok: false, problem: "The claims could not be compared just now. Try again in a moment." };
    }
  },
});
