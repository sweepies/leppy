"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { cap, money, num, rows, signed, title, unread, type R } from "@/lib/format";
import { Actions, AskAbout, Dot, Sources, Tile, useBoard, type Button } from "./ui";

// The board's three views: Needs you, Numbers, Samples. Every figure was read
// by the agent with the same function Leppy answers a text with; this file
// only lays it out, and keeps it to what fits a phone.

const QUESTIONS: Record<string, string> = {
  claim: "What should I know about this claim before I decide?",
  price_report: "What happens to the margin if we match this price?",
  par_request: "What do the numbers say about this par change?",
  transfer: "Can we spare this without running short ourselves?",
  dept_request: "Do we have enough of this to set some aside?",
  instruction: "What exactly do I need to do for this?",
  policy_change: "What does this policy change mean for me?",
  policy_check: "Help me answer this check question.",
};

const short = (name: unknown) => String(name ?? "").replace(/^FRESHYMART\s+/i, "");
/** "$1.2k" from 1,169: a table on a phone has room for three characters of dollars, not six. */
const kilo = (n: unknown) => (Number(n) >= 10000 ? `$${(Number(n) / 1000).toFixed(0)}k` : money(n));

// ---------------------------------------------------------------------------
// Needs you
// ---------------------------------------------------------------------------

function ClaimGroup({ group }: { group: R }) {
  const claims = group.claims as R[];
  const [open, setOpen] = useState(false);
  return (
    <article className="card need">
      <p className="says">
        {group.stores.length} stores claimed {group.item}, {(group.reasons as string[]).join(" and ")}: {money(group.dollars, true)}.
      </p>
      <Actions buttons={[{ act: "approve_claims_with", label: `Approve all ${claims.length}`, item: group.itm_nbr, primary: true }]}>
        <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide" : "One by one"}
        </button>
        <AskAbout question={`Why are ${group.stores.length} stores claiming ${group.item}?`} focus={{ kind: "claim_pattern", item: group.item, itm_nbr: group.itm_nbr, claims: claims.map((c) => c.claim_id) }} about={`${group.item} claims`} label="Ask" />
      </Actions>
      {open ? (
        <ul className="members">
          {claims.map((c) => (
            <li key={c.claim_id}>
              <p>
                Claim {c.claim_id}, {c.store}, {money(c.total_dollars, true)}
              </p>
              <Actions
                buttons={[
                  { act: "approve_claim", label: "Approve", id: c.claim_id },
                  { act: "deny_claim", label: "Deny", id: c.claim_id, note: "required", note_prompt: "Why? The store reads this." },
                ]}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

export function NeedsYou({ needs, view }: { needs: unknown; view: R }) {
  if (unread(needs)) return <p className="quiet-line">{needs.problem}</p>;
  const list = (needs as R[]) ?? [];
  const groups = rows(view.claims, "groups");
  const grouped = new Set(groups.flatMap((g) => (g.claims as R[]).map((c) => `claim:${c.claim_id}`)));
  const rest = list.filter((n) => !grouped.has(n.ref));
  const prices = new Map(rows(view.prices, "open").map((p) => [`price:${p.report_id}`, p]));
  if (!groups.length && !rest.length) return <p className="quiet-line">Nothing needs you right now.</p>;
  return (
    <div className="needs">
      {groups.map((g) => (
        <ClaimGroup key={g.itm_nbr} group={g} />
      ))}
      {rest.map((n) => {
        const price = prices.get(n.ref);
        return (
          <article className="card need" key={n.ref}>
            <p className="says">
              {n.says}
              {price ? ` Margin ${num(price.margin_now_pct)}% now, ${num(price.margin_if_matched_pct)}% if matched.` : ""}
            </p>
            <Actions buttons={n.actions as Button[]}>
              <AskAbout question={QUESTIONS[n.kind] ?? "Tell me more about this."} focus={n.focus} about="this" label={n.kind === "policy_check" ? "Answer with Leppy" : "Ask"} />
            </Actions>
          </article>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Numbers: tiles
// ---------------------------------------------------------------------------

function SalesTile({ label, line, focus }: { label: string; line: R | null | undefined; focus: R }) {
  if (!line || line.sales == null) return null;
  const down = line.vs_last_year_pct != null && Number(line.vs_last_year_pct) < 0;
  return <Tile label={label} value={money(line.sales)} line={line.last_year == null ? undefined : `${signed(line.vs_last_year_pct)} vs LY`} off={down} ask={{ question: `How did ${label.toLowerCase()} go yesterday?`, focus: { kind: "sales", ...focus }, about: label.toLowerCase() }} />;
}

function ClaimsTile({ claims }: { claims: unknown }) {
  const waiting = rows(claims, "claims").filter((c) => c.state === "waiting");
  if (!waiting.length) return null;
  return <Tile label="Claims waiting" value={money(waiting.reduce((t, c) => t + Number(c.total_dollars), 0))} line={`${waiting.length} with regional`} ask={{ question: "Where do my claims stand?", focus: { kind: "claims" }, about: "claims" }} />;
}

function WasteTile({ sandwich, waste }: { sandwich: R | null | undefined; waste: unknown }) {
  const pct = sandwich?.last_7_days?.thrown_out_pct_of_made ?? sandwich?.thrown_out_pct_of_made;
  const target = sandwich?.target_pct;
  const dollars = unread(waste) ? null : (waste as R)?.total;
  if (pct == null && !dollars) return null;
  const over = pct != null && target != null && Number(pct) >= Number(target);
  return <Tile label="Thrown out, 7 days" value={dollars ? money(dollars) : `${num(pct, 1)}%`} line={pct == null ? undefined : `${num(pct, 1)}%${target != null ? `, goal ${target}%` : " of made"}`} off={over} ask={{ question: "Why is my waste where it is, and what is driving it?", focus: { kind: "waste" }, about: "waste" }} />;
}

// ---------------------------------------------------------------------------
// Numbers: the par table (deli manager, store manager)
// ---------------------------------------------------------------------------

function ParTable({ pars, sheet }: { pars: unknown; sheet?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  if (unread(pars) || rows(pars, "items").length === 0) return null;
  const d = pars as R;
  return (
    <section className="card table">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th className="r">Par</th>
            <th className="r">Suggest</th>
            <th className="r">$/mo</th>
          </tr>
        </thead>
        <tbody>
          {rows(d, "items").map((l) => (
            <Fragment key={l.itm_nbr}>
              <tr className="tap" aria-expanded={open === l.itm_nbr} tabIndex={0} onClick={() => setOpen(open === l.itm_nbr ? null : l.itm_nbr)} onKeyDown={(e) => (e.key === "Enter" ? setOpen(open === l.itm_nbr ? null : l.itm_nbr) : undefined)}>
                <th scope="row">{cap(String(l.item).replace(/ sandwich$| 8pc$/, ""))}</th>
                <td className="r">{num(l.par)}</td>
                <td className="r">
                  {l.change ? <Dot /> : null}
                  {num(l.suggested_par)}
                </td>
                <td className="r">{kilo(l.thrown_out_dollars_per_month)}</td>
              </tr>
              {open === l.itm_nbr ? (
                <tr className="detail">
                  <td colSpan={4}>
                    <p>
                      Made {num(l.avg_made, 1)}, sold {num(l.avg_sold, 1)}, thrown out {num(l.avg_thrown_out, 1)} a day.
                      {l.par_changed ? ` ${l.par_changed}` : ""}
                    </p>
                    <Actions buttons={d.can_set && l.change ? [{ act: "set_par", label: `Set par to ${l.suggested_par}`, item: l.itm_nbr, par: l.suggested_par, primary: true }] : []}>
                      <AskAbout question={`What should my ${l.item} par be, and why?`} focus={{ kind: "par", item: l.item, itm_nbr: l.itm_nbr, par: l.par, suggested_par: l.suggested_par }} about={l.item} />
                    </Actions>
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
      <Sources>
        Made from par sheet photos · sold and thrown out from the 1999 system · pars from Leppy
        {sheet ? (
          <>
            {" · "}
            <a href={sheet} target="_blank" rel="noreferrer">
              Par sheet
            </a>
          </>
        ) : null}
      </Sources>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Numbers: one board per job
// ---------------------------------------------------------------------------

export function ProduceManager({ view }: { view: R }) {
  const b = unread(view.briefing) ? null : (view.briefing as R);
  const [open, setOpen] = useState<number | null>(null);
  const truck = rows(b, "deliveries_today")[0];
  const stock = rows(view.stock, "items");
  return (
    <>
      <div className="tiles">
        <SalesTile label="Produce sales" line={b?.produce_sales_yesterday} focus={{ department: "produce" }} />
        {truck ? <Tile label={`Truck, ${truck.due ?? "today"}`} value={`${num(truck.cases)} cases`} line={title(truck.vendor).replace(/ Produce$/, "")} ask={{ question: "What's on the truck today?", focus: { kind: "deliveries", day: "today" }, about: "today's truck" }} /> : null}
        <ClaimsTile claims={view.claims} />
      </div>
      {stock.length ? (
        <section className="card table">
          <table>
            <thead>
              <tr>
                <th>On hand</th>
                <th className="r">Cases</th>
                <th className="r">Days</th>
              </tr>
            </thead>
            <tbody>
              {stock.map((i) => (
                <Fragment key={i.itm_nbr}>
                  <tr className="tap" aria-expanded={open === i.itm_nbr} tabIndex={0} onClick={() => setOpen(open === i.itm_nbr ? null : i.itm_nbr)} onKeyDown={(e) => (e.key === "Enter" ? setOpen(open === i.itm_nbr ? null : i.itm_nbr) : undefined)}>
                    <th scope="row">{cap(i.item)}</th>
                    <td className="r">{num(i.cases_on_hand, 1)}</td>
                    <td className="r">
                      {i.low ? <Dot /> : null}
                      {i.days_of_cover == null ? "–" : num(i.days_of_cover, 1)}
                    </td>
                  </tr>
                  {open === i.itm_nbr ? (
                    <tr className="detail">
                      <td colSpan={3}>
                        <p>
                          Sells {num(i.cases_sold_per_day, 1)} cases a day{i.low ? "; under two days left" : ""}.
                        </p>
                        <Actions buttons={[]}>
                          <AskAbout question={`Who can spare ${String(i.item).split(" ")[0]}?`} focus={{ kind: "stock", item: i.item, itm_nbr: i.itm_nbr }} about={i.item} label={`Who can spare ${String(i.item).split(" ")[0]}?`} />
                        </Actions>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
          <Sources>Sales, trucks and stock from the 1999 system · claims from Leppy</Sources>
        </section>
      ) : null}
    </>
  );
}

export function DeliManager({ view }: { view: R }) {
  const b = unread(view.briefing) ? null : (view.briefing as R);
  const catering = rows(b, "catering_today");
  return (
    <>
      <div className="tiles">
        <SalesTile label="Deli sales" line={b?.deli_sales_yesterday} focus={{ department: "deli" }} />
        <WasteTile sandwich={b?.sandwich_waste} waste={view.waste} />
        {catering.length ? <Tile label="Catering today" value={catering[0]!.pickup ?? num(catering.length)} line={title(catering[0]!.customer)} ask={{ question: "What catering orders are being picked up today?", focus: { kind: "catering" }, about: "catering" }} /> : null}
        <ClaimsTile claims={view.claims} />
      </div>
      <ParTable pars={view.pars} sheet={view.par_sheet} />
    </>
  );
}

export function StoreManager({ view }: { view: R }) {
  const b = unread(view.briefing) ? null : (view.briefing as R);
  return (
    <>
      <div className="tiles">
        <SalesTile label="Produce sales" line={b?.produce?.sales_yesterday} focus={{ department: "produce" }} />
        <SalesTile label="Deli sales" line={b?.deli?.sales_yesterday} focus={{ department: "deli" }} />
        <WasteTile sandwich={b?.deli?.sandwich_waste} waste={view.waste} />
        <ClaimsTile claims={view.claims} />
      </div>
      <ParTable pars={view.pars} sheet={view.par_sheet} />
    </>
  );
}

export function RegionalManager({ view, me }: { view: R; me: R }) {
  const deli = me.department === "deli";
  const [open, setOpen] = useState<number | null>(null);
  const grid = unread(view.grid) ? null : (view.grid as R);
  const stores = rows(grid, "stores");
  const waiting = rows(view.claims, "claims").filter((c) => c.state === "waiting");
  const roll = unread(view.instruction) ? null : (view.instruction as R);
  const wasteTotal = stores.reduce((t, s) => t + Number(s.waste?.dollars ?? 0), 0);
  const wasteHead = deli ? "Waste/mo" : "Spoiled";
  return (
    <>
      <div className="tiles">
        <SalesTile label={`${cap(me.department)} sales`} line={grid?.region_total} focus={{ department: me.department, region: me.region?.code }} />
        {wasteTotal ? <Tile label={deli ? "Thrown out a month" : `${cap(String(grid?.waste_is ?? "spoiled").split(" ")[0])} spoiled`} value={money(wasteTotal)} line={(() => { const n = stores.filter((s) => s.waste?.off).length; return n ? `${n} ${n === 1 ? "store" : "stores"} high` : undefined; })()} off={stores.some((s) => s.waste?.off)} ask={{ question: "Where is waste highest in my region, and why?", focus: { kind: "waste", region: me.region?.code }, about: "waste" }} /> : null}
        {waiting.length ? <Tile label="Claims waiting" value={money(waiting.reduce((t, c) => t + Number(c.total_dollars), 0))} line={`${waiting.length} to decide`} off ask={{ question: "What claims are waiting for me?", focus: { kind: "claims" }, about: "claims" }} /> : null}
        {roll?.counts?.audience ? <Tile label="Last instruction" value={`${roll.counts.done} of ${roll.counts.audience}`} line="done" ask={{ question: "Who has done the latest instruction?", focus: { kind: "instruction_roll_up" }, about: "the latest instruction" }} /> : null}
      </div>
      {stores.length ? (
        <section className="card table">
          <table>
            <thead>
              <tr>
                <th>Store</th>
                <th className="r">Sales</th>
                <th className="r opt">vs LY</th>
                <th className="r">{wasteHead}</th>
              </tr>
            </thead>
            <tbody>
              {stores.map((s) => {
                const gaps = rows(view.par_review, "pars_worth_changing").filter((r) => Number(r.str_nbr) === Number(s.store));
                const asked = rows(view.par_requests, "requests").filter((r) => r.store === s.name && /deli manager|declined/.test(String(r.status)));
                const flagged = s.claims?.off || s.par_gap?.off;
                return (
                  <Fragment key={s.store}>
                    <tr className="tap" aria-expanded={open === s.store} tabIndex={0} onClick={() => setOpen(open === s.store ? null : s.store)} onKeyDown={(e) => (e.key === "Enter" ? setOpen(open === s.store ? null : s.store) : undefined)}>
                      <th scope="row">
                        {s.name}
                        {flagged ? <Dot /> : null}
                      </th>
                      <td className="r">{money(s.sales.dollars)}</td>
                      <td className="r opt">
                        {s.sales.off ? <Dot /> : null}
                        {signed(s.sales.vs_last_year_pct)}
                      </td>
                      <td className="r">
                        {s.waste?.off ? <Dot /> : null}
                        {s.waste ? money(s.waste.dollars) : "–"}
                      </td>
                    </tr>
                    {open === s.store ? (
                      <tr className="detail">
                        <td colSpan={4}>
                          {s.waste?.off ? <p>Waste: {s.waste.off}.</p> : null}
                          {s.claims?.count ? (
                            <p>
                              {s.claims.count} {s.claims.count === 1 ? "claim" : "claims"} waiting, {money(s.claims.dollars, true)}.
                            </p>
                          ) : null}
                          {gaps.slice(0, 2).map((g) => (
                            <div className="gap" key={g.item}>
                              <p>
                                {cap(g.item)}: par {g.par_now}, suggested {g.suggested_par}
                                {g.dollars_per_month ? `, ${money(g.dollars_per_month)}/mo` : ""}.
                              </p>
                              <Actions buttons={[{ act: "ask_for_par", label: `Ask store for ${g.suggested_par}`, item: g.item, store: g.str_nbr, par: g.suggested_par }]} />
                            </div>
                          ))}
                          {asked.map((r) => (
                            <div className="gap" key={r.request_id}>
                              <p>
                                Asked: {r.item} {r.from} to {r.to}, {r.status}.
                              </p>
                              <Actions buttons={[{ act: "escalate_par_request", label: "Take to store manager", id: r.request_id }]} />
                            </div>
                          ))}
                          <Actions buttons={[]}>
                            <AskAbout question={`What should I know about ${s.name} today?`} focus={{ kind: "store", store: s.store, store_name: s.name, department: me.department }} about={s.name} label={`Ask Leppy about ${s.name}`} />
                          </Actions>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
            {grid?.region_total ? (
              <tfoot>
                <tr>
                  <th scope="row">Region</th>
                  <td className="r">{money(grid.region_total.sales)}</td>
                  <td className="r opt">{signed(grid.region_total.vs_last_year_pct)}</td>
                  <td className="r">{wasteTotal ? money(wasteTotal) : "–"}</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
          <Sources>{deli ? "Sales and waste from the 1999 system · pars from par sheet photos · claims from Leppy" : "Sales and spoilage from the 1999 system · claims from Leppy"}</Sources>
        </section>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Game master, under the numbers
// ---------------------------------------------------------------------------

export function GameMaster({ gm }: { gm: R }) {
  const stats = unread(gm.stats) ? null : (gm.stats as R);
  return (
    <section className="card gm">
      <div className="row">
        <p>
          <strong>Game master</strong>
          {stats ? ` · ${num(stats.people)} people` : ""} · texts {gm.texts_paused ? "paused" : "on"}
        </p>
        <Actions buttons={[gm.texts_paused ? { act: "resume_texts", label: "Resume texts", primary: true } : { act: "pause_texts", label: "Pause texts" }]} />
      </div>
      <ul className="feed">
        {rows(gm.feed, "events")
          .slice(0, 6)
          .map((e, i) => (
            <li key={i}>
              <span>{e.says}</span>
              <time>{String(e.ago).replace(" ago", "").replace("minutes", "min").replace("minute", "min")}</time>
            </li>
          ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Samples
// ---------------------------------------------------------------------------

// Safari on iPhone only opens the share sheet while it still counts the tap as
// the cause: a download between the tap and the share loses that. So the files
// are fetched when the Samples view opens, and the tap shares one already held.
const held = new Map<string, File>();

function hold(files: readonly R[]) {
  for (const f of files) {
    if (held.has(f.url)) continue;
    fetch(f.url)
      .then((r) => r.blob())
      .then((blob) => held.set(f.url, new File([blob], f.slug, { type: f.type })))
      .catch(() => undefined);
  }
}

/** Hand a file to the phone's share sheet, where it can be saved or sent straight to Leppy; elsewhere, download it. */
function save(file: R) {
  const ready = held.get(file.url);
  if (ready && navigator.canShare?.({ files: [ready] })) {
    // No await before this call: see above.
    navigator.share({ files: [ready] }).catch(() => undefined);
    return;
  }
  const a = document.createElement("a");
  a.href = file.url;
  a.download = file.slug;
  a.click();
}

const SAMPLE_NAMES: Record<string, string> = {
  "par-sheet-photo.jpg": "Par sheet",
  "par-sheet-photo-sideways.jpg": "Sideways sheet",
  "earthy-boys-invoice.png": "Invoice",
  "claim-form-example.xlsx": "Claim form",
};

export function Samples() {
  const { samples } = useBoard();
  useEffect(() => hold(samples), [samples]);
  return (
    <>
      <p className="quiet-line">Save one, then text it to Leppy.</p>
      <div className="samples">
        {samples.map((f) => (
          <article className="card sample" key={f.slug}>
            {String(f.type).startsWith("image/") ? <img src={f.url} alt="" loading="lazy" /> : <div className="doc">XLSX</div>}
            <h3>{SAMPLE_NAMES[f.slug] ?? f.title}</h3>
            <button type="button" className="btn primary" onClick={() => save(f)}>
              Save
            </button>
          </article>
        ))}
      </div>
    </>
  );
}

export const View = ({ children }: { children: ReactNode }) => <div className="view">{children}</div>;
