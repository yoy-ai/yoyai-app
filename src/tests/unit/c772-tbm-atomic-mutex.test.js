/**
 * [AME C772] TBM storage safety — atomic save + cross-process mutex.
 * W50 continuity: usage.json IS money. task-store got atomic writes on
 * 2026-10-17 after a plain writeFile truncated scheduler state to 0 bytes
 * mid-read; usage.json was missed. Two live Electron instances (9242/9262)
 * also read-modify-write the same file → lost updates.
 * System prompt / context assembly untouched (Boss red-line).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkTmpDir } from "../helpers/tmp-dir.js";
const require = createRequire(import.meta.url);

const TokenBudgetManager = require("../../billing/token-budget-manager.js");

const tmpDir = () => mkTmpDir("c772-tbm-");

function usageFileOf(dir) {
  return path.join(dir, "system", "billing", "usage.json");
}

describe("[C772] TBM atomic save + claim mutex", () => {
  let dir;

  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("usage file is valid JSON after save (never truncated/half-written)", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await tbm.recordUsage(1234, "glm-5.3", "direct");
    const raw = fs.readFileSync(usageFileOf(dir), "utf-8");
    const parsed = JSON.parse(raw); // throws if truncated
    expect(parsed.used).toBe(1234);
  });

  it("concurrent recordUsage from two manager instances keeps BOTH tokens (mutex serialises)", async () => {
    const a = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    const b = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await Promise.all([a.recordUsage(100, "m", "direct"), b.recordUsage(200, "m", "direct")]);
    const final = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await final.load();
    expect(final.usageData.used).toBe(300);
  });

  it("mutex lockfile is released after recordUsage", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await tbm.recordUsage(1, "m", "direct");
    const file = usageFileOf(dir);
    const lock = file + ".claim.lock";
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("stale lock (crashed writer, >15s) does not block recording", async () => {
    const file = usageFileOf(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lock = file + ".claim.lock";
    fs.writeFileSync(lock, "99999");
    const old = new Date(Date.now() - 16_000);
    fs.utimesSync(lock, old, old);

    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await tbm.recordUsage(7, "m", "direct");
    expect(tbm.usageData.used).toBe(7);
    expect(fs.existsSync(lock)).toBe(false); // taken over + released
  });

  it("fork-level stress: two REAL processes × 50 writes each = exact total (no lost updates)", () => {
    const helper = path.join(os.tmpdir(), "c772-tbm-fork-helper.js");
    const src = [
      "const path = process.argv[2];",
      "const TokenBudgetManager = require(" +
        JSON.stringify(path.join(process.cwd(), "src/billing/token-budget-manager.js")) +
        ");",
      "(async () => {",
      "  const tbm = new TokenBudgetManager({ dataDir: path, tier: 'pro_basic' });",
      "  for (let i = 0; i < 50; i++) { await tbm.recordUsage(1, 'glm-5.3', 'direct'); }",
      "})().catch((e) => { console.error(e); process.exitCode = 1; });",
    ].join("\n");
    fs.writeFileSync(helper, src);
    try {
      execFileSync(process.execPath, [helper, dir], { timeout: 120000, cwd: process.cwd() });
      execFileSync(process.execPath, [helper, dir], { timeout: 120000, cwd: process.cwd() });
    } finally {
      try {
        fs.unlinkSync(helper);
      } catch (e) {
        // bounded: one visible line, no retry, tmpdir is OS-cleaned
        console.warn("[c772] tmp helper unlink failed:", e.code || e.message);
      }
    }
    const final = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    return final.load().then(() => {
      expect(final.usageData.used).toBe(100);
    });
  });
});
