import { eveChannel, type EveAuthFn } from "eve/channels/eve";
import { localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";

// The evals in evals/ text Leppy as test people. Leppy knows who is texting by
// their phone number, so an eval names the test phone it is texting as in a
// header. Only a caller who is already an operator (this project's own Vercel
// identity, or localhost) may do so, and only for the evals' test phones.
const EVAL_PHONE = /^\+199988800(0[1-9]|[1-9]\d)$/;
const operators = [vercelOidc(), localDev()];

const evalCaller: EveAuthFn = async (request) => {
  const phone = request.headers.get("x-leppy-eval-phone");
  if (!phone || !EVAL_PHONE.test(phone)) return null;
  for (const authenticate of operators) {
    const caller = await authenticate(request);
    if (caller && caller.principalType !== "user") {
      return { ...caller, principalId: phone, principalType: "user", authenticator: "leppy-eval", attributes: {} };
    }
  }
  return null;
};

export default eveChannel({
  auth: [
    evalCaller,
    // Lets the eve TUI and your Vercel deployments reach the deployed agent.
    vercelOidc(),
    // Open on localhost for `eve dev` and the REPL; ignored in production.
    localDev(),
    // Refuses every other caller in production: people reach Leppy through Keiki.
    placeholderAuth(),
  ],
});
