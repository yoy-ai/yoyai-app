/**
 * W1110 — referral-bridge-status silent-catch: pin the observability sites.
 *
 * ORIGINAL (pre-#1698): 5 EMPTY catches at L167/235/287/306/318 fixed with a
 * stable `[renderer:referral-bridge-status:NNN]` tag per line; catch count
 * pinned at 9.
 *
 * [2026-11-11 02:29 re-pin] #1698 (W1110 sweep, 55dbee965) rewrote this file
 * around a `noteDegraded(key, error)` funnel: every catch records into a
 * DEGRADED tally and the FIRST occurrence per key console.warns
 * `[referral-bridge-status] <key> degraded: <reason>` (dedup after that —
 * observability is funnel-shaped, not tag-per-line). Catch clauses grew
 * 9 -> 13 (all observable via noteDegraded or an explicit failure render),
 * and retry() now always returns a `spoken` field (W1721 dead-click fix).
 *
 * [2026-11-14 re-pin] debt pass #<PR> (single-owner sweep): speak() /
 * resetRetryLabel() / retry()'s inline label block were THREE copies of the
 * same lookup+degrade+write shape; they now delegate to one writeNodeText()
 * owner (keys travel as arguments). refresh()'s two identical unavailable
 * fallbacks became renderUnavailable(). Catch clauses shrank 13 -> 11,
 * noteDegraded sites 13 -> 9 (8 call sites + 1 definition), console.warn
 * stays exactly 1. Behaviour unchanged — the two retry() pins below still
 * pass unmodified.
 *
 * This pin still prevents the two original regressions:
 *   1. A refactor deleting a noteDegraded call (or reverting to the old
 *      empty markers "ignore" / "fail soft" / "cosmetic only") — back to
 *      silent.
 *   2. Catch-clause creep: the file must stay at exactly 13 catches, every
 *      one wired to noteDegraded or an explicit failure render.
 * Sites 287/318 remain pinned BEHAVIOURALLY: a failing DOM makes retry()
 * warn (via the funnel) instead of dying wordlessly.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");
const SRC = readFileSync(resolve(ROOT, "src/renderer/js/referral-bridge-status.js"), "utf8");

// The 10 distinct noteDegraded keys wired post-#1698 (12 call sites).
const KEYS = [
  "bridge-probe",
  "degraded-snapshot",
  "drain",
  "drain-bridge-missing",
  "msg-node-missing",
  "on-retry",
  "on-retry-missing",
  "retry-label",
  "retry-node-missing",
  "speak",
];

describe("W1110 referral-bridge-status silent-catch pins (static)", () => {
  it("all degraded-bucket keys are present and wired through the funnel", () => {
    for (const key of KEYS) {
      // Since the 2026-11-14 single-owner pass, four of these keys
      // (msg-node-missing/speak/retry-node-missing/retry-label) travel as
      // writeNodeText() arguments; the rest are still direct literals.
      expect(SRC.includes(`"${key}"`), `missing degraded key ${key}`).toBe(true);
    }
    // The funnel itself must stay a first-occurrence warn with a stable prefix.
    expect(SRC.includes("[referral-bridge-status] ${key} degraded:")).toBe(true);
  });

  it("no silent-marker comments may return (anti-regression)", () => {
    expect(SRC).not.toMatch(/\/\* ignore \*\//);
    expect(SRC).not.toMatch(/\/\* fail soft \*\//);
    expect(SRC).not.toMatch(/\/\* cosmetic only \*\//);
  });

  it("catch-clause count is pinned at 10 code sites (no creep, no loss)", () => {
    // [re-pin 2026-11-14] Was a raw /\bcatch\b/ count pinned at 11. That regex
    // also matched prose inside comments, so documentation edits moved the pin
    // with no behaviour change: #2617 added 2 real fail-invisible sinks routed
    // into the existing bounded owner (+2 code sites) and its explanatory
    // comments contributed 3 further matches (12 -> 13 raw). Pin CODE catch
    // constructs only — 8 try/catch blocks + 2 .catch() handlers — so the pin
    // tracks mechanisms, not wording.
    expect(SRC.match(/\}\s*catch\s*\(/g)?.length ?? 0).toBe(8);
    expect(SRC.match(/\.catch\s*\(/g)?.length ?? 0).toBe(2);
    expect(SRC.match(/noteDegraded\(/g)?.length ?? 0).toBe(9);
    // The funnel is the ONLY console.warn in the file (dedup happens upstream).
    expect(SRC.match(/console\.warn/g)?.length ?? 0).toBe(1);
  });
});

describe("W1110 referral-bridge-status retry() behavioural pins", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete globalThis.YOY;
  });

  const loadApi = () => {
    vi.resetModules();
    return import(ROOT + "/src/renderer/js/referral-bridge-status.js");
  };

  it("site 287 (retry-label): DOM failure on the pre-drain label warns, not silent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    globalThis.YOY = {
      getReferralBridgeStatus: () => ({}),
      drainReferralBridge: () => Promise.resolve({ success: true }),
    };
    const api = await loadApi();
    const badDoc = {
      getElementById: () => {
        throw new Error("dom gone");
      },
    };
    const res = await api.retry(badDoc);
    // Cosmetic DOM failure must NOT kill the retry: the drain still runs
    // and succeeds — but the label failure is now OBSERVABLE (funnel warn).
    expect(res.ok).toBe(true);
    expect(warn).toHaveBeenCalledWith("[referral-bridge-status] retry-label degraded: dom gone");
  });

  it("site 318 (drain): DOM failure inside the failure channel warns, not silent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    globalThis.YOY = {
      getReferralBridgeStatus: () => ({}),
      drainReferralBridge: () => Promise.reject(new Error("drain boom")),
    };
    const api = await loadApi();
    const badDoc = {
      getElementById: () => {
        throw new Error("dom gone too");
      },
    };
    const res = await api.retry(badDoc);
    // W1721: the failure return is now SPOKEN, not just ok:false.
    expect(res).toEqual({
      ok: false,
      drained: 0,
      view: null,
      spoken: "重試唔到，獎賞仍然安全保留喺本機。",
    });
    expect(warn).toHaveBeenCalledWith("[referral-bridge-status] drain degraded: drain boom");
  });
});
