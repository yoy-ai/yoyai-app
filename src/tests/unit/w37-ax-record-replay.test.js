import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const root = resolve(__dirname, "../../..");
const swift = readFileSync(resolve(root, "src/tools/a11y-helper/a11y-tree.swift"), "utf8");
const bridge = readFileSync(resolve(root, "src/tools/a11y-bridge.js"), "utf8");
const sdk =
  readFileSync(resolve(root, "src/runtime/sdk/tools.js"), "utf8") +
  ["tool-composition", "tool-groups", "tool-tables-agents", "tool-tables-tier"]
    .map((n) => readFileSync(resolve(root, "src/runtime/sdk/tools/" + n + ".js"), "utf8"))
    .join("");
const exec = readFileSync(resolve(root, "src/tool-handlers/a11y-tools.js"), "utf8");

describe("W37 AX action record/replay", () => {
  it("C1: swift record subcommand exists", () => {
    expect(swift).toContain('case "record":');
  });
  it("C2: AXObserver focus-change notification wired", () => {
    expect(swift).toContain("kAXFocusedUIElementChangedNotification");
    expect(swift).toContain("AXObserverAddNotification");
  });
  it("C3: value-diff poller (typing proxy) present", () => {
    expect(swift).toContain("value_changed");
  });
  it.skipIf(process.platform !== "darwin")("C4: compiled binary contains record", () => {
    const { execFileSync } = require("node:child_process");
    const out = execFileSync("strings", ["src/tools/a11y-helper/a11y-tree"], { timeout: 120000, cwd: root }).toString();
    const hits = out.split("\n").filter((l) => l.includes("rec_start")).length;
    expect(hits).toBeGreaterThan(0);
  });
  it("C5: bridge record() with duration clamp 1-300s", () => {
    expect(bridge).toContain("async record(seconds = 10)");
    expect(bridge).toContain("Math.min(Math.max(seconds, 1), 300)");
  });
  it("C6: bridge replay() danger-label skip list", () => {
    expect(bridge).toContain("const DANGER =");
    expect(bridge).toMatch(/delete\|remove\|trash\|purchase\|pay\|subscribe/);
  });
  it("C7: replay routes click vs type by value presence", () => {
    expect(bridge).toContain("value_changed");
    expect(bridge).toContain("await this.click(find.ref");
  });
  it("C8: SDK exposes a11y_record + a11y_replay in BOTH maps", () => {
    expect(sdk.split("a11y_record: a11yRecord").length - 1).toBeGreaterThanOrEqual(2);
    expect(sdk.split("a11y_replay: a11yReplay").length - 1).toBeGreaterThanOrEqual(2);
  });
  it("C9: executor methods registered", () => {
    expect(exec).toContain("_a11yRecord = async function");
    expect(exec).toContain("_a11yReplay = async function");
  });
  it("C10: record delegates via seconds clamp in executor", () => {
    expect(exec).toContain("Math.min(Math.max(Number(args && args.seconds) || 10, 1), 300)");
  });
});
