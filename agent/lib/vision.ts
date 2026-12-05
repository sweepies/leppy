import { createHash, randomBytes } from "node:crypto";
import { generateText, Output } from "ai";
import { z } from "zod";
import { leppy } from "./db";
import type { TurnCtx, User } from "./identity";
import { turnClient } from "./keiki";
import { sampleFiles } from "./sample-files";
import { SITE_URL } from "./site";

// Reading paperwork from a photo: fetch the image, ask a vision model for
// structured data, and keep each reading so the same photo is never read twice.

/** The model that reads photos. It read both sample par sheets without a miss; Leppy's chat model did not. */
const VISION_MODEL = "openai/gpt-6.2-sol";
const VISION_TIMEOUT_MS = 55_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** The three ways a tool can be handed a photo. Spread into a tool's input schema. */
export const imageInput = {
  attachment_id: z
    .string()
    .optional()
    .describe("The attachment_id from the [Attachment: ...; attachment_id=att_...] note in the person's message. Use this when they sent a photo."),
  url: z.string().optional().describe("An https link to the image, when the person pasted a link instead of sending a photo."),
  sample: z.string().optional().describe("Slug of a bundled sample file, such as par-sheet-photo.jpg. Only for testing."),
};
export type ImageInput = { attachment_id?: string; url?: string; sample?: string };

export interface LoadedImage {
  bytes: Uint8Array;
  mediaType: string;
  /** Where the photo came from, kept beside what was read from it. */
  ref: string;
  sha: string;
}

type Fail = { ok: false; problem: string };

/** The image type the bytes themselves declare, or null when they are not an image the reader accepts. */
function sniff(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

/** iPhone photos are often HEIC or HEIF: an ISO media file whose brand names one of those formats. */
function isHeic(b: Uint8Array): boolean {
  if (b.length < 12 || String.fromCharCode(b[4]!, b[5]!, b[6]!, b[7]!) !== "ftyp") return false;
  return ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!));
}

async function loaded(input: Uint8Array, ref: string): Promise<({ ok: true } & LoadedImage) | Fail> {
  if (input.length === 0) return { ok: false, problem: "The file is empty." };
  if (input.length > MAX_IMAGE_BYTES) return { ok: false, problem: "The photo is too large to read. Ask for a smaller one." };
  let bytes = input;
  if (isHeic(bytes)) {
    // The reading model does not take HEIC, so it becomes a JPEG first.
    try {
      const { default: convert } = await import("heic-convert");
      bytes = new Uint8Array(await convert({ buffer: bytes, format: "JPEG", quality: 0.9 }));
    } catch {
      return { ok: false, problem: "That photo is in a format I could not open. Ask them to send it again, or as a screenshot of the photo." };
    }
  }
  const mediaType = sniff(bytes);
  if (!mediaType) return { ok: false, problem: "That file is not a photo I can read. Ask them to send it as a JPEG or PNG image." };
  // The fingerprint is of the photo as sent, so the same photo is recognised whatever it was converted to.
  return { ok: true, bytes, mediaType, ref, sha: createHash("sha256").update(input).digest("hex") };
}

async function sample(slug: string): Promise<({ ok: true } & LoadedImage) | Fail> {
  const f = sampleFiles[slug];
  if (!f || !f.type.startsWith("image/")) return { ok: false, problem: `There is no sample image called ${slug}.` };
  return loaded(Buffer.from(f.base64, "base64"), `sample:${slug}`);
}

/** Get the photo a tool was pointed at: an attachment on the live turn, an https link, or a bundled sample. */
export async function loadImage(ctx: TurnCtx, input: ImageInput): Promise<({ ok: true } & LoadedImage) | Fail> {
  if (input.attachment_id) {
    const client = turnClient(ctx);
    if (!client) return { ok: false, problem: "The attachment cannot be downloaded outside a live conversation. Ask for a link to the photo instead." };
    const res = await client.downloadAttachment(input.attachment_id);
    if (!res.ok) return { ok: false, problem: "The photo could not be downloaded. Ask them to send it again." };
    return loaded(res.data.bytes, input.attachment_id);
  }
  if (input.url) {
    let url: URL;
    try {
      url = new URL(input.url.trim());
    } catch {
      return { ok: false, problem: "That link is not a valid web address." };
    }
    if (url.protocol !== "https:") return { ok: false, problem: "The link must start with https://." };
    // A link to one of Leppy's own sample files is answered from the bundle, with no request.
    const own = url.pathname.match(/^\/samples\/([^/]+)$/);
    if (own && url.host === new URL(SITE_URL).host && sampleFiles[own[1]!]) return sample(own[1]!);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return { ok: false, problem: `The link did not open (status ${res.status}).` };
      return loaded(new Uint8Array(await res.arrayBuffer()), url.toString().slice(0, 300));
    } catch {
      return { ok: false, problem: "The link could not be opened. Ask them to send the photo itself." };
    }
  }
  if (input.sample) return sample(input.sample);
  return { ok: false, problem: "No photo was given. Pass the attachment_id from the person's message, or a link." };
}

export type ReadKind = "par_sheet" | "invoice";

/**
 * What an image says, as data of the given shape. An image whose exact bytes
 * were read before returns that reading again without a model call, so a
 * repeated photo costs nothing and reads the same way every time.
 */
export async function readPaperwork<S extends z.ZodType>(
  user: User,
  kind: ReadKind,
  image: LoadedImage,
  schema: S,
  prompt: string,
  /** Runs just before the slow model call, and not at all when the photo was read before. */
  beforeReading?: () => Promise<void>,
): Promise<{ ok: true; reading: z.infer<S>; fresh: boolean } | Fail> {
  const [prior] = await leppy<{ reading: unknown }>(
    "select reading from paperwork_reads where org_id = $1 and kind = $2 and image_sha = $3 order by created_at desc limit 1",
    [user.org_id, kind, image.sha],
  );
  const kept = prior && schema.safeParse(prior.reading);
  if (kept?.success) return { ok: true, reading: kept.data, fresh: false };
  await beforeReading?.();
  try {
    const { output } = await generateText({
      model: VISION_MODEL,
      output: Output.object({ schema }),
      messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "file", data: image.bytes, mediaType: image.mediaType }] }],
      timeout: VISION_TIMEOUT_MS,
      maxRetries: 0,
    });
    return { ok: true, reading: output as z.infer<S>, fresh: true };
  } catch (e) {
    console.error("vision read failed", kind, e instanceof Error ? e.message : e);
    return { ok: false, problem: "I could not read the photo just now. Ask them to send it again in a moment." };
  }
}

/** Keep a reading and return the token that names it. A save applies exactly the reading its token names. */
export async function keepReading(user: User, kind: ReadKind, image: LoadedImage, reading: unknown): Promise<string> {
  // Letters and digits that are hard to confuse when a model copies them.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const token = `${kind === "par_sheet" ? "PS" : "INV"}-${[...randomBytes(8)].map((b) => alphabet[b % alphabet.length]).join("")}`;
  await leppy("insert into paperwork_reads (token, org_id, kind, image_sha, image_ref, reading, read_by) values ($1, $2, $3, $4, $5, $6, $7)", [
    token,
    user.org_id,
    kind,
    image.sha,
    image.ref,
    JSON.stringify(reading),
    user.id,
  ]);
  return token;
}
