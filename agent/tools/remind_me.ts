import { defineTool } from "eve/tools";
import { z } from "zod";
import { callerNow } from "../lib/caller";
import { requireUser } from "../lib/identity";
import { replyFromTool, sentAsReply, tapback } from "../lib/liveness";
import { REMINDER_EVENTS, createReminder, safely } from "../lib/reminders";

export default defineTool({
  description:
    "Set a reminder: Leppy texts the person later. Call it for 'remind me in 2 minutes to check the cooler', 'remind me in 10 to call the driver', 'remind me before the truck gets here', 'remind me half an hour before the catering pickup', 'remind me when tomorrow's order is due', or a yes to a reminder Leppy offered. Two ways, never both. (1) A timer: in_minutes plus what. (2) Something on the store's schedule: event = delivery_today, delivery_tomorrow or catering_pickup, with minutes_before if they said how long before, and which (vendor or customer words) if they named one. The delivery or pickup is looked up for the person's own store and department; a regional manager must give str_nbr. Do not work out times yourself. It returns confirmation: one finished sentence. When the result has `sent_as_reply: true` that sentence has already been texted to them and your turn has ended; otherwise send it as your reply as it is. already_set true means they had this reminder already and nothing new was made. If ok is false, pass on problem: it says what is missing or lists what is on the schedule. Reminders are for store business only: for anything else, do not call this and say so. If they gave no time and no event, ask when.",
  inputSchema: z.object({
    what: z
      .string()
      .max(140)
      .optional()
      .describe("What to remind them of, restated as a short phrase that stands on its own, with no 'remind me to' in front: 'check the cooler', 'call the Earthy Boys driver'. Needed for a timer. For an event, only if they added something to do ('clear the dock'); leave out if they just want to know it is coming."),
    in_minutes: z.number().int().min(1).max(600).optional().describe("Timer only: how many minutes from now. 'In an hour' is 60."),
    event: z.enum(REMINDER_EVENTS).optional().describe("Schedule only: delivery_today for today's truck or order, delivery_tomorrow for tomorrow's, catering_pickup for a catering order being picked up."),
    minutes_before: z.number().int().min(0).max(180).optional().describe("Schedule only: how long before the event, in minutes. 'Half an hour before' is 30. 0 for 'when it is due'. Leave out if they did not say."),
    which: z.string().max(60).optional().describe("Schedule only: the vendor or customer in their words ('earthy boys', 'the dental office'), when they named one or were asked to choose."),
    str_nbr: z.number().int().optional().describe("Regional managers only, schedule only: the store in their region whose delivery or pickup this is."),
    more_to_say: z
      .boolean()
      .optional()
      .describe("Leave out when this one reminder is all their message asks for. true when you have anything else to do or say in this turn: a second reminder, another question in the same message, or messages your server is holding for them. Then nothing is texted for you and you write the whole reply."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    const { more_to_say, ...what } = input;
    const result = (await safely<object>(() => createReminder(user, what))) as { ok?: boolean; confirmation?: string };
    // The confirmation is the whole reply, word for word, so it is texted from
    // here and the turn ends without asking the model to repeat it. Not when
    // the model has more to say, nor while messages are held for the person:
    // those come first, and only the model's reply carries them.
    if (more_to_say || result.ok !== true || !result.confirmation) return result;
    if ((await callerNow(user.phone)).waiting > 0) return result;
    // A clock on their message: the reminder is set.
    const [, sent] = await Promise.all([tapback(ctx, "⏰"), replyFromTool(ctx, "remind_me", result.confirmation)]);
    return sent ? { ...result, sent_as_reply: true as const } : result;
  },
  endsTurn: sentAsReply,
});
