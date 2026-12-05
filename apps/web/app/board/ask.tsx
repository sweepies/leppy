"use client";

import { activity } from "eve/events";
import { useEveAgent, type EveMessage, type EveToolPart } from "eve/react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { R } from "@/lib/format";
import { CHANGES, ToolCard, toolName } from "./tool-cards";

// Ask Leppy: the same agent that answers a text, beside the board.
//
// It talks to the agent's own Eve routes on this site. The board's session
// cookie goes with every request, and agent/channels/eve.ts turns it into the
// person's phone number, so Leppy applies the same checks it applies to a
// text from them. The conversation is its own Eve session, apart from the
// iMessage one.

export interface AskHandle {
  /** Send a question, with the record the person had open when they asked. */
  send: (question: string, focus?: R, about?: string) => void;
}

interface Props {
  ref: Ref<AskHandle>;
  me: R;
  open: boolean;
  chips: string[];
  overCap: boolean;
  overCapSays: string;
  onClose: () => void;
  /** A turn has settled. `changed` is true when a tool that changes something ran in it. */
  onSettled: (changed: boolean) => Promise<R | null>;
}

/**
 * True when the latest turn was stopped before Leppy replied. The board has no
 * stop button, so that is one of the agent's own hooks settling the turn by
 * code (agent/hooks/): the turn cap, or a game-master unlock.
 */
function stoppedByCode(events: readonly unknown[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as { type?: string; data?: { outcome?: string } };
    if (e.type === "turn.settled") return e.data?.outcome === "cancelled";
  }
  return false;
}

export function Ask({ ref, me, open, chips, overCap, overCapSays, onClose, onSettled }: Props) {
  const [draft, setDraft] = useState("");
  // What each of the person's messages was about, by its place among their messages.
  const [abouts, setAbouts] = useState<Record<number, string>>({});
  const [said, setSaid] = useState<string | null>(null);
  const sent = useRef(0);
  const lastSent = useRef("");
  const end = useRef<HTMLDivElement>(null);

  const agent = useEveAgent({
    onFinish(snapshot) {
      const last = snapshot.messages.filter((m) => m.role === "assistant").at(-1);
      const turnId = last?.metadata?.turnId;
      const tools = snapshot.messages.filter((m) => m.role === "assistant" && (turnId === undefined || m.metadata?.turnId === turnId)).flatMap((m) => m.parts.filter((p): p is EveToolPart => p.type === "tool"));
      const stopped = stoppedByCode(snapshot.events);
      void onSettled(stopped || tools.some((t) => CHANGES.has(toolName(t)))).then((board) => {
        // A turn settled by code has no reply to show, so the panel says what happened from the board's own facts.
        if (!stopped) setSaid(null);
        else if (board?.ask?.over_cap) setSaid(overCapSays);
        else if (/\bgm\s*unlock\b/i.test(lastSent.current)) setSaid(board?.me?.is_gm ? "Game master unlocked. Your board now has the game master's tools." : "That passphrase didn't work. Game-master commands stay locked.");
        else setSaid("Leppy stopped before answering. Try once more.");
      });
    },
  });

  const busy = agent.status === "busy";
  const blocked = overCap || agent.status === "resuming";

  function send(question: string, focus?: R, about?: string) {
    const text = question.trim();
    if (!text || blocked) return;
    setSaid(null);
    if (about) setAbouts((a) => ({ ...a, [sent.current]: about }));
    sent.current += 1;
    lastSent.current = text;
    // The record the person had open rides along for this turn only; it is not kept in the conversation.
    void agent.send(text, focus ? { clientContext: { on_their_board: focus } } : undefined).catch(() => {});
  }

  useImperativeHandle(ref, () => ({ send }));

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [agent.messages, busy, said, open]);

  return (
    <AskPanel
      me={me}
      open={open}
      chips={chips}
      messages={agent.messages}
      abouts={abouts}
      busy={busy}
      blocked={blocked}
      looking={activity(agent.view).kind === "calling"}
      said={said ?? (overCap ? overCapSays : null)}
      failed={agent.error !== undefined && !busy}
      overCap={overCap}
      draft={draft}
      onDraft={setDraft}
      onSend={(text) => send(text)}
      onClose={onClose}
      end={end}
    />
  );
}

interface PanelProps {
  me: R;
  open: boolean;
  chips: string[];
  messages: readonly EveMessage[];
  abouts: Record<number, string>;
  busy: boolean;
  blocked: boolean;
  looking: boolean;
  said: string | null;
  failed: boolean;
  overCap: boolean;
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text: string) => void;
  onClose: () => void;
  end?: Ref<HTMLDivElement>;
}

/** The panel as it is drawn, from a conversation's messages. */
export function AskPanel({ me, open, chips, messages, abouts, busy, blocked, looking, said, failed, overCap, draft, onDraft, onSend, onClose, end }: PanelProps) {
  const lastMessage = messages.at(-1);
  // Until Leppy's message has something to show, say that it is working.
  const waiting = busy && (lastMessage?.role !== "assistant" || lastMessage.parts.every((p) => p.type === "reasoning"));
  let mine = -1;

  return (
    <aside className="ask" hidden={!open} aria-label="Ask Leppy">
      <header>
        <img src="/leppy-avatar.jpg" alt="" width={34} height={34} />
        <div>
          <h2>Ask Leppy</h2>
          <span className="small">Same Leppy as your texts, as the {me.role}.</span>
        </div>
        <button type="button" className="btn small" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="talk" aria-live="polite">
        {messages.length === 0 ? (
          <>
            <p className="hello">Ask about anything on your board, or tap a figure. Try:</p>
            <div className="chips">
              {chips.map((c) => (
                <button key={c} type="button" className="chip" disabled={blocked} onClick={() => onSend(c)}>
                  {c}
                </button>
              ))}
            </div>
          </>
        ) : null}
        {messages.map((m) => {
          if (m.role === "user") mine += 1;
          return <Message key={m.id} message={m} about={m.role === "user" ? abouts[mine] : undefined} />;
        })}
        {waiting ? (
          <div className="tool" role="status">
            <div className="title">
              <span className="spin" aria-hidden="true" />
              {looking ? "Looking it up…" : "Leppy is thinking…"}
            </div>
          </div>
        ) : null}
        {said ? <div className="bubble leppy">{said}</div> : null}
        {failed ? (
          <div className="bubble leppy" role="alert">
            Leppy could not answer just now. Try once more.
          </div>
        ) : null}
        <div ref={end} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSend(draft);
          onDraft("");
        }}
      >
        <label className="sr" htmlFor="ask-leppy">
          Ask Leppy
        </label>
        <input id="ask-leppy" value={draft} onChange={(e) => onDraft(e.target.value)} placeholder={overCap ? "The demo's limit is reached" : "Ask Leppy…"} disabled={blocked} autoComplete="off" enterKeyHint="send" />
        <button type="submit" className="btn primary" disabled={blocked || !draft.trim()}>
          Send
        </button>
      </form>
    </aside>
  );
}

function Message({ message, about }: { message: EveMessage; about?: string }) {
  if (message.role === "user") {
    const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    return (
      <>
        {about ? <div className="about">about {about}</div> : null}
        <div className={`bubble user${message.metadata?.status === "failed" ? " failed" : ""}`}>{text}</div>
      </>
    );
  }
  return (
    <>
      {message.parts.map((p, i) => {
        if (p.type === "text") return p.text.trim() ? <div key={p.id ?? i} className="bubble leppy">{p.text}</div> : null;
        if (p.type === "tool") return <ToolCard key={p.callId} part={p} />;
        return null;
      })}
    </>
  );
}
