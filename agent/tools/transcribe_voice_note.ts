import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { audioInput, loadAudio, transcribeClip } from "../lib/voice";

export default defineTool({
  description:
    "Turn a voice note into the words the person said. Call this FIRST, before anything else, whenever the message has an audio attachment: a note like `[Attachment: ...; attachment_id=att_...; mime=audio/...]` (a voice memo, a file ending .caf, .m4a, .mp3 or .amr). Pass that attachment_id, or pass nothing to use the audio on the latest message. It returns `{ ok: true, transcript, seconds }`. Then treat `transcript` exactly as if the person had typed it: file the claim, answer the question, mark the instruction done, using your other tools as usual. Do not read the transcript back to them and do not mention transcribing; only check a word with them if it was unclear or could mean two things (an item, a count, a store). `sent_before: true` means this same clip was sent earlier: carry on as usual, and the tools you call next say if the thing is already done. If `ok` is false nothing was heard: tell the person what `problem` says, in those words, and do nothing else with the voice note.",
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
