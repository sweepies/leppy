import { createTurnClient } from "@onkeiki/channels";
import type { TurnCtx } from "./identity";

// Reaching the person through Keiki from tool code.

const AGENT_ID = "cb1263e4-499f-4d67-825b-625023bba30d";
const API = "https://onkeiki.com/api/v1";

/**
 * The Keiki client for the turn in progress: upload and send a file, download
 * an attachment the person sent. Returns null outside a Keiki turn (tests, the
 * simulator), so callers must cope without it.
 */
export function turnClient(ctx: TurnCtx) {
  const a = ctx.session.auth.current?.attributes ?? {};
  const { keikiTurnId, keikiTurnToken, keikiMcpUrl } = a as Record<string, string | undefined>;
  if (!keikiTurnId || !keikiTurnToken || !keikiMcpUrl) return null;
  // The turn's own address sits beside the MCP address: .../api/v1/turns/<turn id>.
  const turnUrl = `${keikiMcpUrl.replace(/\/harness\/mcp.*$/, "")}/turns/${keikiTurnId}`;
  return createTurnClient({ turnUrl, turnToken: keikiTurnToken });
}

/**
 * Ask Keiki to start a turn in someone's conversation so Leppy can tell them
 * something unprompted. Only reaches people who have texted before, and Keiki
 * refuses more than three sends to a person between their replies.
 * Returns whether Keiki accepted it; never throws.
 */
export async function sendNotice(phone: string, text: string): Promise<{ ok: boolean; detail: string }> {
  const key = process.env.KEIKI_API_KEY;
  if (!key) return { ok: false, detail: "KEIKI_API_KEY is not set" };
  if (!/^\+\d{8,15}$/.test(phone)) return { ok: false, detail: "not a phone number Keiki can reach" };
  try {
    const res = await fetch(`${API}/developer/agents/${AGENT_ID}/notice`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ phone, text: `${NOTICE_PREFIX} ${text}` }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.text();
    return { ok: res.ok, detail: body.slice(0, 200) };
  } catch (e) {
    return { ok: false, detail: String(e).slice(0, 200) };
  }
}

/** Marks a message as coming from Leppy's own server. agent/hooks/notice.ts delivers the rest of it. */
export const NOTICE_PREFIX = "LEPPY-NOTICE:";

/** The text of the messages a turn opened with. */
export function turnText(turn: { input: readonly { kind: string; text?: string }[] } | null | undefined): string {
  return (turn?.input ?? []).map((p) => (p.kind === "text" ? (p.text ?? "") : "")).join("\n");
}

// On iMessage, Keiki puts a line naming the message in front of what the
// person wrote: "[Message; message_id=abc123]". The words follow on the next line.
const MESSAGE_LINE = /^\[Message;[^\]\n]*\]\s*\n?/gm;

/** What the person actually wrote on this turn, without Keiki's message line. */
export function messageBody(turn: Parameters<typeof turnText>[0]): string {
  return turnText(turn).replace(MESSAGE_LINE, "").trim();
}

/** Keiki's id for the message a piece of turn text opened with, for reacting to it. Null when there is none. */
export function messageIdIn(text: string): string | null {
  const ids = [...text.matchAll(/\[Message;[^\]\n]*\bmessage_id=([^;\s\]]+)/g)];
  return ids.length ? ids[ids.length - 1]![1]! : null;
}

// Keiki wraps a notice before the agent sees it: an opening line that starts
// with WRAP_OPEN, the notice text, a blank line, then a paragraph that starts
// with WRAP_CLOSE.
const WRAP_OPEN = "[Platform notice";
const WRAP_CLOSE = "\n\nThis turn delivers nothing on its own";

/**
 * The words to pass on if this turn was started by a notice from Leppy's
 * server and by nothing else, otherwise null. Throws if it is such a notice
 * but Keiki's wrapping is not the one known here, so that a changed format
 * fails the turn instead of texting the wrapper to someone.
 */
export function noticeBody(turn: Parameters<typeof turnText>[0]): string | null {
  const text = turnText(turn).trim();
  if (!text.startsWith(WRAP_OPEN)) return null;
  const start = text.indexOf(`\n${NOTICE_PREFIX}`);
  if (start < 0) return null; // a platform notice from someone else: the model decides
  const end = text.indexOf(WRAP_CLOSE, start);
  if (end < 0) throw new Error("A LEPPY-NOTICE arrived in a wrapping this code does not know.");
  const body = text.slice(start + 1 + NOTICE_PREFIX.length, end).trim();
  if (!body) throw new Error("A LEPPY-NOTICE arrived with no text.");
  return body;
}

export function isNoticeTurn(turn: Parameters<typeof turnText>[0]): boolean {
  return noticeBody(turn) !== null;
}
