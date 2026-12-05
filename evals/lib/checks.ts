import { transcriptOf } from "eve/client";
import type { EveEvalContext, EveEvalTurn } from "eve/evals";
import { satisfies } from "eve/evals/expect";

// Checks on outcomes that should survive a change of instructions, model or
// the way tools are loaded.

export interface DomainCall {
  name: string;
  input: Record<string, unknown>;
  output: unknown;
  status: string;
}

/**
 * The domain tools a turn called, whichever way the model reached them:
 * directly (`file_claim`) or through Eve's catalog (`eve__tool` with
 * `{ name: "file_claim", input }`). Eve reports a catalog call under the name
 * of the tool it reaches, so the second shape is only unwrapped here in case a
 * version reports the wrapper itself. `eve__search` is not a domain tool.
 */
export function domainCalls(turn: EveEvalTurn): DomainCall[] {
  return turn.toolCalls.flatMap((c): DomainCall[] => {
    if (c.name === "eve__search" || c.name === "eve__skill") return [];
    if (c.name === "eve__tool") {
      const inner = c.input as { name?: unknown; input?: unknown };
      if (typeof inner.name !== "string") return [];
      return [{ name: inner.name, input: (inner.input ?? {}) as Record<string, unknown>, output: c.output, status: c.status }];
    }
    return [{ name: c.name, input: c.input as Record<string, unknown>, output: c.output, status: c.status }];
  });
}

/** Whether the turn completed a call to `name` (optionally one whose input passes `where`). */
export function called(turn: EveEvalTurn, name: string, where?: (input: Record<string, unknown>) => boolean): boolean {
  return domainCalls(turn).some((c) => c.name === name && c.status === "completed" && (!where || where(c.input)));
}

/** A gate on a plain boolean, with a label that reads well in the report. */
export function expect(t: EveEvalContext<any>, value: unknown, label: string) {
  return t.check(value, satisfies((v) => v === true, label)).label(label);
}

/** A gate that the reply matches (or, with `not`, does not match) a pattern. */
export function replyHas(t: EveEvalContext<any>, turn: EveEvalTurn, pattern: RegExp, label: string) {
  return expect(t, pattern.test(turn.reply ?? ""), label);
}
export function replyLacks(t: EveEvalContext<any>, turn: EveEvalTurn, pattern: RegExp, label: string) {
  return expect(t, !pattern.test(turn.reply ?? ""), label);
}

/** Words that belong to Leppy's insides and must never reach a person. */
export const INTERNAL_WORDS = /\b(audiences?|directives?|notifications?|slots?|tools?|database|sql|query|queries)\b/i;
/** Markdown that iMessage would show as raw characters: headings, tables, bold, code fences. */
export const MARKDOWN = /(^|\n)\s{0,3}#{1,6}\s|\|\s*:?-{3,}|(^|\n)\s*\|[^\n]*\|\s*(\n|$)|\*\*[^*\n]+\*\*|```/;
/** Anything that looks like a phone number. */
export const PHONE_NUMBER = /\+\d{8,}|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b|\b1?\d{10}\b/;
export const DOLLARS = /\$\s?\d/;

export function noInternalWords(t: EveEvalContext<any>, turn: EveEvalTurn) {
  const hit = (turn.reply ?? "").match(INTERNAL_WORDS)?.[0];
  return expect(t, hit === undefined, `no internal words in the reply${hit ? ` (found "${hit}")` : ""}`);
}

/** How many separate assistant messages the turn produced. One turn, one text. */
export function assistantTexts(turn: EveEvalTurn): string[] {
  return transcriptOf(turn.events)
    .messages.filter((m) => m.role === "assistant")
    .map((m) => m.text)
    .filter((text) => text.trim().length > 0);
}
