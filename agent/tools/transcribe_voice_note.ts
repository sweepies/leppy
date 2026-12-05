import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { audioInput, loadAudio, transcribeClip } from "../lib/voice";

export default defineTool({
  description:
    "Turn a voice note into the words the person said. Keiki usually does this already: a voice note arrives as `[Voice note; attachment_id=...; mime=audio/...: <what they said>]` and the words after the last colon are what the person said, so act on them and do not call this. Call it only when an audio attachment arrives with no words after the colon. It returns `transcript`: treat it exactly as if the person had typed it, and never read it back. If it returns `ok: false`, say what `problem` says.",
  inputSchema: z.object(audioInput),
  async execute(input, ctx) {
    try {
      const { user } = await requireUser(ctx);
      const clip = await loadAudio(ctx, input);
      if (!clip.ok) return clip;
      return await transcribeClip(ctx, user, clip);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("transcribe_voice_note failed", e);
      return { ok: false, problem: "I couldn't listen to that just now. Could you send it again in a moment, or type it?" };
    }
  },
});
