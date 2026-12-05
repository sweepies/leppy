import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy } from "../lib/db";
import { describeRole, requireUser, type User } from "../lib/identity";
import { welcomeFor } from "../lib/welcome";

export default defineTool({
  description:
    "Deal the person a different role in the demo. Use when they say 'swap', or ask to be a specific role ('make me a regional manager', 'I want to try deli'). After it, call my_status again and welcome them to the new role.",
  inputSchema: z.object({
    want: z.enum(["any", "regional_manager", "store_manager", "produce_manager", "deli_manager"]).default("any").describe("The role they asked for, or 'any' for a different one."),
  }),
  async execute({ want }, ctx) {
    const { user } = await requireUser(ctx);
    const role = want === "any" ? null : want === "produce_manager" || want === "deli_manager" ? "dept_manager" : want;
    const dept = want === "produce_manager" ? "PRD" : want === "deli_manager" ? "DLI" : null;
    const [next] = await leppy<User>("select * from claim_slot($1, $2, $3, $4)", [user.org_id, user.phone, role, dept]);
    // The welcome to the new role ends with the same line a newcomer gets.
    return { was: describeRole(user), now: describeRole(next!), ...(await welcomeFor(next!)) };
  },
});
