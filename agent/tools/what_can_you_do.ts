import { defineTool } from "eve/tools";
import { z } from "zod";
import { sendCards, sentAsCards, type Card } from "../lib/cards";
import { boardLinkFor } from "../lib/board-auth";
import { allStores, regionNames } from "../lib/claims";
import { ABILITIES } from "../lib/abilities";
import { describeRole, requireUser } from "../lib/identity";
import { acknowledge, tapback } from "../lib/liveness";
import { GUIDE_URL } from "../lib/site";
import { welcomeFor } from "../lib/welcome";

// Everything Leppy does, as one card each with something to text, for the job
// the person holds. This is often the first thing a newcomer asks, so it is
// built in code: the same cards every time, and only what that job can use.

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
    // A newcomer is greeted in words (the turn-start hook usually has already); anyone else gets a tapback.
    if (justJoined) void acknowledge(ctx, "cards", "Hi, I'm Leppy! Welcome to FreshyMart. Finding you a job.");
    else void tapback(ctx);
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
      `You're ${youAre}. ${welcome.try_this ?? "Text me anything from the cards."}${justJoined && !user.name ? " And what should I call you?" : ""}\n\nHeads up: this demo works best with several people. Each person is dealt a job at FreshyMart and they all interact through me, so get someone next to you to text me too.\n\nEverything I can do, and how to try each job: ${GUIDE_URL}${board ? `\n\nYour board, with sample paperwork to send me: ${board}` : ""}`,
    );
    return { sent_as_cards: true as const, ...rest };
  },
  // The cards and the text after them are the whole answer.
  endsTurn: sentAsCards,
});
