import { createHash, timingSafeEqual } from "node:crypto";
import { defineHook } from "eve/hooks";
import { leppy } from "../lib/db";
import { requireUser } from "../lib/identity";
import { isNoticeTurn, turnClient, turnText } from "../lib/keiki";

// "gm unlock <passphrase>" is handled here, in code, before the model runs.
// The model does not see the attempt decided by its own memory of earlier
// failures, and the passphrase is compared exactly once, the same way every
// time. The reply is sent by code and the turn ends.

const UNLOCKED = "Game master unlocked. You can text me: stats, recall the romaine, the trucks are here, pause, resume.";
const REFUSED = "That passphrase didn't work. Game-master commands stay locked.";

const digest = (s: string) => createHash("sha256").update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      if (isNoticeTurn(ctx.turn)) return;
      // The passphrase is one run of characters with no spaces.
      const m = turnText(ctx.turn).match(/\bgm\s*unlock[\s:]+["'“]?([^\s\[\]"'”]+)/i);
      if (!m) return;
      const guess = m[1]!.replace(/[.,!]+$/, "");
      const secret = process.env.LEPPY_GM_PASSPHRASE?.trim();
      const ok = !!secret && (same(guess, secret) || same(guess.toLowerCase(), secret.toLowerCase()));
      console.log(`gm unlock by code: configured=${secret ? secret.length : 0} guess=${guess.length} ok=${ok}`);
      if (ok) {
        const { user } = await requireUser(ctx);
        await leppy("update users set is_gm = true where id = $1", [user.id]);
      }
      const keiki = turnClient(ctx);
      if (keiki) {
        await keiki.message(ok ? UNLOCKED : REFUSED, { idempotencyKey: `${ctx.turn!.id}:gm-unlock` });
        await keiki.complete({ status: "completed" });
      }
      ctx.cancel("The game-master unlock was handled by code.");
    },
  },
});
