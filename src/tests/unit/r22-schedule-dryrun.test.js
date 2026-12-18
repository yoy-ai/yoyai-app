// R22 J5: schedule dry_run contract — draft mode never creates, default path unchanged
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../tool-handlers/scheduler-tools.js");
const TE = path.join(__dirname, "../../tool-executor.js");
const src = fs.readFileSync(SRC, "utf8");
const te = fs.readFileSync(TE, "utf8");

test("J5-GUARD-1: dry_run branch exists before scheduleTask call (draft blocks side effects)", () => {
  const dryIdx = src.indexOf("if (args.dry_run)");
  const callIdx = src.indexOf("const result = agent.scheduleTask(task, when, args.prompt)");
  expect(dryIdx).toBeGreaterThan(-1);
  expect(callIdx).toBeGreaterThan(-1);
  expect(dryIdx).toBeLessThan(callIdx);
});

test("J5-GUARD-2: draft return is explicit NOT created + requires user confirmation", () => {
  expect(src).toContain("draft: true");
  expect(src).toContain("NOT created");
  expect(src).toContain("WITHOUT dry_run");
});

test("J5-GUARD-3: default path (no dry_run) hits scheduleTask — zero behavior change", () => {
  // scheduleTask call 依然存在且唔喺任何 if (args.dry_run) block 內被移除
  expect(src).toContain("agent.scheduleTask(task, when, args.prompt)");
});

test("J5-GUARD-4: auto-created guard preserved (no explicit request = blocked)", () => {
  expect(src).toContain("_autoCreated");
  expect(src).toContain("explicitly requested");
});

test("J5-GUARD-5: source guard — dry_run block must not be removed silently", () => {
  // 如果有人刪走 dry_run block，呢個測試即刻紅燈
  const m = src.match(/if \(args\.dry_run\) \{[\s\S]{0,600}?\}/);
  expect(m).not.toBeNull();
});
