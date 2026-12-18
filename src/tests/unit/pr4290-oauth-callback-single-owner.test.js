/**
 * PR #4290 doctrine-r2 — OAuth callback server SINGLE-OWNER proof.
 *
 * ROOT CAUSE: src/ipc/integration-oauth-handlers.js kept a SECOND, fixed-port
 * OAuth callback server (HQ_CONFIG.ports.oauth 8897/8877 + EADDRINUSE
 * same-port×20 retry / fallback+1 machinery) alive in parallel with the
 * ephemeral-port callback server that src/integrations/oauth.js
 * connectService() already owns, and nothing beyond the two connect handlers
 * ever consumed it — pure duplicate logic that generated 1,927 EADDRINUSE log
 * errors while the "Connect" token exchange always ran through the ephemeral
 * owner.
 *
 * Contract pinned here (fails on parent 5b739b857, passes after deletion):
 *   A. _createOAuthCallbackServer must NOT boot any listening http server —
 *      sole owner of the OAuth callback server is oauth.js (ephemeral port).
 *   B. the ipc file itself must not carry callback-server machinery
 *      (http.createServer / EADDRINUSE retry loops) — deletion-shaped fix.
 *
 * Outside-contract only: require()s the REAL production module. No network,
 * no electron, no timers beyond one settle tick for the parent-state probe.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "integration-oauth-handlers.js");

/** Deps shaped exactly like the old fixed-port server wanted them: if the
 *  deleted machinery is ever re-added, this is enough for it to try to
 *  listen on 8877 — which test A turns RED. */
function oldStyleDeps() {
  return {
    oauth: { verifyState: () => true },
    loadConfig: () => ({ ports: { oauth: 8877 } }),
    HQ_CONFIG: { ports: { oauth: 8877 } },
  };
}

describe("PR #4290 — OAuth callback server single owner (debt P2 26.0)", () => {
  test("A: _createOAuthCallbackServer must not create/listen on any http server", async () => {
    const mod = require(MODULE_PATH);
    const fn = mod._createOAuthCallbackServer;

    assert.ok(typeof fn === "function", "_createOAuthCallbackServer export missing");

    const ctx = {}; // fresh ctx: if machinery exists it will boot here
    const ret = fn(ctx, oldStyleDeps(), () => {});

    if (ret && typeof ret.on === "function") {
      // parent-state probe: give the fixed-port listen() one settle tick,
      // then FAIL — this is the line that is RED on 5b739b857.
      await new Promise((r) => setTimeout(r, 80));
      assert.ok(
        !ret.listening,
        "pr4290-A RED: a second fixed-port OAuth callback server booted — single owner is src/integrations/oauth.js ephemeral server",
      );
    }

    assert.ok(
      ret === null || ret === undefined,
      "OAuth callback server must not exist in the ipc layer — sole owner is oauth.js connectService() ephemeral server",
    );
    assert.ok(!ctx.oauthCallbackServer, "ctx must not be seeded with a cached callback server");
  });

  test("B: ipc file carries no callback-server machinery (createServer / EADDRINUSE retry)", () => {
    const src = fs.readFileSync(MODULE_PATH, "utf8");
    assert.ok(
      !src.includes('require("http")') && !src.includes("http.createServer"),
      "pr4290-B RED: fixed-port callback-server machinery found in ipc layer",
    );
    assert.ok(!/_tryListen/.test(src), "pr4290-B RED: EADDRINUSE retry machinery (_tryListen) found in ipc layer");
  });
});
