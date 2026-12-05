"use client";

import type { ReactNode } from "react";
import { cap, day, money, num, rows, signed, title, unread, type R } from "@/lib/format";
import { Actions, AskAbout, Block, Card, Cell, Empty, Figure, MadeSold, Pill, Sales, Spark, Src, useBoard, type Button } from "./ui";

// What each job's board shows. Every figure here was read by the agent with
// the same function Leppy answers a text with; this file only lays it out.

const KIND_WORDS: Record<string, string> = {
  claim: "Claim to decide",
  price_report: "Competitor price",
  par_request: "Par change asked for",
  transfer: "Another store is asking",
  dept_request: "The other department is asking",
  instruction: "Instruction",
  policy_change: "Policy change",
  policy_check: "Quick check",
};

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

// ---------------------------------------------------------------------------
// Needs you
// ---------------------------------------------------------------------------

function ClaimGroup({ group }: { group: R }) {
  const claims = group.claims as R[];
  return (
    <article className="card need group">
      <div className="kind">The same thing at {group.stores.length} stores</div>
      <p className="says">
        <strong>
          {group.stores.length} stores · {group.item} · {(group.reasons as string[]).join(", ")} · {money(group.dollars, true)}
        </strong>
      </p>
      {group.pattern ? <p className="small">{group.pattern}</p> : null}
      <ul className="members">
        {claims.map((c) => (
          <li key={c.claim_id}>
            <div className="what">
              <strong>
                Claim {c.claim_id}, {c.store}
              </strong>{" "}
              <span className="num">{money(c.total_dollars, true)}</span>
              <small>
                {(c.lines as R[]).map((l) => `${l.cases} ${l.cases === 1 ? "case" : "cases"} ${l.item}, ${l.reason}`).join("; ")} · filed {c.filed} by {c.filed_by}
              </small>
            </div>
            <Actions
              buttons={[
                { act: "approve_claim", label: "Approve", id: c.claim_id },
                { act: "deny_claim", label: "Deny", id: c.claim_id, note: "required", note_prompt: "Why? The store reads this." },
              ]}
            >
              <AskAbout question={QUESTIONS.claim!} focus={{ kind: "claim", id: c.claim_id }} about={`claim ${c.claim_id}`} />
            </Actions>
          </li>
        ))}
      </ul>
      <Actions buttons={[{ act: "approve_claims_with", label: `Approve all ${claims.length}`, item: group.itm_nbr, primary: true }]}>
        <AskAbout question={`Why are ${group.stores.length} stores claiming ${group.item}?`} focus={{ kind: "claim_pattern", item: group.item, itm_nbr: group.itm_nbr, claims: claims.map((c) => c.claim_id) }} about={`${group.item} claims`} />
      </Actions>
      <div className="foot">
        <Src source="leppy" />
        {group.pattern ? <Src source="legacy" /> : null}
      </div>
    </article>
  );
}

export function NeedsYou({ needs, view }: { needs: unknown; view: R }) {
  if (unread(needs)) return <p className="problem">{needs.problem}</p>;
  const list = (needs as R[]) ?? [];
  const groups = rows(view.claims, "groups");
  const grouped = new Set(groups.flatMap((g) => (g.claims as R[]).map((c) => `claim:${c.claim_id}`)));
  const rest = list.filter((n) => !grouped.has(n.ref));
  const prices = new Map(rows(view.prices, "open").map((p) => [`price:${p.report_id}`, p]));
  if (!groups.length && !rest.length) {
    return (
      <div className="card">
        <Empty>Nothing needs you right now.</Empty>
      </div>
    );
  }
  return (
    <div className="needs">
      {groups.map((g) => (
        <ClaimGroup key={g.itm_nbr} group={g} />
      ))}
      {rest.map((n) => {
        const price = prices.get(n.ref);
        return (
          <article className="card need" key={n.ref}>
            <div className="kind">{KIND_WORDS[n.kind] ?? "Waiting on you"}</div>
            <p className="says">{n.says}</p>
            {price ? (
              <p className="small" style={{ marginBottom: 12 }}>
                Margin {num(price.margin_now_pct)}% now, {num(price.margin_if_matched_pct)}% if matched. {Number(price.weekly_units_region) > 0 ? `About ${money(Math.abs(Number(price.weekly_dollars_if_matched)))} a week ${Number(price.weekly_dollars_if_matched) < 0 ? "more" : "given up"} across the region. ` : ""}
                Our cost {money(price.our_cost_each, true)}.
              </p>
            ) : null}
            <Actions buttons={n.actions as Button[]}>
              <AskAbout question={QUESTIONS[n.kind] ?? "Tell me more about this."} focus={n.focus} about={(KIND_WORDS[n.kind] ?? "this").toLowerCase()} label={n.kind === "policy_check" ? "Answer with Leppy" : "Ask Leppy"} />
            </Actions>
          </article>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Blocks shared by several jobs
// ---------------------------------------------------------------------------

const STATE: Record<string, { words: string; tone?: "ok" | "warn" | "bad" }> = {
  waiting: { words: "Waiting for the regional manager", tone: "warn" },
  approved: { words: "Approved, sent to Accounts Payable", tone: "ok" },
  denied: { words: "Denied", tone: "bad" },
};

function ClaimsCard({ claims, heading = "Your claims", wide }: { claims: unknown; heading?: string; wide?: boolean }) {
  if (unread(claims) || rows(claims, "claims").length === 0) return null;
  return (
    <Card title={heading} source="leppy" wide={wide} ask={{ question: "Where do my claims stand?", focus: { kind: "claims" }, about: "claims" }}>
      <Block data={claims}>
        {(d) =>
          rows(d, "claims").length === 0 ? (
            <Empty>No claims yet. Tell Leppy about a short or bad delivery and it files one against the right invoice.</Empty>
          ) : (
            <>
              <ul className="list ruled">
                {rows(d, "claims")
                  .slice(0, 4)
                  .map((c) => (
                    <li key={c.claim_id}>
                      <div className="main">
                        <strong>Claim {c.claim_id}</strong> · {c.vendor}
                        {c.department ? ` · ${c.department}` : ""}
                        <div className="small">
                          {(c.lines as R[]).map((l) => `${l.cases} ${l.cases === 1 ? "case" : "cases"} ${l.item}, ${l.reason}`).join("; ")} · filed {c.filed}
                          {c.denial_reason ? ` · "${c.denial_reason}"` : ""}
                        </div>
                        <div style={{ marginTop: 4 }}>
                          <Pill tone={STATE[c.state]?.tone}>{STATE[c.state]?.words ?? c.status}</Pill>{" "}
                          {c.form ? (
                            <a href={c.form} className="small">
                              Filled claim form (.xlsx)
                            </a>
                          ) : null}
                        </div>
                      </div>
                      <div className="right">
                        <strong>{money(c.total_dollars, true)}</strong>
                      </div>
                    </li>
                  ))}
              </ul>
            </>
          )
        }
      </Block>
    </Card>
  );
}

function DeliveryList({ orders }: { orders: R[] }) {
  return (
    <ul className="list ruled">
      {orders.map((o) => (
        <li key={o.po_nbr}>
          <div className="main">
            <strong>{title(o.vendor)}</strong> · due {o.due ?? "today"} {o.status ? <Pill tone={/rec/i.test(o.status) ? "ok" : undefined}>{/rec/i.test(o.status) ? "Received" : "Not received yet"}</Pill> : null}
            <div className="small">
              PO {o.po_nbr}
              {o.lines ? ` · ${o.lines} ${o.lines === 1 ? "line" : "lines"}` : ""}
            </div>
            {(o.biggest_lines ?? (o.biggest_line ? [o.biggest_line] : [])).length ? (
              <table style={{ marginTop: 6 }}>
                <tbody>
                  {((o.biggest_lines ?? [o.biggest_line]) as R[]).map((l) => (
                    <tr key={l.item}>
                      <td>{l.item}</td>
                      <td className="r">
                        {num(l.cases)}
                        <span className="unit">cases</span>
                      </td>
                      <td className="r">{money(l.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
          <div className="right">
            <strong>{money(o.cost)}</strong>
            <div className="small">{num(o.cases)} cases</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ParTable({ pars, storeName, sheet }: { pars: unknown; storeName?: string; sheet?: string }) {
  return (
    <Card title="Par table" sub="What the deli makes against what it sells, over the last 28 days." wide sources={["par_sheet", "legacy", "leppy"]} ask={{ question: "What should my pars be?", focus: { kind: "par_table", store: storeName }, about: "the par table" }}>
      <Block data={pars}>
        {(d) => {
          const items = rows(d, "items");
          const scale = Math.max(1, ...items.map((l) => Number(l.avg_made)));
          return (
            <>
              <div className="scroll">
                <table className="stack pars">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="r">
                        Made
                        <br />
                        <Src source="par_sheet" short />
                      </th>
                      <th className="r">
                        Sold
                        <br />
                        <Src source="legacy" short />
                      </th>
                      <th className="r">
                        Thrown out
                        <br />
                        <Src source="legacy" short />
                      </th>
                      <th className="r">Par in force</th>
                      <th className="r">Suggested</th>
                      <th className="r">Thrown out</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((l) => (
                      <tr key={l.itm_nbr}>
                        <td>
                          <strong>{cap(l.item)}</strong>
                          {l.par_changed ? <div className="small">{l.par_changed}</div> : null}
                          <MadeSold made={Number(l.avg_made)} sold={Number(l.avg_sold)} scale={scale} />
                        </td>
                        <td className="r" data-label="Made · par sheet photo">
                          {num(l.avg_made, 1)}
                          <span className="unit">a day</span>
                        </td>
                        <td className="r" data-label="Sold · 1999 system">
                          {num(l.avg_sold, 1)}
                          <span className="unit">a day</span>
                        </td>
                        <td className="r" data-label="Thrown out · 1999 system">
                          {num(l.avg_thrown_out, 1)}
                          <span className="unit">a day</span>
                        </td>
                        <td className="r" data-label="Par in force">
                          <strong>{num(l.par)}</strong>
                          <div>
                            <Src source={l.par_source} short />
                          </div>
                        </td>
                        <td className="r" data-label="Suggested par">
                          <Cell value={num(l.suggested_par)} off={l.change ? `${l.change > 0 ? "+" : "−"}${Math.abs(l.change)}` : null} why="matches" />
                        </td>
                        <td className="r" data-label="Thrown out">
                          {money(l.thrown_out_dollars_per_month)}
                          <span className="unit">a month</span>
                        </td>
                        <td className="full">{d.can_set && l.change ? <Actions buttons={[{ act: "set_par", label: `Set to ${l.suggested_par}`, item: l.itm_nbr, par: l.suggested_par }]} /> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="legend" style={{ marginTop: 10 }}>
                <span>
                  <i />
                  made a day
                </span>
                <span>
                  <i className="sold" />
                  sold a day
                </span>
                {sheet ? (
                  <a href={sheet} target="_blank" rel="noreferrer" style={{ marginLeft: "auto" }}>
                    This week&rsquo;s par sheet
                  </a>
                ) : null}
              </div>
            </>
          );
        }}
      </Block>
    </Card>
  );
}

function WasteCard({ waste, sandwich }: { waste: unknown; sandwich?: R | null }) {
  const pct = sandwich?.last_7_days?.thrown_out_pct_of_made ?? sandwich?.thrown_out_pct_of_made;
  const target = sandwich?.target_pct;
  return (
    <Card title="Thrown out, last 7 days" source="legacy" ask={{ question: "Why is my waste where it is, and what is driving it?", focus: { kind: "waste" }, about: "waste" }}>
      <Block data={waste}>
        {(d) =>
          !d.has_sheets ? (
            <Empty>No par sheets this week.</Empty>
          ) : (
            <>
              <div className="stats">
                <Figure label="Dollars" value={money(d.total)} />
                {pct != null ? <Figure label="Sandwiches thrown out" value={`${num(pct, 1)}%`} against={target != null ? `of what was made; the goal is under ${target}%${Number(pct) >= Number(target) ? " ▲" : ""}` : "of what was made"} down={target != null && Number(pct) >= Number(target)} /> : null}
              </div>
              <Spark points={d.days} label={`Dollars thrown out each day: ${(d.days as R[]).map((p) => `${day(p.date)} ${money(p.dollars)}`).join(", ")}`} />
            </>
          )
        }
      </Block>
    </Card>
  );
}

function AuditCard({ audit }: { audit: unknown }) {
  if (unread(audit) || (rows(audit, "items").every((l) => !l.material) && rows(audit, "stores_with_a_gap").length === 0)) return null;
  return (
    <Card title="Unaccounted for" sub="Made, but neither sold nor logged as thrown out." sources={["par_sheet", "legacy"]} ask={{ question: "Is anything going missing?", focus: { kind: "waste_audit" }, about: "unaccounted product" }}>
      <Block data={audit}>
        {(d) => {
          const flagged: R[] = d.items ? rows(d, "items").filter((l) => l.material) : rows(d, "stores_with_a_gap").flatMap((s) => (s.items as R[]).map((l) => ({ ...l, store: s.name })));
          return (
            <>
              <p>{d.summary ?? d.other_stores}</p>
              {flagged.length ? (
                <div className="scroll" style={{ marginTop: 10 }}>
                  <table className="stack">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th className="r">Made</th>
                        <th className="r">Sold</th>
                        <th className="r">Logged thrown out</th>
                        <th className="r">Unaccounted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {flagged.map((l) => (
                        <tr key={`${l.store ?? ""}${l.itm_nbr}`}>
                          <td>
                            {cap(l.item)}
                            {l.store ? <div className="small">{l.store}</div> : null}
                          </td>
                          <td className="r" data-label="Made">{num(l.made)}</td>
                          <td className="r" data-label="Sold">{num(l.sold)}</td>
                          <td className="r" data-label="Logged thrown out">{num(l.logged_thrown_out)}</td>
                          <td className="r" data-label="Unaccounted">
                            <Cell value={num(l.unaccounted)} off={`${money(l.unaccounted_dollars_per_month)} a month`} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          );
        }}
      </Block>
    </Card>
  );
}

function ParRequestsCard({ requests, regional }: { requests: unknown; regional?: boolean }) {
  if (unread(requests) || rows(requests, "requests").length === 0) return null;
  return (
    <Card title={regional ? "Par changes you asked for" : "Par change requests"} source="leppy">
      <Block data={requests}>
        {(d) =>
          rows(d, "requests").length === 0 ? (
            <Empty>{regional ? "You have not asked a store to change a par." : "Your regional manager has not asked for a par change."}</Empty>
          ) : (
            <ul className="list ruled">
              {rows(d, "requests").map((r) => (
                <li key={r.request_id}>
                  <div className="main">
                    <strong>{cap(r.item)}</strong>
                    {r.store ? ` · ${r.store}` : ""}: {r.from} to {r.to}
                    <div className="small">
                      asked {r.asked_minutes_ago < 2 ? "a minute" : `${r.asked_minutes_ago} minutes`} ago{r.why_not ? ` · "${r.why_not}"` : ""}
                    </div>
                    {regional && /deli manager|declined/.test(String(r.status)) ? (
                      <div style={{ marginTop: 6 }}>
                        <Actions buttons={[{ act: "escalate_par_request", label: "Take it to the store manager", id: r.request_id }]} />
                      </div>
                    ) : null}
                  </div>
                  <div className="right">
                    <Pill tone={r.status === "changed" ? "ok" : /declined/.test(String(r.status)) ? "bad" : "warn"}>{cap(r.status)}</Pill>
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Block>
    </Card>
  );
}

function TransfersCard({ transfers }: { transfers: unknown }) {
  if (unread(transfers) || rows(transfers, "open").length + rows(transfers, "recent").length === 0) return null;
  return (
    <Card title="Stock between stores" sub="What is coming in and going out." source="leppy" ask={{ question: "What transfers are open for my store?", focus: { kind: "transfers" }, about: "transfers" }}>
      <Block data={transfers}>
        {(d) => {
          const all = [...rows(d, "open"), ...rows(d, "recent")];
          return all.length === 0 ? (
            <Empty>Nothing is moving between stores right now.</Empty>
          ) : (
            <ul className="list ruled">
              {all.map((t) => (
                <li key={t.transfer_id}>
                  <div className="main">
                    <strong>
                      {num(t.cases)} {t.cases === 1 ? "case" : "cases"} of {t.item}
                    </strong>
                    <div className="small">
                      {cap(t.direction)} · {t.given_by} to {t.wanted_by} · asked {t.asked}
                    </div>
                  </div>
                  <div className="right">
                    <Pill tone={t.status === "asked" ? "warn" : t.status === "agreed" || t.status === "done" ? "ok" : undefined}>{cap(t.status_words ?? t.status)}</Pill>
                  </div>
                </li>
              ))}
            </ul>
          );
        }}
      </Block>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Sample paperwork
// ---------------------------------------------------------------------------

/** Hand a file to the phone's share sheet, so it can be sent to the Leppy thread; elsewhere, open it to save. */
async function share(file: R) {
  try {
    const blob = await (await fetch(file.url)).blob();
    const shared = new File([blob], file.slug, { type: file.type });
    if (navigator.canShare?.({ files: [shared] })) {
      await navigator.share({ files: [shared] });
      return;
    }
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return;
  }
  window.location.href = file.url;
}

/** The sample paperwork to text to Leppy: one block, the same files the /samples page serves. */
export function Samples() {
  const { samples } = useBoard();
  if (!samples.length) return null;
  return (
    <Section title="Samples" id="samples">
      <div className="samples">
        {samples.map((f) => (
          <article className="card sample" key={f.slug}>
            {String(f.type).startsWith("image/") ? <img src={f.url} alt="" loading="lazy" /> : <div className="doc">XLSX</div>}
            <div className="body">
              <h3>{f.title}</h3>
              <div className="actions">
                <button type="button" className="btn small primary" onClick={() => void share(f)}>
                  Send to Leppy
                </button>
                <a className="btn small" href={f.url} download={f.slug}>
                  Save
                </a>
              </div>
            </div>
          </article>
        ))}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Department managers
// ---------------------------------------------------------------------------

export function ProduceManager({ view }: { view: R }) {
  const b = view.briefing;
  return (
    <>
      <Section title="Numbers" id="numbers">
        <div className="grid two">
          <Card title="Produce sales yesterday" source="legacy" ask={{ question: "How did yesterday go?", focus: { kind: "sales", department: "produce" }, about: "yesterday's sales" }}>
            <Block data={b}>
              {(d) => (
                <div className="stats">
                  <Sales label={day(d.sales_are_for)} line={d.produce_sales_yesterday} />
                  {d.produce_sales_yesterday?.budget != null ? <Figure label="Against budget" value={signed(d.produce_sales_yesterday.vs_budget_pct)} against={`budget ${money(d.produce_sales_yesterday.budget)}`} down={Number(d.produce_sales_yesterday.vs_budget_pct) < 0} /> : null}
                </div>
              )}
            </Block>
          </Card>
          <Card title="On hand" sub="The biggest lines on today's trucks, in days of cover." source="legacy" ask={{ question: "Am I going to run short of anything before the next truck?", focus: { kind: "stock" }, about: "stock on hand" }}>
            <Block data={view.stock}>
              {(d) =>
                rows(d, "items").length === 0 ? (
                  <Empty>No counts.</Empty>
                ) : (
                  <table className="stack three">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th className="r">On hand</th>
                        <th className="r">Sells</th>
                        <th className="r">Lasts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows(d, "items").map((i) => (
                        <tr key={i.itm_nbr}>
                          <td>
                            <strong>{cap(i.item)}</strong>
                          </td>
                          <td className="r" data-label="On hand">
                            {num(i.cases_on_hand, 1)}
                            <span className="unit">cases</span>
                          </td>
                          <td className="r" data-label="Sells">
                            {num(i.cases_sold_per_day, 1)}
                            <span className="unit">a day</span>
                          </td>
                          <td className="r" data-label="Lasts">
                            <Cell value={i.days_of_cover == null ? "–" : `${num(i.days_of_cover, 1)} days`} off={i.low ? "under two days" : null} ask={{ question: `Who can spare ${String(i.item).split(" ")[0]}?`, focus: { kind: "stock", item: i.item, itm_nbr: i.itm_nbr }, about: i.item }} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              }
            </Block>
          </Card>
          <Card title="Deliveries today" source="legacy" ask={{ question: "What's on the truck today?", focus: { kind: "deliveries", day: "today" }, about: "today's deliveries" }}>
            <Block data={b}>
              {(d) => (
                <>
                  {rows(d, "deliveries_today").length ? <DeliveryList orders={rows(d, "deliveries_today")} /> : <Empty>No trucks today.</Empty>}
                  {rows(d, "deliveries_tomorrow").length ? <p className="small" style={{ marginTop: 10 }}>Tomorrow: {rows(d, "deliveries_tomorrow").map((o) => `${title(o.vendor)} ${o.due ?? ""}, ${o.cases} cases`).join("; ")}</p> : null}
                </>
              )}
            </Block>
            <Block data={view.invoice}>
              {(inv) => (
                <div style={{ marginTop: 14 }}>
                  <p className="small">
                    Invoice {inv.invoice_nbr}
                    {inv.vendor ? `, ${title(inv.vendor)}` : ""}, read {inv.recorded}: <Src source="invoice" />
                  </p>
                  <table>
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th className="r">Billed</th>
                        <th className="r">Received</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows(inv, "lines").map((l, i) => (
                        <tr key={i}>
                          <td>{cap(l.item)}</td>
                          <td className="r">{num(l.billed)}</td>
                          <td className="r">
                            <Cell value={l.received == null ? "not counted" : num(l.received)} off={l.received != null && l.received < l.billed ? `${l.billed - l.received} short` : null} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Block>
          </Card>
          <ClaimsCard claims={view.claims} />
        </div>
      </Section>
    </>
  );
}

function CateringCard({ orders }: { orders: R[] }) {
  if (orders.length === 0) return null;
  return (
    <Card title="Catering pickups today" source="legacy">
      {orders.length === 0 ? (
        <Empty>No catering orders are being picked up today.</Empty>
      ) : (
        <ul className="list ruled">
          {orders.map((c, i) => (
            <li key={c.ord_nbr ?? i}>
              <div className="main">
                <strong>{title(c.customer)}</strong> · pickup {c.pickup}
                <div className="small">{title(String(c.order).replace("SNDWCH", "sandwich").replace("PLTR", "platter").replace(/\bLG\b/, "large"))}</div>
              </div>
              <div className="right">
                <strong>{money(c.amount, true)}</strong>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function DeliManager({ view, me }: { view: R; me: R }) {
  const b = view.briefing;
  return (
    <Section title="Numbers" id="numbers">
      <div className="grid two">
        <Card title="Deli sales yesterday" source="legacy" ask={{ question: "How did yesterday go?", focus: { kind: "sales", department: "deli" }, about: "yesterday's sales" }}>
          <Block data={b}>
            {(d) => (
              <div className="stats">
                <Sales label={day(d.sales_are_for)} line={d.deli_sales_yesterday} />
              </div>
            )}
          </Block>
        </Card>
        <WasteCard waste={view.waste} sandwich={unread(b) ? null : b?.sandwich_waste} />
        <ParTable pars={view.pars} storeName={me.store?.name} sheet={view.par_sheet} />
        <AuditCard audit={view.audit} />
        <Block data={b}>{(d) => <CateringCard orders={rows(d, "catering_today")} />}</Block>
        <ParRequestsCard requests={view.par_requests} />
        <ClaimsCard claims={view.claims} />
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Store manager
// ---------------------------------------------------------------------------

export function StoreManager({ view, me }: { view: R; me: R }) {
  const b = view.briefing;
  const claims = rows(view.claims, "claims");
  const open = (dept: string) => claims.filter((c) => c.department === dept && c.state === "waiting");
  const dollars = (list: R[]) => money(list.reduce((t, c) => t + Number(c.total_dollars), 0), true);
  return (
    <>
      <Section title="Numbers" id="numbers">
        <div className="grid two">
          <Card title="Produce" sources={["legacy", "leppy"]} ask={{ question: "How is produce doing?", focus: { kind: "department", department: "produce" }, about: "produce" }}>
            <Block data={b}>
              {(d) => (
                <div className="stats">
                  <Sales label="Sales yesterday" line={d.produce?.sales_yesterday} />
                  <Figure label="Open claims" value={num(open("produce").length)} against={open("produce").length ? `${dollars(open("produce"))} waiting for the regional manager` : "none waiting"} />
                  <Figure label="Trucks today" value={num(rows(d.produce, "deliveries_today").length)} against={rows(d.produce, "deliveries_today").map((o) => `${title(o.vendor)} ${o.due ?? ""}`).join(", ") || "none due"} />
                </div>
              )}
            </Block>
          </Card>
          <Card title="Deli" sources={["legacy", "par_sheet", "leppy"]} ask={{ question: "How is the deli doing?", focus: { kind: "department", department: "deli" }, about: "the deli" }}>
            <Block data={b}>
              {(d) => {
                const w = d.deli?.sandwich_waste;
                const over = w && w.target_pct != null && Number(w.thrown_out_pct_of_made) >= Number(w.target_pct);
                return (
                  <div className="stats">
                    <Sales label="Sales yesterday" line={d.deli?.sales_yesterday} />
                    <Figure label="Sandwiches thrown out" value={w ? `${num(w.thrown_out_pct_of_made, 1)}%` : "–"} against={w ? `${money(w.thrown_out_dollars_last_7_days)} in 7 days${w.target_pct != null ? `; goal under ${w.target_pct}%${over ? " ▲" : ""}` : ""}` : "no production sheets yet"} down={!!over} />
                    <Figure label="Open claims" value={num(open("deli").length)} against={open("deli").length ? `${dollars(open("deli"))} waiting for the regional manager` : "none waiting"} />
                  </div>
                );
              }}
            </Block>
          </Card>
          <TransfersCard transfers={view.transfers} />
          <Block data={b}>{(d) => <CateringCard orders={rows(d.deli, "catering_today")} />}</Block>
          <ParTable pars={view.pars} storeName={me.store?.name} sheet={view.par_sheet} />
          <ClaimsCard claims={view.claims} heading="Claims from your store" />
        </div>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Regional manager
// ---------------------------------------------------------------------------

function StoreGrid({ grid, deli }: { grid: unknown; deli: boolean }) {
  return (
    <Card title="Your stores" sub="Marked only where something is off. Tap a figure to ask Leppy about it." wide sources={deli ? ["legacy", "par_sheet", "leppy"] : ["legacy", "leppy"]}>
      <Block data={grid}>
        {(d) => (
          <>
            <div className="scroll">
              <table className="stack">
                <thead>
                  <tr>
                    <th>Store</th>
                    <th className="r">
                      {cap(d.department)} sales, {day(d.sales_are_for)}
                      <br />
                      <Src source="legacy" short />
                    </th>
                    <th className="r">
                      {cap(d.waste_is ?? "Waste")}
                      <br />
                      <Src source="legacy" short />
                    </th>
                    <th className="r">
                      Open claims
                      <br />
                      <Src source="leppy" short />
                    </th>
                    {deli ? (
                      <th>
                        Worst par gap
                        <br />
                        <Src source="par_sheet" short />
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rows(d, "stores").map((s) => (
                    <tr key={s.store} className="rowhead">
                      <th scope="row">{s.name}</th>
                      <td className="r" data-label={`${cap(d.department)} sales · 1999 system`}>
                        <Cell value={money(s.sales.dollars)} why={s.sales.last_year == null ? "no last year" : `${signed(s.sales.vs_last_year_pct)} on last year`} off={s.sales.off ? `${signed(s.sales.vs_last_year_pct)}, ${s.sales.off}` : null} ask={{ question: `How are ${d.department} sales at ${s.name} against last year?`, focus: { kind: "store_metric", store: s.store, store_name: s.name, metric: "sales" }, about: `sales at ${s.name}` }} />
                      </td>
                      <td className="r" data-label={`${cap(d.waste_is ?? "Waste")} · 1999 system`}>
                        {s.waste ? <Cell value={money(s.waste.dollars)} why={s.waste.normal != null ? `normal week ${money(s.waste.normal)}` : `a ${s.waste.per}`} off={s.waste.off} ask={{ question: `Why is waste ${s.waste.off ? "high" : "where it is"} at ${s.name}?`, focus: { kind: "store_metric", store: s.store, store_name: s.name, metric: "waste", what: d.waste_is }, about: `waste at ${s.name}` }} /> : <span className="small">no figures</span>}
                      </td>
                      <td className="r" data-label="Open claims · Leppy">
                        <Cell value={num(s.claims.count)} why={s.claims.count ? money(s.claims.dollars, true) : "none"} off={s.claims.off ? `${money(s.claims.dollars, true)} ${s.claims.off}` : null} ask={{ question: `What claims are open at ${s.name}?`, focus: { kind: "store_metric", store: s.store, store_name: s.name, metric: "claims" }, about: `claims at ${s.name}` }} />
                      </td>
                      {deli ? (
                        <td className="full" data-label="Worst par gap · par sheet photo">
                          {s.par_gap?.item ? (
                            <Cell value={`${cap(s.par_gap.item)}: ${s.par_gap.par} to ${s.par_gap.suggested}`} off={`${s.par_gap.off}${s.par_gap.more ? `; ${s.par_gap.more} more` : ""}`} ask={{ question: `Which pars are costing the most at ${s.name}?`, focus: { kind: "store_metric", store: s.store, store_name: s.name, metric: "pars" }, about: `pars at ${s.name}` }} />
                          ) : (
                            <Cell value="Pars match demand" />
                          )}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
                {d.region_total ? (
                  <tfoot>
                    <tr className="rowhead">
                      <th scope="row">Region</th>
                      <td className="r" data-label={`${cap(d.department)} sales · 1999 system`}>
                        <Cell value={money(d.region_total.sales)} why={`${signed(d.region_total.vs_last_year_pct)} on last year`} />
                      </td>
                      <td colSpan={deli ? 3 : 2} />
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
            {d.missing ? <p className="small">{d.missing}</p> : null}
          </>
        )}
      </Block>
    </Card>
  );
}

function RollUpCard({ instruction }: { instruction: unknown }) {
  if (unread(instruction)) return null;
  return (
    <Card title="Latest instruction" sub="Who has done it." source="leppy" ask={{ question: "Who has done the latest instruction?", focus: { kind: "instruction_roll_up" }, about: "the instruction roll-up" }}>
      <Block data={instruction}>
        {(d) => (
          <>
            <p>
              {d.urgent ? <Pill tone="bad">Urgent</Pill> : null} &ldquo;{d.says}&rdquo;
            </p>
            <p className="small" style={{ margin: "4px 0 10px" }}>
              From {d.from === "this person" ? "you" : d.from}, {d.sent}, to {d.sent_to}
              {d.showing ? ` (showing ${d.showing})` : ""}
            </p>
            <p style={{ marginBottom: 10 }}>
              <strong>{d.summary}</strong>
            </p>
            <ul className="list ruled">
              {rows(d, "by_store").map((s) => (
                <li key={s.store}>
                  <div className="main">
                    <strong>{s.store}</strong>
                    <div className="small">{[...(s.done as string[]).map((p) => `${p}: done`), ...(s.seen_not_done as string[]).map((p) => `${p}: seen`), ...(s.no_response as string[]).map((p) => `${p}: no answer`)].join(" · ")}</div>
                  </div>
                  <div className="right">
                    <Pill tone={(s.done as string[]).length === s.people ? "ok" : "warn"}>
                      {(s.done as string[]).length} of {s.people} done
                    </Pill>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </Block>
    </Card>
  );
}

function PolicyCard({ policy }: { policy: R }) {
  const change = policy?.change;
  const hasChange = change && !unread(change);
  if (!hasChange && rows(policy?.questions, "most_asked").length === 0) return null;
  return (
    <Card title="The handbook" sub="Whether your changes landed, and what people are asking." source="leppy" ask={{ question: "What are people asking the handbook?", focus: { kind: "policy" }, about: "the handbook" }}>
      {hasChange ? (
        <div style={{ marginBottom: 14 }}>
          <p>
            <strong>{change.about}</strong>: {change.change}
          </p>
          <div className="stats" style={{ margin: "8px 0" }}>
            <Figure label="Acknowledged" value={`${change.acknowledged} of ${change.told}`} against={`announced ${change.announced}`} />
            {change.check ? change.check.answered ? <Figure label="Check question" value={`${change.check.got_it_right} of ${change.check.answered}`} against={change.check.got_it_wrong ? `right; ${change.check.got_it_wrong} got it wrong ▲` : "answered it right"} down={change.check.got_it_wrong > 0} /> : <Figure label="Check question" value="–" against={`"${change.check.question}" No answers yet.`} /> : null}
          </div>
          {change.check?.wrong_answers_given?.length ? <p className="small">Wrong answers given: {(change.check.wrong_answers_given as R[]).map((w) => `"${w.said}"${w.times > 1 ? ` (${w.times})` : ""}`).join(", ")}</p> : null}
        </div>
      ) : null}
      <Block data={policy?.questions}>
        {(d) =>
          rows(d, "most_asked").length === 0 ? null : (
            <>
              <p className="small" style={{ marginBottom: 6 }}>
                Asked in {d.period}, by job only:
              </p>
              <ul className="list ruled">
                {rows(d, "most_asked").map((q) => (
                  <li key={q.topic}>
                    <div className="main">
                      {q.topic}
                      <div className="small">{q.who}</div>
                    </div>
                    <div className="right">{q.handbook_did_not_say_for > 0 ? <Pill tone="warn">Handbook does not say</Pill> : <Pill>{q.times_asked} asked</Pill>}</div>
                  </li>
                ))}
              </ul>
            </>
          )
        }
      </Block>
    </Card>
  );
}

function RegionStockCard({ stock }: { stock: unknown }) {
  if (unread(stock)) return null;
  return (
    <Card title={!unread(stock) && (stock as R)?.item ? `${cap((stock as R).item)} across your stores` : "Stock across your stores"} source="legacy" ask={!unread(stock) && (stock as R)?.item ? { question: `Who can spare ${String((stock as R).item).split(" ")[0]}?`, focus: { kind: "region_stock", item: (stock as R).item }, about: (stock as R).item } : undefined}>
      <Block data={stock}>
        {(d) => (
          <>
            <table className="stack">
              <thead>
                <tr>
                  <th>Store</th>
                  <th className="r">On hand</th>
                  <th className="r">Sells</th>
                  <th className="r">Lasts</th>
                  <th className="r">Could spare</th>
                </tr>
              </thead>
              <tbody>
                {rows(d, "stores").map((s) => (
                  <tr key={s.str_nbr}>
                    <td>
                      <strong>{s.store}</strong>
                    </td>
                    <td className="r" data-label="On hand">
                      {num(s.cases_on_hand, 1)}
                      <span className="unit">cases</span>
                    </td>
                    <td className="r" data-label="Sells">
                      {num(s.cases_sold_per_day, 1)}
                      <span className="unit">a day</span>
                    </td>
                    <td className="r" data-label="Lasts">
                      <Cell value={s.days_it_lasts == null ? "–" : `${num(s.days_it_lasts, 1)} days`} off={s.days_it_lasts != null && s.days_it_lasts < 2 ? "under two days" : null} />
                    </td>
                    <td className="r" data-label="Could spare">
                      {num(s.could_spare)}
                      <span className="unit">cases</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Block>
    </Card>
  );
}

function ParReviewCard({ review }: { review: unknown }) {
  return (
    <Card title="Pars worth changing" sub="The store owns its par. You can ask; the deli manager decides, then the store manager." wide source="par_sheet" ask={{ question: "Which pars are costing the most?", focus: { kind: "par_review" }, about: "pars across the region" }}>
      <Block data={review}>
        {(d) =>
          rows(d, "pars_worth_changing").length === 0 ? (
            <Empty>{d.summary}</Empty>
          ) : (
            <>
              <p style={{ marginBottom: 8 }}>{d.summary}</p>
              <div className="scroll">
                <table className="stack">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Store</th>
                      <th className="r">Par now</th>
                      <th className="r">Suggested</th>
                      <th>Why</th>
                      <th className="r">Thrown out</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows(d, "pars_worth_changing").slice(0, 6).map((r) => (
                      <tr key={`${r.str_nbr}:${r.item}`}>
                        <td>
                          <strong>{cap(r.item)}</strong>
                        </td>
                        <td data-label="Store">{r.store}</td>
                        <td className="r" data-label="Par now">
                          {num(r.par_now)}
                        </td>
                        <td className="r" data-label="Suggested">
                          <strong>{num(r.suggested_par)}</strong>
                        </td>
                        <td className="full" data-label="Why">
                          {r.problem}
                        </td>
                        <td className="r" data-label="Thrown out">
                          {r.dollars_per_month ? money(r.dollars_per_month) : "–"}
                          {r.dollars_per_month ? <span className="unit">a month</span> : null}
                        </td>
                        <td className="full">
                          <Actions buttons={[{ act: "ask_for_par", label: `Ask for ${r.suggested_par}`, item: r.item, store: r.str_nbr, par: r.suggested_par }]} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )
        }
      </Block>
    </Card>
  );
}

export function RegionalManager({ view, me }: { view: R; me: R }) {
  const deli = me.department === "deli";
  return (
    <Section title="Numbers" id="numbers">
      <div className="grid two">
        <StoreGrid grid={view.grid} deli={deli} />
        {deli ? <ParReviewCard review={view.par_review} /> : null}
        <RollUpCard instruction={view.instruction} />
        <RegionStockCard stock={view.stock} />
        <PolicyCard policy={view.policy} />
        {deli ? <AuditCard audit={view.audit} /> : null}
        {deli ? <ParRequestsCard requests={view.par_requests} regional /> : null}
        <DecidedCard claims={rows(view.claims, "decided")} />
      </div>
    </Section>
  );
}

function DecidedCard({ claims }: { claims: R[] }) {
  if (claims.length === 0) return null;
  return (
    <Card title="Claims you decided" source="leppy">
      <ul className="list ruled">
        {claims.slice(0, 3).map((c) => (
          <li key={c.claim_id}>
            <div className="main">
              <strong>Claim {c.claim_id}</strong> · {c.store}
              <div style={{ marginTop: 4 }}>
                <Pill tone={STATE[c.state]?.tone}>{STATE[c.state]?.words ?? c.status}</Pill>{" "}
                {c.form ? (
                  <a href={c.form} className="small">
                    Claim form (.xlsx)
                  </a>
                ) : null}
              </div>
            </div>
            <div className="right">
              <strong>{money(c.total_dollars, true)}</strong>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Game master
// ---------------------------------------------------------------------------

const JOBS: [string, string][] = [
  ["produce_managers", "Produce"],
  ["deli_managers", "Deli"],
  ["store_managers", "Store"],
  ["produce_regional_managers", "Produce regional"],
  ["deli_regional_managers", "Deli regional"],
];

export function GameMaster({ gm }: { gm: R }) {
  return (
    <Section title="Game master">
      <div className="grid two">
        <Card title="Who has joined" source="leppy">
          <Block data={gm.stats}>
            {(d) => (
              <div className="scroll">
                <table className="stack three">
                  <thead>
                    <tr>
                      <th>Region</th>
                      {JOBS.map(([, label]) => (
                        <th key={label} className="r">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries((d.people_by_region ?? {}) as Record<string, R>).map(([region, counts]) => (
                      <tr key={region} className="rowhead">
                        <th scope="row">{region.replace(/^W\d+\s+/, "")}</th>
                        {JOBS.map(([key, label]) => (
                          <td key={key} className="r" data-label={label}>
                            {num(counts[key] ?? 0)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="rowhead">
                      <th scope="row">Everyone: {num(d.people)}</th>
                      {JOBS.map(([key, label]) => (
                        <td key={key} className="r" data-label={label}>
                          <strong>{num(d.people_by_role?.[key] ?? 0)}</strong>
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Block>
        </Card>
        <Card title="Unprompted texts" sub="Stops Leppy texting people first. Messages are kept and read out when each person next texts." source="leppy">
          <p style={{ marginBottom: 12 }}>
            <Pill tone={gm.texts_paused ? "warn" : "ok"}>{gm.texts_paused ? "Paused" : "On"}</Pill>
          </p>
          <Actions buttons={[gm.texts_paused ? { act: "resume_texts", label: "Resume texts", primary: true } : { act: "pause_texts", label: "Pause texts" }]} />
        </Card>
        <Card title="Happening now" sub="The 20 most recent things across the chain." wide source="leppy">
          <Block data={gm.feed}>
            {(d) =>
              rows(d, "events").length === 0 ? (
                <Empty>Nothing has happened yet.</Empty>
              ) : (
                <ul className="feed">
                  {rows(d, "events").slice(0, 10).map((e, i) => (
                    <li key={i}>
                      <span>{e.says}</span>
                      <time>{e.ago}</time>
                    </li>
                  ))}
                </ul>
              )
            }
          </Block>
        </Card>
      </div>
    </Section>
  );
}

export function Section({ title: heading, count, id, children }: { title: string; count?: number; id?: string; children: ReactNode }) {
  return (
    <section className="section" id={id}>
      <h2>
        {heading}
        {count ? <span className="count">{count}</span> : null}
      </h2>
      {children}
    </section>
  );
}
