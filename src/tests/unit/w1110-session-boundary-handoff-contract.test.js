/**
 * W1110-A34 — Session Boundary handoff contract pin
 *
 * Pins the *contract* of src/runtime/ame/session-boundary.js, which the G7
 * suite left open. Five real defects were reproduced against the pre-fix code:
 *
 *   D1  formatHandoff() threw `TypeError: Cannot read properties of undefined
 *       (reading 'done')` for any note lacking `progress` — and the note is
 *       produced from a durable ledger / re-read handoff.json, so a partial or
 *       older-schema note crashes the very path that renders the next session's
 *       prompt (i.e. the handoff itself is lost).
 *   D2  A wall-clock budget supplied as a numeric string (env / JSON config)
 *       was silently dropped: Number.isFinite("1800000") === false, so a 1h run
 *       against a 30-min cap reported "within budget" and never handed off.
 *   D3  maxWallClockMs: 0 was treated as "already exhausted" (0 >= 0) and forced
 *       an immediate hard handoff instead of meaning "no cap".
 *   D4  windowTokens: 0 with usedTokens > 0 produced usage 0 and the reason
 *       "within budget" — a silent lie: usage was never measured.
 *   D5  Non-finite usedTokens produced usage 0 with the same false claim.
 *
 * Fix keeps every existing signature and every existing green assertion; it only
 * adds tolerance (coercion + guards) and an additive `usageKnown` flag.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const S = require("../../runtime/ame/session-boundary.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-a34-"));
});
afterEach(() => {
  rmTmpDir(root);
});

const PARTIAL_NOTE = {
  missionId: "m-1",
  objective: "ship the thing",
  planVersion: 1,
  reason: "context ≥ 75%",
  level: "warn",
  resumeFrom: null,
};

describe("A34 D1 — formatHandoff must survive a partial / older-schema note", () => {
  it("A34-1 does not throw when `progress` is absent (pre-fix: TypeError)", () => {
    let md;
    expect(() => {
      md = S.formatHandoff(PARTIAL_NOTE);
    }).not.toThrow();
    expect(md).toMatch(/AME Handoff/);
    expect(md).toMatch(/\*\*Objective:\*\*\s*ship the thing/);
    // honest placeholder, not "undefined/undefined done"
    expect(md).toMatch(/\*\*Progress:\*\*/);
    expect(md).not.toMatch(/undefined/);
  });

  it("A34-2 does not throw when `progress.total` is absent", () => {
    let md;
    expect(() => {
      md = S.formatHandoff({ ...PARTIAL_NOTE, progress: { done: 3 } });
    }).not.toThrow();
    expect(md).toMatch(/3/);
    expect(md).not.toMatch(/undefined/);
  });

  it("A34-3 does not throw when parked/blocked/awaitingReview are not arrays", () => {
    const junk = {
      ...PARTIAL_NOTE,
      progress: { done: 1, total: 4 },
      parked: "u2",
      blocked: { a: 1 },
      awaitingReview: 7,
    };
    expect(() => S.formatHandoff(junk)).not.toThrow();
  });

  it("A34-4 still renders the full note exactly as before (no regression)", () => {
    const full = {
      ...PARTIAL_NOTE,
      progress: { done: 2, total: 5 },
      planVersion: 3,
      resumeFrom: { unitId: "u3" },
      next: { id: "u3", title: "do it" },
      parked: ["u4"],
      blocked: ["u5"],
      awaitingReview: ["u6"],
    };
    const md = S.formatHandoff(full);
    expect(md).toContain("**Progress:** 2/5 done (plan v3)");
    expect(md).toContain("**Resume at:** u3");
    expect(md).toContain("**Next runnable:** u3 — do it");
    expect(md).toContain("**Parked:** u4");
    expect(md).toContain("**Blocked:** u5");
    expect(md).toContain("**Awaiting review:** u6");
  });
});

describe("A34 D2/D3 — wall-clock budget must be honoured whenever it is a real number", () => {
  it("A34-5 numeric-string budget is enforced (pre-fix: silently ignored)", () => {
    const d = S.shouldHandoff({ usedTokens: 1, windowTokens: 1000000, elapsedMs: 3600000, maxWallClockMs: "1800000" });
    expect(d.shouldHandoff).toBe(true);
    expect(d.level).toBe("hard");
    expect(d.reason).toMatch(/wall-clock/);
  });

  it("A34-6 numeric-string elapsed is enforced", () => {
    const d = S.shouldHandoff({ usedTokens: 1, windowTokens: 1000000, elapsedMs: "3600000", maxWallClockMs: 1800000 });
    expect(d.shouldHandoff).toBe(true);
    expect(d.reason).toMatch(/wall-clock/);
  });

  it("A34-7 maxWallClockMs: 0 means NO cap, not 'instantly exhausted'", () => {
    const d = S.shouldHandoff({ usedTokens: 10, windowTokens: 1000, elapsedMs: 0, maxWallClockMs: 0 });
    expect(d.shouldHandoff).toBe(false);
    expect(d.reason).not.toMatch(/wall-clock/);
  });

  it("A34-8 real numbers behave as before (no regression)", () => {
    expect(
      S.shouldHandoff({ usedTokens: 1, windowTokens: 1000, elapsedMs: 100, maxWallClockMs: 1000 }).shouldHandoff,
    ).toBe(false);
    const over = S.shouldHandoff({ usedTokens: 1, windowTokens: 1000, elapsedMs: 1000, maxWallClockMs: 1000 });
    expect(over.shouldHandoff).toBe(true);
    expect(over.reason).toMatch(/wall-clock/);
  });
});

describe("A34 D4/D5 — unmeasured context must not be reported as 'within budget'", () => {
  it("A34-9 windowTokens: 0 is flagged unknown, never 'within budget'", () => {
    // C978 re-pin: the [W1110 fail-closed 2026-11-11] decision (session-boundary.js,
    // narrowed branch: !windowKnown && used>0) means tokens-in-play with an unknown
    // window now handoffs CLOSED — overflow is fatal, a checkpoint is cheap. The old
    // expectation (shouldHandoff=false) pinned the pre-fail-closed fail-open shape.
    const d = S.shouldHandoff({ usedTokens: 900000, windowTokens: 0 });
    expect(d.shouldHandoff).toBe(true);
    expect(d.level).toBe("warn");
    expect(d.usageKnown).toBe(false);
    expect(d.reason).not.toMatch(/within budget/);
    expect(d.reason).toMatch(/unknown/i);
    expect(d.reason).toMatch(/fail-closed/);
  });

  it("A34-10 non-finite usedTokens is flagged unknown", () => {
    const d = S.shouldHandoff({ usedTokens: "abc", windowTokens: 1000 });
    expect(d.usageKnown).toBe(false);
    expect(d.reason).not.toMatch(/within budget/);
  });

  it("A34-11 measured usage sets usageKnown true and keeps 65/75/85 thresholds", () => {
    const ok = S.shouldHandoff({ usedTokens: 100, windowTokens: 1000 });
    expect(ok.usageKnown).toBe(true);
    expect(ok.level).toBe("ok");
    expect(S.shouldHandoff({ usedTokens: 650, windowTokens: 1000 }).level).toBe("soft");
    expect(S.shouldHandoff({ usedTokens: 750, windowTokens: 1000 }).level).toBe("warn");
    expect(S.shouldHandoff({ usedTokens: 850, windowTokens: 1000 }).level).toBe("hard");
  });
});

describe("A34 — persist → re-read round trip (the real production path)", () => {
  it("A34-12 checkpoint writes handoff.json that formats cleanly after a JSON round trip", () => {
    const dir = path.join(root, "m1");
    const store = new MissionStore({ dir, id: "m1" });
    store.create({ objective: "ship the thing", plan: [{ id: "u1", title: "do it" }] });

    const r = S.checkpoint(store, { usedTokens: 900, windowTokens: 1000 });
    expect(r.decision.shouldHandoff).toBe(true);
    expect(r.handoffPath).toBeTruthy();

    const raw = JSON.parse(fs.readFileSync(path.join(dir, "handoff.json"), "utf8"));
    // simulate an older/partial persisted note losing `progress`
    delete raw.progress;
    let md;
    expect(() => {
      md = S.formatHandoff(raw);
    }).not.toThrow();
    expect(md).toMatch(/AME Handoff/);
  });
});
