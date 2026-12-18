/**
 * [W310 u1] RELAY-SIDE INVITE ENFORCEMENT — hash registry, one-time burn,
 * server-clock expiry, room-bind-after-first-join. Defense-in-depth under the
 * W301 desktop-side pendingInvites[].expiresAt authority:
 *   - desktop mints invite -> POST /api/invite/register {room, sha256(code), exp}
 *   - phone first join -> /ws?...&ivk=<sha256(code)> -> hash match burns the
 *     hash and binds the room; a stolen URL WITHOUT the code can never join.
 *   - bound room or hash-less (legacy) room -> open join, zero breaking change.
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const RELAY_SRC =
  process.env.YOY_RELAY_SRC ||
  "/Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024/relay-source/index.js";
// The relay Worker source is NOT part of this repo: it was a mission artifact that lived
// only on David Parker's Mac (missions/m-chatlink-rnd-20261024/relay-source/index.js).
// The assertions are still worth keeping for whoever has that tree, but on CI (and on any
// clean clone) readFileSync threw ENOENT and pinned main red with 11 failures. Point
// YOY_RELAY_SRC at a copy to run them; otherwise the relay-reading cases SKIP and the
// repo-owned shape cases (desktop mixin / phone client / wiring) keep running.
const RELAY_SRC_PRESENT = (() => {
  try {
    return fs.existsSync(RELAY_SRC);
  } catch {
    return false;
  }
})();
const RELAY_GATE = process.platform === "win32" || !RELAY_SRC_PRESENT;
const MIXIN = path.join(__dirname, "..", "..", "..", "src", "chatroom", "yoy-link-invite-enforce-methods.js");
const YOYLINK = path.join(__dirname, "..", "..", "..", "src", "chatroom", "yoy-link.js");
const PHONE = path.join(__dirname, "..", "..", "..", "deploy", "chat-web", "chat.js");
const DEVM = path.join(__dirname, "..", "..", "..", "src", "chatroom", "yoy-link-device-methods.js");

const read = (p) => fs.readFileSync(p, "utf8");
const H64 = (c = "a") => c.repeat(64); // one owner for the 64-hex invite code shape

// ── A: source assertions (relay + desktop + phone shape) ────────────────────
describe("[W310-u1] A: source shape", () => {
  const relay = () => read(RELAY_SRC);

  test.skipIf(RELAY_GATE)("A1 relay: /api/invite/register endpoint validates room/hash/exp, hash=sha256 hex", () => {
    const s = relay();
    expect(s).toMatch(/\/api\/invite\/register/);
    expect(s).toMatch(/\^\[a-f0-9\]\{64\}\$/);
    expect(s).toMatch(/exp already in the past/);
  });

  test.skipIf(RELAY_GATE)("A2 relay: DO stores hash keys inv_h_<hash> with exp, prunes expired, caps pending", () => {
    const s = relay();
    expect(s).toMatch(/inv_h_/);
    expect(s).toMatch(/INVITE_MAX_PENDING/);
    expect(s).toMatch(/too_many_pending_invites/);
    expect(s).toMatch(/dead\.push\(k\)/);
  });

  test.skipIf(RELAY_GATE)("A3 relay: phone WS join gated by ?ivk= when live hashes exist — 4401 on mismatch", () => {
    const s = relay();
    expect(s).toMatch(/url2\.searchParams\.get\("ivk"\)/);
    expect(s).toMatch(/invite_invalid_or_expired/);
    expect(s).toMatch(/4401/);
  });

  test.skipIf(RELAY_GATE)(
    "A4 relay: burn is one-time (delete hash) + room binds forever (bnd_room) — desktop role never gated",
    () => {
      const s = relay();
      expect(s).toMatch(/state\.storage\.delete\(`inv_h_\$\{ivk\}`\)/);
      expect(s).toMatch(/bnd_room/);
      expect(s).toMatch(/if \(role === "phone"\)/);
      // [W321 2026-11-06] The raw-socket 429 gate (`max_devices_reached`) was
      // removed on purpose: a room IS one device, so counting sockets only ever
      // 429'd phones that reconnected after iOS suspend / Wi-Fi roam. Newest
      // connection wins. The invariant that still matters is ORDER — the invite
      // gate must run BEFORE any socket handling so an uninvited phone can never
      // reach the eviction path.
      const gate = s.indexOf("invite-mode gate");
      const evict = s.indexOf("await this._evictStale(role)"); // the CALL site, not the definition
      expect(gate).toBeGreaterThan(-1);
      expect(evict).toBeGreaterThan(gate);
      // And the hard 429 must be gone from the WS accept path.
      expect(s).not.toMatch(
        /status: 429, headers: \{ "content-type": "application\/json" \}, body: JSON\.stringify\(\{ error: "max_devices_reached"/,
      );
    },
  );

  test("A5 desktop: mixin registers sha256(code)+exp on every mint, soft-fail (never breaks pairing)", () => {
    const s = read(MIXIN);
    expect(s).toMatch(/createHash\("sha256"\)/);
    expect(s).toMatch(/\/api\/invite\/register/);
    expect(s).toMatch(/body: JSON\.stringify\(\{ room: res\.deviceToken, hash, exp: res\.expiresAt \}\)/);
    expect(s).toMatch(/\.catch\(\(\) =>/); // unreachable relay => warn only
    expect(s).toMatch(/orig\.apply/); // original mint result passed through untouched
  });

  test("A6 desktop: mixin applied in yoy-link.js BEFORE the W297 gate (house order)", () => {
    const s = read(YOYLINK);
    const m = s.indexOf("applyYoyLinkInviteEnforceMethods(YOYLinkHandler, {})");
    const g = s.indexOf("applyYoyLinkRegistrationGate(YOYLinkHandler, { logger })");
    expect(m).toBeGreaterThan(-1);
    expect(g).toBeGreaterThan(m);
  });

  test("A7 phone: ivk = sha256(invite) computed at boot via crypto.subtle, memo+promise", () => {
    const s = read(PHONE);
    expect(s).toMatch(/crypto\.subtle\.digest\('SHA-256'/);
    expect(s).toMatch(/_ivkHash/);
    expect(s).toMatch(/_ivkReady/);
    expect(s).not.toMatch(/ivk[^\n]*\binvite\b[^\n]*["'`][^"'`]*invite["'`]/); // raw code never on URL
  });

  test("A8 phone: ivk only dialled while invite pending, sent as ?ivk= query param", () => {
    const s = read(PHONE);
    expect(s).toMatch(/_invitePending && _ivkReady/);
    expect(s).toMatch(/&ivk=\$\{encodeURIComponent\(ivh\)\}/);
  });

  test("A9 phone: onclose 4401 -> dead-end (no reconnect loop), honest system line", () => {
    const s = read(PHONE);
    expect(s).toMatch(/ev\.code === 4401/);
    expect(s).toMatch(/_linkExpired = true/);
    // dead-end must come BEFORE the generic reconnect path
    const c4401 = s.indexOf("ev.code === 4401");
    const reconnect = s.indexOf("scheduleReconnect()", c4401);
    expect(reconnect).toBeGreaterThan(c4401);
  });
});

// ── B: relay DO gate logic replay (pure) ────────────────────────────────────
// Spec replay of the relay DO join-gate decision tree (the exact statements the
// A3/A4 source assertions lock in place): bound->open; live hashes->ivk must
// match->burn+bind; mismatch/missing->4401 keep hash; expired->prune->legacy
// open; desktop role->never gated.
describe("[W310-u1] B: DO gate logic replay", () => {
  const makeStore = (seed) => {
    const m = new Map(Object.entries(seed || {}));
    return {
      m,
      async get(k) {
        return m.get(k);
      },
      async put(k, v) {
        m.set(k, v);
      },
      async delete(ks) {
        (Array.isArray(ks) ? ks : [ks]).forEach((k) => m.delete(k));
      },
      async list() {
        const o = {};
        for (const [k, v] of m.entries()) o[k] = v;
        return o;
      },
    };
  };

  // faithful transcription of the relay gate (see A3/A4 for the source lock)
  const gate = async (store, params, now) => {
    const decision = { ok: true, rejected: false };
    if ((params.role || "phone") !== "phone") return decision; // desktop never gated
    const bound = await store.get("bnd_room");
    if (!bound) {
      const all = await store.list();
      const live = [];
      const dead = [];
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith("inv_h_")) {
          if (v && typeof v.exp === "number" && v.exp > now) live.push(k.slice(6));
          else dead.push(k);
        }
      }
      if (dead.length) await store.delete(dead);
      if (live.length > 0) {
        const ivk = params.ivk || "";
        if (!ivk || !live.includes(ivk)) {
          decision.ok = false;
          decision.rejected = true;
          return decision;
        } // 4401
        await store.delete(`inv_h_${ivk}`);
        await store.put("bnd_room", { at: now });
      }
    }
    return decision;
  };

  test("B1 legacy room (no hashes): phone join accepted, store untouched", async () => {
    const store = makeStore({});
    const r = await gate(store, { token: "t", role: "phone" }, 1000);
    expect(r.ok).toBe(true);
    expect(store.m.size).toBe(0);
  });

  test("B2 live hash + correct ivk: accepted, hash burned, room bound", async () => {
    const h = H64();
    const store = makeStore({ [`inv_h_${h}`]: { exp: 999999, at: 0 } });
    const r = await gate(store, { token: "t", role: "phone", ivk: h }, 1000);
    expect(r.ok).toBe(true);
    expect(store.m.has(`inv_h_${h}`)).toBe(false); // burned
    expect(store.m.has("bnd_room")).toBe(true); // bound
  });

  test("B3 live hash + WRONG ivk: rejected 4401, hash NOT burned (retry with right code still possible)", async () => {
    const h = H64();
    const store = makeStore({ [`inv_h_${h}`]: { exp: 999999, at: 0 } });
    const r = await gate(store, { token: "t", role: "phone", ivk: H64("f") }, 1000);
    expect(r.rejected).toBe(true);
    expect(store.m.has(`inv_h_${h}`)).toBe(true);
    expect(store.m.has("bnd_room")).toBe(false);
  });

  test("B4 live hash + NO ivk (stolen URL): rejected 4401", async () => {
    const store = makeStore({ [`inv_h_${H64()}`]: { exp: 999999, at: 0 } });
    const r = await gate(store, { token: "t", role: "phone" }, 1000);
    expect(r.rejected).toBe(true);
  });

  test("B5 expired hash: pruned, treated as legacy — accepted, nothing bound", async () => {
    const store = makeStore({ [`inv_h_${H64()}`]: { exp: 500, at: 0 } });
    const r = await gate(store, { token: "t", role: "phone" }, 1000);
    expect(r.ok).toBe(true);
    expect(store.m.size).toBe(0); // pruned
  });

  test("B6 bound room (after pairing): reconnect with NO ivk accepted", async () => {
    const store = makeStore({ bnd_room: { at: 0 } });
    const r = await gate(store, { token: "t", role: "phone" }, 1000);
    expect(r.ok).toBe(true);
    expect(store.m.size).toBe(1);
  });

  test("B7 desktop role never gated (join with no ivk on live-hash room)", async () => {
    const h = H64("b");
    const store = makeStore({ [`inv_h_${h}`]: { exp: 999999, at: 0 } });
    const r = await gate(store, { token: "t", role: "desktop" }, 1000);
    expect(r.ok).toBe(true);
    expect(store.m.has(`inv_h_${h}`)).toBe(true); // untouched
  });
});

// ── C: desktop mixin behavior replay (mock mint) ────────────────────────────
describe("[W310-u1] C: desktop mixin behavior", () => {
  const { applyYoyLinkInviteEnforceMethods } = require(MIXIN);

  // sole owner of the Handler + mint-stub + mixin-apply shape (C4 re-used to hand-roll it)
  const makeHandler = (fetchImpl, mint) => {
    function Handler() {}
    Handler.prototype.generateDeviceInvite = function () {
      return (
        mint || { code: "QP_kihk TEST-code", url: "https://x/?invite=1", expiresAt: 123456, deviceToken: "ROOMTOK" }
      );
    };
    applyYoyLinkInviteEnforceMethods(Handler, { fetch: fetchImpl });
    return new Handler();
  };

  test("C1 mint registers sha256(code) hash + room + exp to /api/invite/register", async () => {
    const seen = [];
    const h = makeHandler(async (url, opts) => {
      seen.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200 };
    });
    const res = h.generateDeviceInvite();
    expect(res.code).toBe("QP_kihk TEST-code"); // passthrough untouched
    await new Promise((r) => setTimeout(r, 10));
    expect(seen.length).toBe(1);
    expect(seen[0].url).toBe("https://relay.yoyai.io/api/invite/register");
    expect(seen[0].body.room).toBe("ROOMTOK");
    expect(seen[0].body.exp).toBe(123456);
    const { createHash } = require("crypto");
    expect(seen[0].body.hash).toBe(createHash("sha256").update("QP_kihk TEST-code", "utf8").digest("hex"));
  });

  test("C2 relay unreachable: warn-and-continue — mint result still returned, no throw", async () => {
    const h = makeHandler(async () => {
      throw new Error("offline");
    });
    const res = h.generateDeviceInvite();
    expect(res.deviceToken).toBe("ROOMTOK");
    await new Promise((r) => setTimeout(r, 10)); // .catch swallowed
  });

  test("C3 relay rejects (429): soft-fail, no throw, result intact", async () => {
    const h = makeHandler(async () => ({ ok: false, status: 429 }));
    const res = h.generateDeviceInvite();
    expect(res.expiresAt).toBe(123456);
    await new Promise((r) => setTimeout(r, 10));
  });

  test("C4 error mints (max_devices) never register anything", async () => {
    const seen = [];
    const h = makeHandler(
      async (u, o) => {
        seen.push([u, o]);
        return { ok: true };
      },
      { error: "max_devices" },
    );
    const res = h.generateDeviceInvite();
    expect(res.error).toBe("max_devices");
    await new Promise((r) => setTimeout(r, 10));
    expect(seen.length).toBe(0);
  });
});

// ── D: regression — W301 desktop-side authority untouched ───────────────────
describe("[W310-u1] D: regression", () => {
  test(// D1 reads repo sources only (DEVM + YOYLINK) - platform-agnostic.
  "D1 W301 expiry authority untouched (pendingInvites + expiresAt filter intact)", () => {
    const s = read(DEVM);
    expect(s).toMatch(/this\.pendingInvites\.find\(\(i\) => i\.code === inviteCode && i\.deviceToken === token\)/);
    const ttl = read(YOYLINK);
    expect(ttl).toMatch(/INVITE_TTL_MS = 15 \* 60 \* 1000/);
  });
  test.skipIf(RELAY_GATE)(
    // D2 reads the relay Worker source (absent on a clean clone/CI) -> gate on RELAY_GATE,
    // not on the runner OS. David's Mac path was never the real condition.
    'D2 W304 upload chain untouched (field "file" first, 2592e6 retention)',
    () => {
      const s = read(RELAY_SRC);
      expect(s).toMatch(/form\.get\("file"\) \|\| form\.get\("image"\)/);
      expect(s).toMatch(/2592e6/);
    },
  );
  test(// D3 reads deploy/chat-web/chat.js (repo) - platform-agnostic.
  "D3 W239/W178 phone reconnect paths intact (max devices + link expired dead-ends)", () => {
    const s = read(PHONE);
    expect(s).toMatch(/_maxDevicesBlocked/);
    expect(s).toMatch(/\[W239 \/ B1\] relay proved this token was never issued/);
  });
});
