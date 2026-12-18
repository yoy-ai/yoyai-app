import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";

const G = require("../../renderer/js/notification-governor.js");

const RENDERER = path.join(__dirname, "../../renderer/js");
const INDEX_HTML = path.join(__dirname, "../../renderer/index.html");

/**
 * P1 — NOTIFICATION GOVERNOR
 *
 * Boss directive 2026-11-08:
 *   "無啦啦有個黑色嘅 pop up 彈出嚟…話乜嘢你14日又話叫你去 stop 佢個 deep work
 *    跟住就叫佢教佢自己做 deep work…都唔 make sense…又唔同我哋 branding"
 *
 * Eight independent floating surfaces each decided on their own when to paint,
 * with ten different z-index values. Nothing arbitrated BETWEEN them, so three
 * could stack at once and contradict each other. This suite pins the arbiter:
 *
 *   - ONE surface per tier (blocking / onboarding / attention / ambient)
 *   - a higher tier suppresses AND actively hides a lower one
 *   - inside one tier, higher priority takes the slot (wall > cap panel)
 *   - a dismissed surface respects a cooldown window
 *   - FAIL OPEN: an unknown id, a broken governor or blocked storage must never
 *     hide a real message (Launch Bible §5 "NEVER GO SILENT")
 *   - every floating surface actually calls the governor, and the governor is
 *     loaded BEFORE its consumers in index.html
 */

function fakeStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _dump: () => m,
  };
}

beforeEach(() => {
  G.reset();
  G.setStorage(fakeStore());
});

// ── Tier arbitration ────────────────────────────────────────────────────────
describe("P1 governor — tier arbitration", () => {
  it("T1. grants the first blocking surface", () => {
    const v = G.request("deep-task-wall");
    expect(v.granted).toBe(true);
    expect(v.reason).toBe("granted");
  });

  it("T2. a blocking surface hides an ambient one (meter cannot sit under the wall)", () => {
    let meterHidden = false;
    G.register("deep-task-meter", { hide: () => (meterHidden = true) });
    expect(G.request("deep-task-meter").granted).toBe(true);
    expect(G.current().map((s) => s.id)).toEqual(["deep-task-meter"]);

    const v = G.request("deep-task-wall");
    expect(v.granted).toBe(true);
    expect(meterHidden).toBe(true);
    expect(v.suppressed).toContain("deep-task-meter");
    expect(G.current().map((s) => s.id)).toEqual(["deep-task-wall"]);
  });

  it("T3. a blocking surface hides an attention surface (nudge cannot sit under the wall)", () => {
    let nudgeHidden = false;
    G.register("deep-task-nudge", { hide: () => (nudgeHidden = true) });
    G.request("deep-task-nudge");
    const v = G.request("deep-task-cap");
    expect(v.granted).toBe(true);
    expect(nudgeHidden).toBe(true);
    expect(G.current().map((s) => s.id)).toEqual(["deep-task-cap"]);
  });

  it("T4. a lower tier CANNOT appear while a higher one owns the screen", () => {
    G.request("deep-task-wall");
    const v = G.request("deep-task-nudge");
    expect(v.granted).toBe(false);
    expect(v.reason).toBe("suppressed-by:deep-task-wall");
  });

  it("T5. same tier, higher priority takes the slot (wall 100 replaces cap 90)", () => {
    let capHidden = false;
    G.register("deep-task-cap", { hide: () => (capHidden = true) });
    G.request("deep-task-cap");

    const v = G.request("deep-task-wall");
    expect(v.granted).toBe(true);
    expect(capHidden).toBe(true);
    expect(G.highest()).toBe("deep-task-wall");
    expect(G.current().map((s) => s.id)).toEqual(["deep-task-wall"]);
  });

  it("T6. same tier, LOWER priority is denied (cap cannot displace the wall)", () => {
    G.request("deep-task-wall");
    const v = G.request("deep-task-cap");
    expect(v.granted).toBe(false);
    expect(v.reason).toBe("tier-occupied:deep-task-wall");
    expect(G.highest()).toBe("deep-task-wall");
  });

  it("T7. release() frees the slot so the next surface may speak", () => {
    G.request("deep-task-wall");
    expect(G.isSuppressed(G.TIER.attention)).toBe(true);
    G.release("deep-task-wall");
    expect(G.isSuppressed(G.TIER.attention)).toBe(false);
    expect(G.request("deep-task-nudge").granted).toBe(true);
  });

  it("T8. only ONE surface per tier is ever visible", () => {
    G.request("deep-task-wall");
    G.request("deep-task-cap"); // denied
    const visible = G.current();
    expect(visible.length).toBe(1);
    expect(visible[0].id).toBe("deep-task-wall");
  });
});

// ── Cooldown ledger ────────────────────────────────────────────────────────
describe("P1 governor — cooldown (no nagging)", () => {
  it("C1. markSeen blocks the same surface inside the window", () => {
    G.markSeen("deep-task-nudge", 60_000);
    const v = G.request("deep-task-nudge");
    expect(v.granted).toBe(false);
    expect(v.reason).toBe("cooldown");
  });

  it("C2. seenRecently is true inside the window, false after clearSeen", () => {
    G.markSeen("deep-task-nudge", 60_000);
    expect(G.seenRecently("deep-task-nudge")).toBe(true);
    G.clearSeen("deep-task-nudge");
    expect(G.seenRecently("deep-task-nudge")).toBe(false);
    expect(G.request("deep-task-nudge").granted).toBe(true);
  });

  it("C3. an INVALID ttl falls back to the default window (a typo must not disable cooldown)", () => {
    // Deliberate safety rule: markSeen(id, 0) or (id, -1) must NOT create a
    // useless instant-expiry that silently turns the anti-nag guard off.
    G.markSeen("deep-task-nudge", 0);
    expect(G.seenRecently("deep-task-nudge")).toBe(true);
    G.clearSeen("deep-task-nudge");

    G.markSeen("deep-task-cap", -1);
    expect(G.seenRecently("deep-task-cap")).toBe(true);
  });

  it("C3b. a GENUINELY expired timestamp does not block", () => {
    // White-box on purpose: the storage key IS the persistence contract, so a
    // future refactor that stops honouring a stored past timestamp trips here.
    const store = fakeStore();
    G.setStorage(store);
    store.setItem("yoy-gov-seen:deep-task-nudge", String(Date.now() - 60_000));

    expect(G.seenRecently("deep-task-nudge")).toBe(false);
    expect(G.request("deep-task-nudge").granted).toBe(true);
  });

  it("C4. a surface with no markSeen is never blocked by cooldown", () => {
    expect(G.seenRecently("deep-task-wall")).toBe(false);
    expect(G.request("deep-task-wall").granted).toBe(true);
  });
});

// ── Fail open (Bible §5 NEVER GO SILENT) ───────────────────────────────────
describe("P1 governor — fail open, never silent", () => {
  it("F1. an unregistered id is GRANTED (a typo must not mute a surface)", () => {
    const v = G.request("some-future-surface-not-yet-registered");
    expect(v.granted).toBe(true);
    expect(v.reason).toBe("unregistered");
  });

  it("F2. an empty id is granted, never throws", () => {
    expect(() => G.request("")).not.toThrow();
    expect(G.request("").granted).toBe(true);
  });

  it("F3. garbage input never throws", () => {
    expect(() => G.request(null)).not.toThrow();
    expect(() => G.request(undefined)).not.toThrow();
    expect(() => G.request(12345)).not.toThrow();
    expect(() => G.register(null)).not.toThrow();
    expect(() => G.release(null)).not.toThrow();
  });

  it("F4. no storage backend at all still arbitrates (private mode)", () => {
    G.setStorage(null);
    G.reset();
    expect(G.request("deep-task-wall").granted).toBe(true);
    G.markSeen("deep-task-nudge", 60_000);
    expect(G.request("deep-task-nudge").granted).toBe(false);
  });

  it("F5. a throwing hide hook still frees the slot", () => {
    G.register("deep-task-meter", {
      hide: () => {
        throw new Error("boom");
      },
    });
    G.request("deep-task-meter");
    const v = G.request("deep-task-wall");
    expect(v.granted).toBe(true);
    expect(G.current().map((s) => s.id)).toEqual(["deep-task-wall"]);
  });

  it("F6. snapshot() reports the canonical registry", () => {
    const snap = G.snapshot();
    expect(snap.surfaces).toContain("deep-task-wall");
    expect(snap.surfaces).toContain("deep-task-cap");
    expect(snap.tier.blocking).toBeGreaterThan(snap.tier.attention);
    expect(snap.tier.attention).toBeGreaterThan(snap.tier.ambient);
  });
});

// ── Wiring: every surface must actually consult the governor ───────────────
describe("P1 governor — wiring", () => {
  const SURFACES = [
    ["entitlement-meter.js", "deep-task-wall"],
    ["entitlement-meter-view.js", "deep-task-cap"],
    ["entitlement-nudge.js", "deep-task-nudge"],
    ["referral-milestone-celebration.js", "referral-celebration"],
    ["entitlement-meter.js", "deep-task-meter"],
    ["signup-offer.js", "signup-offer"],
    ["channel-parity-notice.js", "channel-parity-notice"],
  ];

  for (const [file, id] of SURFACES) {
    it("W1. " + file + " requests '" + id + "' before painting", () => {
      const src = fs.readFileSync(path.join(RENDERER, file), "utf8");
      expect(src).toContain("YOYNotificationGovernor");
      expect(src).toContain('"' + id + '"');
    });
  }

  it("W2. every blocking/attention surface also RELEASES its slot", () => {
    const releases = [
      ["entitlement-meter.js", 'release("deep-task-wall")'],
      ["entitlement-meter-view.js", 'release("deep-task-cap")'],
      ["entitlement-nudge.js", 'release("deep-task-nudge")'],
      ["entitlement-meter.js", 'release("deep-task-meter")'],
      ["signup-offer.js", 'release("signup-offer")'],
    ];
    for (const [file, needle] of releases) {
      const src = fs.readFileSync(path.join(RENDERER, file), "utf8");
      expect(src, file + " must release " + needle).toContain(needle);
    }
  });

  it("W3. index.html loads the governor BEFORE every consumer", () => {
    const html = fs.readFileSync(INDEX_HTML, "utf8");
    const govAt = html.indexOf('src="js/notification-governor.js"');
    expect(govAt).toBeGreaterThan(-1);

    for (const consumer of [
      'src="js/entitlement-meter-normalise.js"',
      'src="js/entitlement-meter-view.js"',
      'src="js/entitlement-meter.js"',
      'src="js/entitlement-nudge.js"',
    ]) {
      const at = html.indexOf(consumer);
      expect(at, consumer + " must load after the governor").toBeGreaterThan(govAt);
    }
  });

  it("W4. the governor never appends to document.body (W152 rule)", () => {
    const src = fs.readFileSync(path.join(RENDERER, "notification-governor.js"), "utf8");
    expect(src).not.toMatch(/body\.appendChild/);
    expect(src).not.toMatch(/document\.body\s*=/);
  });

  it("W5. the wall restores the suppressed meter instead of leaving the screen silent", () => {
    const src = fs.readFileSync(path.join(RENDERER, "entitlement-meter.js"), "utf8");
    // the ambient pill remembers what it was asked to paint ...
    expect(src).toContain("lastMeterRaw");
    expect(src).toContain("function repaintMeter");
    // ... and the blocking surface's exit re-paints it (Launch Bible §5).
    expect(src).toMatch(/repaintMeter\(d\);\s*\n  \}/);
  });

  it("W6. a suppressed parity notice degrades to the chat log (never dropped)", () => {
    const src = fs.readFileSync(path.join(RENDERER, "channel-parity-notice.js"), "utf8");
    expect(src).toContain("YOYNotificationGovernor");
    expect(src).toContain('"channel-parity-notice"');
    // information must survive a denial
    expect(src).toContain('log("notice: " + text)');
  });

  it("W7. EVERY registry surface consults the governor (no ungoverned floaters)", () => {
    const ids = G.snapshot().surfaces;
    // [2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26] 8 -> 7: the
    // "first-run-welcome" surface was deleted with the card, so it has no consumer to look for either.
    expect(ids.length).toBe(7);

    const files = fs.readdirSync(RENDERER).filter((f) => f.endsWith(".js") && f !== "notification-governor.js");
    const corpus = files.map((f) => fs.readFileSync(path.join(RENDERER, f), "utf8")).join("\n");

    for (const id of ids) {
      expect(corpus, "no consumer requests '" + id + "'").toContain('"' + id + '"');
    }
  });
});
