"use client";

import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { money, signed, unread, type R } from "@/lib/format";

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

// Where a figure comes from. This is the claim the product makes: it reads the
// systems a chain already has, and says which one each number came out of.
const SOURCES: Record<string, string> = {
  legacy: "from the 1999 system",
  par_sheet: "from a par sheet photo",
  invoice: "from an invoice photo",
  leppy: "from Leppy",
};

/** `short` drops the "from", for a column heading where the full tag would widen the column. */
export function Src({ source, short }: { source?: string; short?: boolean }) {
  if (!source || !SOURCES[source]) return null;
  return (
    <span className={`src ${source}`} title={SOURCES[source]}>
      <i aria-hidden="true" />
      {short ? SOURCES[source]!.replace(/^from (the |an? )?/, "") : SOURCES[source]}
    </span>
  );
}

export function AskAbout({ question, focus, about, label = "Ask Leppy" }: { question: string; focus?: R; about?: string; label?: string }) {
  const { ask } = useBoard();
  return (
    <button type="button" className="btn small quiet" onClick={() => ask(question, focus, about)} aria-label={`Ask Leppy about this: ${question}`}>
      {label}
    </button>
  );
}

export function Card({ title, sub, source, sources, ask, wide, className, children }: { title: string; sub?: ReactNode; source?: string; sources?: string[]; ask?: { question: string; focus?: R; about?: string }; wide?: boolean; className?: string; children: ReactNode }) {
  const tags = sources ?? (source ? [source] : []);
  return (
    <section className={`card${wide ? " wide" : ""}${className ? ` ${className}` : ""}`}>
      <header>
        <div>
          <h3>{title}</h3>
          {sub ? <p className="sub">{sub}</p> : null}
        </div>
        {ask ? (
          <div className="tools">
            <AskAbout {...ask} />
          </div>
        ) : null}
      </header>
      {children}
      {tags.length ? (
        <div className="foot">
          {tags.map((s) => (
            <Src key={s} source={s} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** A block the agent could not read shows its sentence; otherwise the block is drawn. */
export function Block({ data, children }: { data: unknown; children: (d: R) => ReactNode }) {
  if (data == null) return null;
  if (unread(data)) return <p className="problem">{data.problem}</p>;
  return <>{children(data as R)}</>;
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

export function Figure({ label, value, unit, against, down }: { label: string; value: ReactNode; unit?: string; against?: ReactNode; down?: boolean }) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">
        {value}
        {unit ? <span className="unit">{unit}</span> : null}
      </div>
      {against ? <div className={`against${down ? " down" : ""}`}>{against}</div> : null}
    </div>
  );
}

/** Yesterday's sales against the same day last year, the way a briefing says it. */
export function Sales({ label, line }: { label: string; line: R | null | undefined }) {
  if (!line || line.sales == null) return <Figure label={label} value="–" against="No sales were posted for yesterday." />;
  const down = line.vs_last_year_pct != null && Number(line.vs_last_year_pct) < 0;
  return <Figure label={label} value={money(line.sales)} against={line.last_year == null ? "no figure for last year" : `${signed(line.vs_last_year_pct)} against last year's ${money(line.last_year)}${down ? " ▼" : ""}`} down={down} />;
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

/** Seven days as a line: only drawn where the shape says something. */
export function Spark({ points, label }: { points: { date: string; dollars: number }[]; label: string }) {
  if (points.length < 2) return null;
  const w = 240;
  const h = 44;
  const max = Math.max(1, ...points.map((p) => p.dollars));
  const x = (i: number) => 4 + (i * (w - 8)) / (points.length - 1);
  const y = (v: number) => h - 5 - (v / max) * (h - 12);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.dollars).toFixed(1)}`).join(" ");
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path className="area" d={`${line} L${x(points.length - 1).toFixed(1)},${h} L${x(0).toFixed(1)},${h} Z`} />
      <path className="line" d={line} vectorEffect="non-scaling-stroke" />
      <circle cx={x(points.length - 1)} cy={y(points[points.length - 1]!.dollars)} r="3" />
    </svg>
  );
}

/** Made against sold for one item, as two bars on one scale. */
export function MadeSold({ made, sold, scale }: { made: number; sold: number; scale: number }) {
  const pct = (v: number) => `${Math.max(3, Math.round((v / Math.max(scale, 1)) * 100))}%`;
  return (
    <div className="bars" role="img" aria-label={`Made ${made} a day, sold ${sold} a day`}>
      <span style={{ width: pct(made) }} />
      <span className="sold" style={{ width: pct(sold) }} />
    </div>
  );
}

/** One cell of a grid: plain unless something is off, and then it says what in words. */
export function Cell({ value, why, off, ask }: { value: ReactNode; why?: ReactNode; off?: string | null; ask?: { question: string; focus?: R; about?: string } }) {
  const { ask: open } = useBoard();
  const inner = (
    <>
      <span className="v">{value}</span>
      {off || why ? <span className="why">{off ?? why}</span> : null}
    </>
  );
  if (!ask) return <span className={`cell${off ? " off" : ""}`}>{inner}</span>;
  return (
    <button type="button" className={`cell${off ? " off" : ""}`} onClick={() => open(ask.question, ask.focus, ask.about)} title="Ask Leppy about this" aria-label={`Ask Leppy about this: ${ask.question}`}>
      {inner}
    </button>
  );
}

export function Pill({ tone, children }: { tone?: "ok" | "warn" | "bad"; children: ReactNode }) {
  return <span className={`pill${tone ? ` ${tone}` : ""}`}>{children}</span>;
}
