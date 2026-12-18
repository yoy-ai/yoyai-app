/**
 * w221-install-banner-blocked-storage.test.js — W221 / mission m-chatlink-rnd-20261024 / P9-3 D1
 *
 * THE DEFECT THIS PINS (measured on real Chrome, not theorised)
 * ------------------------------------------------------------
 * Boss: "QR scan -> no follow-up, PWA never auto-installs."
 * W219 fixed the MODULE-LEVEL half of blocked storage (bare setItem killed the whole
 * script body). W221 measured the next layer down with
 * scripts/chat-link-rig/p9c-install-banner-probe.js (real Chrome + iPhone UA, local
 * bytes, evidence/W221/):
 *
 *   ARM A  working storage : installBanner=visible, gate=visible, dials=0
 *   ARM B  blocked storage : installBanner=MISSING, gate=hidden, dials=0
 *                           12 store touches, ZERO of them
 *                           `getItem:yoy-pending-install-banner`  <-- the branch was
 *                           never entered, not merely skipped
 *                           pageerror "Uncaught QuotaExceededError" +
 *                           unhandledrejection
 *
 * Line-level trace (new Error().stack captured at the throw site) named:
 *   chat.js:971  `localStorage.setItem('yoy-device-id', …)`  <- FIRST statements of the
 *                async DOMContentLoaded handler; unguarded write aborts the handler, so
 *                applyStrings / setupInstallPrompt / clean-URL rewrite / gate decision /
 *                banner seed + read ALL never ran.
 *   chat.js:5411 `localStorage.setItem('yoy-chat-think-depth', …)` <- second uncaught write
 *
 * Hypothesis D1-b ("the bare getItem at the banner branch throws") was FALSIFIED by the
 * instrument: a blocked store returns null on read; it does not throw. The real fault is
 * the write path plus a SECOND, independent hole:
 *   the banner decision `location.search.includes('invite=') || _inviteCode` has both
 *   witnesses demolished before it runs — the clean-URL rewrite strips invite=, and
 *   `_inviteCode` is `localStorage || cookie`, both dead on a blocked store.
 *
 * AFTER (same instrument, same verdicts):
 *   ARM B/C installBanner=visible, dials=1, no unhandledrejection,
 *   bannerLostUnderBlocked false.
 *
 * WHAT THESE TESTS ASSERT
 *  1. TRIPWIRE: the boot prologue (DOMContentLoaded handler up to and including the
 *     banner branch) contains no BARE `localStorage.setItem/removeItem`. Reads are
 *     deliberately allowed: the instrument proved they return null instead of throwing,
 *     so they are a degradation, not a boot hazard. Writes abort the handler.
 *  2. BEHAVIOURAL: the real prologue slice is executed against a store whose setItem
 *     throws. It must not throw and must still produce a device id.
 *  3. BEHAVIOURAL: `_bootHadInviteInUrl` — the real IIFE — returns true when the URL
 *     carries invite=, false when it does not, and false (not a crash) on a broken URL.
 *  4. The banner decision is made from the BOOT-TIME witness, not from
 *     `window.location.search` (which is rewritten before the decision runs).
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const CHAT_JS = path.resolve(process.cwd(), "deploy/chat-web/chat.js");
const src = fs.readFileSync(CHAT_JS, "utf8");

/**
 * Single owner for "slice chat.js between two anchors". The end anchor is searched FROM
 * the start anchor on purpose: `})();` first occurs at index 22906 of chat.js, long
 * before the _bootHadInviteInUrl IIFE at 28372, so a whole-file search would slice the
 * wrong bytes and the witness test would pass against unrelated source.
 */
function sliceBetween(what, startAnchor, endAnchor, { includeEnd = false } = {}) {
  const start = src.indexOf(startAnchor);
  const end = start < 0 ? -1 : src.indexOf(endAnchor, start);
  if (start < 0 || end < 0) throw new Error(`W221 ${what} anchors not found in chat.js`);
  return src.slice(start, includeEnd ? end + endAnchor.length : end);
}

/** DOMContentLoaded handler start -> the re-pair section that follows the banner block. */
const bootPrologue = () =>
  sliceBetween("boot prologue", "document.addEventListener('DOMContentLoaded', async () => {", "// ── [FIX 2026-09-21 RE-PAIR]");

describe("W221 / D1 — boot prologue never writes to localStorage unguarded", () => {
  it("has no bare localStorage.setItem / removeItem in the boot prologue", () => {
    const block = bootPrologue();
    const violations = [];
    block.split("\n").forEach((ln, i) => {
      const code = ln.trim();
      // Probe self-correction: run 1 flagged the COMMENT
      //   `// localStorage.setItem silently no-ops (Safari block-all-cookies …)`
      // as a violation. A tripwire that fires on prose trains people to ignore it,
      // so comments are skipped explicitly — the assertion is about executed code.
      if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return;
      if (!/localStorage\.(setItem|removeItem)/.test(ln)) return;
      // Guarded writes are written inline as `try { localStorage.x(…) } catch (_) {}`.
      // Anything else is a boot hazard: a throwing store aborts the async handler.
      if (/try\s*\{[^}]*localStorage\.(setItem|removeItem)/.test(ln)) return;
      violations.push(`line ${i + 1}: ${code}`);
    });
    expect(violations).toEqual([]);
  });

  it("routes the device-id write through _lsSet (the measured chat.js:971 throw)", () => {
    const block = bootPrologue();
    expect(block).toContain("_lsSet('yoy-device-id', persistentDeviceId)");
    expect(block).not.toContain("localStorage.setItem('yoy-device-id'");
  });

  it("uses the boot-time invite witness instead of the rewritten search string", () => {
    // The first disjunct used to be `window.location.search.includes('invite=')`, which
    // the clean-URL rewrite kills before this decision runs.
    const bannerIdx = src.indexOf("_bootHadInviteInUrl || _inviteCode");
    expect(bannerIdx).toBeGreaterThan(-1);
    const decision = src.slice(src.lastIndexOf("if (!_alreadyPaired &&", bannerIdx), bannerIdx + 40);
    expect(decision).toContain("_bootHadInviteInUrl");
    expect(decision).not.toContain("window.location.search.includes('invite=')");
  });

  it("keeps an in-memory witness for the pending-banner flag (store can be dead)", () => {
    expect(src).toContain("let _pendingInstallBanner = false;");
    expect(src).toContain("_pendingInstallBanner || _lsGet('yoy-pending-install-banner')");
  });
});

/** The device-id prologue, real text, executed with a hostile store. */
const deviceIdPrologue = () =>
  sliceBetween("device-id prologue", "persistentDeviceId = _lsGet('yoy-device-id');", "applyStrings();");

/** _lsGet/_lsSet, real text, so the test exercises the shipped guards. */
const guardSource = () => sliceBetween("_lsGet/_lsSet", "function _lsGet(key) {", "devToken = (()=>{");

/** One owner for the Map-backed fake store both behavioural arms use. */
function memStore(seed) {
  const store = new Map(seed);
  return {
    store,
    ls: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
}

describe("W221 / D1 — prologue survives a store whose setItem throws", () => {
  const run = (storage) => {
    const body = new Function(
      "window",
      "localStorage",
      "crypto",
      "var persistentDeviceId = null;\n" + guardSource() + "\n" + deviceIdPrologue() + "\nreturn persistentDeviceId;",
    );
    return body({ location: { search: "?room=R&invite=I&exp=1" } }, storage, { randomUUID: () => "uuid-w221-fixed" });
  };

  it("does not throw and still yields a device id when every write throws", () => {
    const hostile = {
      getItem() {
        return null;
      },
      setItem() {
        throw new DOMException("blocked", "QuotaExceededError");
      },
      removeItem() {},
    };
    let out;
    expect(() => {
      out = run(hostile);
    }).not.toThrow();
    expect(out).toBe("uuid-w221-fixed");
  });

  it("still persists on a healthy store — the guard must not break the happy path", () => {
    const { store, ls } = memStore();
    expect(run(ls)).toBe("uuid-w221-fixed");
    expect(store.get("yoy-device-id")).toBe("uuid-w221-fixed");
  });

  it("reuses an existing device id instead of minting a new one", () => {
    const { ls } = memStore([["yoy-device-id", "existing-id"]]);
    expect(run(ls)).toBe("existing-id");
  });
});

/** The real `_bootHadInviteInUrl` IIFE, sliced out and run against fake windows. */
const bootWitnessSource = () =>
  sliceBetween("_bootHadInviteInUrl", "const _bootHadInviteInUrl = (() => {", "})();", { includeEnd: true });

describe("W221 / D1 — boot-time invite witness", () => {
  const evalWitness = (location) => {
    const body = new Function("window", bootWitnessSource() + "\nreturn _bootHadInviteInUrl;");
    return body({ location });
  };

  it("is true while the URL still carries invite=", () => {
    expect(evalWitness({ search: "?room=R&invite=I&exp=1" })).toBe(true);
  });

  it("is false on the clean URL the rewrite leaves behind", () => {
    expect(evalWitness({ search: "?room=R" })).toBe(false);
  });

  it("is false — not a crash — when the URL cannot be parsed", () => {
    expect(
      evalWitness({
        get search() {
          throw new Error("no search");
        },
      }),
    ).toBe(false);
  });

  it("keeps the banner reachable with a dead store: witness=true, _inviteCode=null", () => {
    // The exact blocked-storage shape measured in ARM B, evaluated through the same
    // condition the page uses.
    const bootHadInvite = evalWitness({ search: "?room=R&invite=I&exp=1" });
    const inviteCode = null; // localStorage empty AND cookie write swallowed
    const alreadyPaired = false;
    const bannerSeeded = !alreadyPaired && (bootHadInvite || inviteCode);
    expect(bannerSeeded).toBe(true);
  });
});
