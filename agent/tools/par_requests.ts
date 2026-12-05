import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { parRequests } from "../lib/pars";

export default defineTool({
  description:
    "Par change requests and where they stand. For the deli regional manager: the requests they have made to stores (with the deli manager, with the store manager, changed, or declined and why). With `escalate` set to a request id, a regional manager takes a request the deli manager declined or ignored to that store's manager; call it when they reply \"escalate\". For someone at a store: the requests made of their store.",
  inputSchema: z.object({ escalate: z.number().int().optional().describe("A request id to send on to the store manager. Regional manager only.") }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => parRequests(user, input));
  },
});
