import { defineTool } from "eve/tools";
import { z } from "zod";
import { briefingSlides, sendCards } from "../lib/cards";
import { acknowledge } from "../lib/liveness";
import get_briefing from "./get_briefing";

export default defineTool({
  description:
    "Send the person's morning briefing as a swipeable stack of cards. Call it only when they ask for their briefing 'as cards' (or 'cards', 'the card version'). It works out the briefing and sends the cards itself: do not call get_briefing first and do not write slides. If it returns `delivered: true`, your whole reply is one short line such as 'Swipe through.' and nothing from the briefing. If `delivered: false`, give the briefing in `briefing` as an ordinary text and do not mention cards.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    // Building and rendering the cards takes a few seconds: say so first.
    void acknowledge(ctx, "cards", "Putting your cards together.");
    const briefing = await get_briefing.execute({}, ctx);
    if (!briefing || (briefing as { ok?: boolean }).ok === false) return { delivered: false, briefing };
    const sent = await sendCards(ctx, briefingSlides(briefing), "Your morning briefing");
    return sent.delivered ? { delivered: true } : { delivered: false, briefing };
  },
});
