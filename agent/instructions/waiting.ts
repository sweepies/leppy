import { defineDynamic, defineInstructions } from "eve/instructions";
import { callerNow } from "../lib/caller";

// Tells the model when Leppy's server is holding messages for the person, so
// it calls `my_status` and passes them on first.
//
// This is a user-role instruction on purpose. It changes often (every time a
// notice arrives or is read), and a change to the system prompt makes the
// provider re-read the whole conversation at full price instead of from its
// prompt cache. A user-role instruction is appended to the conversation only
// when its text changes, and returning null between times means the same text
// is appended again the next time messages are waiting
// (node_modules/eve/docs/instructions.mdx, "Dynamic instructions").
export default defineDynamic(async (ctx) => {
  try {
    const phone = ctx.session.auth.current?.principalId;
    if (!phone) return null;
    const { user, waiting } = await callerNow(phone);
    if (!user || waiting === 0) return null;
    return defineInstructions({
      role: "user",
      content: `[From your own server, not from the person] ${waiting} message${waiting === 1 ? " is" : "s are"} waiting for this person that could not be texted. Call \`my_status\` now and tell them first.`,
    });
  } catch (e) {
    console.error("waiting.ts failed:", e);
    return null;
  }
});
