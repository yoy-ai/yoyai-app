// G16 — OAuth popup steward (Boss approved 2026-11-11 17:51)
// Locks the HITL contract: adopt → notify → watch → resume/re-pin.
// Anti-regression laws: never auto-fill, never auto-close, never log
// credentials, non-blocking, idempotent adoption, safe re-pin.
"use strict";
const assert = require("assert");
const path = require("path");
const STEWARD = path.join(__dirname, "..", "..", "tools", "oauth-popup-steward.js");
const steward = require(STEWARD);
const cdpState = require(path.join(__dirname, "..", "..", "tools", "cdp-state"));

// [C1007 2026-11-13 harness migration] Tail migrated from the standalone async-IIFE
// runner to the vitest harness (sibling template: laneb-wba-session C999 re-pin /
// PR #1882 — vitest globals come from the repo vitest config, do NOT require("vitest")
// in CJS, this vitest version dies on it). The old custom registry executed fine under
// `node <file>` (21/21 PASS, EXIT=0) but vitest found NO suite in the file, keeping it
// permanently red in CI shards. Every test body below is byte-identical; only the
// registration seam changed: t() now registers straight into the global it().
function t(name, fn) {
  it(name, fn);
}

// ── Credential-surface detection ─────────────────────────────────────────────
t("D1 dedicated auth hosts detected", () => {
  assert.ok(steward.isCredentialUrl("https://accounts.google.com/o/oauth2/auth?client_id=x"));
  assert.ok(steward.isCredentialUrl("https://login.microsoftonline.com/common/oauth2/authorize"));
  assert.ok(steward.isCredentialUrl("https://appleid.apple.com/auth/authorize"));
  assert.ok(steward.isCredentialUrl("https://auth.myoktatenant.com/login/session"));
  assert.ok(steward.isCredentialUrl("https://tenant.au.auth0.com/authorize?x=1"));
});
t("D2 subdomain+scheme guards — ftp/http-only, non-auth sites rejected", () => {
  assert.ok(steward.isCredentialUrl("https://sub.accounts.google.com/SignIn"));
  assert.ok(!steward.isCredentialUrl("https://evil.com/?u=accounts.google.com"));
  assert.ok(!steward.isCredentialUrl("ftp://accounts.google.com/x"));
  assert.ok(!steward.isCredentialUrl("https://myshop.com/products/login-guide")); // not a path match
});
t("D3 path-based detection only for real auth paths", () => {
  assert.ok(steward.isCredentialUrl("https://sso.mycompany.com/oauth/authorize"));
  assert.ok(steward.isCredentialUrl("https://portal.acme.com/signin"));
  assert.ok(!steward.isCredentialUrl("https://portal.acme.com/dashboard"));
  assert.ok(!steward.isCredentialUrl("about:blank"));
  assert.ok(!steward.isCredentialUrl(""));
});

// ── classifyOAuthState ───────────────────────────────────────────────────────
t("S1 state machine: blank → waiting → complete", () => {
  assert.strictEqual(steward.classifyOAuthState({ url: "about:blank" }), "blank");
  assert.strictEqual(steward.classifyOAuthState({ url: "https://accounts.google.com/o/oauth2/auth" }), "waiting");
  assert.strictEqual(steward.classifyOAuthState({ url: "https://app.acme.com/oauth/callback?code=xyz" }), "complete");
});

// ── adopt ────────────────────────────────────────────────────────────────────
t("A1 adopt requires a credential URL — non-credential rejected", () => {
  steward.resetForTest();
  assert.strictEqual(steward.adopt({ targetId: "t1", url: "https://blog.example.com/post" }), null);
  assert.strictEqual(steward.listAdoptions().length, 0);
});
t("A2 adopt without targetId returns null", () => {
  steward.resetForTest();
  assert.strictEqual(steward.adopt({ url: "https://accounts.google.com/x" }), null);
});
t("A3 adopt is idempotent — same targetId returns the same record", () => {
  steward.resetForTest();
  const ti = { targetId: "pop1", url: "https://accounts.google.com/o/oauth2/auth" };
  const r1 = steward.adopt(ti, { parentTargetId: "main1", now: 1000, onNotify: () => {} });
  const r2 = steward.adopt(ti);
  assert.strictEqual(r1, r2);
  assert.strictEqual(steward.listAdoptions().length, 1);
});
t("A4 adopt emits notified 'adopted' event with host only (no credential path)", () => {
  steward.resetForTest();
  const events = [];
  steward.adopt(
    { targetId: "pop2", url: "https://login.microsoftonline.com/common/oauth2/authorize?secret=q" },
    { parentTargetId: "main2", onNotify: (e) => events.push(e) },
  );
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, "adopted");
  assert.strictEqual(events[0].host, "login.microsoftonline.com");
  assert.ok(!JSON.stringify(events).includes("secret=q"), "must not leak query/credential content");
});

// ── pollAdoptions with a mock browser session ────────────────────────────────
function makeSession(infosById) {
  return {
    Target: {
      getTargets: async () => ({
        targetInfos: Object.entries(infosById).map(([targetId, ti]) => ({ targetId, ...ti })),
      }),
    },
  };
}
t("P1 poll: popup navigated off credential surface → complete + re-pin parent", async () => {
  steward.resetForTest();
  cdpState.reset();
  assert.strictEqual(cdpState.get("_activeTargetId"), null);
  steward.adopt({ targetId: "popA", url: "https://accounts.google.com/o/oauth2/auth" }, { parentTargetId: "mainA" });
  // automation tab drifted to the popup; poll must restore the parent pin
  cdpState.set("_activeTargetId", "popA");
  const sess = makeSession({ popA: { type: "page", url: "https://app.acme.com/oauth/callback?code=ok" } });
  const out = await steward.pollAdoptions(sess);
  assert.strictEqual(out.completed.length, 1);
  assert.strictEqual(out.completed[0], "popA");
  assert.strictEqual(cdpState.get("_activeTargetId"), "mainA", "parent tab must be re-pinned");
  const rec = steward.getAdoption("popA");
  assert.strictEqual(rec, null, "completed adoption removed from registry");
});
t("P2 poll: popup window closed by user → complete via window_closed", async () => {
  steward.resetForTest();
  steward.adopt({ targetId: "popB", url: "https://github.com/login" }, { parentTargetId: "mainB" });
  const sess = makeSession({}); // target gone
  const out = await steward.pollAdoptions(sess);
  assert.deepStrictEqual(out.completed, ["popB"]);
  assert.strictEqual(cdpState.get("_activeTargetId"), "mainB");
});
t("P3 poll: still waiting inside timeout → untouched", async () => {
  steward.resetForTest();
  cdpState.reset();
  steward.adopt(
    { targetId: "popC", url: "https://accounts.google.com/o/oauth2/auth" },
    { parentTargetId: "mainC", timeoutMs: 60000 },
  );
  const sess = makeSession({ popC: { type: "page", url: "https://accounts.google.com/o/oauth2/auth" } });
  const out = await steward.pollAdoptions(sess);
  assert.strictEqual(out.completed.length, 0);
  assert.strictEqual(out.released.length, 0);
  assert.ok(steward.getAdoption("popC"), "still watching");
});
t("P4 poll: timeout expiry → released + announce, window left open", async () => {
  steward.resetForTest();
  const events = [];
  steward.adopt(
    { targetId: "popD", url: "https://login.apple.com/auth" },
    { parentTargetId: "mainD", timeoutMs: 100, now: Date.now() - 1000, onNotify: (e) => events.push(e) },
  );
  const sess = makeSession({ popD: { type: "page", url: "https://login.apple.com/auth" } });
  const out = await steward.pollAdoptions(sess);
  assert.deepStrictEqual(out.released, ["popD"]);
  assert.strictEqual(events.filter((e) => e.type === "expired").length, 1);
  assert.strictEqual(steward.getAdoption("popD"), null);
});
t("P5 poll: getTargets failure → non-fatal, adoptions untouched", async () => {
  steward.resetForTest();
  steward.adopt({ targetId: "popE", url: "https://okta.com/x" }, {});
  const sess = {
    Target: {
      getTargets: async () => {
        throw new Error("transport dead");
      },
    },
  };
  const out = await steward.pollAdoptions(sess);
  assert.strictEqual(out.checked, 0);
  assert.ok(steward.getAdoption("popE"), "untouched on transport failure");
});
t("P6 poll: per-adoption isolation — one bad record must not abort the sweep", async () => {
  steward.resetForTest();
  steward.adopt({ targetId: "popF", url: "https://auth0.com/authorize" }, { parentTargetId: "mainF" });
  steward.adopt({ targetId: "popG", url: "https://onelogin.com/x" }, { parentTargetId: "mainG" });
  const infos = [
    {
      targetId: "popF",
      type: "page",
      get BROKEN() {
        throw new Error("bad record");
      },
    },
    { targetId: "popG", type: "page", url: "https://app.acme.com/done" },
  ];
  const sess = { Target: { getTargets: async () => ({ targetInfos: infos }) } };
  const out = await steward.pollAdoptions(sess);
  assert.deepStrictEqual(out.completed, ["popG"], "healthy sibling completed");
  assert.ok(steward.getAdoption("popF"), "broken record left for next sweep");
});
t("P7 poll: no session / empty registry → zero-op, never throws", async () => {
  steward.resetForTest();
  const a = await steward.pollAdoptions(null);
  assert.strictEqual(a.checked, 0);
  const b = await steward.pollAdoptions({});
  assert.strictEqual(b.checked, 0);
});
t("P8 re-pin is a guarded set — skips when parent already pinned", async () => {
  steward.resetForTest();
  cdpState.reset();
  steward.adopt({ targetId: "popH", url: "https://github.com/login" }, { parentTargetId: "mainH" });
  cdpState.set("_activeTargetId", "mainH");
  const sess = makeSession({});
  await steward.pollAdoptions(sess);
  assert.strictEqual(cdpState.get("_activeTargetId"), "mainH");
});

// ── HITL invariant locks (source-level, r66 style) ───────────────────────────
const src = require("fs").readFileSync(STEWARD, "utf8");
t("H1 source contains NO auto-close of credential popups", () => {
  assert.ok(!/closeTarget/.test(src), "steward must never close the credential window");
});
t("H2 source contains NO input/typing/fill capability", () => {
  assert.ok(!/Input\.(dispatch|insertText)|Runtime\.evaluate/.test(src), "steward must never type/fill");
});
t("H3 logging truncates URL and never stores full credential query", () => {
  assert.ok(src.includes("slice(0, 100)") || src.includes("slice(0, 120)"));
  assert.ok(src.includes("safeHost"), "host-only logging helper present");
});
t("H4 default timeout is generous (human login) — >= 5 min", () => {
  assert.ok(steward.DEFAULT_TIMEOUT_MS >= 5 * 60 * 1000);
});
t("H5 cdp-state seam only — no direct page singleton writes", () => {
  assert.ok(src.includes('cdpState.get("_activeTargetId")') && src.includes('cdpState.set("_activeTargetId"'));
  assert.ok(!src.includes('cdpState.set("_client"'), "steward never binds the page singleton");
});

// (runner tail removed by C1007 harness migration — vitest's it() above now owns
// execution; the old async-IIFE loop + process.exitCode bookkeeping is superseded)
