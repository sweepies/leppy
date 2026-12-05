import { defineTool } from "eve/tools";
import { z } from "zod";
import { claimView, deptName, loadClaims, waitingSummary } from "../lib/claims";
import { requireUser } from "../lib/identity";

const STATUS = { waiting: "pending_rm", approved: "sent", denied: "denied" } as const;

export default defineTool({
  description:
    "List vendor credit claims. For a regional manager: their own department's claims waiting for their approval in their region, oldest first, each with claim_id, store, vendor, lines, dollar total and how long it has waited, plus a one-line summary such as '4 waiting, 3 are romaine, $392'. For a store or department manager: their own store's claims with status and who decided. Call it when someone asks what is waiting, what needs approving, or what happened to their claim, and before decide_claim when you do not know the claim_id. Needs no input.",
  inputSchema: z.object({
    status: z.enum(["waiting", "approved", "denied", "all"]).optional().describe("Only claims in this state. Default: waiting for a regional manager, all for a store or department manager."),
  }),
  async execute({ status }, ctx) {
    const { user } = await requireUser(ctx);
    const regional = user.role === "regional_manager";
    const wanted = status ?? (regional ? "waiting" : "all");
    const where = ["c.org_id = $1"];
    const params: unknown[] = [user.org_id];
    if (regional) {
      // A regional manager sees their own department's claims across the region.
      params.push(user.rgn_cd);
      where.push(`c.rgn_cd = $${params.length}`);
      params.push(user.dept_cd);
      where.push(`c.dept_cd = $${params.length}`);
    } else {
      params.push(user.str_nbr);
      where.push(`c.str_nbr = $${params.length}`);
      // A department manager sees their own department's claims.
      if (user.role === "dept_manager") {
        params.push(user.dept_cd);
        where.push(`c.dept_cd = $${params.length}`);
      }
    }
    if (wanted !== "all") {
      params.push(STATUS[wanted]);
      where.push(wanted === "approved" ? `c.status in ($${params.length}, 'credited')` : `c.status = $${params.length}`);
    }
    try {
      // Waiting claims read oldest first; a history reads newest first.
      const claims = await loadClaims(where.join(" and "), params, wanted === "waiting" ? "order by c.submitted_at limit 40" : "order by c.submitted_at desc limit 40");
      const waiting = claims.filter((c) => c.status === "pending_rm");
      return {
        ok: true,
        scope: regional ? `${deptName(user.dept_cd)} claims in region ${user.rgn_cd}` : `store ${user.str_nbr}${user.role === "dept_manager" ? `, ${user.dept_cd === "PRD" ? "produce" : "deli"}` : ""}`,
        showing: wanted,
        summary: wanted === "waiting" || waiting.length ? waitingSummary(waiting) : `${claims.length} ${claims.length === 1 ? "claim" : "claims"}, none waiting`,
        count: claims.length,
        claims: await Promise.all(claims.map(claimView)),
      };
    } catch {
      return { ok: false, problem: "The claims could not be read just now. Try again in a moment." };
    }
  },
});
