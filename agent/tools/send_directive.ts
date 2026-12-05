import { defineTool } from "eve/tools";
import { z } from "zod";
import { sendDirective } from "../lib/directives";
import { NotAllowed, requireUser } from "../lib/identity";

export default defineTool({
  description:
    "Send an instruction from a regional manager down to their own department's managers in their region (a produce regional manager's goes to produce managers, a deli regional manager's to deli managers): a task to do, a goal for a period, or a policy change. Call it when a regional manager says to tell, ask or remind their stores or managers to do something. `body` must be YOUR OWN clear restatement of the instruction in one or two plain sentences, never the manager's raw words, and without 'reply done' (that is added for you). Only send store business: if the message is a joke, an insult, personal, or has nothing to do with running the stores, do not call this tool; say you can only pass on store business. It texts everyone in the audience itself and returns how many people it reached and how many were held back. Limits enforced here: own region and own department only (an instruction for the other department is refused; say that department's regional manager sends it), one instruction every two minutes (the problem says when they may send again), and the same words again within ten minutes return result 'repeat' and send nothing; tell the manager it was already sent.",
  inputSchema: z.object({
    kind: z.enum(["task", "goal", "policy"]).describe("task: something to do once. goal: a target for a period. policy: a standing change to how things are done."),
    body: z.string().min(8).max(400).describe("Your own restatement of the instruction, addressed to the people receiving it. Example: 'Check every case of Earthy Boys romaine at receiving today and reject any that are slimy.'"),
    audience_department: z.enum(["produce", "deli"]).optional().describe("Leave out for a regional manager: it is always their own department, and the other one is refused. Game master with all_regions: only this department's managers, or leave out to reach every department manager and store manager."),
    include_store_managers: z.boolean().optional().describe("True to send it to the store managers as well as the department's managers: when the regional manager says so, or when the store manager has to act too (a recall, a price change, something affecting the whole store)."),
    audience_store: z.number().int().optional().describe("Only this store number. Leave out for every store in the region."),
    due_on: z.string().optional().describe("Due date as YYYY-MM-DD, if the manager gave one."),
    urgent: z.boolean().default(false).describe("True only when the manager says it is urgent or it cannot wait."),
    all_regions: z.boolean().optional().describe("Game master only: send to every region as head office."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await sendDirective(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "The instruction could not be sent just now. Call directive_status with latest true to see whether it went out before trying again." };
    }
  },
});
