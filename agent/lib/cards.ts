import type { TurnCtx } from "./identity";

// A briefing as a swipeable stack of cards, through Keiki's Cards capability.
//
// The slides are built here from the briefing's own figures and sent straight
// to Keiki's `render_cards` over the turn's MCP address. Letting the model
// write five slides and call the tool itself works, but took about eighteen
// seconds of silence; this takes one model step.

export type Slide = { title: string; body: string; slideNumber: number; totalSlides: number; photoUrl?: string };

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const pct = (n: number) => `${Math.abs(n)}% ${n >= 0 ? "up" : "down"}`;
/** "FRESHYMART KITSILANO" -> "Kitsilano"; "EARTHY BOYS PRODUCE" -> "Earthy Boys Produce". */
const name = (s: string) =>
  s
    .replace(/^FRESHYMART\s+/i, "")
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());

type Sales = { sales: number; last_year: number; vs_last_year_pct: number; budget: number; vs_budget_pct: number };
const salesBody = (what: string, s: Sales) =>
  `${what} sold ${money(s.sales)} yesterday, ${pct(s.vs_last_year_pct)} on last year's ${money(s.last_year)}. That is ${Math.abs(s.vs_budget_pct)}% ${s.vs_budget_pct >= 0 ? "over" : "under"} budget.`;

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The slides for a briefing as get_briefing returns it, for whichever job it is for. */
export function briefingSlides(b: any): { title: string; body: string }[] {
  const slides: { title: string; body: string }[] = [];
  const delivery = (d: any) => {
    const lines = (d.biggest_lines ?? (d.biggest_line ? [d.biggest_line] : [])).map((l: any) => `${l.cases} ${l.item}`).join(", ");
    return `${name(d.vendor)} at ${d.due}: ${d.cases} cases, ${money(d.cost)}.${lines ? ` Biggest: ${lines}.` : ""}`;
  };
  const waste = (w: any) => {
    const p = w.last_7_days?.thrown_out_pct_of_made ?? w.thrown_out_pct_of_made;
    const d = w.last_7_days?.thrown_out_dollars ?? w.thrown_out_dollars_last_7_days;
    const item = typeof w.biggest_item === "string" ? w.biggest_item : w.biggest_item?.item;
    return `${p}% of sandwiches made were thrown out this week (${money(d)}), against a goal of ${w.target_pct}%.${item ? ` Most of it is ${item}.` : ""}`;
  };
  const catering = (c: any[]) => c.map((o) => `${name(o.customer)} at ${o.pickup}, ${money(o.amount)}`).join(". ") + ".";

  if (b.stores) {
    slides.push({ title: `${name(b.department)} across the region`, body: salesBody(`${name(b.department)}`, b.region_total) });
    const ranked = [...b.stores].sort((x: any, y: any) => y.vs_last_year_pct - x.vs_last_year_pct);
    const best = ranked[0];
    const worst = ranked[ranked.length - 1];
    slides.push({ title: "Strongest store", body: `${name(best.name)}: ${money(best.sales)}, ${pct(best.vs_last_year_pct)} on last year.` });
    if (worst !== best) slides.push({ title: "Weakest store", body: `${name(worst.name)}: ${money(worst.sales)}, ${pct(worst.vs_last_year_pct)} on last year and ${Math.abs(worst.vs_budget_pct)}% ${worst.vs_budget_pct >= 0 ? "over" : "under"} budget.` });
    slides.push({ title: "Every store", body: b.stores.map((s: any) => `${name(s.name)} ${money(s.sales)}`).join(" · ") });
  } else if (b.store_sales_yesterday) {
    slides.push({ title: `${name(b.store.name)} yesterday`, body: salesBody("The store", b.store_sales_yesterday) });
    slides.push({ title: "Produce", body: salesBody("Produce", b.produce.sales_yesterday) });
    slides.push({ title: "Deli", body: salesBody("Deli", b.deli.sales_yesterday) });
    if (b.produce.deliveries_today?.length) slides.push({ title: "Arriving today", body: b.produce.deliveries_today.map(delivery).join(" ") });
    if (b.deli.catering_today?.length) slides.push({ title: "Catering today", body: catering(b.deli.catering_today) });
    if (b.deli.sandwich_waste) slides.push({ title: "Sandwich waste", body: waste(b.deli.sandwich_waste) });
  } else if (b.deli_sales_yesterday) {
    slides.push({ title: "Deli yesterday", body: salesBody("Deli", b.deli_sales_yesterday) });
    if (b.catering_today?.length) slides.push({ title: "Catering today", body: catering(b.catering_today) });
    if (b.sandwich_waste) {
      slides.push({ title: "Sandwich waste", body: waste(b.sandwich_waste) });
      const item = b.sandwich_waste.biggest_item;
      if (item?.item) slides.push({ title: `Biggest: ${item.item}`, body: `${item.made} made, ${item.thrown_out} thrown out (${money(item.thrown_out_dollars)}) in a week. The par is ${item.par}.` });
    }
  } else if (b.produce_sales_yesterday) {
    slides.push({ title: "Produce yesterday", body: salesBody("Produce", b.produce_sales_yesterday) });
    for (const d of b.deliveries_today ?? []) slides.push({ title: `Arriving at ${d.due}`, body: delivery(d) });
    for (const d of b.deliveries_tomorrow ?? []) slides.push({ title: "Tomorrow", body: `${name(d.vendor)} at ${d.due}: ${d.cases} cases, ${money(d.cost)}.` });
  }
  for (const g of b.goals_and_directives ?? []) {
    if (slides.length >= 6) break;
    slides.push({ title: g.urgent ? "Urgent" : g.kind === "goal" ? "This week's goal" : "To do", body: g.text });
  }
  return slides.slice(0, 6);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export type CardsResult = { delivered: boolean; problem?: string };

/** Send slides as one stack of cards in the current turn. Never throws. */
export async function sendCards(ctx: TurnCtx, slides: { title: string; body: string }[], caption: string): Promise<CardsResult> {
  const a = (ctx.session.auth.current?.attributes ?? {}) as Record<string, string | undefined>;
  if (!a.keikiMcpUrl || !a.keikiTurnToken) return { delivered: false, problem: "not in a Keiki conversation" };
  // Keiki shows fewer than four cards as a flat collage, not a stack to swipe.
  if (slides.length < 4) return { delivered: false, problem: "too little to fill four cards" };
  const numbered: Slide[] = slides.map((s, i) => ({ ...s, slideNumber: i + 1, totalSlides: slides.length }));
  const fallback_text = slides.map((s) => `${s.title}: ${s.body}`).join("\n\n");
  const headers = { authorization: `Bearer ${a.keikiTurnToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
  try {
    const res = await fetch(a.keikiMcpUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "render_cards", arguments: { slides: numbered, caption, fallback_text } } }),
      signal: AbortSignal.timeout(25_000),
    });
    const text = await res.text();
    // The answer is JSON, or one JSON message in an event stream.
    const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
    const reply = JSON.parse(json || "{}");
    const said: string = reply.result?.content?.map((c: { text?: string }) => c.text ?? "").join("") ?? reply.error?.message ?? "";
    if (/"cards_delivered_as_media"\s*:\s*true/.test(said)) return { delivered: true };
    console.error("cards were not delivered:", res.status, said.slice(0, 300), text.slice(0, 300));
    return { delivered: false, problem: said.slice(0, 200) || `Keiki answered ${res.status}` };
  } catch (error) {
    console.error("cards could not be sent:", error);
    return { delivered: false, problem: "Keiki could not be reached" };
  }
}
