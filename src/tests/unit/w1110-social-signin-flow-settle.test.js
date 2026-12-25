// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import http from "http";
import net from "net";

// ── W1110-A25 · social sign-in loopback flow — settle-once ────────────────────
// The defect: _signInWithProvider created an http server + a 3-minute timer per
// attempt and never owned them. A second attempt (double click, retry while the
// browser tab was still open) left the FIRST server LISTENING with its `request`
// closure attached and its timer pending — invisible, because the abandoned
// promise's rejection was swallowed by `.catch(() => {})`.
//
// These pins are behavioural wherever behaviour is observable: real loopback
// sockets, real HTTP round-trips, real promise outcomes.
// electron resolves to a PATH STRING under plain node, and vi.mock() does not intercept
// the CJS require() that account-manager performs inside the function — so inject the
// stub through the require cache and hand the flow a working openExternal.
const ELECTRON_PATH = require.resolve("electron");
require.cache[ELECTRON_PATH] = {
  id: ELECTRON_PATH,
  filename: ELECTRON_PATH,
  loaded: true,
  exports: { shell: { openExternal: async () => {} } },
};

const { AccountManager, SOCIAL_PROVIDERS } = require("../../account/account-manager.js");

const ROOT = path.join(__dirname, "../../");
const SRC = fs.readFileSync(path.join(ROOT, "account/account-manager.js"), "utf8");

// ── helpers ──────────────────────────────────────────────────────────────────
function portOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port }, () => {
      sock.destroy();
      resolve(true);
    });
    sock.on("error", () => resolve(false));
    sock.setTimeout(800, () => {
      sock.destroy();
      resolve(false);
    });
  });
}

// ONE owner for "the loopback socket is gone": predicate, settle bound and verdict.
async function expectPortClosed(port) {
  expect(await waitFor(async () => (await portOpen(port)) === false)).toBe(true);
}

function hit(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.setTimeout(2000, () => req.destroy(new Error("request timeout")));
  });
}

// A manager whose client is fully faked but whose loopback server is 100% real.
function makeManager() {
  const m = Object.create(AccountManager.prototype);
  m.email = null;
  m.isLoggedIn = false;
  m.profile = { id: "p1" };
  m.subscription = { tier: "free" };
  const seen = [];
  m.client = {
    user: { id: "u1", email: "boss@yoyai.io" },
    createOAuthFlow: vi.fn((provider, redirectTo) => {
      seen.push({ provider, redirectTo });
      return { url: `https://provider.example/auth?redirect_to=${encodeURIComponent(redirectTo)}`, verifier: "v-1" };
    }),
    exchangeCodeForSession: vi.fn(async () => ({ ok: true })),
  };
  m.saveSession = vi.fn();
  m.loadProfile = vi.fn(async () => {});
  m.loadSubscription = vi.fn(async () => {});
  m.loadFoundingMember = vi.fn(async () => {});
  m.prefillPersonalityFromProfile = vi.fn(() => Promise.resolve());
  m.bootstrapProfileIfMissing = vi.fn(() => Promise.resolve());
  m.checkActivationGate = vi.fn(async () => ({ ok: true }));
  m.seen = seen;
  return m;
}

function portOf(m, i = 0) {
  const redirectTo = m.seen[i].redirectTo;
  return Number(new URL(redirectTo).port);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 2500) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(25);
  }
  return false;
}

let manager = null;
afterEach(() => {
  // Every test above awaits the flow it started, which is where close() happens:
  // a blind sleep here never closed a leaked socket, it only delayed the next test.
  manager = null;
});

// ── ONE owner for "begin an attempt" ────────────────────────────────────────
// This ritual was copy-pasted into all seven attempts below and had ALREADY
// drifted: three copies claimed the rejection and four did not, so B1/B2 could
// emit an unhandled rejection that the byte-identical C1/C2 copy could not.
// The claim and the wait now have exactly one owner.
function newManager() {
  manager = makeManager();
  return manager;
}

async function beginFlow(m, provider) {
  const slot = m.seen.length; // the slot this attempt will occupy
  const p = m._signInWithProvider(provider);
  // A rejection can fire from inside the HTTP handler before an assertion attaches
  // a handler — claim it here, once, for every attempt.
  p.catch(() => {});
  expect(await waitFor(() => m.seen.length === slot + 1)).toBe(true);
  return { p, port: portOf(m, slot) };
}

// ── A. SOURCE SHAPE — the settle-once plumbing actually exists ───────────────
describe("A · settle-once plumbing is real, not aspirational", () => {
  it("A1 · a single owner slot + release helper exist at module scope", () => {
    expect(SRC).toMatch(/let _activeSocialFlow = null;/);
    expect(SRC).toMatch(/function _releaseSocialFlow\(flow, reason\)/);
  });

  it("A2 · the release path clears the timer, detaches listeners and closes the server", () => {
    const body = SRC.slice(SRC.indexOf("function _releaseSocialFlow"), SRC.indexOf("class AccountManager"));
    expect(body).toMatch(/clearTimeout\(flow\.timer\)/);
    // [re-pin 2026-11-14] #2684 collapsed the three straight-line removeAllListeners
    // calls into ONE loop over ["request", "connection", "error"] — same coverage,
    // wider than the old pin (connection + error now explicit). Pin the loop shape
    // so a future edit that drops "request" from the array still goes red.
    expect(body).toMatch(
      /for\s*\(const ev of \["request",\s*"connection",\s*"error"\]\)[\s\S]*?server\.removeAllListeners\(ev\)/,
    );
    expect(body).toMatch(/server\.closeAllConnections\(\)/);
    expect(body).toMatch(/server\.close\(\)/);
  });

  it("A3 · the 3-minute timer is unref'd (a pending sign-in cannot pin the process)", () => {
    expect(SRC).toMatch(/flow\.timer\.unref\(\)/);
  });

  it("A4 · a new attempt supersedes the old one BEFORE binding a new port", () => {
    const iSupersede = SRC.indexOf('_releaseSocialFlow(_activeSocialFlow, "superseded")');
    const iCreate = SRC.indexOf("const server = http.createServer();");
    expect(iSupersede).toBeGreaterThan(-1);
    expect(iCreate).toBeGreaterThan(iSupersede);
  });

  it("A5 · the finally block is the single settle point", () => {
    expect(SRC).toMatch(/finally \{\s*\/\/ ONE settle point[\s\S]*?_releaseSocialFlow\(flow, "settled"\);/);
  });
});

// ── B. REAL BEHAVIOUR — success path releases everything ────────────────────
describe("B · success path", () => {
  it("B1 · real callback request completes sign-in and the port is released", async () => {
    const { p, port } = await beginFlow(newManager(), "microsoft");
    expect(await portOpen(port)).toBe(true);

    const res = await hit(`http://127.0.0.1:${port}/callback?code=CODE-1`);
    expect(res.status).toBe(200);
    expect(res.body).toContain("Signed in to YOY");

    const out = await p;
    expect(out.success).toBe(true);
    expect(manager.client.exchangeCodeForSession).toHaveBeenCalledWith("CODE-1", "v-1");

    // The loopback socket must be gone once the flow settles.
    await expectPortClosed(port);
  });

  it("B2 · a non-callback path still answers 404 and does not settle the flow", async () => {
    const { p, port } = await beginFlow(newManager(), "apple");

    const res = await hit(`http://127.0.0.1:${port}/not-callback`);
    expect(res.status).toBe(404);

    // Flow is still alive → the real callback still works.
    await hit(`http://127.0.0.1:${port}/callback?code=CODE-2`);
    await expect(p).resolves.toMatchObject({ success: true });
  });

  it("B3 · provider error in the callback rejects with the provider's own words", async () => {
    const { p, port } = await beginFlow(newManager(), "google");

    await hit(`http://127.0.0.1:${port}/callback?error_description=access_denied`);
    await expect(p).rejects.toThrow(/access_denied/);
  });
});

// ── C. REAL BEHAVIOUR — supersede tears the previous flow down ───────────────
describe("C · second attempt supersedes the first (the defect)", () => {
  it("C1 · the first attempt's listening socket is CLOSED, not left behind", async () => {
    const first = await beginFlow(newManager(), "google");
    const firstPort = first.port;
    expect(await portOpen(firstPort)).toBe(true);

    const second = await beginFlow(manager, "microsoft");
    const secondPort = second.port;

    // THE pin: the abandoned flow's port must stop listening.
    await expectPortClosed(firstPort);
    expect(await portOpen(secondPort)).toBe(true);

    // And the abandoned caller is told, instead of hanging for 3 minutes.
    await expect(first.p).rejects.toThrow(/superseded/i);

    await hit(`http://127.0.0.1:${secondPort}/callback?code=CODE-3`);
    await expect(second.p).resolves.toMatchObject({ success: true });
  });

  it("C2 · supersede does not disturb the second flow's callback handling", async () => {
    await beginFlow(newManager(), "facebook");
    const second = await beginFlow(manager, "google");
    const port = second.port;

    const res = await hit(`http://127.0.0.1:${port}/callback?code=CODE-4`);
    expect(res.status).toBe(200);
    await expect(second.p).resolves.toMatchObject({ success: true });
    expect(manager.client.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  });
});

// ── D. FAILURE PATHS STILL RELEASE THE PORT ─────────────────────────────────
describe("D · throw paths release the socket", () => {
  it("D1 · createOAuthFlow throwing leaves no listening socket behind", async () => {
    newManager();
    manager.client.createOAuthFlow = vi.fn((provider, redirectTo) => {
      manager.seen.push({ provider, redirectTo });
      throw new Error("provider not enabled in Supabase");
    });
    await expect(manager._signInWithProvider("microsoft")).rejects.toThrow(/not enabled/);

    const port = portOf(manager, 0);
    await expectPortClosed(port);
  });

  it("D2 · an unknown provider never binds a socket at all", async () => {
    newManager();
    await expect(manager._signInWithProvider("myspace")).rejects.toThrow(/not a supported sign-in provider/);
    expect(manager.seen).toHaveLength(0);
    expect(SOCIAL_PROVIDERS.includes("myspace")).toBe(false);
  });
});
