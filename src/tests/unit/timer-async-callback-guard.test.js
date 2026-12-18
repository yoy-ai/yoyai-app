/**
 * timer-async-callback-guard — ratchet for the W54 guard class.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every earlier audit in this repo watched the REQUEST path (fetch timeouts,
 * http sockets, JSON.parse, silent catches). None watched the CALLBACK path:
 * an `async` function handed to setTimeout/setInterval/setImmediate.
 *
 * Node never consumes a timer callback's return value, so a throw inside it has
 * NO owner — it can only surface as `unhandledRejection`. In the renderer there
 * is no process-level handler at all, so it is completely invisible.
 *
 * The nastier shape is the DEAD LOOP / HANG:
 *   const poll = setInterval(async () => { ... await probe() ... });
 * inside `new Promise((resolve) => ...)`. One throw before the settle line and
 * the caller awaits forever while the interval leaks for the process lifetime.
 * That is the same silent-hang family as W49/W53, entered from the other side.
 *
 * WHAT THIS LOCKS
 * ---------------
 * 1. A FLOOR on the scanned surface (parsed files + async timer callbacks), so a
 *    rotten parser cannot pass vacuously at zero — the exact failure mode that
 *    made Sync & Drift Check green-but-useless (6a110d59).
 * 2. A RATCHET on the unprotected count: a NEW unguarded async timer callback
 *    fails this test.
 * 3. Per-site REGRESSION PINS on the six sites fixed in W54. A bare ratchet
 *    would let a re-broken site slide as long as another site got fixed in the
 *    same commit; these pins name each fixed file and assert it does NOT come
 *    back in the findings.
 * 4. W68 — a NO-SILENT-SKIP pin: every file under src/ must parse. Until W68 the
 *    scanner quietly dropped 2 files (r13/r14, each declaring `path` twice —
 *    both `import path from "path"` and `const path = require("path")`), so 2
 *    test files were never scanned and the coverage gap stayed invisible inside
 *    an otherwise green run.
 *
 * The remaining allowlist entries are "known-acceptable", NOT "known-broken":
 * each one awaits a callee that already owns its errors internally (verified by
 * hand — see `reason`).
 */

import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/audit-timer-async-callback.cjs");

/**
 * Sites whose async timer callback delegates to a callee that owns its errors.
 *
 * EMPTIED 2026-11-13 — all 4 former entries are now guarded in PRODUCTION, so
 * the scanner reports 0 findings and the ratchet expects exactly that:
 *   - matrix.js:156 + mcp-manager.js:212 guarded by 67c2e1b7e (W1109-C1,
 *     2026-11-10 00:56 — "guard async timer/immediate callbacks against leaked
 *     rejections", crash-class fix in the Electron main process)
 *   - smart-monitor.js:200 + :210 guarded + unref'd by 18ba39c8d (W1110-A26,
 *     2026-11-10 02:35 — census-verified UNPROTECTED 4 -> 0, commit message
 *     cites this very scanner)
 * Live proof 2026-11-13 @ main c484edde2: stats 3112 files / 3112 parsed /
 * 29 asyncCallbacks / 29 covered / findings []. Slack.js:277 was removed the
 * same way on 2026-11-09 (UNPROTECTED 5 -> 4 precedent). Re-add a site ONLY
 * with a guard-backed reason if one legitimately regresses.
 */
const ALLOWLIST = [];

/**
 * Sites fixed in W54. Each must stay OUT of the findings — this is the pin that
 * prevents a silent regression of the exact bugs that were just paid for.
 */
const W54_FIXED = ["src/runtime/mlx-bridge.js", "src/renderer/login-inline.js", "src/email/approval-gateway.js"];

function runAudit() {
  const stdout = execFileSync(process.execPath, [SCRIPT, "--json"], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

describe("W54 timer async-callback guard", () => {
  const report = runAudit();

  it("scanner floor — cannot pass vacuously", () => {
    // Floors measured 2026-10-18 (W68): 1057 files / 1057 parsed / 30 async callbacks.
    expect(report.stats.parsed).toBeGreaterThanOrEqual(900);
    expect(report.stats.asyncCallbacks).toBeGreaterThanOrEqual(25);
  });

  it("ratchet — no new unguarded async timer callback", () => {
    const actual = report.findings.map((f) => `${String(f.file).replace(/\\/g, "/")}:${f.line}`).sort();
    const expected = ALLOWLIST.map((a) => `${a.file}:${a.line}`).sort();
    expect(actual).toEqual(expected);
  });

  it("W68 — no silent skips: every src/ file must parse", () => {
    // A parse error means the file is NEVER scanned. Before W68 that was a
    // silent coverage hole over 2 files, so assert on it explicitly.
    expect(Array.isArray(report.stats.parseErrors)).toBe(true);
    expect(report.stats.parseErrors, `unscanned files: ${JSON.stringify(report.stats.parseErrors)}`).toEqual([]);
    expect(report.stats.files).toBe(report.stats.parsed);
  });

  it("W54 fixes stay fixed — no regression on the six paid-for sites", () => {
    const found = new Set(report.findings.map((f) => f.file));
    for (const file of W54_FIXED) {
      expect(found.has(file), `${file} regressed to an unguarded timer callback`).toBe(false);
    }
  });

  it("every allowlist entry carries a written reason", () => {
    for (const entry of ALLOWLIST) {
      expect(entry.reason.length).toBeGreaterThan(20);
    }
  });
});
