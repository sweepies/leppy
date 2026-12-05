import { defineHook } from "eve/hooks";

// One log line per model call, tool call and turn, so a turn's cost can be read
// from the deployment's logs:
//
//   vercel logs --since 30m --json -q LEPPY-METRIC
//
// `usage` lines carry the tokens of one model call (inputTokens includes what
// was read from the prompt cache). `at` is when eve recorded the event, so the
// gap between `model.requested` and `model.settled` is the model's own time and
// the gap between `call.requested` and `call.settled` is a tool's.

function line(what: string, ctx: { session: { id: string }; turn: { id: string } | null; now: Date }, more: Record<string, unknown> = {}): void {
  console.log(`LEPPY-METRIC ${JSON.stringify({ what, session: ctx.session.id, turn: ctx.turn?.id ?? null, at: ctx.now.getTime(), ...more })}`);
}

export default defineHook({
  events: {
    "turn.started"(_event, ctx) {
      line("turn.started", ctx);
    },
    "model.requested"(_event, ctx) {
      line("model.requested", ctx);
    },
    "model.settled"(event, ctx) {
      line("model.settled", ctx, { finish: event.data.finishReason });
    },
    "call.requested"(event, ctx) {
      line("call.requested", ctx, { call: event.data.callId, name: event.data.capability.name, kind: event.data.capability.kind });
    },
    "call.settled"(event, ctx) {
      line("call.settled", ctx, { call: event.data.callId, outcome: event.data.outcome });
    },
    "usage.recorded"(event, ctx) {
      line("usage", ctx, { ...event.data.usage });
    },
    "turn.settled"(event, ctx) {
      line("turn.settled", ctx, { outcome: event.data.outcome });
    },
  },
});
