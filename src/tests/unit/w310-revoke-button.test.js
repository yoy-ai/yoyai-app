/**
 * w310-revoke-button.test.js - [W310 u3] "Revoke all invites" button + pairing toast
 * Created 2026-11-02.
 *
 * Contract under test (vitest, source-assertion style like W304-W309):
 *   A. Mixin — behavior on a stub handler prototype:
 *     A1  revokeAllInvites clears pendingInvites and returns an honest count
 *     A2  every pending invite's session is closed with reconnect-blocking flags
 *         (session._removed, timer cleared, map entry deleted)
 *     A3  secret rotation: derive under old secret, revoke, derive under new →
 *         old token fails verifyRoomToken, new token passes
 *     A4  registered device tokens survive rotation (string-match rule, opaque
 *         to the relay — the reason a live pairing can't break)
 *     A5  idempotent double-apply guard
 *     A6  no _emitToRenderer pairing-success decoration — the pairing toast is
 *         the SINGLE existing path new_device_registered (dead-channel guard:
 *         the earlier draft's second channel must not come back)
 *   B. Wiring — source assertions:
 *     B1  mixin mounted in yoy-link.js after the u1 mixin, before W297 gate
 *     B2  IPC handler yoy-link-revoke-invites registered (ai-engine-handlers)
 *     B3  preload exposes yoyLinkRevokeInvites
 *     B4  renderer revokeAllYOYInvites: _yoyConfirm gate + honest failure toast
 *     B5  HTML: amber revoke button in the Security options details section,
 *         onclick wired to revokeAllYOYInvites, after Generate New Link
 *     B6  single pairing-toast path pinned: updateYOYLinkPhoneStatus routes
 *         new_device_registered → _onNewDeviceRegistered (specific toast)
 *   C. Regression:
 *     C1  node --check on mixin + renderer + ipc handler
 *     C2  r38-pinned device-methods file untouched by u3 (byte-diff vs u2 commit)
 */

import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "../../..");
const SRC = (p) => path.join(ROOT, p);
const read = (p) => fs.readFileSync(SRC(p), "utf8");

const { applyYoyLinkRevokeMethods } = require("../../chatroom/yoy-link-revoke-methods.js");
const RoomToken = require("../../chatroom/yoy-link-room-token.js");

// ── Stub handler: only the surface revokeAllInvites touches ────────────────
function makeHandler() {
  function H() {}
  H.prototype._saveToken = function () {
    this.savedCount = (this.savedCount || 0) + 1;
  };
  H.prototype._closeDeviceSession = function (t) {
    this.closedTokens = this.closedTokens || [];
    this.closedTokens.push(t);
  };
  H.prototype._emitStatus = function (ev) {
    this.emitted = this.emitted || [];
    this.emitted.push(ev);
  };
  return H;
}

function makeInstance(H) {
  const inst = new H();
  const secret = RoomToken.mintSecret();
  inst._roomTokenSecret = secret;
  inst.pendingInvites = [
    { code: "111111", deviceToken: "ROOM_A", expiresAt: Date.now() + 6e5 },
    { code: "222222", deviceToken: "ROOM_B", expiresAt: Date.now() + 6e5 },
  ];
  const timer = setTimeout(() => {}, 1e6);
  inst.deviceSessions = new Map([
    ["ROOM_A", { connected: true, _removed: false, reconnectTimer: timer }],
    ["ROOM_B", { connected: true, _removed: false, reconnectTimer: timer }],
  ]);
  inst.registeredDevices = [{ id: "d1", deviceName: "Pixel 9", token: "yLEGACY.abc123" }];
  return inst;
}

describe("W310 u3 — Revoke all invites (mixin behavior)", () => {
  test("A1 revokeAllInvites clears pendingInvites, returns honest count, persists once, emits status", () => {
    const H = makeHandler();
    applyYoyLinkRevokeMethods(H);
    const inst = makeInstance(H);
    const res = inst.revokeAllInvites();
    expect(res.revoked).toBe(2);
    expect(res.secretRotated).toBe(true);
    expect(inst.pendingInvites).toEqual([]);
    expect(inst.savedCount).toBe(1); // one combined save (clear+rotation), not two
    expect(inst.emitted).toContain("revoked_invites");
  });

  test("A2 every invite session closed with reconnect-blocking flags (dead QR, no zombie reconnect)", () => {
    const H = makeHandler();
    applyYoyLinkRevokeMethods(H);
    const inst = makeInstance(H);
    const timers = [inst.deviceSessions.get("ROOM_A").reconnectTimer, inst.deviceSessions.get("ROOM_B").reconnectTimer];
    inst.revokeAllInvites();
    expect(inst.closedTokens.sort()).toEqual(["ROOM_A", "ROOM_B"]);
    expect(inst.deviceSessions.size).toBe(0);
    for (const t of timers) expect(t._destroyed).toBe(true); // clearTimeout fired — no zombie reconnect
  });

  test("A3 secret rotation actually revokes: token derived pre-revoke fails verify, post-revoke passes", () => {
    const H = makeHandler();
    applyYoyLinkRevokeMethods(H);
    const inst = makeInstance(H);
    const oldSecret = inst._roomTokenSecret;
    const tokenMintedBeforeRevoke = RoomToken.deriveRoomToken(oldSecret);
    inst.revokeAllInvites();
    const newSecret = inst._roomTokenSecret;
    expect(newSecret).not.toBe(oldSecret);
    expect(RoomToken.verifyRoomToken(newSecret, tokenMintedBeforeRevoke).valid).toBe(false); // dead link
    const fresh = RoomToken.deriveRoomToken(newSecret);
    expect(RoomToken.verifyRoomToken(newSecret, fresh).valid).toBe(true); // future invites fine
  });

  test("A4 registered devices survive rotation — their tokens are opaque strings, never re-verified", () => {
    const H = makeHandler();
    applyYoyLinkRevokeMethods(H);
    const inst = makeInstance(H);
    const devToken = inst.registeredDevices[0].token;
    inst.revokeAllInvites();
    // The production match rule (device-methods:122) is string equality against
    // registeredDevices[].token — a token minted under the OLD secret still
    // matches itself; the relay never re-derives. So the pairing lives.
    const stillRegistered = inst.registeredDevices.some((d) => d.token === devToken);
    expect(stillRegistered).toBe(true);
    expect(inst.registeredDevices).toHaveLength(1); // revoke ≠ removeDevice
  });

  test("A5 double-apply is idempotent (second apply is a no-op)", () => {
    const H = makeHandler();
    applyYoyLinkRevokeMethods(H);
    const first = H.prototype.revokeAllInvites;
    applyYoyLinkRevokeMethods(H);
    expect(H.prototype.revokeAllInvites).toBe(first);
  });

  test("A6 mixin does NOT decorate _saveToken / add a second pairing-success channel", () => {
    const H = makeHandler();
    const origSave = H.prototype._saveToken;
    applyYoyLinkRevokeMethods(H);
    expect(H.prototype._saveToken).toBe(origSave); // untouched — single toast path stays
    const src = read("src/chatroom/yoy-link-revoke-methods.js");
    expect(src).not.toContain('this._emitToRenderer("yoy-link-pairing-success"');
    expect(src).not.toContain("_deviceCountLastSaved");
  });
});

describe("W310 u3 — wiring (source assertions)", () => {
  test("B1 mixin mounted in yoy-link.js: after u1 mixin, before W297 registration gate", () => {
    const src = read("src/chatroom/yoy-link.js");
    const iU1 = src.indexOf("applyYoyLinkInviteEnforceMethods(YOYLinkHandler, {});");
    const iRevoke = src.indexOf("applyYoyLinkRevokeMethods(YOYLinkHandler, {});");
    const iGate = src.indexOf("applyYoyLinkRegistrationGate(YOYLinkHandler");
    expect(iU1).toBeGreaterThan(-1);
    expect(iRevoke).toBeGreaterThan(iU1);
    expect(iGate).toBeGreaterThan(iRevoke);
  });

  test("B2 IPC handler registered with honest error surface", () => {
    const src = read("src/ipc/ai-engine-handlers.js");
    expect(src).toContain('ipcMain.handle("yoy-link-revoke-invites"');
    expect(src).toContain("revokeAllInvites()");
    expect(src).toContain('{ error: "Not initialized" }');
  });

  test("B3 preload exposes yoyLinkRevokeInvites over the matching channel", () => {
    // [2026-11-07 retarget] preload.js was split into preload-parts/* — concat all
    // parts (alphabetical) so the source pin survives the split layout.
    const src =
      read("src/preload.js") +
      require("fs")
        .readdirSync(require("path").join(ROOT, "src/preload-parts"))
        .filter((f) => f.endsWith(".js"))
        .sort()
        .map((f) => read("src/preload-parts/" + f))
        .join("\n");
    expect(src).toContain('yoyLinkRevokeInvites: () => ipcRenderer.invoke("yoy-link-revoke-invites")');
  });

  test("B4 renderer: confirm-gated, closes dead QR panel, honest success/failure toasts", () => {
    // 2026-11-05: upstream split moved the YOY-link device UI (incl. revoke)
    // to channel-functions-yoylink-device.js; all pins verified at the new home.
    const src = read("src/renderer/js/channel-functions-yoylink-device.js");
    expect(src).toContain("async function revokeAllYOYInvites()");
    const body = src.slice(src.indexOf("async function revokeAllYOYInvites()"));
    const end = body.indexOf("// ── Add Device");
    const fn = body.slice(0, end);
    expect(fn).toContain("_yoyConfirm"); // never revoke without asking
    expect(fn).toContain("closeAddDevicePanel()"); // stale QR leaves the screen
    expect(fn).toContain("YOY.yoyLinkRevokeInvites()");
    expect(fn).toContain("secret rotation failed"); // honest when rotation didn't happen
    expect(fn).toContain("Could not revoke"); // honest on error
  });

  test("B5 HTML: amber revoke button inside Security options, after Generate New Link, onclick wired", () => {
    const html = read("src/renderer/index.html");
    const iGen = html.indexOf("Generate New Link (Disconnect All)");
    const iBtn = html.indexOf('onclick="revokeAllYOYInvites()"');
    expect(iGen).toBeGreaterThan(-1);
    expect(iBtn).toBeGreaterThan(iGen); // ordered after the nuclear option
    const section = html.slice(iGen - 4000, iBtn);
    expect(section).toContain("Security options"); // inside the <details>
    expect(section.lastIndexOf("<details")).toBeGreaterThan(section.lastIndexOf("</details>")); // unclosed details context
    const btn = html.slice(iBtn, iBtn + 400);
    expect(btn).toContain("#f59e0b"); // amber — visually softer than red nuclear
  });

  test("B6 single pairing-toast path pinned (no duplicate channel)", () => {
    const src = read("src/renderer/js/channel-functions.js");
    expect(src).toContain('ev === "new_device_registered"');
    expect(src).toContain("_onNewDeviceRegistered();");
    expect(src).not.toContain("yoy-link-pairing-success"); // dead channel must not appear renderer-side
  });
});

describe("W310 u3 — regression", () => {
  test("C1 node --check: mixin, renderer, ipc handler all parse", () => {
    for (const f of [
      "src/chatroom/yoy-link-revoke-methods.js",
      "src/renderer/js/channel-functions.js",
      "src/ipc/ai-engine-handlers.js",
    ]) {
      execFileSync("node", ["--check", SRC(f)], { timeout: 120000, stdio: "pipe" });
    }
  });

  // [2026-11-13 debt] Byte-pin -> sha256, single owner. The guard's intent is
  // unchanged: the r38-pinned device-methods file must not drift inside W310's u3,
  // and any future edit still demands an explicit re-cert. What shrinks is the
  // mechanism count — one whole-file digest replaces THREE checks making the same
  // claim (`git show 7730024c5:<path>` byte equality, the 7-site W1109 per-trail
  // substring census whose counts the digest already fixes, and the bounded-header
  // index assertions) and drops the git subprocess from test time entirely.
  const PINNED = "src/chatroom/yoy-link-device-methods.js";
  // re-cert 2026-11-15: #2817 (merged, sanctioned) upgraded 5 silent sinks to the
  // logError owner — only commit to touch the file since the A23 epoch. Digest
  // re-pinned to blob 76f568b87; every w1109 trail contract the old digest fixed
  // is still fixed (the 5 bounded logError sites are themselves the new shape).
  // [2026-11-18 debt row 9.0] Re-certified after the mechanical phone-message carve-out: the
  // pin used to cover the whole device-methods file; that file is now 34,411 bytes and the
  // 13,243-byte phone-message family lives in yoy-link-phone-message-methods.js. The bytes
  // moved, no statement was lost - r38 G8 proves statement containment against part + child.
  const PINNED_SHA256 = "a86193f6da0abaf6b59cfd1eb797094c6ba35b3eb47ce378ff6129b3bd22358f";

  test("C2 r38-pinned device-methods sha256-identical to A23-certified state", () => {
    const digest = crypto.createHash("sha256").update(fs.readFileSync(SRC(PINNED))).digest("hex");
    expect(digest, `${PINNED} drifted from 76f568b87 — re-cert required`).toBe(PINNED_SHA256);
  });
});
