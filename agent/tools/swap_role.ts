import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy } from "../lib/db";
import { describeRole, requireUser, type User } from "../lib/identity";
import { welcomeFor } from "../lib/welcome";
import get_briefing from "./get_briefing";

export default defineTool({
  description:
    "Deal the person a different role in the demo. Use when they say 'swap', or ask to be a specific role ('make me a regional manager', 'I want to try deli'). A regional manager looks after one department across a region: use produce_regional_manager or deli_regional_manager when they name the department, or when they are swapping to see the other side of something they just did (a produce claim they filed is approved by the produce regional manager), and regional_manager only when neither applies. It returns everything the welcome to the new role needs: who they are now, their `briefing`, `store_tips`, and the `try_this` line to end on. If `now` is the same as `was`, nothing changed: say so.",
  inputSchema: z.object({
    want: z.enum(["any", "regional_manager", "produce_regional_manager", "deli_regional_manager", "store_manager", "produce_manager", "deli_manager"]).default("any").describe("The role they asked for, or 'any' for a different one."),
  }),
  async execute({ want }, ctx) {
    const { user } = await requireUser(ctx);
    // "regional_manager" alone is either department's: claim_slot gives the emptiest.
    const role = want === "any" ? null : want === "produce_manager" || want === "deli_manager" ? "dept_manager" : want.endsWith("regional_manager") ? "regional_manager" : want;
    const dept = want.startsWith("produce_") ? "PRD" : want.startsWith("deli_") ? "DLI" : null;
    const [next] = await leppy<User>("select * from claim_slot($1, $2, $3, $4)", [user.org_id, user.phone, role, dept]);
    // The welcome to the new role ends with the same line a newcomer gets.
    // get_briefing reads the person from the database, so it sees the new role.
    const [welcome, briefing] = await Promise.all([welcomeFor(next!), get_briefing.execute({}, ctx)]);
    return { was: describeRole(user), now: describeRole(next!), ...welcome, briefing };
  },
});
