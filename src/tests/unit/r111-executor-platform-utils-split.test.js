/**
 * [AME C500] platform-utils split guard — _getRoutineAgent/_getApiKeyForProvider/_execPS
 * moved verbatim to src/tool-handlers/executor-platform-utils.js (C499 pattern).
 */
const fs = require("fs");
const path = require("path");
const SRC = path.join(__dirname, "..", "..");
const HOST = path.join(SRC, "tool-executor.js");
const MIXIN = path.join(SRC, "tool-handlers/executor-platform-utils.js");

test("[AME C500] mixin exists and exports applyPlatformUtilsMixin", () => {
  expect(fs.existsSync(MIXIN)).toBe(true);
  const { applyPlatformUtilsMixin } = require(MIXIN);
  expect(typeof applyPlatformUtilsMixin).toBe("function");
});

test("[AME C500] host zero residue — band methods live in mixin only", () => {
  const host = fs.readFileSync(HOST, "utf8");
  expect(host).not.toContain("  _getRoutineAgent() {");
  expect(host).not.toContain("  _getApiKeyForProvider(provider) {");
  expect(host).not.toContain("  _execPS(ps, successMsg, customParser) {");
  expect(host).toContain('require("./tool-handlers/executor-platform-utils")');
});

test("[AME C500] mixin carries all three methods verbatim", () => {
  const src = fs.readFileSync(MIXIN, "utf8");
  expect(src).toContain("  _getRoutineAgent() {");
  expect(src).toContain("  _getApiKeyForProvider(provider) {");
  expect(src).toContain("  _execPS(ps, successMsg, customParser) {");
});

test("[AME C500] mixin applies onto a bare class prototype", () => {
  class Fake {}
  const { applyPlatformUtilsMixin } = require(MIXIN);
  applyPlatformUtilsMixin(Fake);
  expect(typeof Fake.prototype._execPS).toBe("function");
  expect(typeof Fake.prototype._getRoutineAgent).toBe("function");
  expect(typeof Fake.prototype._getApiKeyForProvider).toBe("function");
});
