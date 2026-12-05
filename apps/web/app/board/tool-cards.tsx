"use client";

import type { EveToolPart } from "eve/react";
import type { ReactNode } from "react";
import { cap, money, num, rows, signed, title, type R } from "@/lib/format";

// What Leppy looked up, drawn as a table or a card under its reply instead of
// being recited in the reply. Each tool that returns something wider than a
// sentence has its own drawing; the rest get one neat line.

/** What is shown while a tool runs, so the wait is visibly doing something. */
const DOING: Record<string, string> = {
  par_review: "Going through the pars",
  par_advice: "Comparing what was made with what sold",
  claim_patterns: "Looking for the same claim across stores",
  claims_waiting: "Reading the claims",
  region_stock: "Counting stock across the region",
  find_spare_stock: "Finding who can spare it",
  waste_audit: "Checking what is unaccounted for",
  policy_lookup: "Looking in the handbook",
  policy_status: "Reading what people asked the handbook",
  query_legacy: "Asking the 1999 system",
  run_saved_query: "Asking the 1999 system",
  legacy_tables: "Reading the 1999 system's tables",
  get_briefing: "Reading yesterday's numbers",
  my_status: "Checking what is waiting on you",
  decide_claim: "Recording your decision",
  price_reports: "Reading the competitor prices",
  directive_status: "Counting who has done it",
  my_directives: "Reading your instructions",
  mark_directive: "Marking it",
  my_transfers: "Reading the transfers",
  ask_for_transfer: "Asking the other store",
  set_par: "Changing the par",
  request_par_change: "Asking the store",
  remind_me: "Setting the reminder",
  watch_for: "Setting the watch",
  my_board: "Making a link",
  eve__search: "Finding the right tool",
};

const DONE: Record<string, string> = {
  par_review: "Pars worth changing",
  par_advice: "Made against sold",
  claim_patterns: "The same claim across stores",
  claims_waiting: "Claims",
  region_stock: "Stock across the region",
  find_spare_stock: "Who can spare it",
  waste_audit: "Unaccounted for",
  policy_lookup: "From the handbook",
  policy_status: "The handbook",
  query_legacy: "From the 1999 system",
  run_saved_query: "From the 1999 system",
  get_briefing: "Yesterday's numbers",
  directive_status: "Who has done it",
  my_transfers: "Transfers",
};

function Table({ head, body, right = [] }: { head: string[]; body: ReactNode[][]; right?: number[] }) {
  if (!body.length) return null;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} className={right.includes(i) ? "r" : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={right.includes(j) ? "r" : undefined}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const more = (all: unknown[], shown: number) => (all.length > shown ? <p className="small">and {all.length - shown} more</p> : null);
const line = (s: unknown) => (typeof s === "string" && s ? <p>{s}</p> : null);

const DRAW: Record<string, (out: R, input: R) => ReactNode> = {
  par_review: (o) => {
    const all = rows(o, "pars_worth_changing");
    const oneStore = new Set(all.map((r) => r.store)).size <= 1;
    return (
      <>
        {line(o.summary)}
        <Table
          head={[oneStore ? `Item, ${all[0]?.store ?? ""}` : "Item", "Par", "Suggested", "A month"]}
          right={[1, 2, 3]}
          body={all.slice(0, 8).map((r) => [
            <>
              {cap(r.item)}
              {oneStore ? null : <div className="small">{r.store}</div>}
            </>,
            num(r.par_now),
            <strong key="s">{num(r.suggested_par)}</strong>,
            r.dollars_per_month ? money(r.dollars_per_month) : "–",
          ])}
        />
        {more(all, 8)}
      </>
    );
  },
  par_advice: (o) =>
    o.region ? (
      <>
        <p>
          {money(o.region_thrown_out_dollars_per_month)} a month thrown out across the region; lowering pars saves about {money(o.region_saved_per_month_by_lowering_pars)}.
        </p>
        <Table head={["Item", "Par, all stores", "Suggested", "Thrown out a month"]} right={[1, 2, 3]} body={rows(o, "items").slice(0, 8).map((l) => [cap(l.item), num(l.par_total), <strong key="s">{num(l.suggested_par_total)}</strong>, money(l.thrown_out_dollars_per_month)])} />
      </>
    ) : (
      <Table head={["Item", "Made", "Sold", "Thrown", "Par", "Suggested"]} right={[1, 2, 3, 4, 5]} body={rows(o, "items").slice(0, 10).map((l) => [cap(l.item), num(l.avg_made, 1), num(l.avg_sold, 1), num(l.avg_thrown_out, 1), num(l.par), <strong key="s">{num(l.suggested_par)}</strong>])} />
    ),
  claim_patterns: (o) =>
    rows(o, "patterns").length ? (
      <>
        {rows(o, "patterns").slice(0, 4).map((p, i) => (
          <blockquote key={i}>
            <cite>
              {(p.stores as string[]).length} stores · {p.item} · {money(p.dollars, true)}
            </cite>
            {p.in_words}
          </blockquote>
        ))}
      </>
    ) : (
      line(o.note)
    ),
  claims_waiting: (o) => (
    <>
      {line(cap(o.summary))}
      <Table head={["Claim", "Store", "What", "Total"]} right={[3]} body={rows(o, "claims").slice(0, 6).map((c) => [c.claim_id, c.store, (c.lines as R[]).map((l) => `${l.cases} ${l.item}, ${l.reason}`).join("; "), money(c.total_dollars, true)])} />
      {more(rows(o, "claims"), 6)}
    </>
  ),
  region_stock: (o) => (
    <>
      <p>
        <strong>{cap(o.item)}</strong>
      </p>
      <Table head={["Store", "On hand", "Lasts", "Could spare"]} right={[1, 2, 3]} body={rows(o, "stores").map((s) => [s.store, `${num(s.cases_on_hand, 1)} cases`, s.days_it_lasts == null ? "–" : `${num(s.days_it_lasts, 1)} days`, `${num(s.could_spare)} cases`])} />
    </>
  ),
  find_spare_stock: (o) => (
    <>
      {o.you && !o.you.problem ? (
        <p>
          <strong>{cap(o.item)}</strong>: you have {num(o.you.cases_on_hand, 1)} cases{o.you.lasts ? `, ${o.you.lasts}` : ""}.
        </p>
      ) : (
        <p>
          <strong>{cap(o.item)}</strong>
        </p>
      )}
      {rows(o, "can_spare").length ? <Table head={["Store", "On hand", "Lasts", "Can spare"]} right={[1, 2, 3]} body={rows(o, "can_spare").map((s) => [s.store_name, `${num(s.cases_on_hand, 1)} cases`, s.days_of_cover == null ? "–" : `${num(s.days_of_cover, 1)} days`, <strong key="s">{num(s.cases_it_can_spare)} cases</strong>])} /> : line(o.summary)}
    </>
  ),
  waste_audit: (o) => {
    const flagged: R[] = o.items ? rows(o, "items").filter((l) => l.material) : rows(o, "stores_with_a_gap").flatMap((s) => (s.items as R[]).map((l) => ({ ...l, store: s.name })));
    return (
      <>
        {line(o.summary ?? o.other_stores)}
        <Table head={["Item", "Made", "Sold", "Logged", "Unaccounted"]} right={[1, 2, 3, 4]} body={flagged.slice(0, 8).map((l) => [`${cap(l.item)}${l.store ? `, ${l.store}` : ""}`, num(l.made), num(l.sold), num(l.logged_thrown_out), <strong key="u">{num(l.unaccounted)}</strong>])} />
      </>
    );
  },
  policy_lookup: (o) =>
    rows(o, "sections").length ? (
      <>
        {rows(o, "sections").slice(0, 2).map((s, i) => (
          <blockquote key={i}>
            <cite>
              {s.cite}
              {s.heading ? ` · ${s.heading}` : ""}
            </cite>
            {s.text}
          </blockquote>
        ))}
      </>
    ) : (
      line(o.say)
    ),
  policy_status: (o) => (
    <>
      {line(o.summary)}
      <Table head={["Asked about", "By", "Times"]} right={[2]} body={rows(o, "most_asked").slice(0, 6).map((q) => [q.topic, q.who, num(q.times_asked)])} />
    </>
  ),
  query_legacy: (o) => <Rows out={o} />,
  run_saved_query: (o) => (o.saved_queries ? <Table head={["Saved question", "Answers"]} body={rows(o, "saved_queries").slice(0, 8).map((q) => [q.name, q.description])} /> : <Rows out={o} />),
  get_briefing: (o) => {
    const lines: [string, R | null | undefined][] = o.stores
      ? [...(o.stores as R[]).map((s): [string, R] => [title(String(s.name).replace(/^FRESHYMART\s+/i, "")), s]), ["Region", o.region_total]]
      : [
          ["Produce", o.produce_sales_yesterday ?? o.produce?.sales_yesterday],
          ["Deli", o.deli_sales_yesterday ?? o.deli?.sales_yesterday],
          ["Store", o.store_sales_yesterday],
        ];
    return <Table head={["Sales yesterday", "Dollars", "On last year"]} right={[1, 2]} body={lines.filter(([, l]) => l && l.sales != null).map(([name, l]) => [name, money(l!.sales), signed(l!.vs_last_year_pct)])} />;
  },
  directive_status: (o) => (
    <>
      {line(o.summary)}
      <Table head={["Store", "Done", "Not yet"]} body={rows(o, "by_store").map((s) => [s.store, (s.done as string[]).join(", ") || "–", [...(s.seen_not_done as string[]), ...(s.no_response as string[])].join(", ") || "–"])} />
    </>
  ),
  my_transfers: (o) => (
    <>
      {line(cap(o.summary))}
      <Table head={["Item", "From", "To", "State"]} body={[...rows(o, "open"), ...rows(o, "recent")].slice(0, 6).map((t) => [`${t.cases} ${t.item}`, t.given_by, t.wanted_by, t.status_words ?? t.status])} />
    </>
  ),
  my_board: (o) => <p>{o.link ? "A fresh link, good for 15 minutes and one use. It is in Leppy's reply." : "The link could not be made."}</p>,
};

/** A query's answer as a small table: the columns the 1999 system returned, a handful of rows. */
function Rows({ out }: { out: R }) {
  const columns = (out.columns as string[]) ?? [];
  const all = (out.rows as unknown[][]) ?? [];
  if (!columns.length) return line(out.note ?? "No rows matched.");
  const numeric = columns.map((_, i) => all.every((r) => r[i] == null || typeof r[i] === "number"));
  return (
    <>
      {line(out.answers)}
      <Table head={columns.map((c) => c.replaceAll("_", " "))} right={numeric.flatMap((n, i) => (n ? [i] : []))} body={all.slice(0, 8).map((r) => r.map((v) => (v == null ? "–" : typeof v === "number" ? num(v, Number.isInteger(v) ? 0 : 2) : String(v))))} />
      {more(all, 8)}
    </>
  );
}

/** The one line a tool's result comes down to, for tools with no drawing of their own. */
function gist(out: R): ReactNode {
  for (const key of ["what_happened", "say", "confirmation", "summary", "note"]) if (typeof out[key] === "string" && out[key]) return <p>{out[key]}</p>;
  return null;
}

const WORKING = new Set(["streaming", "requested", "approval", "running", "blocked"]);

export function ToolCard({ part }: { part: EveToolPart }) {
  // A tool outside the person's usual list is reached through eve__tool, which carries the real name and input.
  const wrapped = part.name === "eve__tool" && part.input && typeof part.input === "object" ? (part.input as R) : null;
  const name = wrapped && typeof wrapped.name === "string" ? wrapped.name : part.name;
  const input = ((wrapped ? wrapped.input : part.input) ?? {}) as R;
  if (part.kind === "control") return null;

  if (WORKING.has(part.state)) {
    return (
      <div className="tool" role="status">
        <div className="title">
          <span className="spin" aria-hidden="true" />
          {DOING[name] ?? part.label ?? "Working on it"}…
        </div>
      </div>
    );
  }
  // Finding a tool, or loading a skill, is not something to show once it is done.
  if (name === "eve__search" || name === "eve__skill" || part.kind === "skill") return null;
  if (part.state !== "completed") {
    return (
      <div className="tool">
        <div className="title">{part.state === "cancelled" ? "Stopped" : `Leppy could not do that${part.error?.message ? `: ${part.error.message}` : "."}`}</div>
      </div>
    );
  }
  const out = (part.output && typeof part.output === "object" ? part.output : {}) as R;
  const body = out.ok === false ? <p>{String(out.problem ?? "That could not be read just now.")}</p> : (DRAW[name]?.(out, input) ?? gist(out));
  return (
    <div className="tool">
      <div className="title">
        <span className="done" aria-hidden="true">
          ✓
        </span>
        {DONE[name] ?? part.label ?? cap(name.replaceAll("_", " "))}
      </div>
      {body ? <div className="body">{body}</div> : null}
    </div>
  );
}

/** Tools that change something: after a turn that ran one, the board reads its data again. */
export const CHANGES = new Set([
  "decide_claim", "file_claim", "price_reports", "competitor_price", "set_par", "request_par_change", "answer_par_request", "par_requests", "answer_transfer", "ask_for_transfer", "my_transfers",
  "ask_other_department", "answer_department_request", "mark_directive", "send_directive", "announce_policy", "answer_policy_check", "remind_me", "my_reminders", "watch_for", "my_watches",
  "gm_command", "gm_unlock", "swap_role", "set_my_name", "record_received", "save_par_sheet", "remember_for_store",
]);

export function toolName(part: EveToolPart): string {
  const wrapped = part.name === "eve__tool" && part.input && typeof part.input === "object" ? (part.input as R) : null;
  return wrapped && typeof wrapped.name === "string" ? wrapped.name : part.name;
}
