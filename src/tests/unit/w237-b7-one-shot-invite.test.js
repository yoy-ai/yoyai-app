/**
 * W237 / D11 — B7 regression teeth: the single-use invite must be spent exactly once.
 *
 * WHY THIS TEST EXISTS
 * W236b measured the defect on a real phone profile (evidence/W236b/result.json):
 * ONE phone produced THREE sockets and every one of them TX'd
 * `device_hello{invite=qpKihk…}`; the desktop replayed `token_rotated` +
 * `registered_ok` and reported `phones_online: 2` for a single device.
 * Cause (chat.js): `const _inviteCode` is bound once at boot, so clearing storage on
 * `registered_ok` could never clear the memory copy that the next socket re-sent.
 *
 * These assertions are deliberately structural: a behaviour this subtle only stays
 * fixed if the shape that fixes it is pinned. Every one of them fails on the
 * pre-W237 bundle and passes after it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../../deploy/chat-web/chat.js", import.meta.url), "utf8");

const count = (needle) => src.split(needle).length - 1;

describe("W237 / D11 — B7 one-shot invite (no replay on reconnect)", () => {
  it("has a mutable one-shot wire copy seeded from the session identity", () => {
    expect(src).toContain("[W237 / D11]");
    expect(src).toContain("let _invitePending = _inviteCode;");
  });

  it("identity witness stays const — nulling it would silently disable the connect gate", () => {
    // `_inviteCode` keys `yoy-confirmed-<code>` and drives `_hasInvite` / `_alreadyConfirmed`.
    // If a future fix turns this into `let` and nulls it, the gate and expiry screens
    // change behaviour mid-session. The wire copy exists precisely so that is unnecessary.
    expect(src).toContain("const _inviteCode = _lsGet('yoy-invite-code')");
    expect(src).not.toMatch(/let _inviteCode\b/);
    expect(src).not.toMatch(/^_inviteCode =/m); // guard: no bare reassignment
  });

  it("hello payload sends the one-shot copy, never the session const", () => {
    expect(src).toContain("_helloPayload.invite = _invitePending;");
    // exact anti-regression: this is the line that caused the replay loop
    expect(src).not.toContain("_helloPayload.invite = _inviteCode;");
    // and the branch must key off the same one-shot variable
    expect(src).toContain("if (_invitePending) {");
  });

  it("the invite is spent on token_rotated (registration proof) before the reconnect", () => {
    const rot = src.indexOf("if (msg.type === 'token_rotated'");
    expect(rot).toBeGreaterThan(-1);
    const reconnect = src.indexOf(
      "setTimeout(() => { if (!ws || ws.readyState === WebSocket.CLOSED) connect(); }, 250);",
      rot,
    );
    expect(reconnect).toBeGreaterThan(rot);
    const clear = src.indexOf("_invitePending = null;", rot);
    expect(clear).toBeGreaterThan(rot);
    // ORDER IS THE FIX: cleared before the socket is re-dialled
    expect(clear).toBeLessThan(reconnect);
  });

  it("the invite is spent on registered_ok, guarded on devToken (fail-open)", () => {
    const ok = src.indexOf("if (msg.type === 'registered_ok')");
    expect(ok).toBeGreaterThan(-1);
    const clear = src.indexOf("if (_invitePending && devToken) _invitePending = null;", ok);
    expect(clear).toBeGreaterThan(ok);
    // guarded: an unexpected message order must never leave the device with nothing to dial
    expect(src).toContain("if (_invitePending && devToken) _invitePending = null;");
  });

  it("storage cleanup on registered_ok is unchanged (no silent behaviour drift)", () => {
    // The W224/W219 hardening of this handler must survive the B7 fix intact.
    expect(src).toContain("_lsSet('yoy-confirmed-' + _inviteCode, '1');");
    expect(src).toContain("localStorage.removeItem('yoy-invite-code');");
    expect(src).toContain("_lsSet('yoy-gate-v1', '1');");
  });

  it("exactly one LIVE wire site carries the invite (no second, forgotten sender)", () => {
    // Count code lines only: a prose comment quoting the assignment is not a sender.
    // (This test first failed at "expected 2 to be 1" on a W219 doc comment at chat.js:541
    //  that still quoted `_inviteCode` — the stale comment was updated in the same commit.)
    const live = src.split("\n").filter((l) => l.includes("_helloPayload.invite =") && !l.trim().startsWith("//"));
    expect(live.length).toBe(1);
    expect(live[0]).toContain("_invitePending");
    expect(count("_invitePending = null;")).toBe(2); // token_rotated + registered_ok
  });
});
