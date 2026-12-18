/**
 * w219-blocked-storage-boot.test.js — W219 / mission m-chatlink-rnd-20261024 / P9
 *
 * THE DEFECT THIS PINS (measured, not theorised)
 * ----------------------------------------------
 * `deploy/chat-web/chat.js` uses `devToken = (()=>{ … })()` at MODULE EVALUATION
 * time, i.e. before DOMContentLoaded. That IIFE wrote invite state with BARE
 * `localStorage.setItem(...)` calls. On iOS Safari private mode / "Block All
 * Cookies" / an evicted-at-quota store, setItem throws QuotaExceededError, and
 * because the throw happens while the script body is still evaluating:
 *   - the DOMContentLoaded handler (~line 960) is never registered,
 *   - the clean-URL rewrite never runs (invite=/exp= stay in the address bar),
 *   - window.toggleSpeaker / window.__yoyRequestNewInvite are never assigned,
 *   - the phone sits on the static "Opening secure connection…" markup forever.
 *
 * Measured on LIVE build 326590cb41 with real Chrome + iPhone UA
 * (scripts/chat-link-rig/p9-live-invite-probe.js, scenario S3_blocked_storage):
 *   before: pageerror "QuotaExceededError", bodyLen 125,
 *           toggleSpeaker="undefined", requestNewInvite="undefined",
 *           location.search still "?room=…&invite=…&exp=…"
 *   after : toggleSpeaker="function", requestNewInvite="function",
 *           location.search rewritten to "?room=…"
 *   See evidence/W219/REPORT.md.
 *
 * WHAT THESE TESTS ASSERT
 *   1. The boot block contains no bare localStorage read/write outside the two
 *      guards — a text-level tripwire, so the fix cannot be silently undone.
 *   2. Both guards swallow a throwing store and _lsSet reports failure as `false`
 *      instead of propagating.
 *   3. **Behavioural**: the real boot block is sliced out of the real chat.js and
 *      executed against a localStorage that throws on every write. It must not
 *      throw, and devToken must still resolve from the URL room.
 *   4. The same slice with a healthy store still persists invite state — the guard
 *      must not have been bought by breaking the happy path.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const CHAT_JS = path.resolve(process.cwd(), "deploy/chat-web/chat.js");
const src = fs.readFileSync(CHAT_JS, "utf8");

/** The boot block, from the guards through the last module-level invite read. */
function bootBlock() {
  const start = src.indexOf("function _lsGet(key)");
  const endMarker = "const _inviteExp  = parseInt(_lsGet('yoy-invite-exp')";
  const end = src.indexOf(endMarker);
  if (start < 0 || end < 0) throw new Error("W219 boot block anchors not found in chat.js");
  return src.slice(start, src.indexOf("\n", end));
}

/** Every identifier the block needs, supplied explicitly so the test is honest. */
function runBlock({ search, storage }) {
  const block = bootBlock();
  const cookies = [];
  // `devToken` is declared with `var` inside the harness and returned, so the test
  // reads exactly the value chat.js's own assignment produced (no shadowing).
  const body = new Function(
    "window",
    "localStorage",
    "_saveInviteCookie",
    "_readInviteCookie",
    "_readTokenCookie",
    "_saveTokenCookie",
    "var devToken;\n" + block + "\nreturn devToken;",
  );
  const devToken = body(
    { location: { search } },
    storage,
    (c) => cookies.push(["invite", c]),
    () => null,
    () => null,
    (c) => cookies.push(["token", c]),
  );
  return { block, devToken, cookies };
}

const throwingStorage = () => {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem() {
      throw new DOMException("QuotaExceededError: storage blocked", "QuotaExceededError");
    },
    removeItem() {},
    key: () => null,
    get length() {
      return store.size;
    },
  };
};

const healthyStorage = (seed = {}) => {
  const store = new Map(Object.entries(seed));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
    _dump: () => Object.fromEntries(store),
  };
};

const QR_SEARCH = "?room=ROOMTOKEN123&invite=INVITE456&exp=1793080558124";

describe("W219 / P9 — blocked storage must not abort the chat.js boot block", () => {
  it("has no bare localStorage access in the boot block outside the guarded accessors", () => {
    const block = bootBlock();
    // [W232 / P9-3 D5c] a third accessor joined the pair: `_lsDel`. It has to exist
    // because `_lsSet(key, null)` would persist the STRING "null", so deletions must
    // stay `removeItem` — and a raw `removeItem` can throw just like a raw `setItem`.
    // Stripping it here is NOT a relaxation of this test: the question stays the same
    // ("is every storage access inside an accessor?"), asked of the accessor set that
    // actually exists. The test below proves the assertion still bites.
    const withoutGuards = block
      .replace(/function _lsGet\(key\) \{[\s\S]*?\n\}/, "")
      .replace(/function _lsSet\(key, value\) \{[\s\S]*?\n\}/, "")
      .replace(/function _lsDel\(key\) \{[\s\S]*?\n\}/, "");
    expect(withoutGuards).not.toMatch(/localStorage\.(set|get|remove)Item/);
  });

  it("TEETH: that assertion still catches a bare access reintroduced beside the accessors", () => {
    // Same strip chain, one extra raw write. If this stayed green, the test above
    // would be measuring nothing.
    const block = bootBlock() + "\nvar _leak = localStorage.getItem('yoy-dev-token');\n";
    const withoutGuards = block
      .replace(/function _lsGet\(key\) \{[\s\S]*?\n\}/, "")
      .replace(/function _lsSet\(key, value\) \{[\s\S]*?\n\}/, "")
      .replace(/function _lsDel\(key\) \{[\s\S]*?\n\}/, "");
    expect(withoutGuards).toMatch(/localStorage\.(set|get|remove)Item/);
  });

  it("declares both guards and both swallow a throwing store", () => {
    const block = bootBlock();
    expect(block).toMatch(
      /function _lsGet\(key\) \{\n  try \{ return localStorage\.getItem\(key\); \} catch \(_\) \{ return null; \}\n\}/,
    );
    expect(block).toMatch(
      /function _lsSet\(key, value\) \{\n  try \{ localStorage\.setItem\(key, value\); return true; \} catch \(_\) \{ return false; \}\n\}/,
    );
  });

  it("S3 replay: the real boot block does not throw when every write throws", () => {
    expect(() => runBlock({ search: QR_SEARCH, storage: throwingStorage() })).not.toThrow();
  });

  it("S3 replay: devToken still resolves to the URL room when storage is blocked", () => {
    const { devToken } = runBlock({ search: QR_SEARCH, storage: throwingStorage() });
    expect(devToken).toBe("ROOMTOKEN123");
  });

  it("S3 replay: the invite cookie backup still runs when storage is blocked", () => {
    const { cookies } = runBlock({ search: QR_SEARCH, storage: throwingStorage() });
    expect(cookies).toEqual([
      ["invite", "INVITE456"],
      ["token", "ROOMTOKEN123"],
    ]);
  });

  it("happy path is unchanged: a healthy store still persists invite + token", () => {
    const storage = healthyStorage();
    const { devToken } = runBlock({ search: QR_SEARCH, storage });
    expect(devToken).toBe("ROOMTOKEN123");
    expect(storage._dump()).toEqual({
      "yoy-invite-code": "INVITE456",
      "yoy-invite-exp": "1793080558124",
      "yoy-dev-token": "ROOMTOKEN123",
    });
  });

  it("happy path: a returning device still resolves its stored token", () => {
    const storage = healthyStorage({ "yoy-dev-token": "STOREDROOM" });
    const { devToken } = runBlock({ search: "", storage });
    expect(devToken).toBe("STOREDROOM");
  });
});
