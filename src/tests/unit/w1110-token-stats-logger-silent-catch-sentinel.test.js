/**
 * [W1110 06:16 AME] Pin test — token-stats-logger.js 3 silent-catch sentinels.
 *
 * Why: audit-silent-catch flagged 3 EMPTY sites
 * (L34 per-file unlink, L35 retention sweep, L46 log-append) in
 * src/runtime/sdk/token-stats-logger.js. All three are INTENTIONAL
 * fire-and-forget telemetry swallows (file header contract L3:
 * "Fire-and-forget; errors swallowed; zero impact on response quality")
 * that lacked auditor vocab. Fix is comment-only sentinel keywords —
 * ZERO behaviour change. This pin:
 *   A1: census must stay at ZERO findings for this file
 *   B1-B3: sentinel vocabulary must remain in the source
 *   C1: never-throw contract stays true under a read-only stats dir
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const FILE = path.join(REPO, "src/runtime/sdk/token-stats-logger.js");
const SRC = fs.readFileSync(FILE, "utf8");
const SENTINEL_RE = /best-effort|optional|cleanup|non-fatal|safe to ignore|expected/i;

describe("W1110 A: census — token-stats-logger.js has zero EMPTY/SILENT findings", () => {
  it("A1: audit-silent-catch.cjs reports 0 findings for this file", () => {
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const hits = out.split("\n").filter((l) => l.includes("token-stats-logger.js"));
    expect(hits.length).toBe(0);
  });
});

describe("W1110 B: sentinel comments present (anti-regression)", () => {
  it("B1: exactly 3 catch sites carry sentinel vocabulary", () => {
    const catches = SRC.match(/\} catch \((?:_|e)\) \{[\s\S]{0,220}?\}/g) || [];
    const flagged = catches.filter((c) => SENTINEL_RE.test(c));
    expect(flagged.length).toBe(3);
  });
  it("B2: per-file unlink swallow documents why it is expected to skip", () => {
    expect(SRC).toMatch(/unlinkSync[\s\S]{0,160}expected[\s\S]{0,60}skip/);
  });
  it("B3: sweep + log-append swallows declare optional/non-fatal", () => {
    expect(SRC).toMatch(/retention sweep — optional cleanup, non-fatal/);
    expect(SRC).toMatch(/optional fire-and-forget telemetry, safe to ignore/);
  });
});

describe("W1110 C: never-throw contract (subprocess isolation)", () => {
  // Module mkdir's at require-time against real APPDATA; isolate via env.
  // [2026-12-06] tmp root used to be a hardcoded "/private/tmp/tsl-pin-" — that
  // path only exists on macOS, so mkdtempSync threw ENOENT on ubuntu-latest CI.
  // os.tmpdir() is the portable equivalent (and still resolves under /private/tmp
  // on macOS, so local behaviour is unchanged).
  it("C1: _logTokenStats swallows a read-only stats dir without throwing", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tsl-pin-"));
    const ro = path.join(tmp, "ro");
    fs.mkdirSync(ro);
    fs.chmodSync(ro, 0o500); // r+x, no write — appendFileSync must fail
    const script = `
      const m = require(${JSON.stringify(path.join(REPO, "src/runtime/sdk/token-stats-logger.js"))});
      let threw = null;
      try { m._logTokenStats({ model: "pin-test", in: 1, out: 2 }); } catch (e) { threw = e; }
      process.stdout.write(threw ? "THREW:" + threw.message : "SWALLOWED");
    `;
    const res = execFileSync("node", ["-e", script], {
      timeout: 120000,
      encoding: "utf8",
      env: { ...process.env, APPDATA: ro },
    });
    expect(res.trim()).toBe("SWALLOWED");
    fs.chmodSync(ro, 0o700);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
