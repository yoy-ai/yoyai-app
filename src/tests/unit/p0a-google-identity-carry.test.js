/**
 * p0a-google-identity-carry.test.js — P0-A Google-identity carry (2026-12-10)
 *
 * Pins the promises the module makes:
 *   1. OFF by default — nobody's consent page moves unless they opted in
 *      (security.carryGoogleIdentity must be exactly boolean true).
 *   2. Never the user's REAL Chrome profile — carry needs the isolated mode AND
 *      proof, at the layer that opens the tab, that YOY itself spawned the
 *      Chrome on the debug port AND that it was launched with its own
 *      --user-data-dir. A foreign debug instance is refused; so is a YOY-spawned
 *      Chrome whose launch dropped that flag (the real-profile launch), whatever
 *      the override says now — because disconnect() clears the override while
 *      that Chrome keeps running (cdp-browser.js newTab -> disconnect).
 *   3. Only accounts.google.com may ever be opened through the carry path.
 *   4. Any failure (port down, launch failed, CDP error) falls back to the
 *      previous behaviour; the consent flow never breaks because of this.
 * Plus: both OAuth callers actually route through the single owner and keep the
 * system-browser fallback (behaviour, not only a source regex).
 *
 * Hermetic: the CJS loader is intercepted with Module._load (house pattern —
 * vi.doMock cannot reach require() inside a CJS module) so the REAL launcher,
 * the REAL chrome-remote-interface and the REAL config file are never touched.
 * cdp-state is REAL: the decision reads it, so the test drives the same seam.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const TOOLS = path.join(ROOT, "src/tools");
const MOD = path.join(TOOLS, "oauth-consent-browser.js");
const GMAIL = path.join(ROOT, "src/email/gmail-oauth.js");
const CONSENT = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y";

const Module = require("node:module");
const cdpState = require(path.join(TOOLS, "cdp-state.js"));
// What launchChromeWithDebug() spawns in ISOLATED mode: --user-data-dir present.
const aliveChild = () => ({
  pid: 4242,
  killed: false,
  exitCode: null,
  unref() {},
  spawnargs: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "--remote-debugging-port=9333",
    "--user-data-dir=/tmp/yoy-chrome-profile",
    "--no-first-run",
  ],
});
// What the same launcher spawns in REAL-PROFILE mode: _buildLaunchArgs() REMOVES
// --user-data-dir, so this Chrome runs the user's own profile.
const realProfileChild = () => ({
  pid: 4243,
  killed: false,
  exitCode: null,
  unref() {},
  spawnargs: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "--remote-debugging-port=9333",
    "--no-first-run",
  ],
});

let intercept;
let state;

/**
 * Install ONE Module._load intercept and add a (parentFile-suffix, request) rule.
 * A rule only fires when BOTH the parent module and the requested id match, so a
 * stub meant for one file can never leak into another module's require.
 */
function stub(parentSuffix, request, exports_) {
  if (!intercept) {
    const real = Module._load;
    intercept = { real, map: new Map() };
    Module._load = function (req, parent, ...rest) {
      const pf = parent?.filename || "";
      for (const [key, fn] of intercept.map) {
        const [suffix, id] = key.split("\u0000");
        if (req === id && pf.endsWith(suffix)) return fn();
      }
      return intercept.real.call(this, req, parent, ...rest);
    };
  }
  intercept.map.set(`${parentSuffix}\u0000${request}`, exports_);
}

/** Drop a module from the require cache so the next require() re-executes it under the current stubs. */
function decache(file) {
  for (const k of Object.keys(require.cache)) {
    if (k === file) delete require.cache[k];
  }
}

beforeEach(() => {
  state = { launches: 0, newOpts: [], cfg: { security: { carryGoogleIdentity: true, browserMode: "isolated" } } };
  delete process.env.YOY_BROWSER_MODE;
  cdpState.reset();
  decache(MOD);
  decache(GMAIL);
});

afterEach(() => {
  if (intercept) {
    Module._load = intercept.real;
    intercept = null;
  }
  cdpState.reset();
  delete process.env.YOY_BROWSER_MODE;
  decache(MOD);
  decache(GMAIL);
});

function mockDeps({ portOpen = true, launchOk = true, newThrows = false, criMissing = false } = {}) {
  stub("oauth-consent-browser.js", "../runtime/runtime-config-reader", () => ({ readConfig: () => state.cfg }));
  stub("oauth-consent-browser.js", "./cdp-launch", () => ({
    CDP_PORT: 9333,
    isCDPPortOpen: async () => portOpen,
    ensureChromeWithDebug: async () => {
      state.launches += 1;
      if (!launchOk) return { ok: false, error: "launch failed" };
      // A real successful launch records the spawned child on cdp-state — the
      // "owned instance" proof the module must re-check AFTER launching.
      cdpState.set("_chromeProcess", aliveChild());
      return { ok: true, port: 9333 };
    },
  }));
  stub("oauth-consent-browser.js", "./cdp-session", () => ({
    getCDP: async () =>
      criMissing
        ? null
        : {
            New: async (o) => {
              state.newOpts.push(o);
              if (newThrows) throw new Error("cdp down");
              return { id: "T1" };
            },
          },
  }));
}

/** Drive the REAL gmail-oauth authorize() up to the consent-open step; electron and the carry owner are stubbed. */
async function driveGmailAuthorize({ carried }) {
  let sawConsent = null;
  let ownerSawUrl = null;
  stub("gmail-oauth.js", "electron", () => ({
    shell: {
      openExternal: async (u) => {
        sawConsent = { via: "system", u };
      },
    },
  }));
  stub("gmail-oauth.js", "google-auth-library", () => ({
    OAuth2Client: class {
      generateAuthUrl() {
        return CONSENT;
      }
      setCredentials() {}
      async getToken() {
        return { tokens: {} };
      }
    },
  }));
  stub("gmail-oauth.js", "../tools/oauth-consent-browser", () => ({
    openConsentUrl: async (u) => {
      ownerSawUrl = u;
      return carried ? { carried: true, targetId: "T1", port: 9333 } : { carried: false, reason: "disabled" };
    },
  }));
  decache(GMAIL);
  const { GmailOAuth } = require(GMAIL);
  const g = new GmailOAuth();
  g.setCredentials("cid", "secret");
  const p = g.authorize();
  await new Promise((r) => setTimeout(r, 40));
  g._redirectServer?.close();
  const out = await Promise.race([p, new Promise((r) => setTimeout(() => r({ __pending: true }), 700))]);
  return { sawConsent, ownerSawUrl, out };
}

describe("oauth-consent-browser — gate 1: mode (decideCarry)", () => {
  const on = { enabled: true, browserMode: "isolated" };

  it("is OFF unless security.carryGoogleIdentity is exactly boolean true", () => {
    const m = require(MOD);
    for (const v of [false, "true", 1, "yes", undefined, null]) {
      expect(m.decideCarry({ config: { enabled: v, browserMode: "isolated" }, env: null }).reason).toBe("disabled");
    }
    expect(m.decideCarry({ config: on, env: null }).reason).toBe("isolated-profile");
  });

  it("decides the MODE only — provenance is checked later by the layer that opens the tab", () => {
    // Nothing spawned yet (fresh app start): the mode still says carry, because
    // the open layer will launch YOY's own Chrome and then re-check.
    expect(require(MOD).decideCarry({ config: on, env: null })).toEqual({ carry: true, reason: "isolated-profile" });
  });

  it("is a no-op in real-profile mode — system browser and automated browser are already the same profile", () => {
    for (const mode of ["user", "auto"]) {
      expect(require(MOD).decideCarry({ config: { enabled: true, browserMode: mode }, env: null })).toEqual({
        carry: false,
        reason: "real-profile-mode",
      });
    }
  });

  it("YOY_BROWSER_MODE=user wins over an isolated config", () => {
    expect(require(MOD).decideCarry({ config: on, env: "user" })).toEqual({
      carry: false,
      reason: "real-profile-mode",
    });
  });

  it("honours the W30 profile override read from the launcher's own seam (cdp-state)", () => {
    cdpState.set("_profileModeOverride", "user");
    expect(require(MOD).decideCarry({ config: on, env: null })).toEqual({ carry: false, reason: "real-profile-mode" });
  });

  it("decides OFF when the config reader itself throws", () => {
    stub("oauth-consent-browser.js", "../runtime/runtime-config-reader", () => {
      throw new Error("config exploded");
    });
    expect(require(MOD).decideCarry({ env: null })).toEqual({ carry: false, reason: "disabled" });
  });
});

describe("oauth-consent-browser — Google host allowlist", () => {
  it("accepts only https://accounts.google.com", () => {
    expect(require(MOD).isGoogleConsentUrl(CONSENT)).toBe(true);
  });

  it("refuses look-alike hosts, plain http and junk", () => {
    for (const u of [
      "https://accounts.google.com.evil.test/o/oauth2/v2/auth",
      "https://evil.test/accounts.google.com/o/oauth2/v2/auth",
      "http://accounts.google.com/o/oauth2/v2/auth",
      "not a url",
      "",
      undefined,
      null,
    ]) {
      expect(require(MOD).isGoogleConsentUrl(u)).toBe(false);
    }
  });
});

describe("oauth-consent-browser — gate 2: provenance + open (real cdp-state, stubbed launcher)", () => {
  beforeEach(() => {
    mockDeps();
    cdpState.set("_chromeProcess", aliveChild());
  });

  it("opens the consent page in the automated browser when enabled and YOY's Chrome is on the port", async () => {
    const r = await require(MOD).openConsentUrl(CONSENT);
    expect(r).toEqual({ carried: true, targetId: "T1", port: 9333 });
    expect(state.newOpts).toEqual([{ host: "127.0.0.1", port: 9333, url: CONSENT }]);
    expect(state.launches).toBe(0);
  });

  it("does nothing when the flag is off", async () => {
    state.cfg.security.carryGoogleIdentity = false;
    expect(await require(MOD).openConsentUrl(CONSENT)).toEqual({ carried: false, reason: "disabled" });
    expect(state.newOpts).toHaveLength(0);
    expect(state.launches).toBe(0);
  });

  it("never launches anything nor opens anything but the Google consent host", async () => {
    expect((await require(MOD).openConsentUrl("https://evil.test/phish")).carried).toBe(false);
    expect(state.newOpts).toHaveLength(0);
    expect(state.launches).toBe(0);
  });

  it("REFUSES a foreign debug instance (port open, not YOY's Chrome) instead of opening the consent page in it", async () => {
    cdpState.set("_chromeProcess", null);
    expect(await require(MOD).openConsentUrl(CONSENT)).toEqual({
      carried: false,
      reason: "unowned-debug-instance",
      error: "debug port is held by a Chrome YOY did not launch",
    });
    expect(state.newOpts).toHaveLength(0);
    expect(state.launches).toBe(0);
  });

  it("REFUSES even a spawned Chrome while a real-profile override is armed", async () => {
    cdpState.set("_profileModeOverride", "user"); // the next launch would drop --user-data-dir
    cdpState.set("_chromeProcess", aliveChild());
    expect((await require(MOD).openInAutomatedBrowser(CONSENT)).reason).toBe("unowned-debug-instance"); // gate 2 alone: an armed override makes the instance not-ours
    expect(state.newOpts).toHaveLength(0);
    expect(state.launches).toBe(0);
  });

  it("REFUSES a YOY-spawned real-profile Chrome even with the override already cleared (the stale-flag hole)", async () => {
    // Sequence in the product: W30 escalation launches the user's real profile ->
    // agent opens a new tab -> cdp-browser.js newTab() calls disconnect() ->
    // _profileModeOverride is null again, _chromeProcess still points at that
    // real-profile Chrome, and it is still running. A mode-only check would read
    // "isolated" here and sign Google into the user's REAL profile.
    cdpState.set("_chromeProcess", realProfileChild());
    cdpState.set("_profileModeOverride", null);
    expect(cdpState.get("_profileModeOverride")).toBeNull(); // the precondition this test exists for
    expect(require(MOD).isOwnedDebugInstance()).toBe(false);
    expect(await require(MOD).openConsentUrl(CONSENT)).toEqual({
      carried: false,
      reason: "unowned-debug-instance",
      error: "debug port is held by a Chrome YOY did not launch",
    });
    expect(state.newOpts).toHaveLength(0);
    expect(state.launches).toBe(0);
  });

  it("the launch-argument proof needs the flag as a SWITCH: a bare '--user-data-dir' value is not accepted as a prefix match on another argument", () => {
    const m = require(MOD);
    // an unrelated argument that merely CONTAINS the text must not count
    const weird = {
      ...aliveChild(),
      spawnargs: ["--remote-debugging-port=9333", "--app=https://x.test/--user-data-dir=y"],
    };
    expect(m.isOwnedDebugInstance({ chromeProcess: weird, profileModeOverride: null })).toBe(false);
    expect(m.isOwnedDebugInstance({ chromeProcess: aliveChild(), profileModeOverride: null })).toBe(true);
    expect(m.isOwnedDebugInstance({ chromeProcess: realProfileChild(), profileModeOverride: null })).toBe(false);
    // a Chrome with no recorded arguments at all is not proven isolated -> not ours
    expect(
      m.isOwnedDebugInstance({ chromeProcess: { pid: 7, killed: false, exitCode: null }, profileModeOverride: null }),
    ).toBe(false);
    // and the override still has its own veto
    expect(m.isOwnedDebugInstance({ chromeProcess: aliveChild(), profileModeOverride: "user" })).toBe(false);
  });

  it("fresh app start: nothing on the port -> launches YOY's own isolated Chrome, then carries", async () => {
    cdpState.set("_chromeProcess", null);
    mockDeps({ portOpen: false });
    expect((await require(MOD).openConsentUrl(CONSENT)).carried).toBe(true);
    expect(state.launches).toBe(1);
    expect(state.newOpts).toHaveLength(1);
  });

  it("falls back when the launch fails", async () => {
    cdpState.set("_chromeProcess", null);
    mockDeps({ portOpen: false, launchOk: false });
    expect(await require(MOD).openConsentUrl(CONSENT)).toEqual({
      carried: false,
      reason: "carry-failed",
      error: "launch failed",
    });
    expect(state.newOpts).toHaveLength(0);
  });

  it("falls back if the launch reports ok but no YOY-owned Chrome is recorded", async () => {
    cdpState.set("_chromeProcess", null);
    mockDeps({ portOpen: false, launchOk: true });
    stub("oauth-consent-browser.js", "./cdp-launch", () => ({
      CDP_PORT: 9333,
      isCDPPortOpen: async () => false,
      ensureChromeWithDebug: async () => ({ ok: true, port: 9333 }), // child never recorded
    }));
    const r = await require(MOD).openConsentUrl(CONSENT);
    expect(r.carried).toBe(false);
    expect(r.reason).toBe("unowned-debug-instance");
    expect(state.newOpts).toHaveLength(0);
  });

  it("falls back when chrome-remote-interface is missing", async () => {
    mockDeps({ criMissing: true });
    expect(await require(MOD).openConsentUrl(CONSENT)).toEqual({
      carried: false,
      reason: "carry-failed",
      error: "chrome-remote-interface not installed",
    });
  });

  it("falls back when New throws", async () => {
    mockDeps({ newThrows: true });
    expect(await require(MOD).openConsentUrl(CONSENT)).toEqual({
      carried: false,
      reason: "carry-failed",
      error: "cdp down",
    });
  });
});

describe("oauth-consent-browser — the real CRI New() against a fake DevTools endpoint", () => {
  // The stubbed New above cannot prove the OPTION SHAPE is the one the real
  // library expects. Here the REAL chrome-remote-interface talks to a loopback
  // server that records the DevTools HTTP request. No Chrome, no real browser.
  it("sends PUT /json/new?<url> to 127.0.0.1:<port> and returns the target id", async () => {
    const seen = [];
    const body = JSON.stringify({ id: "REAL-T1" });
    const server = net.createServer((socket) => {
      let buf = "";
      socket.on("data", (d) => {
        buf += d.toString("utf8");
        if (!/\r\n\r\n$/.test(buf)) return;
        seen.push(buf.split("\r\n")[0]);
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
        );
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    try {
      const CRI = require(path.join(ROOT, "node_modules/chrome-remote-interface"));
      const target = await CRI.New({ host: "127.0.0.1", port, url: CONSENT });
      expect(target).toEqual({ id: "REAL-T1" });
      expect(seen).toHaveLength(1);
      const esc = CONSENT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(seen[0]).toMatch(new RegExp(`^PUT /json/new\\?${esc} HTTP/1\\.1$`));
    } finally {
      server.close();
    }
  }, 8000);
});

describe("OAuth callers — wiring (behaviour: the REAL caller module, stubbed owner)", () => {
  it("gmail-oauth.authorize() routes the consent URL through the owner and SKIPS openExternal when carried", async () => {
    const { sawConsent, ownerSawUrl, out } = await driveGmailAuthorize({ carried: true });
    expect(ownerSawUrl).toBe(CONSENT); // the owner got the exact auth URL
    expect(sawConsent).toBe(null); // system browser untouched
    expect(out.__pending).toBe(true); // still waiting for the auth code — exactly as before
  });

  it("gmail-oauth.authorize() falls back to openExternal when NOT carried", async () => {
    const { sawConsent, ownerSawUrl } = await driveGmailAuthorize({ carried: false });
    expect(ownerSawUrl).toBe(CONSENT);
    expect(sawConsent).toEqual({ via: "system", u: CONSENT });
  });

  it("integrations/oauth.js keeps the system-browser fallback and the token exchange after carry", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/integrations/oauth.js"), "utf8");
    expect(src).toMatch(/require\("\.\.\/tools\/oauth-consent-browser"\)/);
    expect(src).toMatch(/await consent\.openConsentUrl\(authUrl\)/);
    expect(src).toMatch(
      /if \(!carried\.carried\) \{\s*const \{ shell \} = require\("electron"\);\s*await shell\.openExternal\(authUrl\);\s*\}/,
    );
    // carry is an optimisation, not a replacement — the old path must survive.
    expect(src).toMatch(/shell\.openExternal\(authUrl\)/);
    // the code wait + token exchange must still follow the open step
    const openIdx = src.indexOf("await consent.openConsentUrl(authUrl)");
    const waitIdx = src.indexOf("const codeResult = await codePromise;", openIdx);
    const exchIdx = src.indexOf("_exchangeCodeForTokens(provider, codeResult.code, redirectUri)", openIdx);
    expect(openIdx).toBeGreaterThan(0);
    expect(waitIdx).toBeGreaterThan(openIdx);
    expect(exchIdx).toBeGreaterThan(waitIdx);
  });
});
