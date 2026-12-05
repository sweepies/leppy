import keiki from "@onkeiki/eve";

// Keiki can add its own guidance to every turn, about 1,100 tokens that stay in
// the conversation and pile up turn after turn. It is written for agents that
// answer through Keiki's `reply` tool and message threads, which Leppy does not
// have (connections/keiki.ts), and it states the real time of day, which Leppy
// must never mention. What Leppy needs from it is in agent/instructions.md.
export default keiki({ instructions: false });
