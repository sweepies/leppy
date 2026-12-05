import { defineTool } from "eve/tools";
import { z } from "zod";
import { decideClaims } from "../lib/claims";
import { NotAllowed, requireUser } from "../lib/identity";

export default defineTool({
  description:
    "Approve or deny vendor credit claims as the regional manager. A notice ending 'Approve it?' is a claim waiting for them. Call it when the regional manager says yes/approve/send it, or no/deny, about a claim. Give claim_id for one claim (from the notice or from claims_waiting), or all_pending true for every waiting claim of their department in their region, optionally only those containing an item ('approve all the romaine ones'). A denial needs the manager's reason; ask for it first. Approving sends the claim to Accounts Payable (the result's `ap_inbox` link shows it there; give the link only when asked where the claim went) and tells the store; denying tells the store the reason. Safe to call again: a claim that was already decided is not changed, and already_decided says who decided it and when, so tell the manager that instead of saying it was done again. Only works for claims of the manager's own department (produce or deli) in their own region; the other department's claims belong to that department's regional manager.",
  inputSchema: z.object({
    claim_id: z.number().int().optional().describe("The claim to decide. Leave out when using all_pending."),
    all_pending: z.boolean().optional().describe("True to decide every claim of the manager's department still waiting in their region."),
    item: z.string().max(40).optional().describe("With all_pending: only claims that include this item, as a word ('romaine') or an item number."),
    decision: z.enum(["approve", "deny"]),
    reason: z.string().max(300).optional().describe("Required for deny: why, in words the store manager can read."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await decideClaims(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "The decision could not be saved just now. Call claims_waiting to see what state the claim is in before trying again." };
    }
  },
});
