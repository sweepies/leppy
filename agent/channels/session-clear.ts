import { defineChannel, POST } from "eve/channels";
import { takeClearMark } from "../lib/fresh-start";

// POST /session-clear { sessionId } clears one conversation's history, and only
// if a job swap marked that session for it (see agent/lib/fresh-start.ts), so
// calling it for any other session does nothing.
export default defineChannel({
  routes: [
    POST("/session-clear", async (request, { attachSession, waitUntil }) => {
      const { sessionId } = (await request.json().catch(() => ({}))) as { sessionId?: string };
      if (typeof sessionId !== "string" || !(await takeClearMark(sessionId))) return Response.json({ cleared: false });
      // The hook that calls this runs while the swap's turn is still finishing,
      // and that turn cannot finish until this route has answered. So answer
      // now and clear a moment later, once the turn has ended and its reply is sent.
      waitUntil(
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 2500));
          const cleared = await attachSession(sessionId).clear();
          await cleared.result();
        })().catch((error) => console.error("could not clear the session", error)),
      );
      return Response.json({ cleared: "soon" });
    }),
  ],
});
