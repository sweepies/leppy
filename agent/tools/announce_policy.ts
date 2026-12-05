import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { announcePolicy } from "../lib/policies";

export default defineTool({
  description:
    "Announce a change to a handbook policy to the people it applies to. Call it when a regional manager (or a game master, as head office) says a rule is changing: \"tell my stores organic now gets marked down at...\", \"change the claim window to 24 hours\", \"new policy on...\", \"update the markdown rule\". Use this, not send_directive, whenever the message changes a standing rule in the handbook; use send_directive for a one-off task or goal. `change` must be YOUR OWN clear restatement in one or two sentences, addressed to the people it applies to, never the manager's raw words, and without 'reply got it' (that is added for you). Only store business: if it is a joke, an insult, personal, or nothing to do with running the stores, do not call this; say you only pass on store business. A regional manager's change goes to their own department's managers and the store managers in their own region; a policy that belongs to the other department is refused. It texts everyone itself and returns how many people it applies to and how many were texted now (the rest see it when they next text). If the manager gave a question to test understanding, pass it with its answer; a few minutes after each person replies 'got it' they are asked it once. If they gave none, do not invent one; mention afterwards that they can add one next time. Result 'repeat' means the same words were announced in the last ten minutes: say it already went out and nobody was told again. A problem that lists policies or sections means the policy or section was not found: ask which.",
  inputSchema: z.object({
    policy: z.string().min(1).max(60).describe("The policy the change concerns: 'receiving', 'produce markdowns', 'cold chain', 'recalls', 'deli pars', 'price matching', 'transfers' or 'catering'. If unsure which section, call policy_lookup first."),
    section: z.string().max(10).optional().describe("The section number it changes, such as '2.5', if known."),
    change: z.string().min(12).max(400).describe("Your restatement of the change, addressed to the people it applies to. Example: 'Organic produce now takes its 40% markdown at the 2:00 pm walk on the day before its best-before date.'"),
    check_question: z.string().max(200).optional().describe("One question that shows whether the change was understood, only if the manager gave one. Example: 'When does organic get its markdown?'"),
    check_answer: z.string().max(120).optional().describe("The correct answer to check_question in a few words. Required with check_question."),
    all_regions: z.boolean().optional().describe("Game master only: announce to every region as head office."),
    department: z.enum(["produce", "deli"]).optional().describe("Game master announcing as head office only: limit it to one department's managers. A regional manager leaves this out; it is always their own department."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await announcePolicy(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      return { ok: false, problem: "The change could not be announced just now. Call policy_status with change 'latest' to see whether it went out before trying again." };
    }
  },
});
