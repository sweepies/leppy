// Calls Leppy's clock (GET /tick on the Vercel app) every minute. The app
// itself makes sure the work runs at most once a minute, so an extra call
// from anywhere else does no harm.
export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      fetch(env.TICK_URL, { headers: { "user-agent": "leppy-clock" } }).then(
        async (res) => console.log("tick", res.status, (await res.text()).slice(0, 100)),
        (err) => console.log("tick failed", String(err)),
      ),
    );
  },
};
