/**
 * W1109 pin — PreferenceConsolidator silent-catch observability
 * Contract: 5 previously-swallowed failure paths now leave a [PrefConsolidator]
 * console.warn trail; zero control-flow change (recovery + fail-open returns
 * are byte-identical). Hermetic: mkdtemp only, no real dataDir.
 */
const { describe, test, expect, beforeEach, afterEach } = globalThis;
const fs = require("fs");
const path = require("path");
const os = require("os");
const PreferenceConsolidator = require("../../runtime/sdk/memory/PreferenceConsolidator");

let tmp, warns, _origWarn;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w1109-pc-"));
  warns = [];
  _origWarn = console.warn;
  console.warn = (...a) => {
    warns.push(a.map(String).join(" "));
  };
});
afterEach(() => {
  console.warn = _origWarn;
  try {
    fs.chmodSync(path.join(tmp, "workspace"), 0o755);
  } catch (e) {
    console.warn(`[w1109-pc] tmp chmod restore failed: ${String((e && e.message) || e).slice(0, 200)}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const prefPath = (d) => path.join(d, "workspace", "user-preferences.json");
const tagged = () => warns.filter((w) => w.includes("[PrefConsolidator]"));

describe("W1109 — silent-catch trails (zero control-flow change)", () => {
  test("1. corrupt state file: warn trail + quarantine + fresh-state recovery", () => {
    fs.mkdirSync(path.join(tmp, "workspace"), { recursive: true });
    fs.writeFileSync(prefPath(tmp), "{NOT-JSON", "utf8");
    const pc = new PreferenceConsolidator(tmp);
    const r = pc.observe("我喜歡用深色模式"); // fresh state → unconfirmed → null
    expect(r).toBeNull();
    // re-anchor 2026-11-11: LaneB warn-once vocabulary — "corrupt user-preferences.json"
    // (was "state file corrupt" pre-LaneB; same quarantine + fresh-state contract)
    expect(tagged().some((w) => w.includes("corrupt user-preferences.json"))).toBe(true);
    const quarantined = fs
      .readdirSync(path.join(tmp, "workspace"))
      .some((f) => f.startsWith("user-preferences.json.corrupt-"));
    expect(quarantined).toBe(true);
  });

  test("2. quarantine rename failure still recovers (warn trail, no throw)", () => {
    fs.mkdirSync(path.join(tmp, "workspace"), { recursive: true });
    fs.writeFileSync(prefPath(tmp), "{NOT-JSON", "utf8");
    fs.chmodSync(path.join(tmp, "workspace"), 0o500); // rename needs write on dir
    const pc = new PreferenceConsolidator(tmp);
    expect(() => pc.observe("我喜歡用深色模式")).not.toThrow();
    expect(tagged().some((w) => w.includes("quarantine rename failed"))).toBe(true);
  });

  test("3. withdrawal-only persist failure leaves DEEP-173-parity warn", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    expect(pc.observe("我喜歡用深色模式")).not.toBeNull(); // confirmed
    fs.chmodSync(path.join(tmp, "workspace"), 0o500); // persist now fails
    expect(() => pc.observe("唔再用深色模式")).not.toThrow(); // no new pref → L77 branch
    expect(tagged().some((w) => w.includes("persist after withdrawal failed"))).toBe(true);
  });

  test("4. observe persist failure: warn trail + fail-open null (no throw)", () => {
    fs.mkdirSync(path.join(tmp, "workspace"), { recursive: true });
    fs.chmodSync(path.join(tmp, "workspace"), 0o500); // tmp write fails
    const pc = new PreferenceConsolidator(tmp);
    const r = pc.observe("我喜歡用深色模式");
    expect(r).toBeNull();
    expect(tagged().some((w) => w.includes("observe persist failed"))).toBe(true);
  });

  test("5. workspace dir create failure leaves warn trail (existing-file collision)", () => {
    fs.writeFileSync(path.join(tmp, "workspace"), "i am a file", "utf8"); // mkdirSync target blocked
    const pc = new PreferenceConsolidator(tmp);
    expect(() => pc.observe("我喜歡用深色模式")).not.toThrow();
    // re-anchor 2026-11-11: LaneB warn-once vocabulary — "state dir unavailable"
    // (was "workspace dir create failed" pre-LaneB; same fail-open contract)
    expect(tagged().some((w) => w.includes("state dir unavailable"))).toBe(true);
  });

  test("6. healthy path: zero [PrefConsolidator] noise (no warn regression)", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    const c = pc.observe("我喜歡用深色模式");
    expect(c).not.toBeNull();
    expect(c.text).toContain("深色模式");
    expect(tagged().length).toBe(0);
  });

  test("7. withdrawal success path unaffected (persist succeeds, no warn)", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    const r = pc.observe("唔再用深色模式"); // withdrawal persisted OK
    expect(r).toBeNull();
    const state = JSON.parse(fs.readFileSync(prefPath(tmp), "utf8"));
    expect(state.confirmed.length).toBe(0);
    expect(tagged().length).toBe(0);
  });
});
