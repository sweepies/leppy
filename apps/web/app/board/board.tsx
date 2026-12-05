"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cap, rows, unread, type R } from "@/lib/format";
import { Ask, type AskHandle } from "./ask";
import { BoardContext, type BoardActions, type Pressed } from "./ui";
import { DeliManager, GameMaster, NeedsYou, ProduceManager, RegionalManager, Samples, Section, StoreManager } from "./views";

// One person's board.
//
// The page holds no data of its own. It asks the agent for the signed-in
// person's board (GET /board/data, agent/channels/board.ts), draws it, and
// asks again every ten seconds while the tab is in view. A button posts to
// /board/act, which runs the same tool a text would.

const EVERY_MS = 10_000;

type Phase = "loading" | "ready" | "signed_out";

export function Board() {
  const [board, setBoard] = useState<R | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [trouble, setTrouble] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [updated, setUpdated] = useState(false);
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

  return (
    <BoardContext.Provider value={actions}>
      <BoardView board={board} trouble={trouble} updated={updated} askOpen={askOpen} />
      {askOpen ? null : (
        <button type="button" className="ask-open" onClick={() => setAskOpen(true)}>
          <img src="/leppy-avatar.jpg" alt="" width={38} height={38} />
          Ask Leppy
        </button>
      )}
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

/** The board itself, drawn from one answer of GET /board/data: "Needs you", then the numbers, then recent history. */
export function BoardView({ board, trouble, updated, askOpen }: { board: R; trouble: string | null; updated: boolean; askOpen: boolean }) {
  const me = board.me as R;
  const view = (board.view ?? {}) as R;
  const needCount = unread(board.needs) ? 0 : ((board.needs as R[]) ?? []).length + rows(view.claims, "groups").length - rows(view.claims, "groups").reduce((n, g) => n + (g.claims as R[]).length, 0);
  return (
    <div className={`page${askOpen ? " with-ask" : ""}`}>
      <header className="head">
        <img className="me" src="/leppy-avatar.jpg" alt="Leppy" width={52} height={52} />
        <div>
          <h1>{me.name ? `${me.name}'s board` : "Your board"}</h1>
          <p className="who">
            <b>{cap(me.role)}</b> · {me.place}
            {me.is_gm ? " · game master" : ""}
          </p>
        </div>
        <div className="chain">
          <img src="/brand/logo.png" alt="FreshyMart" />
          <div className="when">{board.story?.says}</div>
        </div>
      </header>
      <nav className="tabs" aria-label="On this board">
        <a href="#needs">Needs you{needCount ? ` (${needCount})` : ""}</a>
        <a href="#numbers">Numbers</a>
        <a href="#samples">Samples</a>
      </nav>

      {trouble ? (
        <p className="banner" role="status">
          {trouble}
        </p>
      ) : null}
      {updated ? (
        <p className="result" role="status" style={{ marginBottom: 14 }}>
          Leppy changed something. Your board is up to date.
        </p>
      ) : null}

      <Section title="Needs you" count={needCount} id="needs">
        <NeedsYou needs={board.needs} view={view} />
      </Section>

      {me.job === "produce_manager" ? <ProduceManager view={view} /> : null}
      {me.job === "deli_manager" ? <DeliManager view={view} me={me} /> : null}
      {me.job === "store_manager" ? <StoreManager view={view} me={me} /> : null}
      {me.job === "produce_regional_manager" || me.job === "deli_regional_manager" ? <RegionalManager view={view} me={me} /> : null}
      {board.gm ? <GameMaster gm={board.gm as R} /> : null}

      <Samples />
    </div>
  );
}

function Loading({ trouble }: { trouble: string | null }) {
  // The shapes the board will take, so nothing jumps when the figures arrive.
  return (
    <div className="page" aria-busy="true">
      <header className="head">
        <img className="me" src="/leppy-avatar.jpg" alt="Leppy" width={52} height={52} />
        <div>
          <h1>Your board</h1>
          <p className="who">{trouble ?? "Reading your stores…"}</p>
        </div>
      </header>
      <section className="section">
        <h2>Needs you</h2>
        <div className="skel" style={{ height: 132 }} />
      </section>
      <section className="section">
        <h2>Today</h2>
        <div className="grid two">
          <div className="skel" style={{ height: 150 }} />
          <div className="skel" style={{ height: 150 }} />
          <div className="skel wide" style={{ height: 320 }} />
        </div>
      </section>
    </div>
  );
}

function SignedOut() {
  return (
    <div className="landing">
      <main>
        <img className="me" src="/leppy-avatar.jpg" alt="" width={120} height={120} />
        <h1>Your board</h1>
        <p>Your board opens from a link Leppy texts you. Text Leppy &ldquo;board&rdquo; for a new one.</p>
        <a className="btn" href="/samples">
          New here? Text Leppy to join
        </a>
      </main>
    </div>
  );
}
