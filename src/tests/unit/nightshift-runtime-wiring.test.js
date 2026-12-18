/**
 * NightShift Runtime Wiring — unit tests (U1, mission m-mvwmqblg)
 *
 * Covers:
 *  - installNightShift: non-fatal install, agent API exposure, no-throw on bad input
 *  - nightShiftChatHook: T1 goodnight offer, confirm/decline replies, never-throw
 *  - scanOutstandingWork: AME ledger units + TODO extraction
 *  - lazy run worker: LOCKED when no runner, delegates when runner exists
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);

// Single owner for the async settle delay (was 5 hand-copied 10/30ms literals).
const settle = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const {
  installNightShift,
  _resetForTests,
  nightShiftChatHook,
  scanOutstandingWork,
  getNightShiftSingleton,
  _re,
} = require("../../runtime/nightshift/runtime-wiring");

describe("NightShift runtime wiring", () => {
  let tmp;
  let agent;
  let EveningNow;

  // ── single owners for the fixture shapes ─────────────────────────────────
  // Was: 5 hand-copied unit literals + 4 hand-copied install scaffolds + 3
  // hand-copied "goodnight trigger → settle" pairs. Editing one copy left the
  // rest silently stale, and no assertion could see the drift.
  const GOODNIGHT = "爸爸我去瞓覺啦";
  const unit = (title = "U1") => ({ title, semanticKey: "ns:t:u1" });
  // Standard wiring: one scanned unit + a fixed evening clock.
  const wired = (units = [unit()]) => installNightShift(agent, { scan: () => units, now: EveningNow });
  // Fire the goodnight trigger and flush the async offer. Returns the notify
  // mock so every caller keeps its own exact call-count assertion.
  const goodnightOffer = async () => {
    nightShiftChatHook(GOODNIGHT);
    await settle();
    return agent._notify;
  };

  beforeEach(() => {
    _resetForTests();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ns-wiring-"));
    agent = {
      _dataDir: tmp,
      _notify: vi.fn(),
      _missionRunner: null,
    };
    EveningNow = () => new Date("2026-11-01T21:30:00");
  });

  afterEach(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      // Only report path for a failed teardown; bounded so it cannot flood.
      console.error(`[ns-wiring] tmp teardown failed: ${String(e).slice(0, 200)}`);
    }
  });

  test("installNightShift creates facade + exposes agent API (non-fatal)", () => {
    const facade = installNightShift(agent);
    expect(facade).toBeTruthy();
    expect(typeof agent.nightShiftOffer).toBe("function");
    expect(typeof agent.nightShiftDecline).toBe("function");
    expect(typeof agent.nightShiftConfirm).toBe("function");
    expect(typeof agent.nightShiftDaybreak).toBe("function");
    // singleton identity
    expect(installNightShift(agent)).toBe(facade);
  });

  test("installNightShift returns null (no throw) when agent has no dataDir", () => {
    expect(installNightShift({ _notify: () => {} })).toBeNull();
    expect(installNightShift(null)).toBeNull();
  });

  test("no dataDir install failure does not corrupt singleton state", () => {
    const first = installNightShift(agent);
    expect(first).toBeTruthy();
    // second install with a broken agent returns the SAME singleton, not null
    expect(installNightShift({})).toBe(first);
  });

  test("T1 goodnight triggers offer via agent notify (proactive)", async () => {
    wired([unit("U1 test unit")]);
    const notify = await goodnightOffer();
    expect(notify).toHaveBeenCalledTimes(1);
    const msg = notify.mock.calls[0][0];
    expect(msg).toContain("NightShift");
    expect(msg).toContain("U1 test unit");
  });

  test("decline reply mutes proactive offers until morning", async () => {
    wired();
    const notify = await goodnightOffer();
    expect(notify).toHaveBeenCalledTimes(1);

    nightShiftChatHook("唔使");
    // second goodnight offer within the same night must be muted
    nightShiftChatHook("晚安");
    await settle();
    expect(notify).toHaveBeenCalledTimes(1); // no second offer
  });

  test("confirm reply arms the mission and returns missionId", async () => {
    wired();
    await goodnightOffer();

    nightShiftChatHook("通宵開工");
    await settle(30);
    // Confirm materialises the mission ledger under workspace/missions (ns-*)
    const missionsDir = path.join(tmp, "workspace", "missions");
    const dirs = fs.readdirSync(missionsDir).filter((d) => d.startsWith("ns-"));
    expect(dirs.length).toBeGreaterThan(0);
  });

  test("chat hook never throws on garbage / null / huge input", () => {
    installNightShift(agent);
    expect(() => nightShiftChatHook(null)).not.toThrow();
    expect(() => nightShiftChatHook(undefined)).not.toThrow();
    expect(() => nightShiftChatHook("x".repeat(501))).not.toThrow();
    expect(() => nightShiftChatHook("normal chat")).not.toThrow();
    // no singleton at all — also fine
    expect(() => nightShiftChatHook("晚安")).not.toThrow();
  });

  test("regex vocabulary: goodnight CN/EN, decline, confirm", () => {
    expect(_re.GOODNIGHT_RE.test("爸爸人我瞓覺啦")).toBe(true);
    expect(_re.GOODNIGHT_RE.test("good night")).toBe(true);
    expect(_re.GOODNIGHT_RE.test("goodnight")).toBe(true);
    expect(_re.GOODNIGHT_RE.test("hello world")).toBe(false);
    expect(_re.DECLINE_RE.test("唔使")).toBe(true);
    expect(_re.DECLINE_RE.test("唔使喇")).toBe(true);
    expect(_re.DECLINE_RE.test("not tonight.")).toBe(true);
    expect(_re.DECLINE_RE.test("唔使喇唔該幫我set")).toBe(false); // must NOT match long sentences
    expect(_re.CONFIRM_RE.test("通宵開工")).toBe(true);
  });

  test("scanOutstandingWork reads AME ledgers + TODO trackers", () => {
    const projects = path.join(tmp, "projects");
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(
      path.join(projects, "ledger.md"),
      [
        "### U1 — done unit ✅",
        "### U2 — pending unit ⬜",
        "### U3 — in-progress 🔄",
        "- [ ] finish the installer pipeline",
        "- [x] already done item",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(projects, "notes.md"), "no markers here");
    const items = scanOutstandingWork(projects);
    const keys = items.map((i) => i.semanticKey);
    expect(keys).toContain("ns:ledger.md:U2"); // ⬜ only
    expect(keys.some((k) => k.startsWith("ns:ledger.md:todo:"))).toBe(true);
    expect(keys).not.toContain("ns:ledger.md:U1"); // ✅ excluded
    expect(keys).not.toContain("ns:ledger.md:U3"); // 🔄 excluded
  });

  test("lazy run worker: LOCKED when no runner, delegates when runner exists", async () => {
    // No clock override on purpose: this path must not depend on an evening date.
    installNightShift(agent, { scan: () => [unit()] });
    const facade = getNightShiftSingleton();
    // arm a mission manually through the confirm path
    const plan = {
      objective: "test plan",
      units: [unit()],
      ok: true,
      source: "nightshift",
    };
    facade.confirm(plan);
    const outNoRunner = await facade.runAll();
    expect(outNoRunner.ran).toBe(true);
    // no runner → worker LOCKED → scheduler parks unit → chain stops cleanly
    expect(JSON.stringify(outNoRunner.log || [])).toContain("stop-deadend");
    expect(JSON.stringify(outNoRunner.log || [])).toContain("parked");

    agent._missionRunner = vi.fn(() => Promise.resolve({ status: "COMPLETE", result: "ok" }));
    // new night → new mission
    const facade2 = getNightShiftSingleton();
    const st = facade2._state();
    st.activeMissionId = undefined;
    facade2.confirm(plan);
    await facade2.runAll();
    expect(agent._missionRunner).toHaveBeenCalled();
  });
});
