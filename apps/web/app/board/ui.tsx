"use client";

import { createContext, useContext, useId, useState, type ReactNode } from "react";
import type { R } from "@/lib/format";

// The small pieces every part of the board is made of.

export interface Pressed { ok: boolean; changed: boolean; says: string }

export interface BoardActions {
  /** Press a button: runs the same tool a text would, as the signed-in person. */
  act: (press: R) => Promise<Pressed>;
  /** Open the Ask Leppy panel and send a question with the record the person was looking at. */
  ask: (question: string, focus?: R, about?: string) => void;
  me: R;
  /** The sample files to text to Leppy, as the agent lists them. */
  samples: R[];
}

export const BoardContext = createContext<BoardActions | null>(null);

export function useBoard(): BoardActions {
  const ctx = useContext(BoardContext);
  if (!ctx) throw new Error("The board's pieces are drawn inside the board.");
  return ctx;
}

export interface Button { act: string; label: string; id?: number; note?: "required"; note_prompt?: string; primary?: boolean; [more: string]: unknown }

/**
 * The buttons on one record. A button that needs a reason opens a box for it
 * first. While a press is on its way every button of the record is held, so a
 * double tap is one press; a repeat after that comes back saying nothing changed.
 */
export function Actions({ buttons, children }: { buttons: Button[]; children?: ReactNode }) {
  const { act } = useBoard();
  const noteId = useId();
  const [pending, setPending] = useState<string | null>(null);
  const [asking, setAsking] = useState<Button | null>(null);
  const [note, setNote] = useState("");
  const [result, setResult] = useState<Pressed | null>(null);

  async function press(b: Button, withNote?: string) {
    if (pending) return;
    setPending(b.act);
    setResult(null);
    // Only what the agent's route reads is sent: which button, which record, and a reason.
    const { label: _label, note: _note, note_prompt: _prompt, primary: _primary, ...what } = b;
    const out = await act({ ...what, note: withNote });
    setResult(out);
    setPending(null);
    if (out.ok) {
      setAsking(null);
      setNote("");
    }
  }

  return (
    <div>
      <div className="actions">
        {buttons.map((b) => (
          <button key={b.act} type="button" className={`btn${b.primary ? " primary" : ""}`} disabled={pending !== null} aria-expanded={b.note ? asking?.act === b.act : undefined} onClick={() => (b.note ? setAsking(asking?.act === b.act ? null : b) : void press(b))}>
            {pending === b.act ? <span className="spin" aria-hidden="true" /> : null}
            {b.label}
          </button>
        ))}
        {children}
      </div>
      {asking ? (
        <form
          className="note"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) void press(asking, note.trim());
          }}
        >
          <label htmlFor={noteId}>{asking.note_prompt ?? "Why?"}</label>
          <textarea id={noteId} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} required autoFocus />
          <div className="actions">
            <button type="submit" className="btn primary" disabled={pending !== null || !note.trim()}>
              {pending ? <span className="spin" aria-hidden="true" /> : null}
              {asking.label}
            </button>
            <button type="button" className="btn" onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}
      {result ? (
        <p className={`result${result.changed ? "" : " no"}`} role="status">
          {result.says}
        </p>
      ) : null}
    </div>
  );
}

/** A quiet way to ask Leppy about the record it sits on. */
export function AskAbout({ question, focus, about, label = "Ask Leppy" }: { question: string; focus?: R; about?: string; label?: string }) {
  const { ask } = useBoard();
  return (
    <button type="button" className="btn quiet" onClick={() => ask(question, focus, about)}>
      {label}
    </button>
  );
}

/** One big number. Tapping it asks Leppy about it. `off` marks it, with a dot and in the line under it. */
export function Tile({ value, label, line, off, ask }: { value: ReactNode; label: string; line?: ReactNode; off?: boolean; ask: { question: string; focus?: R; about?: string } }) {
  const { ask: open } = useBoard();
  return (
    <button type="button" className={`tile${off ? " off" : ""}`} onClick={() => open(ask.question, ask.focus, ask.about)}>
      <span className="label">{label}</span>
      <span className="value">
        {value}
        {off ? <Dot /> : null}
      </span>
      {line ? <span className="line">{line}</span> : null}
    </button>
  );
}

/** The mark on a figure that is off. The row or tile always says why in words as well. */
export const Dot = () => (
  <i className="dot" role="img" aria-label="needs a look" />
);

/** Where the figures above come from, once, in one quiet line. */
export const Sources = ({ children }: { children: ReactNode }) => <p className="sources">{children}</p>;
