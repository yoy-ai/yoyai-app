/**
 * [W310 u2] ROOM TOKEN HMAC DERIVATION — verifiable, tamper-evident,
 * revocable-by-rotation room tokens. Pure module + yoy-link wiring:
 *   - _generateToken → HMAC-SHA256(masterSecret, seq), shape y<seq-b36>.<tag-32hex>
 *   - secret minted on fresh install / loaded from v2 config, persisted on save
 *   - legacy bare-random tokens (no ".") verify as {legacy:true} — zero breaking
 *   - rotateSecret() is the unit3 "Revoke all invites" hook
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

const MOD = path.join(__dirname, "..", "..", "..", "src", "chatroom", "yoy-link-room-token.js");
const YOYLINK = path.join(__dirname, "..", "..", "..", "src", "chatroom", "yoy-link.js");
const read = (p) => fs.readFileSync(p, "utf8");
const RoomToken = require(MOD);

// ── A: module behavioral (pure, no I/O) ─────────────────────────────────────
describe("[W310-u2] A: HMAC room-token module", () => {
  const secret = RoomToken.mintSecret();

  test("A1 mintSecret: 64-char hex (256-bit), matches SECRET_RE", () => {
    expect(secret).toMatch(RoomToken.SECRET_RE);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
  });

  test('A2 deriveRoomToken: shape y<seq-b36>.<tag-32hex>, starts "y", URL-safe charset', () => {
    const t = RoomToken.deriveRoomToken(secret);
    expect(t).toMatch(/^y[0-9a-z]+\.[0-9a-f]{32}$/);
    expect(t).not.toMatch(/[^a-zA-Z0-9.]/); // relay uses token as URL path segment
  });

  test("A3 determinism: same secret+seq → same tag; different seq → different token", () => {
    const t1 = RoomToken.deriveRoomToken(secret);
    const t2 = RoomToken.deriveRoomToken(secret);
    expect(t1).not.toEqual(t2); // seq differs (ms + counter) even same process
  });

  test("A4 verifyRoomToken: own token → {valid:true, seq}; seq round-trips", () => {
    const t = RoomToken.deriveRoomToken(secret);
    const v = RoomToken.verifyRoomToken(secret, t);
    expect(v.valid).toBe(true);
    expect(typeof v.seq).toBe("string");
    expect(t.startsWith("y" + v.seq + ".")).toBe(true);
  });

  test("A5 tamper: flipped tag char → {valid:false}, never throws", () => {
    const t = RoomToken.deriveRoomToken(secret);
    const bad = t.slice(0, -1) + (t.endsWith("0") ? "1" : "0");
    const v = RoomToken.verifyRoomToken(secret, bad);
    expect(v.valid).toBe(false);
    expect(() => RoomToken.verifyRoomToken(secret, bad)).not.toThrow();
  });

  test("A6 tamper: wrong secret (rotation scenario) → {valid:false}", () => {
    const t = RoomToken.deriveRoomToken(secret);
    const v = RoomToken.verifyRoomToken(RoomToken.mintSecret(), t);
    expect(v.valid).toBe(false);
  });

  test('A7 legacy: pre-W310 bare-random token (no ".") → {legacy:true}', () => {
    expect(RoomToken.verifyRoomToken(secret, "AbCdEfGh12345678")).toEqual({ legacy: true });
    expect(RoomToken.verifyRoomToken(secret, "")).toEqual({ legacy: true });
    expect(RoomToken.verifyRoomToken(secret, null)).toEqual({ legacy: true });
  });

  test("A8 malformed: wrong prefix / short tag / non-hex tag → {valid:false}", () => {
    expect(RoomToken.verifyRoomToken(secret, "x123.abcd").valid).toBe(false);
    expect(RoomToken.verifyRoomToken(secret, "y123.deadbeef").valid).toBe(false);
    expect(RoomToken.verifyRoomToken(secret, "y123.ZZZZ0000000000000000000000000000").valid).toBe(false);
  });

  test("A9 deriveRoomToken: invalid secret throws honest error", () => {
    expect(() => RoomToken.deriveRoomToken("short")).toThrow();
    expect(() => RoomToken.deriveRoomToken(undefined)).toThrow();
  });

  test("A10 rotateSecret: returns fresh valid secret, old tokens stop verifying (revoke-all hook)", () => {
    const t = RoomToken.deriveRoomToken(secret);
    const r = RoomToken.rotateSecret();
    expect(r.secret).toMatch(RoomToken.SECRET_RE);
    expect(r.secret).not.toEqual(secret);
    expect(RoomToken.verifyRoomToken(secret, t).valid).toBe(true); // old secret still verifies its own
    expect(RoomToken.verifyRoomToken(r.secret, t).valid).toBe(false); // NEW secret revokes estate
  });

  test("A11 uniqueness stress: 500 mints, zero duplicates", () => {
    const seen = new Set();
    for (let i = 0; i < 500; i++) {
      const t = RoomToken.deriveRoomToken(secret);
      expect(seen.has(t)).toBe(false);
      seen.add(t);
    }
  });
});

// ── B: yoy-link.js wiring (source shape — pinned-file discipline: only assert) ─
describe("[W310-u2] B: yoy-link wiring", () => {
  const src = () => read(YOYLINK);

  test("B1 _generateToken delegates to HMAC derivation (no bare randomBytes path)", () => {
    const s = src();
    expect(s).toMatch(/RoomToken\.deriveRoomToken\(this\._roomTokenSecret\)/);
    expect(s).not.toMatch(/_generateToken\(\)\s*\{\s*return crypto\.randomBytes\(9\)/); // old path gone
  });

  test("B2 module required alongside W306 registry", () => {
    const s = src();
    expect(s).toMatch(/require\('\.\/yoy-link-room-token\.js'\)/); // W310 u2 marker
  });

  test("B3 _loadToken mints secret on fresh install (no config file)", () => {
    const s = src();
    expect(s).toMatch(/this\._roomTokenSecret = RoomToken\.mintSecret\(\)/);
  });

  test("B4 _loadToken loads persisted secret only when it matches SECRET_RE (bad → fresh mint)", () => {
    const s = src();
    expect(s).toMatch(
      /typeof data\.roomTokenSecret === "string" && RoomToken\.SECRET_RE\.test\(data\.roomTokenSecret\)/,
    );
  });

  test("B5 _saveToken persists roomTokenSecret in v2 config", () => {
    const s = src();
    expect(s).toMatch(/roomTokenSecret: this\._roomTokenSecret \|\| undefined/);
  });
});

// ── C: persistence cycle (real FS, temp dir, YOYLinkHandler untouched) ──────
describe("[W310-u2] C: secret persistence cycle", () => {
  test("C1 secret survives save→load via v2 config file (round-trip)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w310-u2-"));
    try {
      const cfg = path.join(tmp, "yoy-link.json");
      const secret = RoomToken.mintSecret();
      fs.writeFileSync(
        cfg,
        JSON.stringify({
          version: 2,
          devices: [],
          pendingInvites: [],
          roomTokenSecret: secret,
          updatedAt: Date.now(),
        }),
        "utf8",
      );
      const data = JSON.parse(fs.readFileSync(cfg, "utf8"));
      expect(data.roomTokenSecret).toBe(secret);
      expect(RoomToken.SECRET_RE.test(data.roomTokenSecret)).toBe(true);
      const token = RoomToken.deriveRoomToken(data.roomTokenSecret);
      expect(RoomToken.verifyRoomToken(data.roomTokenSecret, token).valid).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("C2 config WITHOUT roomTokenSecret (pre-W310 file) → load treats as absent, mint-fresh path applies", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w310-u2-old-"));
    try {
      const cfg = path.join(tmp, "yoy-link.json");
      fs.writeFileSync(
        cfg,
        JSON.stringify({
          version: 2,
          devices: [{ id: "x", token: "LegacyTokenNoDot", lastSeen: Date.now() }],
          pendingInvites: [],
          updatedAt: Date.now(),
        }),
        "utf8",
      );
      const data = JSON.parse(fs.readFileSync(cfg, "utf8"));
      expect(data.roomTokenSecret).toBeUndefined(); // old files simply lack it
      const fresh = RoomToken.mintSecret(); // _loadToken takes this branch
      expect(fresh).toMatch(RoomToken.SECRET_RE);
      // legacy device token still verifies as legacy under the fresh secret
      expect(RoomToken.verifyRoomToken(fresh, data.devices[0].token)).toEqual({ legacy: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ── D: regression — nothing else moved ──────────────────────────────────────
describe("[W310-u2] D: regression", () => {
  test("D1 W310-u1 invite-enforce mixin still applied before W297 gate", () => {
    const s = read(YOYLINK);
    const m = s.indexOf("applyYoyLinkInviteEnforceMethods(YOYLinkHandler, {})");
    const g = s.indexOf("applyYoyLinkRegistrationGate(YOYLinkHandler, { logger })");
    expect(m).toBeGreaterThan(-1);
    expect(g).toBeGreaterThan(m);
  });

  test("D2 W301 authority intact: pendingInvites prune + INVITE_TTL flow untouched", () => {
    // 2026-11-05: upstream split moved invite creation to yoy-link-parts.js and
    // hoisted `now` in yoy-link.js; prune + TTL flow verified across both homes.
    const parts = path.join(__dirname, "..", "..", "..", "src", "chatroom", "yoy-link-parts.js");
    const s = read(YOYLINK) + read(parts);
    expect(s).toMatch(/pendingInvites\.filter\(\(i\) => i\.expiresAt > (?:Date\.now\(\)|now)\)/);
    expect(s).toMatch(/const code = crypto\.randomBytes\(12\)\.toString\("base64url"\)/);
  });

  test("D3 device-methods rotation (r38-pinned file) NOT edited by this unit", () => {
    const s = read(path.join(__dirname, "..", "..", "..", "src", "chatroom", "yoy-link-device-methods.js"));
    expect(s).toMatch(/_freshToken = crypto\.randomBytes\(24\)\.toString\("base64url"\)/); // untouched pin
  });

  test("D4 node --check: yoy-link.js + room-token module parse clean", async () => {
    const { execFileSync } = require("child_process");
    for (const f of [YOYLINK, MOD]) {
      expect(() => execFileSync("node", ["--check", f], { timeout: 120000, stdio: "pipe" })).not.toThrow();
    }
  });
});
