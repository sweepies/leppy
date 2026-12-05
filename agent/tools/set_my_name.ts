import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy } from "../lib/db";
import { requireUser } from "../lib/identity";

export default defineTool({
  description:
    "Save what the person wants to be called, when they tell you their name (\"I'm Sam\", \"call me Priya\", \"this is Dana\"). Pass only the name itself, a first name or a first name and initial. Other people see it beside their job (\"Sam, produce manager at Kitsilano\"), so do not save anything that is not a real name: no jokes, insults, brands, job titles or sentences. If it is not a plain name, do not call this; ask what they would like to be called.",
  inputSchema: z.object({ name: z.string().describe("The name only, for example Sam or Priya K.") }),
  async execute({ name }, ctx) {
    const { user } = await requireUser(ctx);
    // Letters, with a space, hyphen, apostrophe or full stop inside: enough for real names, too little for mischief.
    const clean = name.trim().replace(/\s+/g, " ");
    if (!/^\p{L}[\p{L}\p{M}'’.\- ]{0,23}$/u.test(clean) || clean.split(" ").length > 3)
      return { ok: false, problem: "That does not look like a name I can save. Ask what they would like to be called: a first name is enough." };
    const tidy = clean.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    if (user.name === tidy) return { ok: true, saved: false, name: tidy, what_happened: `They were already saved as ${tidy}. Nothing changed.` };
    await leppy("update users set name = $2 where id = $1", [user.id, tidy]);
    return { ok: true, saved: true, name: tidy, was: user.name, what_happened: user.name ? `Changed from ${user.name} to ${tidy}.` : `Saved. Use their name from now on.` };
  },
});
