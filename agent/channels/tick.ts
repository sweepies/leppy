import { defineChannel, GET } from "eve/channels";
import { tickWatches } from "../lib/watch-clock";

// GET /tick runs Leppy's clock (see agent/lib/watch-clock.ts). It is safe to
// call as often as anyone likes: the work runs at most once a minute, and it
// starts no agent session.
export default defineChannel({
  routes: [GET("/tick", async () => Response.json(await tickWatches(), { headers: { "cache-control": "no-store" } }))],
});
