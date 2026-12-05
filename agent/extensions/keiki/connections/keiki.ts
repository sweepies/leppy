import { defineDynamic, defineMcpClientConnection } from "eve/connections";
import { isNoticeTurn } from "../../../lib/keiki";

// Replaces the Keiki extension's own connection (same name, in the mount
// directory) so the model cannot send text through Keiki's tools.
//
// The extension already texts the turn's final answer to the person. Keiki's
// `reply` tool sends a text too, so a model that calls it and then answers
// sends two. Only the tools named here reach the model; none of them sends a
// plain text message. Add a Keiki tool here only if it cannot be used to say
// what the final answer says.
// `render_cards` (Keiki's Cards capability) sends a swipeable stack of images, not a text.
const ALLOWED = ["send_file", "react_to_message", "render_cards"];

export default defineDynamic((ctx) => {
  // A notice from Leppy's server is delivered by agent/hooks/notice.ts.
  if (isNoticeTurn(ctx.turn)) return null;
  const a = ctx.session.auth.current?.attributes;
  const url = a?.keikiMcpUrl;
  const token = a?.keikiTurnToken;
  const agentId = a?.keikiAgentId;
  const turnId = a?.keikiTurnId;
  if (typeof url !== "string" || typeof token !== "string" || typeof agentId !== "string" || typeof turnId !== "string") return null;
  return defineMcpClientConnection({
    url,
    headers: { authorization: `Bearer ${token}` },
    instanceKey: `${agentId}:${turnId}`,
    description: "Send the person a file, a swipeable stack of cards, or react to one of their messages with an emoji. Never needed to answer in text.",
    tools: { allow: ALLOWED },
  });
});
