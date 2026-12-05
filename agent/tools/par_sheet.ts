import { defineTool } from "eve/tools";
import { z } from "zod";
import { allStores } from "../lib/claims";
import { NotAllowed, requireUser } from "../lib/identity";
import { SITE_URL } from "../lib/site";

export default defineTool({
  description:
    "The link to a store's printable deli par sheet for the week ahead. The sheet is drawn from the pars in force right now, so any par changed through Leppy is already on it. Call it when someone asks for their par sheet, a blank sheet, next week's sheet, or wants to see a changed par on paper. Reply with the link on its own line.",
  inputSchema: z.object({ str_nbr: z.number().int().optional().describe("The store number. Only for a regional manager; leave out for someone at a store.") }),
  async execute({ str_nbr }, ctx) {
    const { user } = await requireUser(ctx);
    const stores = await allStores();
    const store = user.str_nbr ?? str_nbr;
    if (store == null) return { ok: false, problem: "Say which store's par sheet.", stores: [...stores.values()].filter((s) => s.rgn_cd === user.rgn_cd).map((s) => ({ number: s.number, name: s.name })) };
    const s = stores.get(store);
    if (!s) return { ok: false, problem: `There is no store ${store}.` };
    if (user.str_nbr == null && s.rgn_cd !== user.rgn_cd) throw new NotAllowed(`${s.name} is in another region.`);
    if (user.str_nbr != null && str_nbr != null && str_nbr !== user.str_nbr) throw new NotAllowed(`This person can only get the par sheet for their own store, ${stores.get(user.str_nbr)?.name}.`);
    return { ok: true, store: s.name, link: `${SITE_URL}/par-sheet/${store}`, note: "Printable, landscape. It always shows the current pars." };
  },
});
