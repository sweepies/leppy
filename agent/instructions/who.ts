import { defineDynamic, defineInstructions } from "eve/instructions";
import { leppy, legacy, storyToday } from "../lib/db";
import { describeRole, type User } from "../lib/identity";

// Who is texting, worked out in code before every model call and placed in the
// system prompt. The model was skipping the status tool and answering from
// what earlier messages said (a role since swapped, a lock since opened), so
// the facts that must be current no longer depend on it calling anything.

const storeNames = new Map<number, string>();
async function storeName(n: number): Promise<string> {
  if (!storeNames.size) for (const s of await legacy<{ str_nbr: string; str_nm: string }>("select str_nbr, str_nm from legacy.str_mstr")) storeNames.set(Number(s.str_nbr), s.str_nm.replace(/^FRESHYMART\s+/i, "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()));
  return storeNames.get(n) ?? `store ${n}`;
}

const dept = (cd: string, capital = false) => (cd === "PRD" ? (capital ? "Produce" : "produce") : capital ? "Deli" : "deli");

export default defineDynamic(async (ctx) => {
  try {
    const phone = ctx.session.auth.current?.principalId;
    if (!phone) return null;
    const [u] = await leppy<User>("select * from users where phone = $1", [phone]);
    if (!u) {
      return defineInstructions({
        content: "# Who is texting right now\n\nSomeone new, not yet registered. Call `my_status` before anything else: it registers them and gives you their role and welcome.",
      });
    }
    const [{ waiting }] = await leppy<{ waiting: string }>("select count(*) as waiting from notifications where user_id = $1 and seen_at is null and sent_at is null", [u.id]);
    const where = u.str_nbr ? `, FreshyMart ${await storeName(u.str_nbr)}` : "";
    const lines = [
      "# Who is texting right now",
      "",
      "These facts come from your own records as of this moment. They override anything said earlier in the conversation, which may be out of date: roles get swapped and locks get opened.",
      "",
      `- They are the ${describeRole(u)}${where}.`,
      ...(u.role === "regional_manager" && u.dept_cd
        ? [`- They look after ${dept(u.dept_cd)} only, across the stores in their region. ${dept(u.dept_cd === "PRD" ? "DLI" : "PRD", true)} claims, instructions, prices and transfers belong to the region's ${dept(u.dept_cd === "PRD" ? "DLI" : "PRD")} regional manager.`]
        : []),
      u.name ? `- Their name is ${u.name}. Use it now and then, the way a colleague would.` : "- You do not know their name yet.",
      u.is_gm
        ? "- They ARE a game master. \"stats\", \"recall ...\", \"the trucks are here\", \"pause\" and \"resume\" are theirs to use: call `gm_command` every time, never answer from memory."
        : "- They are not a game master.",
      `- Today in the story is ${storyToday().date}, 09:45 in the morning.`,
      Number(waiting) > 0
        ? `- ${waiting} message${Number(waiting) === 1 ? " is" : "s are"} waiting for them that could not be texted. Call \`my_status\` now and tell them first.`
        : "- Nothing is waiting for them.",
      "",
      "For anything that can change (claims, instructions, numbers, permissions), call the tool again. Never answer that something is locked, waiting, done or not done from what an earlier message said.",
    ];
    return defineInstructions({ content: lines.join("\n") });
  } catch (e) {
    console.error("who.ts failed:", e);
    return null;
  }
});
