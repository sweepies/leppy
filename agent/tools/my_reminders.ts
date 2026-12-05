import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireUser } from "../lib/identity";
import { cancelReminder, listReminders, safely } from "../lib/reminders";

export default defineTool({
  description:
    "The person's own reminders that have not gone out yet: what each is and when it will arrive, in words. Call it for 'what reminders do I have', 'my reminders', 'what did I ask you to remind me about'. To cancel one ('cancel the cooler reminder', 'never mind the truck one', 'cancel that'), pass cancel with words from it, or 'all' for every one. Cancelling one that is already cancelled or has already gone out changes nothing and says so. If it returns could_be, ask which one they mean. Each reminder has an id you may pass back in cancel; never show an id to the person. With no input it only lists.",
  inputSchema: z.object({
    cancel: z.string().max(120).optional().describe("Words from the reminder to cancel ('cooler', 'earthy boys'), its id from an earlier list, or 'all'. Leave out to list."),
  }),
  async execute({ cancel }, ctx) {
    const { user } = await requireUser(ctx);
    return safely<object>(() => (cancel?.trim() ? cancelReminder(user, cancel) : listReminders(user)));
  },
});
