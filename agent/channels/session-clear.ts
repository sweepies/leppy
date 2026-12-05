import { defineChannel, POST } from "eve/channels";
import { takeClearMark } from "../lib/fresh-start";

// POST /session-clear { sessionId } clears one conversation's history, and only
// if a job swap marked that session for it (see agent/lib/fresh-start.ts), so
// calling it for any other session does nothing.
export default defineChannel({
  routes: [
    POST("/session-clear", async (request, { attachSession }) => {
      const { sessionId } = (await request.json().catch(() => ({}))) as { sessionId?: string };
      if (typeof sessionId !== "string" || !(await takeClearMark(sessionId))) return Response.json({ cleared: false });
      const cleared = await attachSession(sessionId).clear();
      await cleared.result();
      return Response.json({ cleared: true });
    }),
  ],
});
