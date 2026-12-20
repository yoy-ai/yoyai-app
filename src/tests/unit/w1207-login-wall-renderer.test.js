// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";

/**
 * 14-day login wall — renderer trigger (Boss 2026-12-06 / relay 2026-12-07).
 *
 * The rule being pinned:
 *   - The card appears ONLY when main says ask:true. Nothing in the renderer
 *     decides by itself, and nothing computes a day-count here.
 *   - It is an ASK, never a wall: a blocking:true verdict is REFUSED, not shown.
 *   - Once per page load, however many times the boot hook re-runs.
 *   - Fail-soft: a missing / throwing / rejecting bridge is a quiet no-op.
 */

const mod = () => require("../../renderer/js/login-wall.js");

function mkBridge(verdict) {
  return { evaluateLoginWall: () => Promise.resolve(verdict) };
}

beforeEach(() => {
  mod()._reset();
});

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("login wall renderer trigger — the card follows main's verdict", () => {
  it("does NOT ask when main says no clock yet (app merely opened)", async () => {
    const shown = [];
    const r = await mod().check({
      bridge: mkBridge({ success: true, ask: false, blocking: false, reason: "no-clock" }),
      offer: { showLoginNudge: (c) => (shown.push(c), { rendered: true, reason: "shown" }) },
    });
    expect(r.asked).toBe(false);
    expect(r.reason).toBe("no-clock");
    expect(shown).toHaveLength(0);
  });

  it("does NOT ask while still inside the grace period", async () => {
    const shown = [];
    const r = await mod().check({
      bridge: mkBridge({ success: true, ask: false, blocking: false, reason: "in-grace", daysLeft: 6 }),
      offer: { showLoginNudge: (c) => (shown.push(c), { rendered: true, reason: "shown" }) },
    });
    expect(r.asked).toBe(false);
    expect(shown).toHaveLength(0);
  });

  it("asks after the grace period, showing main's sentence verbatim", async () => {
    const shown = [];
    const COPY = "你已經用咗 YOY 14 日喇。";
    const r = await mod().check({
      bridge: mkBridge({ success: true, ask: true, blocking: false, reason: "grace-over", copy: COPY }),
      offer: { showLoginNudge: (c) => (shown.push(c), { rendered: true, reason: "shown" }) },
    });
    expect(r.asked).toBe(true);
    expect(r.rendered).toBe(true);
    expect(shown).toEqual([COPY]);
  });

  it("REFUSES a blocking verdict — never a wall, even if main says so", async () => {
    const shown = [];
    const r = await mod().check({
      bridge: mkBridge({ success: true, ask: true, blocking: true, reason: "rogue", copy: "x" }),
      offer: { showLoginNudge: (c) => (shown.push(c), { rendered: true, reason: "shown" }) },
    });
    expect(r.asked).toBe(false);
    expect(r.reason).toBe("refused-blocking");
    expect(shown).toHaveLength(0);
  });

  it("asks only once per page load", async () => {
    const shown = [];
    const deps = {
      bridge: mkBridge({ success: true, ask: true, blocking: false, reason: "grace-over", copy: "hi" }),
      offer: { showLoginNudge: (c) => (shown.push(c), { rendered: true, reason: "shown" }) },
    };
    const first = await mod().check(deps);
    const second = await mod().check(deps);
    expect(first.asked).toBe(true);
    expect(second.asked).toBe(false);
    expect(second.reason).toBe("already-asked");
    expect(shown).toHaveLength(1);
  });
});

describe("login wall renderer trigger — fail-soft", () => {
  it("a missing bridge is a quiet no-op", async () => {
    const r = await mod().check({ bridge: null, offer: { showLoginNudge: () => ({ rendered: true }) } });
    expect(r.asked).toBe(false);
    expect(r.reason).toBe("bridge-missing");
  });

  it("a throwing bridge call never propagates", async () => {
    const r = await mod().check({
      bridge: {
        evaluateLoginWall: () => {
          throw new Error("ipc down");
        },
      },
      offer: { showLoginNudge: () => ({ rendered: true }) },
    });
    expect(r.asked).toBe(false);
    expect(r.reason).toContain("bridge-threw");
    expect(r.reason).toContain("ipc down");
  });

  it("a rejecting bridge promise never propagates", async () => {
    const r = await mod().check({
      bridge: { evaluateLoginWall: () => Promise.reject(new Error("renderer gone")) },
      offer: { showLoginNudge: () => ({ rendered: true }) },
    });
    expect(r.asked).toBe(false);
    expect(r.reason).toContain("bridge-rejected");
  });

  it("an unsuccessful verdict is a quiet no-op", async () => {
    const shown = [];
    const r = await mod().check({
      bridge: mkBridge({ success: false, ask: false, blocking: false, reason: "unavailable" }),
      offer: { showLoginNudge: (c) => (shown.push(c), { rendered: true }) },
    });
    expect(r.asked).toBe(false);
    expect(shown).toHaveLength(0);
  });

  it("a throwing card surface is reported, not propagated", async () => {
    const r = await mod().check({
      bridge: mkBridge({ success: true, ask: true, blocking: false, reason: "grace-over", copy: "hi" }),
      offer: {
        showLoginNudge: () => {
          throw new Error("dom gone");
        },
      },
    });
    expect(r.asked).toBe(true);
    expect(r.rendered).toBe(false);
    expect(r.reason).toContain("render-threw");
  });
});

describe("login wall renderer trigger — mounted in the shell", () => {
  it("is loaded by index.html right after the offer surface it borrows", () => {
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
    // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
    // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
    // added or removed. This test's assertions against index.html were re-run green in the same
    // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const html = fs.readFileSync(path.join(__dirname, "../../renderer/index.html"), "utf8");
    const offerAt = html.indexOf('src="js/signup-offer.js"');
    const wallAt = html.indexOf('src="js/login-wall.js"');
    expect(offerAt).toBeGreaterThan(-1);
    expect(wallAt).toBeGreaterThan(offerAt);
  });

  it("exposes itself on window for the boot hook", () => {
    expect(typeof mod().check).toBe("function");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
