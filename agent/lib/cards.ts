import type { TurnCtx } from "./identity";

// A briefing as a swipeable stack of cards, through Keiki's Cards capability.
//
// The cards are built here from the briefing's own figures and sent straight
// to Keiki over the turn's MCP address. Letting the model write the slides and
// call the tool itself works, but took about eighteen seconds of silence; this
// takes one model step.
//
// The design is Leppy's own (cards/briefing-card.template.tsx, published to
// Keiki with `mise run cards:publish`): one figure, one sentence and where the
// figure came from. If Keiki cannot render it, Keiki sends the same content as
// plain text itself.

/** `rows` is a list for the card: one row per line, each "label|value|note". */
export type Card = { kicker: string; title: string; stat?: string; statLabel?: string; body: string; rows?: string; source?: string };

const FROM_LEGACY = "from the 1999 system";
const FROM_LEPPY = "from Leppy";

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const pct = (n: number) => `${n >= 0 ? "up" : "down"} ${Math.abs(n)}%`;
const budget = (n: number) => `${Math.abs(n)}% ${n >= 0 ? "over" : "under"} budget`;
/** "FRESHYMART KITSILANO" -> "Kitsilano"; "EARTHY BOYS PRODUCE" -> "Earthy Boys Produce". */
const name = (s: string) =>
  s
    .replace(/^FRESHYMART\s+/i, "")
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());

type Sales = { sales: number; last_year: number; vs_last_year_pct: number; budget: number; vs_budget_pct: number };
const salesCard = (kicker: string, title: string, s: Sales): Card => ({
  kicker,
  title,
  stat: money(s.sales),
  statLabel: `${pct(s.vs_last_year_pct)} on last year`,
  body: `Last year was ${money(s.last_year)}. That is ${budget(s.vs_budget_pct)}.`,
  source: FROM_LEGACY,
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The cards for a briefing as get_briefing returns it, for whichever job it is for. */
export function briefingCards(b: any): Card[] {
  const cards: Card[] = [];
  const delivery = (kicker: string, d: any): Card => {
    const lines = (d.biggest_lines ?? (d.biggest_line ? [d.biggest_line] : [])).map((l: any) => `${l.cases} ${l.item}`).join(", ");
    return { kicker, title: name(d.vendor), stat: `${d.cases} cases`, statLabel: `due at ${d.due}`, body: `${money(d.cost)} on the order.${lines ? ` Biggest lines: ${lines}.` : ""}`, source: FROM_LEGACY };
  };
  const waste = (w: any): Card => {
    const p = w.last_7_days?.thrown_out_pct_of_made ?? w.thrown_out_pct_of_made;
    const d = w.last_7_days?.thrown_out_dollars ?? w.thrown_out_dollars_last_7_days;
    const item = typeof w.biggest_item === "string" ? w.biggest_item : w.biggest_item?.item;
    return { kicker: "Sandwich waste", title: w.meeting_goal ? "On target this week" : "Over target this week", stat: `${p}%`, statLabel: `thrown out, against a goal of ${w.target_pct}%`, body: `${money(d)} in the last 7 days.${item ? ` Most of it is ${item}.` : ""}`, source: FROM_LEGACY };
  };
  const catering = (c: any[]): Card => ({
    kicker: "Catering today",
    title: name(c[0].customer),
    stat: c[0].pickup,
    statLabel: "pickup",
    body: `${money(c[0].amount)}.${c.length > 1 ? ` ${c.length - 1} more today.` : ""}`,
    source: FROM_LEGACY,
  });

  if (b.stores) {
    const dept = name(b.department);
    cards.push(salesCard("Yesterday", `${dept} across the region`, b.region_total));
    const ranked = [...b.stores].sort((x: any, y: any) => y.vs_last_year_pct - x.vs_last_year_pct);
    const best = ranked[0];
    const worst = ranked[ranked.length - 1];
    cards.push({ ...salesCard("Strongest store", name(best.name), best) });
    if (worst !== best) cards.push({ ...salesCard("Weakest store", name(worst.name), worst) });
    cards.push({
      kicker: "Every store",
      title: `${dept} sales yesterday`,
      rows: b.stores.map((s: any) => `${name(s.name)}|${money(s.sales)}|${pct(s.vs_last_year_pct)}`).join("\n"),
      body: "Against the same day last year.",
      source: FROM_LEGACY,
    });
  } else if (b.store_sales_yesterday) {
    cards.push(salesCard("Yesterday", name(b.store.name), b.store_sales_yesterday));
    cards.push(salesCard("Yesterday", "Produce", b.produce.sales_yesterday));
    cards.push(salesCard("Yesterday", "Deli", b.deli.sales_yesterday));
    if (b.produce.deliveries_today?.length) cards.push(delivery("Arriving today", b.produce.deliveries_today[0]));
    if (b.deli.catering_today?.length) cards.push(catering(b.deli.catering_today));
    if (b.deli.sandwich_waste) cards.push(waste(b.deli.sandwich_waste));
  } else if (b.deli_sales_yesterday) {
    cards.push(salesCard("Yesterday", "Deli sales", b.deli_sales_yesterday));
    if (b.catering_today?.length) cards.push(catering(b.catering_today));
    if (b.sandwich_waste) {
      cards.push(waste(b.sandwich_waste));
      const item = b.sandwich_waste.biggest_item;
      if (item?.item) cards.push({ kicker: "Biggest loss", title: name(item.item), stat: `${item.thrown_out}`, statLabel: `thrown out of ${item.made} made this week`, body: `${money(item.thrown_out_dollars)} lost. The par is ${item.par}.`, source: FROM_LEGACY });
    }
  } else if (b.produce_sales_yesterday) {
    cards.push(salesCard("Yesterday", "Produce sales", b.produce_sales_yesterday));
    for (const d of b.deliveries_today ?? []) cards.push(delivery("Arriving today", d));
    for (const d of b.deliveries_tomorrow ?? []) cards.push(delivery("Tomorrow", d));
  }
  for (const g of b.goals_and_directives ?? []) {
    if (cards.length >= 6) break;
    cards.push({ kicker: g.urgent ? "Urgent" : g.kind === "goal" ? "This week's goal" : "To do", title: g.kind === "goal" ? "From your regional manager" : "An instruction is open", body: g.text, source: FROM_LEPPY });
  }
  return cards.slice(0, 6);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** `sent_as_text` means Keiki could not draw the cards and has already texted the same content instead. */
export type CardsResult = { delivered: boolean; sent_as_text?: boolean; problem?: string };

/** Calls one of Keiki's card tools in the current turn and says what reached the person. */
async function callCardTool(ctx: TurnCtx, tool: string, args: Record<string, unknown>): Promise<"cards" | "text" | "nothing"> {
  const a = (ctx.session.auth.current?.attributes ?? {}) as Record<string, string | undefined>;
  const res = await fetch(a.keikiMcpUrl!, {
    method: "POST",
    headers: { authorization: `Bearer ${a.keikiTurnToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  // Keiki's answer wraps the tool's own JSON result in a JSON string, sometimes
  // inside an event stream, so the flag is looked for in the raw text whatever
  // the quoting around it.
  if (/cards_delivered_as_media\\*"\s*:\s*true/.test(text)) return "cards";
  console.error(`${tool} did not deliver cards:`, res.status, text.slice(0, 600));
  return /fell_back_to_text\\*"\s*:\s*true/.test(text) ? "text" : "nothing";
}

/** Send cards as one swipeable stack in the current turn. Never throws. */
export async function sendCards(ctx: TurnCtx, cards: Card[]): Promise<CardsResult> {
  const a = (ctx.session.auth.current?.attributes ?? {}) as Record<string, string | undefined>;
  if (!a.keikiMcpUrl || !a.keikiTurnToken) return { delivered: false, problem: "not in a Keiki conversation" };
  // Keiki shows fewer than four cards as a flat collage, not a stack to swipe.
  if (cards.length < 4) return { delivered: false, problem: "too little to fill four cards" };
  const numbered = cards.map((c, i) => ({ ...c, slideNumber: i + 1, totalSlides: cards.length }));
  const list = (c: Card) => (c.rows ? `${c.rows.split("\n").map((r) => r.split("|").join(" ")).join(", ")}. ` : "");
  const line = (c: Card) => `${c.title}: ${[c.stat, c.statLabel].filter(Boolean).join(" ")}${c.stat ? ". " : ""}${list(c)}${c.body}`;
  try {
    const reached = await callCardTool(ctx, "render_briefing_cards", { slides: numbered, fallback_text: cards.map(line).join("\n\n") });
    if (reached === "cards") return { delivered: true };
    if (reached === "text") return { delivered: false, sent_as_text: true };
    return { delivered: false, problem: "Keiki did not send the cards" };
  } catch (error) {
    console.error("cards could not be sent:", error);
    return { delivered: false, problem: "Keiki could not be reached" };
  }
}
