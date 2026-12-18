/**
 * W50 guard — token-budget-manager.load() must never destroy usage truth.
 *
 * Proven RED before the fix: a corrupt usage file fell into the generic
 * `catch` → initUsageData() + save() → stored counters overwritten with a
 * fresh budget. Proven GREEN now: bytes are quarantined, loadFailed is set,
 * and the on-disk file is left untouched.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const TokenBudgetManager = require("../../billing/token-budget-manager.js");

let dir;
let usageFile;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-budget-"));
  usageFile = path.join(dir, "usage.json");
});

afterEach(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* cleanup */ }
});

function fresh() {
  const m = new TokenBudgetManager({ dataDir: dir });
  m.usageFile = usageFile;
  return m;
}

describe("token-budget-manager.load() — corrupt file safety (W50)", () => {
  it("creates fresh usage data when the file genuinely does not exist", async () => {
    const m = fresh();
    await m.load();
    expect(m.loadFailed).toBeFalsy();
    expect(fs.existsSync(usageFile)).toBe(true);
    expect(m.usageData).toBeTruthy();
  });

  it("quarantines a corrupt file instead of overwriting it", async () => {
    const corrupt = '{"month":"2026-10", "totalTokens": 999999, BREAK';
    fs.writeFileSync(usageFile, corrupt, "utf8");

    const m = fresh();
    await m.load();

    expect(m.loadFailed).toBe(true);
    expect(String(m.loadError)).toMatch(/corrupt/i);

    const quarantined = fs.readdirSync(dir).filter((f) => f.includes(".corrupt-"));
    expect(quarantined.length).toBe(1);
    expect(fs.readFileSync(path.join(dir, quarantined[0]), "utf8")).toBe(corrupt);

    // The original path was NOT silently rewritten with a fresh budget.
    expect(fs.readFileSync(usageFile, "utf8")).toBe(corrupt);
  });

  it("preserves an unreadable (EISDIR) usage path rather than overwriting", async () => {
    fs.mkdirSync(usageFile);
    const m = fresh();
    await m.load();
    expect(m.loadFailed).toBe(true);
    expect(fs.statSync(usageFile).isDirectory()).toBe(true);
  });
});
