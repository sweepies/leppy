import { defineTool } from "eve/tools";
import { z } from "zod";
import { sendCards, sentAsCards, type Card } from "../lib/cards";
import { boardLinkFor } from "../lib/board-auth";
import { allStores, regionNames } from "../lib/claims";
import { describeRole, requireUser, type User } from "../lib/identity";
import { acknowledge } from "../lib/liveness";
import { welcomeFor } from "../lib/welcome";

// Everything Leppy does, as one card each with something to text, for the job
// the person holds. This is often the first thing a newcomer asks, so it is
// built in code: the same cards every time, and only what that job can use.

type Ability = { area: string; does: string; try: string; for: (u: User) => boolean };

const atStore = (u: User) => u.role !== "regional_manager";
const produceAtStore = (u: User) => atStore(u) && (u.role === "store_manager" || u.dept_cd === "PRD");
const deliAtStore = (u: User) => atStore(u) && (u.role === "store_manager" || u.dept_cd === "DLI");
const regional = (u: User) => u.role === "regional_manager";
const deliRegional = (u: User) => regional(u) && u.dept_cd === "DLI";
const produceRegional = (u: User) => regional(u) && u.dept_cd === "PRD";
const deli = (u: User) => deliAtStore(u) || deliRegional(u);
const everyone = () => true;

const ABILITIES: Ability[] = [
  { area: "Your morning", does: "Yesterday's numbers and what is arriving today", try: "good morning", for: everyone },
  { area: "Bad deliveries", does: "A problem in plain words becomes a vendor claim", try: "the truck only unloaded 12 of 15 romaine and 2 are slimy", for: produceAtStore },
  { area: "Claims", does: "Claims from your stores, with the pattern across them", try: "what's waiting?", for: regional },
  { area: "Paper", does: "Send a photo of an invoice or a par sheet and I read it", try: "send me a sample invoice", for: atStore },
  { area: "What to make", does: "What the deli makes against what it sells", try: "what should I make less of?", for: deliAtStore },
  { area: "Pars across stores", does: "Which stores are over-making, and a nudge to fix it", try: "which stores need their pars fixed?", for: deliRegional },
  { area: "Missing product", does: "Made, not sold and never recorded as waste", try: "where is product going missing?", for: deli },
  { area: "Stock", does: "Find a store with spare cases and ask its manager", try: "who can spare romaine?", for: produceAtStore },
  { area: "Across the region", does: "On hand at every store, in days of cover", try: "how much romaine do my stores have?", for: produceRegional },
  { area: "Between departments", does: "Ask the other department at your store for product", try: "ask produce for 2 cases of romaine for a catering order", for: (u) => u.role === "dept_manager" && u.dept_cd === "DLI" },
  { area: "Competitor prices", does: "A price you spot goes up with the margin worked out", try: "Whole Foods has romaine hearts at 3.49", for: produceAtStore },
  { area: "Price decisions", does: "Match or hold a competitor's price, and the stores are told", try: "any competitor prices waiting?", for: regional },
  { area: "Instructions", does: "Send one down the chain and see who has done it", try: "tell my stores to check romaine dates today", for: regional },
  { area: "Any number", does: "Ask the old system anything, in your own words", try: "how much romaine did we throw out last week?", for: everyone },
  { area: "Watches", does: "A standing check that texts you when it trips", try: "tell me if italian subs sell out 3 days in a row", for: deli },
  { area: "Reminders", does: "A nudge before the truck or a pickup", try: "remind me before the truck gets here", for: atStore },
  { area: "The handbook", does: "Policy answers with the section they come from", try: "how long do I have to report a short delivery?", for: everyone },
  { area: "Policy changes", does: "Announce a change and see who has read and understood it", try: "what are people asking the handbook?", for: regional },
  { area: "Hands full", does: "Hold the microphone and say it. A voice note works like a text", try: "(send a voice note)", for: everyone },
  { area: "Another job", does: "See the chain from a different seat", try: "swap", for: everyone },
];

export default defineTool({
  description:
    "Leppy's introduction: everything it can do for this person's job, sent as a swipeable stack of cards, one ability per card with something to text. Call it first, before anything else, when someone new arrives or when anyone sends the join message (\"Hi Leppy\", often with a code like K-XXXXXX): it registers a new person, deals them their job, and its opening card and closing text are their welcome. Call it too when anyone asks what you can do, what this is, for help, for features, or 'what else?'. When the result has `sent_as_cards: true` they already have the whole answer and the turn ends. Otherwise write the answer yourself in one text: for someone with `just_joined: true`, welcome them as `you_are`, then in either case pick the five most useful of `abilities` for their job, one short line each with its `try` in quotes, and end on `try_this` word for word.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const { user, justJoined } = await requireUser(ctx);
    // Keiki takes ten cards at most: the opening card, seven for the job, and
    // the two that close every stack (voice notes, and trying another job).
    const mine = ABILITIES.filter((a) => a.for(user));
    const abilities = [...mine.slice(0, -2).slice(0, 7), ...mine.slice(-2)];
    const [stores, regions, welcome] = await Promise.all([allStores(), regionNames(), welcomeFor(user)]);
    const job = describeRole(user).replace(/ at store \d+| for region \w+/, "");
    const where = user.str_nbr ? stores.get(Number(user.str_nbr))?.name : regions.get(user.rgn_cd);
    const youAre = `the ${job} ${user.str_nbr ? "at" : "for"} ${where ?? "FreshyMart"}`;
    const cards: Card[] = [
      { kicker: justJoined ? "Welcome to FreshyMart" : "Leppy", title: `You're ${youAre}`, body: "Swipe through. Every card has something you can text me right now.", source: "one text thread, no app" },
      ...abilities.map((a) => ({ kicker: a.area, title: a.does, body: a.try.startsWith("(") ? a.try.slice(1, -1) : `Text me: "${a.try}"`, source: "try it" })),
    ];
    void acknowledge(ctx, "cards", justJoined ? "Hi, I'm Leppy! Welcome to FreshyMart. Finding you a job." : "Putting your cards together.");
    const sent = await sendCards(ctx, cards);
    const list = abilities.map((a) => ({ area: a.area, does: a.does, try: a.try }));
    const rest = { just_joined: justJoined, you_are: youAre, abilities: list, try_this: welcome.try_this };
    if (!sent.delivered && !sent.sent_as_text) return rest;
    // The cards cannot be tapped or answered, so one text follows them: who
    // the person is here, the first thing to try, and the link to their board.
    const board = await boardLinkFor(user);
    await acknowledge(
      ctx,
      "after-cards",
      `You're ${youAre}. ${welcome.try_this ?? "Text me anything from the cards."}${justJoined && !user.name ? " And what should I call you?" : ""}${board ? `\n\nYour board, with sample paperwork to send me: ${board}` : ""}`,
    );
    return { sent_as_cards: true as const, ...rest };
  },
  // The cards and the text after them are the whole answer.
  endsTurn: sentAsCards,
});
