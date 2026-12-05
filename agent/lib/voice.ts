import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { transcribe } from "ai";
import { z } from "zod";
import { leppy } from "./db";
import type { TurnCtx, User } from "./identity";
import { turnClient } from "./keiki";
import { acknowledge } from "./liveness";

// Voice notes: fetch the audio a person sent, turn it into the words they
// said, and keep each transcript so the same clip is never transcribed twice.
//
// Keiki hands Leppy a message as text only. A file the person sent is a note in
// that text (`[Attachment: ...; attachment_id=att_...; mime=audio/...]`), and
// its bytes come from the Keiki turn client, as a photo's do. Nothing is copied
// into Eve's sandbox on a Keiki turn, so there is no file path to read.

/**
 * The model that turns speech into text, from the AI Gateway's catalogue. It
 * was the quickest of those tried (a third of a second for a short clip, one
 * second for a minute), wrote down counts and vendor names correctly, and
 * returns nothing for silence or noise instead of inventing words.
 */
export const TRANSCRIPTION_MODEL = "spacexai/grok-stt";
const TRANSCRIPTION_TIMEOUT_MS = 25_000;
/** About two minutes, with a little grace. Longer clips are refused before any model call. */
const MAX_CLIP_SECONDS = 125;
/** Clips whose length cannot be read from the file are refused above this size. */
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
/** How long a person waits in silence before Leppy says it has their voice note. */
const ACK_AFTER_MS = 4000;

export const COULD_NOT_MAKE_OUT = "I couldn't make that out. Could you say it again or type it?";
const TOO_LONG = "That voice note is longer than I can take in one go. Could you keep it under two minutes, or type it?";
const COULD_NOT_OPEN = "I couldn't open that voice note. Could you send it again or type it?";
const COULD_NOT_LISTEN = "I couldn't listen to that just now. Could you send it again in a moment, or type it?";

/** The ways a tool can be pointed at a voice note. Spread into a tool's input schema. */
export const audioInput = {
  attachment_id: z
    .string()
    .optional()
    .describe("The attachment_id from the [Attachment: ...; attachment_id=att_...; mime=audio/...] note in the person's message. Leave it out to use the audio on the latest message."),
  sample: z.string().optional().describe("File name of a test clip. Only for testing."),
};
export type AudioInput = { attachment_id?: string; sample?: string };

/** The part of a tool's `ctx` the voice helpers read. */
export type VoiceCtx = TurnCtx & { messages?: readonly unknown[]; abortSignal?: AbortSignal };

export interface LoadedAudio {
  bytes: Uint8Array;
  /** Where the clip came from, kept beside its transcript. */
  ref: string;
  /** The type Keiki declared for the file, when it came from a message. */
  declared?: string;
}

type Fail = { ok: false; problem: string };

// ---------------------------------------------------------------- finding it

const AUDIO_NAME = /\.(caf|m4a|mp3|mp4|amr|aac|wav|ogg|oga|opus|3gp|3gpp|flac|webm|aiff?)$/i;

/** The audio attachments named in a piece of message text, in the order they appear. */
export function audioAttachmentsIn(text: string): { id: string; mime: string | null }[] {
  const found: { id: string; mime: string | null }[] = [];
  // Keiki names a file "[Attachment: name; ...]" and an iMessage voice note "[Voice note; ...]".
  for (const part of text.split(/\[Attachment[;:]|\[Voice note;/).slice(1)) {
    const note = part.slice(0, 600);
    const id = note.match(/attachment_id=([^;\s\]:]+)/)?.[1];
    if (!id) continue;
    const mime = note.match(/mime=([^;\s\]:]+)/)?.[1]?.toLowerCase() ?? null;
    const name = note.split(";")[0]!.trim();
    if (mime?.startsWith("audio/") || AUDIO_NAME.test(name)) found.push({ id, mime });
  }
  return found;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join("\n");
}

/**
 * The newest audio attachment the person sent in the turn being answered: the
 * messages since Leppy's last reply. A voice note from an earlier turn is not
 * picked up again.
 */
export function audioOnTurn(messages: readonly unknown[] | undefined): { id: string; mime: string | null } | null {
  for (const m of [...(messages ?? [])].reverse()) {
    const msg = m as { role?: string; content?: unknown };
    if (msg.role === "user") {
      const found = audioAttachmentsIn(textOf(msg.content));
      if (found.length) return found[found.length - 1]!;
    }
    // An assistant message that calls no tool is a finished reply: everything before it is an earlier turn.
    if (msg.role === "assistant" && !(Array.isArray(msg.content) && msg.content.some((p) => (p as { type?: string })?.type === "tool-call"))) return null;
  }
  return null;
}

/** Get the clip a tool was pointed at: an attachment on the live turn, or a test clip. */
export async function loadAudio(ctx: VoiceCtx, input: AudioInput): Promise<({ ok: true } & LoadedAudio) | Fail> {
  if (input.sample) {
    if (!/^[\w.-]+$/.test(input.sample)) return { ok: false, problem: `There is no test clip called ${input.sample}.` };
    try {
      return { ok: true, bytes: new Uint8Array(await readFile(`assets/samples-audio/${input.sample}`)), ref: `sample:${input.sample}` };
    } catch {
      return { ok: false, problem: `There is no test clip called ${input.sample}.` };
    }
  }
  const onTurn = audioOnTurn(ctx.messages);
  const id = input.attachment_id?.trim() || onTurn?.id;
  if (!id) return { ok: false, problem: "I didn't get a voice note with that. Could you send it again or type it?" };
  const client = turnClient(ctx);
  if (!client) return { ok: false, problem: "The voice note cannot be downloaded outside a live conversation." };
  try {
    const res = await client.downloadAttachment(id);
    if (!res.ok) return { ok: false, problem: COULD_NOT_OPEN };
    return { ok: true, bytes: res.data.bytes, ref: id, declared: res.data.mimeType || onTurn?.mime || undefined };
  } catch {
    return { ok: false, problem: COULD_NOT_OPEN };
  }
}

// ------------------------------------------------------- reading the file

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** The container the bytes themselves declare. `other` is sent to the model as it is. */
type Kind = "caf" | "mp4" | "wav" | "mp3" | "ogg" | "amr" | "not_audio" | "other";

function sniff(b: Uint8Array): Kind {
  if (b.length < 12) return "other";
  const head = ascii(b, 0, 4);
  if (head === "caff") return "caf";
  if (head === "RIFF" && ascii(b, 8, 4) === "WAVE") return "wav";
  if (head === "OggS") return "ogg";
  if (ascii(b, 0, 5) === "#!AMR") return "amr";
  if (ascii(b, 4, 4) === "ftyp") return ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1", "avif"].includes(ascii(b, 8, 4)) ? "not_audio" : "mp4";
  if (head.startsWith("ID3") || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0)) return "mp3";
  // A photo, a PDF or a spreadsheet sent to the wrong tool.
  if ((b[0] === 0xff && b[1] === 0xd8) || head === "\x89PNG" || head.startsWith("GIF") || head === "%PDF" || head === "PK\x03\x04" || (head === "RIFF" && ascii(b, 8, 4) === "WEBP")) return "not_audio";
  return "other";
}

/** How long one Opus packet plays, in 48 kHz samples, from its first byte. */
function opusSamples(packet: Uint8Array): number {
  const toc = packet[0] ?? 0;
  const c = toc >> 3;
  const frame = c < 12 ? [480, 960, 1920, 2880][c & 3]! : c < 16 ? [480, 960][c & 1]! : [120, 240, 480, 960][c & 3]!;
  const code = toc & 3;
  return frame * (code === 0 ? 1 : code === 3 ? (packet[1] ?? 1) & 63 : 2);
}

let crcTable: Uint32Array | undefined;
/** The checksum every Ogg page carries. */
function oggCrc(page: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i << 24;
      for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
      crcTable[i] = r >>> 0;
    }
  }
  let crc = 0;
  for (const byte of page) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ byte) & 0xff]!) >>> 0;
  return crc;
}

function oggPage(packets: Uint8Array[], flags: number, granule: number, sequence: number): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) {
    for (let n = p.length; n >= 255; n -= 255) lacing.push(255);
    lacing.push(p.length % 255);
  }
  const size = packets.reduce((t, p) => t + p.length, 0);
  const page = new Uint8Array(27 + lacing.length + size);
  const v = view(page);
  page.set([0x4f, 0x67, 0x67, 0x53, 0, flags]);
  v.setBigInt64(6, BigInt(granule), true);
  v.setUint32(14, 0x4c657070, true); // the stream's serial number: any value
  v.setUint32(18, sequence, true);
  page[26] = lacing.length;
  page.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const p of packets) {
    page.set(p, at);
    at += p.length;
  }
  v.setUint32(22, oggCrc(page), true);
  return page;
}

/**
 * An iPhone voice note in iMessage is Opus audio in Apple's CAF container,
 * which the transcription model does not open. The Opus packets are moved,
 * untouched, into an Ogg container, which it does. Returns null for a CAF file
 * that holds anything other than Opus, or that cannot be followed.
 */
export function cafOpusToOgg(b: Uint8Array): { ogg: Uint8Array; seconds: number } | null {
  try {
    const v = view(b);
    let rate = 48000, channels = 1, bytesPerPacket = 0, framesPerPacket = 0, priming = 0, isOpus = false;
    let sizes: number[] = [];
    let data: Uint8Array | null = null;
    let pakt: Uint8Array | null = null;
    for (let at = 8; at + 12 <= b.length; ) {
      const type = ascii(b, at, 4);
      const declared = Number(v.getBigInt64(at + 4));
      const size = declared < 0 ? b.length - at - 12 : declared; // the audio chunk may run to the end of the file
      const body = b.subarray(at + 12, at + 12 + size);
      if (type === "desc") {
        rate = v.getFloat64(at + 12);
        isOpus = ascii(b, at + 20, 4) === "opus";
        bytesPerPacket = v.getUint32(at + 28);
        framesPerPacket = v.getUint32(at + 32);
        channels = v.getUint32(at + 36) || 1;
      } else if (type === "pakt") pakt = body;
      else if (type === "data") data = body.subarray(4); // after the edit count
      at += 12 + size;
    }
    if (!isOpus || !data || channels > 2 || !(rate > 0)) return null;
    if (bytesPerPacket) sizes = Array.from({ length: Math.floor(data.length / bytesPerPacket) }, () => bytesPerPacket);
    else {
      if (!pakt) return null;
      const pv = view(pakt);
      const count = Number(pv.getBigInt64(0));
      priming = pv.getInt32(16);
      let at = 24;
      const number = () => {
        let n = 0, byte: number;
        do {
          byte = pakt![at++]!;
          n = n * 128 + (byte & 0x7f);
        } while (byte & 0x80);
        return n;
      };
      for (let i = 0; i < count && at < pakt.length; i++) {
        sizes.push(number());
        if (!framesPerPacket) number(); // a per-packet length follows when packets vary in length
      }
    }
    const packets: Uint8Array[] = [];
    let at = 0;
    for (const s of sizes) {
      if (s <= 0 || at + s > data.length) break;
      packets.push(data.subarray(at, at + s));
      at += s;
    }
    if (!packets.length) return null;

    const head = new Uint8Array(19);
    head.set([...Buffer.from("OpusHead"), 1, channels]);
    const hv = view(head);
    hv.setUint16(10, Math.max(0, Math.round((priming * 48000) / rate)), true);
    hv.setUint32(12, Math.round(rate), true);
    const tags = new Uint8Array([...Buffer.from("OpusTags"), 5, 0, 0, 0, ...Buffer.from("leppy"), 0, 0, 0, 0]);
    const pages = [oggPage([head], 2, 0, 0), oggPage([tags], 0, 0, 1)];
    let samples = 0;
    // About a second of audio to a page.
    for (let i = 0; i < packets.length; i += 50) {
      const group = packets.slice(i, i + 50);
      for (const p of group) samples += opusSamples(p);
      pages.push(oggPage(group, i + 50 >= packets.length ? 4 : 0, samples, pages.length));
    }
    const ogg = new Uint8Array(pages.reduce((t, p) => t + p.length, 0));
    let off = 0;
    for (const p of pages) {
      ogg.set(p, off);
      off += p.length;
    }
    return { ogg, seconds: samples / 48000 };
  } catch {
    return null;
  }
}

/** How long a clip plays, read from the file without decoding it, or null when the file does not say. */
export function clipSeconds(b: Uint8Array, kind: Kind = sniff(b)): number | null {
  try {
    const v = view(b);
    if (kind === "wav") {
      let byteRate = 0;
      for (let at = 12; at + 8 <= b.length; ) {
        const id = ascii(b, at, 4), size = v.getUint32(at + 4, true);
        if (id === "fmt ") byteRate = v.getUint32(at + 16, true);
        // A recorder that streams its output leaves the length as all ones: the rest of the file is audio.
        if (id === "data") return byteRate ? Math.min(size, b.length - at - 8) / byteRate : null;
        at += 8 + size + (size % 2);
      }
    }
    if (kind === "mp4") {
      // The movie header inside `moov` holds the length and the units it is counted in.
      const find = (from: number, to: number, want: string): [number, number] | null => {
        for (let at = from; at + 8 <= to; ) {
          let size = v.getUint32(at), headerSize = 8;
          if (size === 1) { size = Number(v.getBigUint64(at + 8)); headerSize = 16; }
          if (size === 0) size = to - at;
          if (size < headerSize) return null;
          if (ascii(b, at + 4, 4) === want) return [at + headerSize, Math.min(at + size, to)];
          at += size;
        }
        return null;
      };
      const moov = find(0, b.length, "moov");
      const mvhd = moov && find(moov[0], moov[1], "mvhd");
      if (mvhd) {
        const long = b[mvhd[0]] === 1;
        const scale = v.getUint32(mvhd[0] + (long ? 20 : 12));
        const length = long ? Number(v.getBigUint64(mvhd[0] + 24)) : v.getUint32(mvhd[0] + 16);
        return scale ? length / scale : null;
      }
    }
    if (kind === "amr") {
      // Every frame is 20 ms; its first byte says how many bytes it takes.
      const wide = ascii(b, 0, 9) === "#!AMR-WB\n";
      const frameBytes = wide ? [18, 24, 33, 37, 41, 47, 51, 59, 61, 6, 1, 1, 1, 1, 1, 1] : [13, 14, 16, 18, 20, 21, 27, 32, 6, 1, 1, 1, 1, 1, 1, 1];
      let frames = 0;
      for (let at = wide ? 9 : 6; at < b.length; frames++) at += frameBytes[(b[at]! >> 3) & 15]!;
      return frames * 0.02;
    }
    if (kind === "ogg") {
      // For Opus the last page's position is the length in 48 kHz samples.
      if (ascii(b, 28, 8) !== "OpusHead") return null;
      for (let at = b.length - 27; at >= 0; at--) if (b[at] === 0x4f && ascii(b, at, 4) === "OggS") return Number(v.getBigInt64(at + 6, true)) / 48000;
    }
    if (kind === "mp3") {
      // An estimate from the first frame's bitrate, which is right for the constant-rate files phones and services send.
      let at = ascii(b, 0, 3) === "ID3" ? 10 + ((b[6]! & 0x7f) << 21 | (b[7]! & 0x7f) << 14 | (b[8]! & 0x7f) << 7 | (b[9]! & 0x7f)) : 0;
      while (at + 4 < b.length && !(b[at] === 0xff && (b[at + 1]! & 0xe0) === 0xe0)) at++;
      if (at + 4 >= b.length) return null;
      const v1 = ((b[at + 1]! >> 3) & 3) === 3;
      const layer3 = ((b[at + 1]! >> 1) & 3) === 1;
      if (!layer3) return null;
      const kbps = (v1 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0])[b[at + 2]! >> 4]!;
      return kbps ? ((b.length - at) * 8) / (kbps * 1000) : null;
    }
  } catch {
    // A file that cannot be followed has no known length.
  }
  return null;
}

// ------------------------------------------------------------ transcribing

export type Heard = { ok: true; transcript: string; seconds?: number; sent_before?: true };

/**
 * The words in a clip. A clip whose exact bytes were transcribed before
 * returns that transcript again without a model call. If the model takes more
 * than a few seconds, the person is told their voice note arrived.
 */
export async function transcribeClip(ctx: VoiceCtx, user: User, clip: LoadedAudio): Promise<Heard | Fail> {
  const started = Date.now();
  const input = clip.bytes;
  if (input.length === 0) return { ok: false, problem: COULD_NOT_OPEN };
  const kind = sniff(input);
  if (kind === "not_audio") return { ok: false, problem: "That file isn't a voice note, so I couldn't listen to it. Could you type it instead?" };

  // The fingerprint is of the clip as sent, so a repeat is recognised whatever it was converted to.
  const sha = createHash("sha256").update(input).digest("hex");
  const [prior] = await leppy<{ transcript: string; seconds: string | null }>("select transcript, seconds from voice_transcripts where org_id = $1 and audio_sha = $2", [user.org_id, sha]);
  if (prior) return { ok: true, transcript: prior.transcript, seconds: prior.seconds == null ? undefined : Number(prior.seconds), sent_before: true };

  let bytes = input;
  let seconds = clipSeconds(input, kind);
  if (kind === "caf") {
    const converted = cafOpusToOgg(input);
    if (converted) ({ ogg: bytes, seconds } = converted);
  }
  if ((seconds != null && seconds > MAX_CLIP_SECONDS) || input.length > MAX_AUDIO_BYTES) return { ok: false, problem: TOO_LONG };

  const note = { kind, declared: clip.declared ?? null, bytes: input.length, seconds: seconds == null ? null : Math.round(seconds * 10) / 10 };
  const ack = setTimeout(() => void acknowledge(ctx, "voice_note", "Got your voice note. Listening to it now."), ACK_AFTER_MS);
  let text: string;
  try {
    const timeout = AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS);
    const result = await transcribe({
      model: TRANSCRIPTION_MODEL,
      audio: bytes,
      abortSignal: ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, timeout]) : timeout,
      maxRetries: 1,
    });
    text = result.text.trim();
    seconds ??= result.durationInSeconds ?? null;
  } catch (e) {
    const reason = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    console.error("voice note failed", note, reason.slice(0, 300));
    // The model's refusal of a file names its format; anything else is a passing fault.
    return { ok: false, problem: /format|decode|invalid (audio|file)|unsupported|corrupt/i.test(reason) ? COULD_NOT_OPEN : COULD_NOT_LISTEN };
  } finally {
    clearTimeout(ack);
  }
  console.log("voice note heard", { ...note, ms: Date.now() - started, words: text ? text.split(/\s+/).length : 0 });
  if (seconds != null && seconds > MAX_CLIP_SECONDS) return { ok: false, problem: TOO_LONG };
  // Silence, a pocket recording or a clip of noise comes back with no words in it.
  if (!/[\p{L}\p{N}]/u.test(text)) return { ok: false, problem: COULD_NOT_MAKE_OUT };

  const rounded = seconds == null ? null : Math.max(1, Math.round(seconds));
  await leppy(
    "insert into voice_transcripts (org_id, audio_sha, transcript, seconds, audio_ref, model, heard_from) values ($1, $2, $3, $4, $5, $6, $7) on conflict (org_id, audio_sha) do nothing",
    [user.org_id, sha, text, rounded, clip.ref, TRANSCRIPTION_MODEL, user.id],
  );
  return { ok: true, transcript: text, seconds: rounded ?? undefined };
}
