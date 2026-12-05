import type { TurnCtx } from "./identity";
import { tapback } from "./liveness";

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
/** The cards for one store's par advice: the total, then one card per item worth a look. */
export function parAdviceCards(r: any): Card[] {
  if (!r?.items || !r.store) return [];
  const worth = r.items.filter((i: any) => i.change !== 0 || i.par_changed).sort((x: any, y: any) => y.thrown_out_dollars_per_month - x.thrown_out_dollars_per_month);
  const cards: Card[] = [
    {
      kicker: "Deli pars",
      title: name(r.store.name),
      stat: money(r.total_thrown_out_dollars_per_month),
      statLabel: "thrown out a month",
      body: worth.length ? `${worth.length} ${worth.length === 1 ? "par is" : "pars are"} worth a look. Swipe for each.` : "Every par matches what sells.",
      source: FROM_LEGACY,
    },
  ];
  for (const i of worth.slice(0, 5)) {
    const made = `Made ${i.avg_made}, sold ${i.avg_sold}, thrown out ${i.avg_thrown_out} a day.`;
    if (i.par_changed) cards.push({ kicker: "Changed today", title: name(i.item), stat: `${i.par_before_change} to ${i.par}`, statLabel: "the figures are from before the change", body: made, source: FROM_LEPPY });
    else if (i.change < 0) cards.push({ kicker: "Make fewer", title: name(i.item), stat: `${i.par} to ${i.suggested_par}`, statLabel: i.saves_dollars_per_month ? `saves ${money(i.saves_dollars_per_month)} a month` : "matches what sells", body: made, source: FROM_LEGACY });
    else cards.push({ kicker: "Make more", title: name(i.item), stat: `${i.par} to ${i.suggested_par}`, statLabel: `sold out ${i.days_sold_out} of ${i.days} days`, body: made, source: FROM_LEGACY });
  }
  return cards;
}

/** The cards for a par review across stores: the total, then one list card per store. */
export function parReviewCards(r: any): Card[] {
  const lines: any[] = r?.pars_worth_changing ?? [];
  if (!lines.length || !lines[0].store) return [];
  const total = lines.reduce((sum, l) => sum + (l.dollars_per_month ?? 0), 0);
  const stores = [...new Set(lines.map((l) => l.store as string))];
  const cards: Card[] = [{ kicker: "Deli pars", title: "Worth changing", stat: money(total), statLabel: "thrown out a month", body: `${lines.length} pars across ${stores.length} stores. Swipe for each store.`, source: FROM_LEGACY }];
  for (const store of stores.slice(0, 5)) {
    const mine = lines.filter((l) => l.store === store).slice(0, 4);
    const untouched = mine.filter((l) => /^no/.test(l.store_has_changed_it ?? "")).length;
    cards.push({
      kicker: "Par to suggested",
      title: store,
      rows: mine.map((l) => `${name(l.item).replace(/ Sandwich$/, "")}|${l.par_now} to ${l.suggested_par}|${l.dollars_per_month ? `${money(l.dollars_per_month)} a month` : ""}`).join("\n"),
      body: untouched === mine.length ? "The store has not changed any of these." : `The store has changed ${mine.length - untouched} of these.`,
      source: FROM_LEGACY,
    });
  }
  return cards;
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

/**
 * Answer with cards where the answer suits them: sends `cards` in the current
 * turn and marks the tool's result as sent. A tool that uses this sets
 * `endsTurn: sentAsCards`, so nothing is texted after the cards. When cards
 * cannot go out (too few, not on iMessage), the result is returned untouched
 * and the model answers in text as usual.
 */
export async function answerWithCards<T extends object>(ctx: TurnCtx, format: "cards" | "text", result: T, build: (result: T) => Card[]): Promise<T & { sent_as_cards?: boolean; answer_as?: string }> {
  if (format !== "cards" || (result as { ok?: boolean }).ok === false) return result;
  let cards: Card[] = [];
  try {
    cards = build(result);
  } catch (error) {
    console.error("cards could not be built:", error);
  }
  // Too little for a stack: the model answers in text, and is told so, or it may say the answer is "in the cards".
  const asText = { ...result, sent_as_cards: false, answer_as: "No cards were sent for this answer. Give it as an ordinary text and do not mention cards." };
  if (cards.length < 4) return asText;
  // A tapback says "on it" while the cards are drawn, without spending a text.
  void tapback(ctx);
  const sent = await sendCards(ctx, cards);
  // Either the cards went out, or Keiki texted the same content in their place.
  return sent.delivered || sent.sent_as_text ? { ...result, sent_as_cards: true } : asText;
}

export const sentAsCards = (output: unknown) => (output as { sent_as_cards?: boolean } | null)?.sent_as_cards === true;

export const FORMAT_FIELD = 'Leave this out: the answer then goes to the person as a swipeable stack of cards, and when the result has `sent_as_cards: true` they already have the whole answer and the turn ends. Pass "text" in two cases only: the person said they want it as text, or they asked about one single named item or store ("what is the par on turkey club?"). A general question ("what should I make more of?", "what should I make less of?", "good morning", "which stores need fixing?") is never a reason for "text".';
