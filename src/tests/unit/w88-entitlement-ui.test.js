import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ui = require("../../renderer/js/entitlement-meter.js");

const UI_SRC = path.join(__dirname, "../../renderer/js/entitlement-meter.js");
const PRELOAD_SRC = path.join(__dirname, "../../preload.js");
const INDEX_HTML = path.join(__dirname, "../../renderer/index.html");

/**
 * W88 — WALL + METER UI contract (Launch Bible v2.0 §4 + §5).
 *
 * These tests pin the two things Boss cares about most:
 *   1. The UI NEVER goes silent at the limit (three choices, always).
 *   2. The UI adds NO pricing logic of its own (display only).
 */
describe("W88 deep-task meter (persistent 'today 3/5')", () => {
  it("renders the persistent pill exactly as the Bible specifies", () => {
    expect(ui.formatMeterText({ used: 3, limit: 5 })).toBe("今日 3/5");
  });

  it("signals the last remaining task before the wall appears", () => {
    const m = ui.normaliseMeter({ used: 4, limit: 5 });
    expect(m.warn).toBe(true);
    expect(m.exhausted).toBe(false);
    expect(m.remaining).toBe(1);
    expect(m.state).toBe("warn");
    expect(ui.formatMeterText(m)).toContain("剩最後 1 個");
  });

  it("signals exhaustion in words, never colour alone", () => {
    const m = ui.normaliseMeter({ used: 5, limit: 5 });
    expect(m.exhausted).toBe(true);
    expect(m.state).toBe("exhausted");
    expect(ui.formatMeterText(m)).toBe("今日 5/5 · 已用完");
  });

  it("hides rather than guessing when the gate supplies no quota", () => {
    expect(ui.normaliseMeter(null).visible).toBe(false);
    expect(ui.normaliseMeter({}).visible).toBe(false);
    expect(ui.normaliseMeter({ used: 3 }).visible).toBe(false);
    expect(ui.formatMeterText({ used: 3 })).toBe("");
  });

  it("hides when the gate marks the user unlimited (Pro / bonus window)", () => {
    expect(ui.normaliseMeter({ used: 3, limit: 5, visible: false }).state).toBe("hidden");
  });

  it("clamps an over-counted ledger instead of showing 7/5", () => {
    const m = ui.normaliseMeter({ used: 7, limit: 5 });
    expect(m.used).toBe(5);
    expect(m.remaining).toBe(0);
    expect(m.exhausted).toBe(true);
  });
});

describe("W88 THE WALL — never silent (Bible §5)", () => {
  it("produces all three choices even from an EMPTY payload", () => {
    const wall = ui.normaliseWallNotice({});
    expect(wall.options).toHaveLength(3);
    expect(wall.actions).toEqual(["teach", "trial", "refer"]);
  });

  it("produces all three choices even from a garbage payload", () => {
    const wall = ui.normaliseWallNotice(null);
    expect(wall.options).toHaveLength(3);
    expect(wall.message.length).toBeGreaterThan(20);
  });

  it("never returns an empty message — a mute wall reads as broken", () => {
    for (const payload of [{}, null, undefined, { message: "   " }, { message: 42 }]) {
      const wall = ui.normaliseWallNotice(payload);
      expect(typeof wall.message).toBe("string");
      expect(wall.message.trim().length).toBeGreaterThan(0);
    }
  });

  it("teaches the manual route in the message itself (option a)", () => {
    const wall = ui.normaliseWallNotice({});
    expect(wall.message).toContain("(a)");
    expect(wall.message).toContain("(b)");
    expect(wall.message).toContain("(c)");
  });

  it("backfills whichever choice the main process omitted", () => {
    const wall = ui.normaliseWallNotice({
      used: 5,
      limit: 5,
      options: [{ id: "trial", label: "開 Pro 免費試用", requiresCard: true }],
    });
    expect(wall.actions).toEqual(["teach", "trial", "refer"]);
    expect(wall.options.find((o) => o.id === "trial").label).toBe("開 Pro 免費試用");
  });

  it("keeps the gate's own labels when supplied (UI does not rewrite copy)", () => {
    const wall = ui.normaliseWallNotice({
      message: "GATE_MESSAGE",
      options: [
        { id: "teach", label: "免費教我手動做" },
        { id: "trial", label: "開 Pro 30 日免費試用", requiresCard: true },
        { id: "refer", label: "推薦朋友，即刻 +14 日" },
      ],
    });
    expect(wall.message).toBe("GATE_MESSAGE");
    expect(wall.options[1].label).toBe("開 Pro 30 日免費試用");
    expect(wall.options[1].requiresCard).toBe(true);
  });

  it("discards unknown option ids instead of rendering a dead button", () => {
    const wall = ui.normaliseWallNotice({
      options: [{ id: "team-upgrade" }, { id: "refer" }],
    });
    expect(wall.actions).not.toContain("team-upgrade");
    expect(wall.actions).toEqual(["teach", "trial", "refer"]);
  });

  it("falls back to teaching when an action id is unrecognised", () => {
    expect(ui.dispatchWallAction("team-upgrade", null).action).toBe("teach");
  });

  it("carries the reset hint through when the gate sends one", () => {
    expect(ui.normaliseWallNotice({ resetAt: "00:00" }).resetAt).toBe("00:00");
    expect(ui.normaliseWallNotice({}).resetAt).toBeNull();
  });
});

describe("W88 referral share text (Bible §6 — both sides get 14 days)", () => {
  it("builds a share link from the code alone (zero typing for the friend)", () => {
    const text = ui.referralShareText("a7x9");
    expect(text).toContain("https://yoy.ai/r/A7X9");
    expect(text).toContain("14 日");
  });

  it("returns empty for a missing code instead of a broken link", () => {
    expect(ui.referralShareText("")).toBe("");
    expect(ui.referralShareText(null)).toBe("");
    expect(ui.referralShareText(undefined)).toBe("");
  });

  it("respects a custom base URL without doubling slashes", () => {
    expect(ui.referralShareText("ZZ99", "https://staging.yoy.ai/r/")).toContain("https://staging.yoy.ai/r/ZZ99");
  });
});

describe("W88 UI stays DISPLAY ONLY — no pricing logic leaks in", () => {
  const src = fs.readFileSync(UI_SRC, "utf8");

  it("hardcodes no price of any kind", () => {
    expect(src).not.toMatch(/\$\s?29\b/);
    expect(src).not.toMatch(/\$\s?290\b/);
    expect(src).not.toMatch(/\b2900\b/);
  });

  it("hardcodes no quota constant — the limit comes from the gate", () => {
    expect(src).not.toMatch(/DAILY_LIMIT\s*=\s*5/);
    expect(src).not.toMatch(/FREE_DAILY\s*=\s*5/);
  });

  it("never mentions a Team tier (Bible §2: do not build yet)", () => {
    expect(src).not.toMatch(/Team\s*tier/i);
  });

  it("subscribes to the meter push the executor already emits", () => {
    expect(src).toContain("onEntitlementMeter");
    expect(src).toContain("entitlement-meter");
  });
});

describe("W88 renderer wiring is present (no silent product)", () => {
  it("preload exposes the meter + wall + referral bridges", () => {
    const preload = fs.readFileSync(PRELOAD_SRC, "utf8");
    expect(preload).toContain("onEntitlementMeter");
    expect(preload).toContain("getEntitlementMeter");
    expect(preload).toContain("getEntitlementWall");
    expect(preload).toContain("getEntitlementReferral");
  });

  it("index.html loads the meter module and its stylesheet", () => {
    const html = fs.readFileSync(INDEX_HTML, "utf8");
    expect(html).toContain("js/entitlement-meter.js");
    expect(html).toContain("css/entitlement-meter.css");
  });
});
