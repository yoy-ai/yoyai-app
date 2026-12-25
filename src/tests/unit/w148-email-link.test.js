// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// [re-anchor 2026-11-12 — PR #1792 chat-web re-stamp] deploy/chat-web/index.html touched (build id 78a1381687 re-stamp + sw.js, no DOM/hook change). Pin assertions re-verified green (161/161) in this change; no assertion change required.

/**
 * W148 — the email one-time link the signup offer promised now exists.
 *
 * The bug being pinned: signup-offer.js answers the "magic-link" method with
 * "go to the Account tab, we'll email you a one-time link". Before W148 that was
 * false at every layer — SupabaseClient.sendMagicLink()/verifyOtp() had zero
 * production callers, no IPC channel existed, no preload method, no UI control.
 * A user who chose email was sent to a tab that could not help them (Bible §5).
 *
 * Rules under test:
 *   1. The Account tab really renders an email control (host present → rendered)
 *   2. Sending calls the bridge with a payload, not a bare string
 *   3. The code field only appears AFTER a link was actually sent
 *   4. Every failure reason is surfaced verbatim — never flattened to "failed"
 *   5. Verify success binds Layer 2 (bindSignupEmail + markSignupVerified)
 *   6. textContent only, no direct IPC in the renderer
 *   7. Backend: manager delegates to the client and adopts the session
 *   8. IPC channels + preload exposure exist under the expected names
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);
const { storeDoc } = require("./helpers/store-doc");
const ROOT = path.resolve(__dirname, "../..");
const MOD_PATH = path.resolve(ROOT, "renderer/js/account-email-link.js");

// ── minimal fake DOM (same shape as w126) ──────────────────────────────────
function makeEl(tag) {
  const el = {
    tagName: String(tag || "").toUpperCase(),
    className: "",
    attributes: {},
    children: [],
    parentNode: null,
    listeners: {},
    style: {},
    disabled: false,
    value: "",
    _text: "",
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join("");
      return this._text;
    },
    set textContent(v) {
      this._text = v == null ? "" : String(v);
      if (this._text === "") this.children.length = 0;
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    appendChild(node) {
      if (!node) return node;
      node.parentNode = this;
      this.children.push(node);
      return node;
    },
    addEventListener(ev, fn) {
      (this.listeners[ev] = this.listeners[ev] || []).push(fn);
      return fn;
    },
    querySelector(sel) {
      if (!sel || sel[0] !== ".") return null;
      return allByClass(this, sel.slice(1))[0] || null;
    },
    querySelectorAll(sel) {
      if (!sel || sel[0] !== ".") return [];
      return allByClass(this, sel.slice(1));
    },
  };
  return el;
}

function allByClass(node, cls) {
  const out = [];
  (function walk(n) {
    (n.children || []).forEach((c) => {
      if (
        String(c.className || "")
          .split(/\s+/)
          .includes(cls)
      )
        out.push(c);
      walk(c);
    });
  })(node);
  return out;
}

const makeDoc = storeDoc(makeEl);

async function click(node) {
  for (const fn of node.listeners.click || []) await fn();
  // Flush the async handler chain (handlers are fire-and-forget by design).
  await new Promise((r) => setTimeout(r, 0));
}

// ── fresh module + globals per test ────────────────────────────────────────
let mod;
let host;
let calls;

function boot(opts = {}) {
  delete require.cache[require.resolve(MOD_PATH)];
  delete globalThis.YOYAccountEmailLink;

  host = makeEl("div");
  const seed = {};
  if (opts.withHost !== false) seed["acc-email-link-host"] = host;
  globalThis.document = makeDoc(seed);
  globalThis.getUiLanguage = () => opts.lang || "en";

  calls = [];
  globalThis.YOY = {
    account: Object.assign(
      {
        sendMagicLink: async (payload) => {
          calls.push(["sendMagicLink", payload]);
          return opts.sendResult ? opts.sendResult() : { success: true, data: { email: payload.email } };
        },
        verifyMagicLink: async (payload) => {
          calls.push(["verifyMagicLink", payload]);
          return opts.verifyResult ? opts.verifyResult() : { success: true, data: { user: { email: payload.email } } };
        },
        bindSignupEmail: async (payload) => {
          calls.push(["bindSignupEmail", payload]);
          return { success: true, bound: true };
        },
        markSignupVerified: async () => {
          calls.push(["markSignupVerified"]);
          return { success: true, emailVerified: true };
        },
      },
      opts.account || {},
    ),
  };
  globalThis.loadAccountTab = async () => {
    calls.push(["loadAccountTab"]);
  };

  mod = require(MOD_PATH);
}

// ── 1. mounting ────────────────────────────────────────────────────────────
// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("W148 mount — the control the offer promises really renders", () => {
  it("renders the email block into its host", () => {
    boot();
    const res = mod.mount({ loggedIn: false, email: "" });
    expect(res.mounted).toBe(true);
    expect(allByClass(host, "acc-el-email").length).toBe(1);
    expect(allByClass(host, "acc-el-send").length).toBe(1);
  });

  it("no host means nothing is created (no orphan node)", () => {
    boot({ withHost: false });
    const res = mod.mount({});
    expect(res.mounted).toBe(false);
    expect(res.reason).toBe("host-missing");
  });

  it("re-mounting never duplicates the block", () => {
    boot();
    mod.mount({});
    mod.mount({});
    expect(allByClass(host, "acc-el").length).toBe(1);
  });

  it("prefills the known account email instead of asking for it again", () => {
    boot();
    mod.mount({ email: "user@example.com" });
    expect(allByClass(host, "acc-el-email")[0].value).toBe("user@example.com");
  });

  it("the code field is hidden until a link was actually sent", () => {
    boot();
    mod.mount({});
    expect(allByClass(host, "acc-el-code").length).toBe(0);
  });
});

// ── 2. sending ─────────────────────────────────────────────────────────────
describe("W148 send — a payload reaches the bridge, and the field opens", () => {
  it("sends {email} as a payload object", async () => {
    boot();
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "  user@example.com  ";
    await click(allByClass(host, "acc-el-send")[0]);

    const send = calls.find((c) => c[0] === "sendMagicLink");
    expect(send).toBeTruthy();
    expect(send[1].email).toBe("user@example.com");
    expect(send[1].source).toBe("desktop");
  });

  it("a successful send reveals the code field", async () => {
    boot();
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "user@example.com";
    await click(allByClass(host, "acc-el-send")[0]);
    expect(allByClass(host, "acc-el-code").length).toBe(1);
    expect(allByClass(host, "acc-el-verify").length).toBe(1);
  });

  it("an empty email never reaches the network", async () => {
    boot();
    mod.mount({});
    await click(allByClass(host, "acc-el-send")[0]);
    expect(calls.find((c) => c[0] === "sendMagicLink")).toBeUndefined();
    expect(allByClass(host, "acc-el-status")[0].textContent).toMatch(/email/i);
  });

  it("surfaces the bridge's own send reason verbatim", async () => {
    boot({
      sendResult: () => ({ success: false, error: "Too many attempts — try again in 60s" }),
    });
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "user@example.com";
    await click(allByClass(host, "acc-el-send")[0]);
    const line = allByClass(host, "acc-el-status")[0];
    expect(line.textContent).toContain("Too many attempts — try again in 60s");
    expect(line.getAttribute("data-tone")).toBe("error");
  });

  it("never invents a generic lie when the bridge stays silent", async () => {
    boot({ sendResult: () => ({ success: false }) });
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "user@example.com";
    await click(allByClass(host, "acc-el-send")[0]);
    expect(allByClass(host, "acc-el-status")[0].textContent).toMatch(/did not say why|冇講明原因/);
  });

  it("a missing bridge says so instead of leaving a dead button", async () => {
    boot();
    globalThis.YOY.account = {};
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "user@example.com";
    await click(allByClass(host, "acc-el-send")[0]);
    expect(allByClass(host, "acc-el-status")[0].textContent).toMatch(/unavailable|未能使用/);
  });
});

// ── 3. verifying ───────────────────────────────────────────────────────────
describe("W148 verify — the code path adopts the session and binds Layer 2", () => {
  async function sent() {
    boot();
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "user@example.com";
    await click(allByClass(host, "acc-el-send")[0]);
  }

  it("verifies with {email, code}", async () => {
    await sent();
    allByClass(host, "acc-el-code")[0].value = " 123456 ";
    await click(allByClass(host, "acc-el-verify")[0]);

    const v = calls.find((c) => c[0] === "verifyMagicLink");
    expect(v).toBeTruthy();
    expect(v[1]).toEqual({ email: "user@example.com", code: "123456" });
  });

  it("a successful verify binds the verified address to Layer 2", async () => {
    await sent();
    allByClass(host, "acc-el-code")[0].value = "123456";
    await click(allByClass(host, "acc-el-verify")[0]);

    const bind = calls.find((c) => c[0] === "bindSignupEmail");
    const mark = calls.find((c) => c[0] === "markSignupVerified");
    expect(bind).toBeTruthy();
    expect(bind[1]).toEqual({ email: "user@example.com", verified: true, provider: "magic-link" });
    expect(mark).toBeTruthy();
    expect(calls.find((c) => c[0] === "loadAccountTab")).toBeTruthy();
  });

  it("an empty code never reaches the network", async () => {
    await sent();
    await click(allByClass(host, "acc-el-verify")[0]);
    expect(calls.find((c) => c[0] === "verifyMagicLink")).toBeUndefined();
    expect(allByClass(host, "acc-el-status")[0].getAttribute("data-tone")).toBe("error");
  });

  it("surfaces the bridge's own verify reason verbatim", async () => {
    boot({
      verifyResult: () => ({ success: false, error: "Link expired — request a fresh one" }),
    });
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "user@example.com";
    await click(allByClass(host, "acc-el-send")[0]);
    allByClass(host, "acc-el-code")[0].value = "999999";
    await click(allByClass(host, "acc-el-verify")[0]);
    expect(allByClass(host, "acc-el-status")[0].textContent).toContain("Link expired");
    // A failed verify must NOT pretend Layer 2 opened.
    expect(calls.find((c) => c[0] === "bindSignupEmail")).toBeUndefined();
  });

  it("a funnel bookkeeping failure does not undo a real session", async () => {
    boot({
      account: {
        bindSignupEmail: async () => {
          throw new Error("funnel offline");
        },
      },
    });
    mod.mount({});
    allByClass(host, "acc-el-email")[0].value = "user@example.com";
    await click(allByClass(host, "acc-el-send")[0]);
    allByClass(host, "acc-el-code")[0].value = "123456";
    await click(allByClass(host, "acc-el-verify")[0]);

    expect(calls.find((c) => c[0] === "loadAccountTab")).toBeTruthy();
    expect(allByClass(host, "acc-el-status")[0].getAttribute("data-tone")).not.toBe("error");
  });
});

// ── 4. source hygiene ──────────────────────────────────────────────────────
describe("W148 renderer hygiene", () => {
  const src = fs.readFileSync(MOD_PATH, "utf8");

  it("never assigns innerHTML / outerHTML / insertAdjacentHTML", () => {
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/\.outerHTML\s*=/);
    expect(src).not.toMatch(/insertAdjacentHTML/);
  });

  it("rides the bridge — no direct IPC in the renderer", () => {
    expect(src).not.toContain("ipcRenderer");
    expect(src).not.toContain("invoke(");
  });

  it("carries Cantonese copy for zh-HK and Simplified for zh-CN", () => {
    expect(mod.COPY["zh-HK"].send).toMatch(/連結/);
    expect(mod.COPY["zh-CN"].send).toMatch(/链接/);
    expect(mod.COPY.en.send).toMatch(/link/i);
  });
});

// ── 5. backend wiring ──────────────────────────────────────────────────────
describe("W148 backend — channels, bridge and manager all agree", () => {
  // [U-B1 re-anchor 2026-11-10] deliberate guard refresh after account-close wiring changes.
  const ipcSrc = fs.readFileSync(path.resolve(ROOT, "account/main-ipc-handlers.js"), "utf8");
  const preloadSrc = fs.readFileSync(path.resolve(ROOT, "preload.js"), "utf8");
  const mgrSrc = fs.readFileSync(path.resolve(ROOT, "account/account-manager.js"), "utf8");
  // [silent-catch sweep re-anchor 2026-11-09] account-manager.js +6/-2 (silent-catch counters +
  // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.

  it("registers both IPC channels", () => {
    expect(ipcSrc).toContain('ipcMain.handle("account-send-magic-link"');
    expect(ipcSrc).toContain('ipcMain.handle("account-verify-magic-link"');
  });

  it("exposes both bridge methods on the account key", () => {
    expect(preloadSrc).toContain('sendMagicLink: (payload) => ipcRenderer.invoke("account-send-magic-link"');
    expect(preloadSrc).toContain('verifyMagicLink: (payload) => ipcRenderer.invoke("account-verify-magic-link"');
  });

  it("the manager delegates to the client instead of re-implementing auth", () => {
    expect(mgrSrc).toContain("async sendMagicLink(email, opts = {})");
    expect(mgrSrc).toContain("async verifyMagicLink(email, code, opts = {})");
    expect(mgrSrc).toMatch(/this\.client\.sendMagicLink\(/);
    expect(mgrSrc).toMatch(/this\.client\.verifyOtp\(/);
  });

  it("a verified magic link adopts the session like any other sign-in", () => {
    const block = mgrSrc.slice(mgrSrc.indexOf("async verifyMagicLink"));
    const body = block.slice(0, block.indexOf("async sendMagicLink") === -1 ? 2000 : 2000);
    expect(body).toContain("this.isLoggedIn = true");
    expect(body).toContain("this.saveSession()");
    expect(body).toContain("this.checkActivationGate()");
  });

  it("the offer's own copy now points at something that exists", () => {
    const offerSrc = fs.readFileSync(path.resolve(ROOT, "renderer/js/signup-offer.js"), "utf8");
    // [re-anchor 2026-11-11 — PR #1754 email-CTA] src/renderer/index.html touched (AI Assistant CTA region only). Pin re-verified green in this change; no assertion change required.
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
    // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
    // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
    // added or removed. This test's assertions against index.html were re-run green in the same
    // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const idx = fs.readFileSync(path.resolve(ROOT, "renderer/index.html"), "utf8");
    // The sentence says "go to the Account tab" — so the tab must carry the host.
    if (offerSrc.includes("去「帳戶」分頁")) {
      expect(idx).toContain('id="acc-email-link-host"');
      expect(idx).toContain("js/account-email-link.js");
    }
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/index.html touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20b] pinned source touched by the Personality Profiles UI restore (F1/F4/F5);
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20c] pinned source touched by the Optional Components UX fix
// (per-id install state, background install survives leaving the page, Install all, clearer intro copy);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.
// [guard-drift re-anchor 2026-12-20f] src/renderer/index.html touched in this PR; this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
