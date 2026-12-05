import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy } from "../lib/db";
import { clearHistoryAfterThisTurn } from "../lib/fresh-start";
import { describeRole, requireUser, type User } from "../lib/identity";
import { welcomeFor } from "../lib/welcome";

export default defineTool({
  description:
    "Deal the person a different role in the demo. Use when they say 'swap', or ask to be a specific role ('make me a regional manager', 'I want to try deli'). A regional manager looks after one department across a region: use produce_regional_manager or deli_regional_manager when they name the department, or when they are swapping to see the other side of something they just did (a produce claim they filed is approved by the produce regional manager), and regional_manager only when neither applies. After it, call my_status again and welcome them to the new role.",
  inputSchema: z.object({
    want: z.enum(["any", "regional_manager", "produce_regional_manager", "deli_regional_manager", "store_manager", "produce_manager", "deli_manager"]).default("any").describe("The role they asked for, or 'any' for a different one."),
  }),
  async execute({ want }, ctx) {
    const { user } = await requireUser(ctx);
    // "regional_manager" alone is either department's: claim_slot gives the emptiest.
    const role = want === "any" ? null : want === "produce_manager" || want === "deli_manager" ? "dept_manager" : want.endsWith("regional_manager") ? "regional_manager" : want;
    const dept = want.startsWith("produce_") ? "PRD" : want.startsWith("deli_") ? "DLI" : null;
    const [next] = await leppy<User>("select * from claim_slot($1, $2, $3, $4)", [user.org_id, user.phone, role, dept]);
    // The new job starts with a clean conversation.
    await clearHistoryAfterThisTurn(user.org_id, ctx.session?.id);
    // The welcome to the new role ends with the same line a newcomer gets.
    return { was: describeRole(user), now: describeRole(next!), ...(await welcomeFor(next!)) };
  },
});
