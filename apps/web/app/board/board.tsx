"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cap, rows, unread, type R } from "@/lib/format";
import { Ask, type AskHandle } from "./ask";
import { Guide } from "./guide";
import { BoardContext, type BoardActions, type Pressed } from "./ui";
import { DeliManager, GameMaster, NeedsYou, ProduceManager, RegionalManager, Samples, StoreManager, View } from "./views";

// One person's board.
//
// The page holds no data of its own. It asks the agent for the signed-in
// person's board (GET /board/data, agent/channels/board.ts), draws it, and
// asks again every ten seconds while the tab is in view. A button posts to
// /board/act, which runs the same tool a text would.

const EVERY_MS = 10_000;

type Phase = "loading" | "ready" | "signed_out";
export type Tab = "needs" | "numbers" | "samples" | "guide";
const TABS: [Tab, string][] = [
  ["needs", "Needs you"],
  ["numbers", "Numbers"],
  ["samples", "Samples"],
  ["guide", "Guide"],
];

export function Board() {
  const [board, setBoard] = useState<R | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [trouble, setTrouble] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [updated, setUpdated] = useState(false);
  // Which of the three views is showing. Null until the person picks one or the address names one.
  const [picked, setPicked] = useState<Tab | null>(null);
  const askRef = useRef<AskHandle>(null);
  const inFlight = useRef<Promise<R | null> | null>(null);

  const load = useCallback((): Promise<R | null> => {
    // One request at a time: a slow answer is not raced by the next tick.
    if (inFlight.current) return inFlight.current;
    const run = (async () => {
      try {
        const res = await fetch("/board/data", { cache: "no-store", credentials: "same-origin" });
        if (res.status === 401) {
          setPhase("signed_out");
          return null;
        }
        const data = (await res.json()) as R;
        if (!res.ok || data.ok === false) {
          setTrouble(typeof data.says === "string" ? data.says : "Your board could not be read just now. It will try again in a moment.");
          return null;
        }
        setBoard(data);
        setPhase("ready");
        setTrouble(null);
        return data;
      } catch {
        setTrouble("You seem to be offline. Your board will catch up when you are back.");
        return null;
      } finally {
        inFlight.current = null;
      }
    })();
    inFlight.current = run;
    return run;
  }, []);

  // The address remembers the view, so a reload comes back to it.
  useEffect(() => {
    const named = window.location.hash.slice(1);
    if (TABS.some(([t]) => t === named)) setPicked(named as Tab);
  }, []);

  useEffect(() => {
    void load();
    const tick = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    const seen = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [load]);

  const actions = useMemo<BoardActions>(
    () => ({
      me: board?.me ?? {},
      samples: (board?.samples as R[]) ?? [],
      async act(press) {
        let out: Pressed;
        try {
          const res = await fetch("/board/act", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(press) });
          if (res.status === 401) setPhase("signed_out");
          const data = (await res.json()) as R;
          out = { ok: data.ok === true, changed: data.changed === true, says: typeof data.says === "string" ? data.says : "That could not be done just now." };
        } catch {
          out = { ok: false, changed: false, says: "That did not go through. Check your connection and try again." };
        }
        await load();
        return out;
      },
      ask(question, focus, about) {
        setAskOpen(true);
        askRef.current?.send(question, focus, about);
      },
    }),
    [board?.me, board?.samples, load],
  );

  if (phase === "signed_out") return <SignedOut />;
  if (phase === "loading" || !board) return <Loading trouble={trouble} />;

  const me = board.me as R;
  const tab = picked ?? (countNeeds(board) ? "needs" : "numbers");

  return (
    <BoardContext.Provider value={actions}>
      <BoardView
        board={board}
        trouble={trouble}
        updated={updated}
        askOpen={askOpen}
        tab={tab}
        onTab={(t) => {
          setPicked(t);
          History.prototype.replaceState.call(window.history, window.history.state, "", `#${t}`);
          window.scrollTo(0, 0);
        }}
        onAsk={() => setAskOpen(true)}
      />
      {/* Keyed on the job: a swap made by text starts a fresh conversation here. */}
      <Ask
        key={String(me.key)}
        ref={askRef}
        me={me}
        open={askOpen}
        chips={(board.ask?.chips as string[]) ?? []}
        overCap={board.ask?.over_cap === true}
        overCapSays={String(board.ask?.over_cap_says ?? "")}
        onClose={() => setAskOpen(false)}
        onSettled={async (changed) => {
          const fresh = await load();
          setUpdated(changed);
          if (changed) setTimeout(() => setUpdated(false), 6000);
          return fresh;
        }}
      />
    </BoardContext.Provider>
  );
}

/** How many things wait on the person: a group of claims counts once. */
function countNeeds(board: R): number {
  if (unread(board.needs)) return 0;
  const groups = rows(board.view?.claims, "groups");
  return ((board.needs as R[]) ?? []).length + groups.length - groups.reduce((n, g) => n + (g.claims as R[]).length, 0);
}

interface ViewProps { board: R; trouble: string | null; updated: boolean; askOpen: boolean; tab: Tab; onTab: (t: Tab) => void; onAsk: () => void }

/** The board, drawn from one answer of GET /board/data: a line saying whose it is, three views, and Ask Leppy along the bottom. */
export function BoardView({ board, trouble, updated, askOpen, tab, onTab, onAsk }: ViewProps) {
  const me = board.me as R;
  const view = (board.view ?? {}) as R;
  const needCount = countNeeds(board);
  return (
    <div className={`page${askOpen ? " with-ask" : ""}`}>
      <header className="top">
        <p className="who">
          <img src="/leppy-avatar.jpg" alt="" width={28} height={28} />
          <span>
            <b>{me.name ?? "Your board"}</b> · {cap(me.role)} · {me.place}
          </span>
        </p>
        <nav className="seg" aria-label="Views">
          {TABS.map(([t, label]) => (
            <button key={t} type="button" aria-current={tab === t ? "page" : undefined} onClick={() => onTab(t)}>
              {label}
              {t === "needs" && needCount ? <span className="count">{needCount}</span> : null}
            </button>
          ))}
        </nav>
      </header>

      <View>
        {trouble ? (
          <p className="banner" role="status">
            {trouble}
          </p>
        ) : null}
        {updated ? (
          <p className="result" role="status">
            Leppy changed something. This is up to date.
          </p>
        ) : null}
        {tab === "needs" ? <NeedsYou needs={board.needs} view={view} /> : null}
        {tab === "numbers" ? (
          <>
            {me.job === "produce_manager" ? <ProduceManager view={view} /> : null}
            {me.job === "deli_manager" ? <DeliManager view={view} /> : null}
            {me.job === "store_manager" ? <StoreManager view={view} /> : null}
            {me.job === "produce_regional_manager" || me.job === "deli_regional_manager" ? <RegionalManager view={view} me={me} /> : null}
            {board.gm ? <GameMaster gm={board.gm as R} /> : null}
          </>
        ) : null}
        {tab === "samples" ? <Samples /> : null}
        {tab === "guide" && board.guide ? <Guide guide={board.guide as R} job={me.job} /> : null}
      </View>

      {askOpen ? null : (
        <div className="askbar">
          <button type="button" onClick={onAsk}>
            <img src="/leppy-avatar.jpg" alt="" width={32} height={32} />
            <span>Ask Leppy…</span>
          </button>
        </div>
      )}
    </div>
  );
}

function Loading({ trouble }: { trouble: string | null }) {
  // The shapes the board will take, so nothing jumps when the figures arrive.
  return (
    <div className="page" aria-busy="true">
      <header className="top">
        <p className="who">
          <img src="/leppy-avatar.jpg" alt="" width={28} height={28} />
          <span>{trouble ?? "Your board"}</span>
        </p>
        <div className="seg skel" style={{ height: 44 }} />
      </header>
      <View>
        <div className="tiles">
          <div className="skel" style={{ height: 96 }} />
          <div className="skel" style={{ height: 96 }} />
        </div>
        <div className="skel" style={{ height: 240 }} />
      </View>
    </div>
  );
}

function SignedOut() {
  return (
    <div className="landing">
      <main>
        <img className="me" src="/leppy-avatar.jpg" alt="" width={120} height={120} />
        <h1>Your board</h1>
        <p>Text Leppy &ldquo;board&rdquo; for a link.</p>
        <a className="btn" href="/samples">
          New here? Text Leppy to join
        </a>
      </main>
    </div>
  );
}
