/**
 * w224-blocked-storage-invite-witness.test.js
 * W224 / mission m-chatlink-rnd-20261024 / P9-3 D3-fix-2
 *
 * THE DEFECT THIS PINS (measured, not theorised)
 * ----------------------------------------------
 * W222 measured arm C (evidence/W222/p9d-BEFORE-fix.json, real Chrome + iPhone UA,
 * local serve of deploy/chat-web, WebSocket stubbed):
 *
 *   BOOTED 390x844, blockedStorage=true, URL ?room=P9D-ROOM&invite=P9D-INVITE-D3
 *     gate                     "hidden"          <-- the security gate never appeared
 *     btnRect                  0x0               <-- no button to hit
 *     hitTest                  "DIV.hdr"         tappable=false
 *     dialsBeforeTap           1                 <-- connect() already ran, unprompted
 *     page.click               TIMEOUT 3000ms
 *     device_hello             carried NO invite
 *     registered               false
 *     handlerErr               "QuotaExceededError"
 *     storageErrors            12 (first op: setItem)
 *
 * ROOT CAUSE — two independent destruction sites, both straight lines of source:
 *   (1) invite VALUE destroyed at module evaluation
 *         :471  _lsSet('yoy-invite-code', invite)   -> guarded, returns false
 *         :472  _saveInviteCookie(invite)           -> swallowed
 *         :519  _inviteCode = _lsGet(...) || _readInviteCookie() || null   -> null
 *       then :1621 _hasInvite = !!_inviteCode -> false
 *            :1641 gate branch skipped -> connect() runs immediately
 *            :5310 if (_inviteCode) -> invite NEVER put on the wire
 *       = Boss's "掃完 QR 冇跟進": scanned a good QR, dialled, sent nothing pairable.
 *   (2) registered_ok handler aborted by its own first write
 *       Five bare localStorage calls at the TOP of the handler, no try/catch. On a
 *       blocked store the first throws and the remaining UI (install gate / showChat)
 *       never runs — so even a device the desktop DID register stayed on the connect
 *       screen. That is the other half of "冇跟進".
 *
 * W221 had already added an in-memory WITNESS, but only the boolean
 * `_bootHadInviteInUrl` — for the install-banner decision. The witness proved the
 * invite was *present* while still throwing its *value* away. W224 applies the same
 * idea to the value, and makes the registered_ok handler storage-safe.
 *
 * WHAT THESE TESTS ASSERT
 *  1. TRIPWIRE (structure): the invite witness is captured at module scope from the
 *     URL, and `_inviteCode` actually falls back to it (the fix cannot be silently
 *     un-wired by a later edit).
 *  2. TRIPWIRE (structure): the expiry witness carries the SAME already-confirmed
 *     guard the store path had at :478 — otherwise re-opening a stale QR URL on a
 *     paired device resurrects a dead `exp` and shows "QR Code Expired".
 *  3. TRIPWIRE (structure): registered_ok no longer contains a bare
 *     localStorage.setItem — every persistence call goes through a guard.
 *  4. BEHAVIOURAL: the real `_lsGet`/`_lsSet`/witness text from chat.js, evaluated
 *     against a BLOCKED store, resolves `_inviteCode` to the URL invite (was null).
 *  5. BEHAVIOURAL: with a WORKING store the stored code still wins over the URL —
 *     memory is a last-resort witness, not a replacement.
 *  6. BEHAVIOURAL: on an already-confirmed device the stale URL exp is NOT revived.
 *  7. BEHAVIOURAL: `_lsSet` reports failure instead of throwing (the contract the
 *     registered_ok handler now relies on).
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const CHAT_JS = path.resolve(process.cwd(), "deploy/chat-web/chat.js");
const src = fs.readFileSync(CHAT_JS, "utf8");

/** Pull the real text of the invite-witness block out of chat.js (no re-typing). */
function witnessSource() {
  const start = src.indexOf("// ── [W224 FIX 2026-10-27 m-chatlink / P9-3 D3-fix-2]");
  const endMarker = "})();";
  const afterExp = src.indexOf("const _inviteExp  = (() => {");
  const end = src.indexOf(endMarker, afterExp) + endMarker.length;
  if (start < 0 || afterExp < 0) throw new Error("W224 witness block not found in chat.js");
  return src.slice(start, end);
}

/** Pull the W219 storage-safe accessors (the contract registered_ok now uses). */
function accessorSource() {
  const start = src.indexOf("function _lsGet(key) {");
  const endMarker = "  try { localStorage.setItem(key, value); return true; } catch (_) { return false; }\n}";
  const end = src.indexOf(endMarker) + endMarker.length;
  if (start < 0 || end < endMarker.length) throw new Error("W219 accessors not found");
  return src.slice(start, end);
}

/**
 * Evaluate the real witness + accessor text against a fake environment.
 *  - blocked=true  -> getItem/setItem throw (iOS private mode / block-all-cookies)
 *  - store         -> seed object for the working-store cases
 *  - cookie        -> what _readInviteCookie() returns
 */
function makeEnv({ search, blocked = false, store = {}, cookie = null }) {
  const mem = { ...store };
  const localStorage = {
    getItem(k) {
      if (blocked) throw new Error("QuotaExceededError");
      return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
    },
    setItem(k, v) {
      if (blocked) throw new Error("QuotaExceededError");
      mem[k] = String(v);
    },
    removeItem(k) {
      if (blocked) throw new Error("QuotaExceededError");
      delete mem[k];
    },
    get length() {
      return Object.keys(mem).length;
    },
    key(i) {
      return Object.keys(mem)[i] ?? null;
    },
  };
  const window = { location: { search } };
  const factory = new Function(
    "window",
    "localStorage",
    "_readInviteCookie",
    accessorSource() +
      "\n" +
      witnessSource() +
      "\nreturn { _inviteCode, _inviteExp, _bootInviteFromUrl, _bootExpFromUrl, _bootInviteConfirmed, _lsGet, _lsSet };",
  );
  const api = factory(window, localStorage, () => cookie);
  return { api, mem };
}

describe("W224 / D3-fix-2 — a blocked store must not destroy the invite", () => {
  // ── 1. STRUCTURE ────────────────────────────────────────────────────────────
  it("captures the invite VALUE from the URL at module scope (not just a boolean)", () => {
    expect(src).toContain("const _bootInviteFromUrl = (() => {");
    expect(src).toMatch(/new URLSearchParams\(window\.location\.search\)\.get\('invite'\)/);
    // and the boolean witness from W221 must still be there — install banner needs it
    expect(src).toContain("const _bootHadInviteInUrl = (() => {");
  });

  it("_inviteCode actually falls back to the memory witness", () => {
    const line = src.split("\n").find((l) => l.startsWith("const _inviteCode ="));
    expect(line).toBeTruthy();
    // store first, then cookie, then memory — order matters: memory must be LAST so
    // persistent witnesses keep winning on a healthy device.
    expect(line).toMatch(
      /_lsGet\('yoy-invite-code'\)\s*\|\|\s*_readInviteCookie\(\)\s*\|\|\s*_bootInviteFromUrl\s*\|\|\s*null/,
    );
  });

  // ── 2. STRUCTURE: the stale-exp guard ───────────────────────────────────────
  it("keeps the already-confirmed guard on the memory expiry witness", () => {
    // The store path guard predates this fix (:478 `if (exp && !_alreadyConfirmed)`).
    // The memory witness must not be a way around it.
    expect(src).toContain("const _bootInviteConfirmed =");
    const expBlock = src.slice(
      src.indexOf("const _bootInviteConfirmed ="),
      src.indexOf("const _bootInviteConfirmed =") + 700,
    );
    expect(expBlock).toMatch(/if \(_bootInviteConfirmed\) return null/);
  });

  // ── 3. STRUCTURE: registered_ok is storage-safe ─────────────────────────────
  it("registered_ok handler contains no bare localStorage.setItem", () => {
    const start = src.indexOf("if (msg.type === 'registered_ok') {");
    const end = src.indexOf("if (msg.type === 'pairing_expired')", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = src.slice(start, end);
    expect(handler).not.toMatch(/^\s*localStorage\.setItem\(/m);
    // every write must go through the guarded accessor
    expect(handler).toContain("_lsSet('yoy-gate-v1', '1')");
    expect(handler).toContain("_lsSet('yoy-registered', '1')");
    // and the cookie backups must not be able to abort the UI either
    expect(handler).toMatch(/try \{ _saveGateCookie\(\); \} catch \(_\) \{\}/);
    expect(handler).toMatch(/try \{ _saveRegisteredCookie\(\); \} catch \(_\) \{\}/);
  });

  it("deletions in registered_ok stay removeItem (never _lsSet(key, null))", () => {
    const start = src.indexOf("if (msg.type === 'registered_ok') {");
    const end = src.indexOf("if (msg.type === 'pairing_expired')", start);
    const handler = src.slice(start, end);
    // _lsSet(k, null) would persist the STRING "null" and poison the key
    expect(handler).not.toMatch(/_lsSet\('yoy-invite-(code|exp)',\s*null\)/);
    expect(handler).toMatch(/try \{ localStorage\.removeItem\('yoy-invite-code'\); \} catch \(_\) \{\}/);
  });

  // ── 4. BEHAVIOUR: blocked store, invite survives ────────────────────────────
  it("blocked store: _inviteCode resolves to the URL invite (was null)", () => {
    const { api } = makeEnv({
      search: "?room=P9D-ROOM&invite=P9D-INVITE-D3",
      blocked: true,
    });
    expect(api._bootInviteFromUrl).toBe("P9D-INVITE-D3");
    expect(api._inviteCode).toBe("P9D-INVITE-D3"); // ← the whole fix, in one line
    expect(api._lsGet("yoy-invite-code")).toBeNull(); // store really is dead
  });

  it("blocked store: expiry survives too, so the countdown is not silently 0", () => {
    const { api } = makeEnv({
      search: "?room=R&invite=INV1&exp=1793000000000",
      blocked: true,
    });
    expect(api._inviteExp).toBe(1793000000000);
  });

  it("blocked store: no invite in the URL still yields null (no invented invite)", () => {
    const { api } = makeEnv({ search: "?room=R", blocked: true });
    expect(api._inviteCode).toBeNull();
    expect(api._inviteExp).toBeNull();
  });

  // ── 5. BEHAVIOUR: healthy store keeps authority ─────────────────────────────
  it("working store: the stored code still wins over the URL", () => {
    const { api } = makeEnv({
      search: "?room=R&invite=FROM_URL",
      blocked: false,
      store: { "yoy-invite-code": "FROM_STORE" },
    });
    expect(api._inviteCode).toBe("FROM_STORE");
  });

  it("working store: cookie backup still wins over the URL", () => {
    const { api } = makeEnv({
      search: "?room=R&invite=FROM_URL",
      blocked: false,
      store: {},
      cookie: "FROM_COOKIE",
    });
    expect(api._inviteCode).toBe("FROM_COOKIE");
  });

  it("working store: a stored exp is not overridden by the URL exp", () => {
    const { api } = makeEnv({
      search: "?room=R&invite=INV1&exp=111",
      blocked: false,
      store: { "yoy-invite-exp": "222" },
    });
    expect(api._inviteExp).toBe(222);
  });

  // ── 6. BEHAVIOUR: stale QR must not resurrect an expiry ─────────────────────
  it("already-confirmed device: a stale URL exp is NOT revived", () => {
    const { api } = makeEnv({
      search: "?room=R&invite=INV1&exp=111",
      blocked: false,
      store: { "yoy-confirmed-INV1": "1" }, // invite already consumed
    });
    expect(api._bootInviteConfirmed).toBe(true);
    expect(api._inviteExp).toBeNull(); // no "QR Code Expired" on a paired phone
  });

  // ── 7. BEHAVIOUR: the accessor contract registered_ok relies on ─────────────
  it("_lsSet returns false on a blocked store instead of throwing", () => {
    const { api } = makeEnv({ search: "", blocked: true });
    expect(() => api._lsSet("k", "v")).not.toThrow();
    expect(api._lsSet("k", "v")).toBe(false);
  });

  it("_lsSet returns true and persists on a working store", () => {
    const { api, mem } = makeEnv({ search: "", blocked: false });
    expect(api._lsSet("k", "v")).toBe(true);
    expect(mem.k).toBe("v");
  });
});
