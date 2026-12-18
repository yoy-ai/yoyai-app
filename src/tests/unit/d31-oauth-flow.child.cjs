/**
 * d31-oauth-flow.child.cjs — child-process driver for the D31-F001 test.
 *
 * Runs src/integrations/oauth.js `connectService("gmail")` in a REAL Node process
 * (so we can stub `require("electron")` and global fetch), then delivers a
 * callback to the real ephemeral loopback server carrying the state given on
 * argv[2] ("__FROM_URL__" means use the state the flow itself generated).
 *
 * Prints one JSON line describing the outcome. Isolated data dir via YOY_DATA_DIR.
 *
 * Exit: the child terminates NATURALLY with exit code 0 — no forced-exit
 * backstop. Deterministic by construction: connectService closes the loopback
 * server on every settle path, the callback client socket is destroyed after
 * the response ends, and `p` is drained (or the loop empties) before return.
 */

const Module = require("module");
const http = require("http");
const path = require("path");

// ── Stub electron (real browser) by intercepting the CJS loader ────────────────
let openUrl = null;
const _origLoad = Module._load;
Module._load = function (request) {
  if (request === "electron") {
    return { shell: { openExternal: async (u) => { openUrl = u; } } };
  }
  return _origLoad.apply(this, arguments);
};

// ── Stub token exchange; count calls so we can prove no exchange on bad state ──
let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls++;
  return {
    json: async () => ({
      access_token: "AT",
      refresh_token: "RT",
      expires_in: 3600,
      token_type: "Bearer",
      scope: "openid",
    }),
  };
};

const oauth = require(path.join(__dirname, "..", "..", "integrations", "oauth.js"));

const requestedState = process.argv[2] || "__FROM_URL__";

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

(async () => {
  const p = oauth.connectService("gmail");

  // Wait for the auth URL (proves the flow reached the browser-open step).
  for (let i = 0; i < 500 && !openUrl; i++) await new Promise((r) => setTimeout(r, 10));
  if (!openUrl) {
    const early = await Promise.race([p, new Promise((r) => setTimeout(() => r(null), 2000))]);
    // Drain p before exit: with the forced-exit backstop removed, a late
    // rejection must not surface as unhandledRejection (exit code ≠ 0).
    // Bounded visibility (YOY_DEBUG only): keep the drain silent in normal runs
    // but never fully swallow the late rejection without a trace.
    await p.catch((e) => {
      if (process.env.YOY_DEBUG) {
        process.stderr.write(`[d31-oauth-child] drained late rejection: ${String(e && e.message || e)}\n`);
      }
    });
    emit({ stage: "no-authurl", early, verifyStateType: typeof oauth.verifyState });
    return;
  }

  const params = new URL(openUrl).searchParams;
  const port = new URL(params.get("redirect_uri")).port;
  const generated = params.get("state");
  const deliver = requestedState === "__FROM_URL__" ? generated : requestedState;

  await new Promise((resolve, reject) => {
    const req = http.get(
      `http://127.0.0.1:${port}/callback?code=CHILD_CODE&state=${encodeURIComponent(deliver)}`,
      (res) => {
        res.resume();
        // Destroy the client socket once the response is fully read, so the
        // keep-alive agent pool holds no reference that outlives the flow.
        res.on("end", () => { req.destroy(); resolve(); });
      },
    );
    req.on("error", reject);
  });

  const result = await Promise.race([
    p,
    new Promise((r) => setTimeout(() => r({ __noResolve: true }), 5000)),
  ]);

  emit({
    stage: "done",
    generateStateMatchesUrl: !!generated,
    fetchCalls,
    verifyStateType: typeof oauth.verifyState,
    result,
  });
  return;
})().catch((e) => {
  emit({ stage: "error", error: String(e && e.message || e) });
});
