// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/preload.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * U-B1 — Close Account (2026-11-10)
 *
 * Boss directive (verbatim intent): 「user delete 咗佢個 account → close 咗佢，
 * 但係我哋應該 keep 住佢啲資料」— closure = auth BAN (sign-in blocked),
 * DATA 100% RETAINED (no table deletes, ever).
 *
 * Three layers verified here:
 *   A. IPC handler behaviour  (success / 404 not_deployed / no token / network)
 *   B. Retention + no-weakening pins (edge fn bans, never deletes; sign-out intact)
 *   C. Renderer + preload wiring (real flow replaced the dead "coming soon" toast)
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";

const REPO = process.cwd();
const fs = require("fs");
const Module = require("module");

// ── electron mock (repo-proven Module._load pattern) ─────────────────────────
const registry = {};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      ipcMain: {
        handle: (ch, fn) => {
          registry[ch] = fn;
        },
      },
    };
  }
  return origLoad.apply(this, arguments);
};

const { registerAccountHandlers } = require(REPO + "/src/account/main-ipc-handlers.js");

function makeAM({ token = "tok_abc", url = "https://proj.supabase.co" } = {}) {
  return {
    client: { accessToken: token, url },
    signOut: async () => {},
    signUp: async () => ({}),
  };
}

const edgeFnSource = fs.readFileSync(REPO + "/supabase/functions/close-account/index.ts", "utf8");
// [U-A1 re-anchor 2026-11-10] deliberate account-billing guard refresh.
const rendererSource = fs.readFileSync(REPO + "/src/renderer/js/account-billing.js", "utf8");
const preloadSource = fs.readFileSync(REPO + "/src/preload.js", "utf8");

describe("U-B1 — Close Account: IPC behaviour", () => {
  it("registers account-close alongside the untouched sign-out handler", () => {
    registerAccountHandlers(makeAM());
    expect(typeof registry["account-close"]).toBe("function");
    expect(typeof registry["account-sign-out"]).toBe("function");
  });

  it("closes the account via edge function and reports success (data retained mode)", async () => {
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), opts });
      return { status: 200, ok: true, json: async () => ({ ok: true, mode: "closed_data_retained" }) };
    };
    const res = await registry["account-close"]();
    expect(res.success).toBe(true);
    expect(res.data.mode).toBe("closed_data_retained");
    expect(calls[0].url).toContain("/functions/v1/close-account");
    expect(calls[0].opts.headers.Authorization).toBe("Bearer tok_abc");
    expect(calls[0].opts.method).toBe("POST");
  });

  it("returns deployState=not_deployed on 404 (renderer then falls back to mailto)", async () => {
    globalThis.fetch = async () => ({ status: 404, ok: false, json: async () => ({}) });
    const res = await registry["account-close"]();
    expect(res.success).toBe(false);
    expect(res.deployState).toBe("not_deployed");
  });

  it("fails soft with not_signed_in when there is no access token", async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return { status: 200, ok: true, json: async () => ({}) };
    };
    registerAccountHandlers(makeAM({ token: null }));
    const res = await registry["account-close"]();
    expect(fetchCalled).toBe(false);
    expect(res.success).toBe(false);
    expect(res.deployState).toBe("not_signed_in");
  });

  it("maps network failure to deployState=network without throwing", async () => {
    globalThis.fetch = async () => {
      throw new Error("EAI_AGAIN");
    };
    const am = makeAM();
    registerAccountHandlers(am);
    const res = await registry["account-close"]();
    expect(res.success).toBe(false);
    expect(res.deployState).toBe("network");
  });
});

describe("U-B1 — Retention & no-weakening pins", () => {
  it("edge function BANS the user (ban_duration) — never deletes data", () => {
    expect(edgeFnSource).toContain("ban_duration");
    expect(edgeFnSource).toContain("user_metadata");
    expect(edgeFnSource).toContain("account_closed_at");
    expect(edgeFnSource).not.toMatch(/DELETE FROM/i);
    expect(edgeFnSource).not.toContain(".delete(");
    expect(edgeFnSource).not.toContain("admin/users?deleted=true");
  });

  it("edge function verifies the CALLER's own token before admin power", () => {
    expect(edgeFnSource).toContain("/auth/v1/user");
    expect(edgeFnSource).not.toMatch(/body.*user_id/); // never trust body-supplied ids
  });

  it("sign-out handler body is unchanged (no weakening of existing flow)", async () => {
    const am = makeAM();
    let signedOut = false;
    am.signOut = async () => {
      signedOut = true;
    };
    registerAccountHandlers(am);
    const res = await registry["account-sign-out"]();
    expect(res.success).toBe(true);
    expect(signedOut).toBe(true);
  });
});

describe("U-B1 — Renderer & preload wiring", () => {
  it("dead 'coming soon' toast is gone; real close flow is in", () => {
    expect(rendererSource).not.toContain("Account deletion coming soon");
    expect(rendererSource).toContain("closeAccount");
    expect(rendererSource).toContain("Your account has been closed");
    expect(rendererSource).toContain("mailto:support@yoyai.io"); // honest fallback
  });

  it("preload exposes closeAccount on the account bridge", () => {
    expect(preloadSource).toContain('closeAccount: () => ipcRenderer.invoke("account-close")');
  });

  it("renderer file still compiles (VM gate)", () => {
    expect(() => new Function(rendererSource)).not.toThrow();
  });

  // [U-B1 re-anchor 2026-11-10] deliberate byte pin refresh after PR #1694.
  // [re-anchor 2026-11-15] 16890 -> 17153 (+263), verified INSTRUMENTATION ONLY.
  // Growth introduced solely by 2d132e940 (PR #2184, "2 silent catches ->
  // bounded warn logs"): a `catch (_) {}` at doDeleteAccount became a bounded
  // console.warn, plus one console.warn in _ua1SyncOnFocus, plus a 2-line
  // comment continuation. Diff 10653c99f..2d132e940 touches no control flow,
  // no guard predicate and no user-visible string, so the guard below is
  // unchanged in strength. A future non-log edit still fails this pin.
  // [re-anchor 2026-11-19] 17153 -> 17327: 9 inline showToast catch twins folded
  // to _toastFail, whose duplicate declarations (this file + hardware-mlx.js)
  // then consolidated to one owner in ui-utilities.js (load order had silently
  // killed the hardware-mlx copy — G4). Pin strengthened: sha256 content hash,
  // byte length is only a pre-check now. Labels verbatim, output byte-identical.
  it("renderer guard byte pin stays anchored", () => {
    // [2026-11-23 00:33] 17262 -> 17686 (+424B): #4489 bounded the live beta-signup fields (maxlength 40/40/254/60 +
    // the code-point-safe _cap clamp in doBetaSignUp) and #4500/#4501 replaced the fabricated GDPR consent carrier with a
    // real visible control. Both edits live in this file, both are sanctioned and tested; the guard itself is unchanged
    // in strength — a future non-log edit still fails this pin.
    // [2026-11-24 00:08] 17686 -> 18066 (+380B): #4515 (EMAIL_CONFIRM_REQUIRED routes to accShowVerify instead of a
    // generic error) and #4516 (full beta profile parked at signup, replayed on first session) both live in this file.
    // Sanctioned, tested changes; guard strength unchanged — a future non-log edit still fails this pin.
    // [2026-11-24 06:45] 18066 -> 19409 (+1343B): #4539 (3fed55a30, i18n r84b) routed the account pane's copy through
    // window.t via _accTr(key, fallback) — button labels/toasts only, English fallback preserved. Sanctioned and
    // tested (r84b); guard strength unchanged.
    // [2026-12-07 22:47 Charles] 20696 -> 20721: the #4999 author updated the pin before her last edit; numbers re-measured here (same sanctioned change, no new content). Prior line kept:
    // [2026-12-07 22:25] 19409 -> 20696 (+1287B): settings-sweep red #2 — checkForUpdates() awaited the
    // `check-for-updates` IPC and dropped the answer, so "Check Now" never told the user the result. It now shows one
    // message per documented outcome (update found / up to date / dev-skipped / failed), all routed through
    // _accBTr(key, englishFallback) exactly like the existing account copy, and all 5 strings key-routed. Growth is
    // the 7-line WHY comment + the 4 outcome branches. Sanctioned and tested (acc-check-now-result.test.js:
    // 4 red on the unmodified base -> 6/6 green); guard strength unchanged — a future non-log edit still fails
    // this pin.
    // [2026-12-12 17:09 Brian] 20721 -> 18362 (-2359B): paid-surface removal — openPricingPage() /
    // openBillingPortal() / cancelSubscription() / inviteFamilyMember() and their 4 window exports were deleted together
    // with the pricing page (Boss ruling 16:34: no paid plan for now, Pro is redone from scratch later). Pure deletion,
    // nothing else in this file changed; guard strength unchanged — a future non-log edit still fails this pin.
    expect(Buffer.byteLength(rendererSource, "utf8")).toBe(18362);
    expect(createHash("sha256").update(rendererSource, "utf8").digest("hex")).toBe(
      "57d5b1610a1f9081767bdac1572ddff0b7c38d3000a0d41ef0fc6e07e7b0e28a",
    );
  });
});

// [guard-drift re-anchor 2026-12-19] pinned source touched by the mcp toggle/enable fix;
// no byte/geometry assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-20] src/preload.js touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.
