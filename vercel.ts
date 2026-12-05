import { withEve } from "eve/vercel";

// One Vercel project, one origin, two services:
//
//   eve   the agent (agent/), built by Eve. withEve adds it, and its own
//         /eve/v1/* routes, ahead of everything below.
//   web   the board, a Next.js app in apps/web.
//
// Eve does not publish an agent's custom channel routes by itself: each one
// is routed to the agent here, before the catch-all that sends everything
// else to the board. A route added in agent/channels/ or by an extension
// needs a line here too, or the board's 404 page answers it.
const agent = { type: "service", service: "eve" } as const;

export default await withEve({
  services: {
    web: {
      framework: "nextjs",
      root: "apps/web",
      buildCommand: "node ../../node_modules/next/dist/bin/next build",
    },
  },
  routes: [
    // iMessage itself: Keiki delivers every text here (the Keiki extension's channel).
    { src: "^/keiki/v1/dispatch$", destination: agent },
    // The clock, called every minute by the Cloudflare Worker (agent/channels/tick.ts).
    { src: "^/tick$", destination: agent },
    // Clearing a conversation after a job swap (agent/channels/session-clear.ts).
    { src: "^/session-clear$", destination: agent },
    // The Accounts Payable inbox and its claim forms (agent/channels/ap.ts).
    { src: "^/ap$", destination: agent },
    { src: "^/ap/claims/[^/]+$", destination: agent },
    // The printable par sheet and the logo it uses (agent/channels/par-sheet.ts).
    { src: "^/par-sheet/[^/]+$", destination: agent },
    { src: "^/brand/logo\\.png$", destination: agent },
    // Sample files to text to Leppy (agent/channels/samples.ts).
    { src: "^/samples$", destination: agent },
    { src: "^/samples/[^/]+$", destination: agent },
    // The board's sign-in link, data and buttons (agent/channels/board.ts).
    { src: "^/b$", destination: agent },
    { src: "^/b/[^/]+$", destination: agent },
    { src: "^/board/(data|act|leave|guide)$", destination: agent },
    // Everything else is the board itself.
    { src: "^(.*)$", destination: { type: "service", service: "web" } },
  ],
});
