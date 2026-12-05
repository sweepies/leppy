"use client";

import { useState } from "react";
import type { R } from "@/lib/format";

// The guide: what Leppy is, how to try the demo, and everything it does, each
// with the exact words to text. The same content is the public /guide page and
// the Guide view on the board; it comes from the agent (agent/lib/abilities.ts),
// the list the "what can you do?" cards are made from.

const FILTERS: [string, string, string[]][] = [
  ["all", "All", []],
  ["produce", "Produce", ["produce_manager"]],
  ["deli", "Deli", ["deli_manager"]],
  ["store", "Store", ["store_manager"]],
  ["regional", "Regional", ["produce_regional_manager", "deli_regional_manager"]],
];

/** Words to text Leppy. A tap copies them; on a phone it also opens Messages with them filled in. */
function Say({ number, text, does }: { number: string; text: string | null; does: string }) {
  const [copied, setCopied] = useState(false);
  if (!text) return <li className="say plain">{does}</li>;
  return (
    <li className="say">
      <a
        href={`sms:${number}&body=${encodeURIComponent(text)}`}
        onClick={(e) => {
          void navigator.clipboard?.writeText(text).catch(() => {});
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
          // A laptop has no Messages to open: copying is the whole of it there.
          if (!window.matchMedia("(pointer: coarse)").matches) e.preventDefault();
        }}
      >
        <span className="text">{copied ? "Copied" : text}</span>
        <span className="does">{does}</span>
      </a>
    </li>
  );
}

export function Guide({ guide, job }: { guide: R; job?: string }) {
  const [filter, setFilter] = useState(FILTERS.find(([, , jobs]) => job && jobs.includes(job))?.[0] ?? "all");
  const jobs = FILTERS.find(([id]) => id === filter)![2];
  const abilities = (guide.abilities as R[]).filter((a) => !jobs.length || (a.jobs as string[]).some((j) => jobs.includes(j)));
  const number = String(guide.number);
  return (
    <div className="guide">
      <section className="card">
        <p>An AI agent for large retail chains. Everyone in the chain texts it.</p>
        <a className="btn primary" href={`sms:${number}&body=${encodeURIComponent(guide.join)}`}>
          Text {guide.join}
        </a>
        <p className="to">to {number.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 $1 $2 $3")}</p>
      </section>

      <h2>Try the demo</h2>
      <ul className="card saylist">
        {(guide.demo as R[]).map((d, i) => (
          <Say key={i} number={number} text={d.say} does={d.does} />
        ))}
      </ul>

      <h2>Two jobs, one claim</h2>
      <ol className="card saylist">
        {(guide.two_phones as R[]).map((d, i) => (
          <Say key={i} number={number} text={d.say} does={d.does} />
        ))}
      </ol>

      <h2>Everything Leppy does</h2>
      <div className="filter" role="tablist" aria-label="Job">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>
      <ul className="card saylist">
        {abilities.map((a) => (
          <Say key={a.area} number={number} text={a.say} does={a.does} />
        ))}
      </ul>

      <h2>How it works</h2>
      <p className="how">{(guide.how as string[]).join(" ")}</p>
    </div>
  );
}
