import { createHash, timingSafeEqual } from "node:crypto";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy } from "../lib/db";
import { requireUser } from "../lib/identity";

// Both sides are hashed to the same length first, so the comparison takes the
// same time whatever was guessed.
function matches(guess: string, secret: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();
  return timingSafeEqual(digest(guess), digest(secret));
}

export default defineTool({
  description:
    "Unlock game-master commands for the person texting. Call it only when the person gives a game master passphrase in words such as 'game master: <words>' (a message that says 'gm unlock <words>' is checked by code before you see it). Pass the words exactly as they wrote them. It checks the passphrase itself and returns unlocked true or false. On false, say only that it did not work; never guess, hint, or repeat the passphrase back.",
  inputSchema: z.object({
    passphrase: z.string().min(1).max(200).describe("The passphrase exactly as the person typed it."),
  }),
  async execute({ passphrase }, ctx) {
    const { user } = await requireUser(ctx);
    if (user.is_gm) return { ok: true, unlocked: true, result: "already_unlocked", what_happened: "This person is already a game master. Nothing was changed." };
    const secret = process.env.LEPPY_GM_PASSPHRASE?.trim();
    // With no passphrase configured nobody can unlock; the answer is the same as for a wrong guess.
    // People type it in different ways ("gm unlock <phrase>", with capitals, in quotes).
    const guess = passphrase.trim().replace(/^gm\s*unlock[\s:]*/i, "").replace(/^["'“”]+|["'“”.]+$/g, "").trim();
    // Lengths only, never the words: enough to tell a missing setting from a wrong guess.
    console.log(`gm_unlock: configured=${secret ? secret.length : 0} guess=${guess.length}`);
    if (!secret || !(matches(guess, secret) || matches(guess.toLowerCase(), secret.toLowerCase()))) return { ok: false, unlocked: false, problem: "That passphrase did not work. Game-master commands stay locked." };
    try {
      await leppy("update users set is_gm = true where id = $1", [user.id]);
    } catch {
      return { ok: false, unlocked: false, problem: "That could not be saved just now. Try once more." };
    }
    return { ok: true, unlocked: true, result: "unlocked", commands: ["recall", "trucks_arrived", "stats", "pause", "resume"], what_happened: "This person is now a game master." };
  },
});
