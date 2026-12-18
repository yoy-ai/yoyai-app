/**
 * [2026-11-16 16:03 debt beat] Pin: the silent-catch ratchet must CREDIT a catch
 * that delegates to a file-local owner which forwards its param into the repo's
 * SHARED body-verified once-log sink, and must still REPORT the identical call
 * when that owner only rings the error without logging.
 *
 * Failure class: a ratchet that measures file ARRIVAL instead of swallowing.
 * Measured before the fix: src/account/admin-launch-readiness.js scored 5 SILENT
 * sites (157 resolveLive.getter, 216 checkStripe.plan-catalog, 284
 * checkStripe.webhooks, 300 checkStripe.payouts, 429 checkReferral.gateStatus)
 * although every one of them calls noteSwallowed(...), which since this beat
 * forwards to noteOnce (first occurrence per mechanism + MAX_SITES cap).
 *
 * Two mechanisms had to hold, and each is pinned below:
 *   1. forwardsToHandler() deliberately tests the sink with allowTrail=FALSE so a
 *      stub cannot bootstrap itself — which also hid the shared once-log owner.
 *      Simply moving the once-log registration above the forwarding pass measured
 *      a delta of EXACTLY 0; that is what proved the gate was allowTrail, not
 *      order. The fix admits the callee only for files that import once-log AND
 *      whose owner passes the on-disk check.
 *   2. The module's noteSwallowed used to only push into a bounded ring that is
 *      read when the admin page renders — a collector, not a report.
 *
 * Negative proof: delete the forward (or point it at a stub that only collects)
 * and the same catch must flip back to SILENT.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/audit-silent-catch.cjs");

/**
 * Run the real audit script over a throwaway tree.
 *
 * The audit refuses to grade a tree that looks broken (it exits FATAL below its
 * floors), so a one-file fixture is padded with 402 generated files whose single
 * catch is already handled — they contribute no findings and leave the fixture as
 * the only thing under measurement.
 */
function auditFixture(fixtureName, fixtureSource, extraFiles = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oncecredit-"));
  try {
    fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(tmp, "scripts/audit-silent-catch.cjs"));
    const PAD =
      "// floor padding — one already-credited catch per file\ntry { void 0; } catch (e) { console.warn(e); }\n";
    for (let i = 0; i < 402; i++) {
      fs.writeFileSync(path.join(tmp, "src", `pad-${i}.js`), PAD);
    }
    for (const [rel, body] of Object.entries(extraFiles)) {
      const abs = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, body);
    }
    fs.writeFileSync(path.join(tmp, "src", fixtureName), fixtureSource);
    let out = "";
    try {
      out = execFileSync(process.execPath, [path.join(tmp, "scripts/audit-silent-catch.cjs")], {
        cwd: tmp,
        encoding: "utf8",
        timeout: 60000,
        env: {
          ...process.env,
          NODE_PATH: path.join(ROOT, "node_modules"),
          YOY_SILENT_CATCH_OFFLINE: "1",
        },
      });
    } catch (e) {
      out = (e.stdout || "") + (e.stderr || "");
    }
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * A body-verified stand-in for src/runtime/once-log.js: real logger sink, the
 * first-occurrence `_seen.has(site)` mark, and the MAX_SITES ceiling — the same
 * five features onceLogOwnerVerified() reads on disk from the real owner.
 */
const ONCE_LOG_OWNER = [
  'const logger = require("./logger");',
  "const MAX_SITES = 200;",
  "const _seen = new Set();",
  "function noteOnce(site, err) {",
  '  if (typeof site !== "string" || site === "") return false;',
  "  if (_seen.has(site) || _seen.size >= MAX_SITES) return false;",
  "  _seen.add(site);",
  '  logger.debug("[once-log] " + site, err && err.message ? err.message : String(err));',
  "  return true;",
  "}",
  "module.exports = { noteOnce, MAX_SITES };",
].join("\n");

// NEGATIVE: the pre-fix shape — the owner only rings the error. It imports
// once-log and is even called with the same site/message, but the forward that
// reaches a sink is absent, so the caller's error is still unreported.
const RING_ONLY_FIXTURE = [
  'const { noteOnce } = require("./runtime/once-log");',
  "const SWALLOW_MAX = 40;",
  "const SWALLOW_MSG_MAX = 200;",
  "const swallowed = [];",
  "function noteSwallowed(mechanism, err) {",
  "  const raw = err && err.message !== undefined ? err.message : err;",
  "  swallowed.push({ mechanism, message: String(raw).slice(0, SWALLOW_MSG_MAX) });",
  "  if (swallowed.length > SWALLOW_MAX) swallowed.shift();",
  "}",
  "function probe(client) {",
  '  try { return client.fetchPrice("price_123"); }',
  '  catch (e) { noteSwallowed("checkStripe.payouts", e); }',
  "  return null;",
  "}",
  "module.exports = { probe };",
].join("\n");

// POSITIVE: same call site, owner forwards the param-derived message into the
// shared once-log sink exactly like the real module does after this beat.
const FORWARDING_FIXTURE = [
  'const { noteOnce } = require("./runtime/once-log");',
  "const SWALLOW_MAX = 40;",
  "const SWALLOW_MSG_MAX = 200;",
  "const swallowed = [];",
  "function noteSwallowed(mechanism, err) {",
  "  const raw = err && err.message !== undefined ? err.message : err;",
  "  swallowed.push({ mechanism, message: String(raw).slice(0, SWALLOW_MSG_MAX) });",
  "  if (swallowed.length > SWALLOW_MAX) swallowed.shift();",
  '  noteOnce("admin-launch-readiness:" + mechanism, String(err && err.message !== undefined ? err.message : err).slice(0, SWALLOW_MSG_MAX));',
  "}",
  "function probe(client) {",
  '  try { return client.fetchPrice("price_123"); }',
  '  catch (e) { noteSwallowed("checkStripe.payouts", e); }',
  "  return null;",
  "}",
  "module.exports = { probe };",
].join("\n");

describe("silent-catch: shared once-log forwarding credit is body-verified", () => {
  it("NEGATIVE: an owner that only rings the error still scores the catch SILENT", () => {
    const out = auditFixture("ring-only.js", RING_ONLY_FIXTURE, {
      "src/runtime/once-log.js": ONCE_LOG_OWNER,
    });
    expect(out).not.toMatch(/FATAL/);
    expect(out).toMatch(/SILENT\s+src\/ring-only\.js:/);
    // padding contributes nothing: the fixture is the only reported site
    expect((out.match(/SILENT\s+src\//g) || []).length).toBe(1);
  });

  it("POSITIVE: forwarding into the verified once-log owner is credited (no SILENT finding)", () => {
    const out = auditFixture("forwarding.js", FORWARDING_FIXTURE, {
      "src/runtime/once-log.js": ONCE_LOG_OWNER,
    });
    expect(out).not.toMatch(/FATAL/);
    expect(out).not.toMatch(/SILENT\s+src\/forwarding\.js:/);
  });

  it("NEGATIVE: the same forward credits NOTHING when the owner is a do-nothing stub", () => {
    // A module merely NAMED once-log must not bootstrap itself into the whitelist:
    // no logger sink, no first-occurrence mark, no cap.
    const stubOwner = ["function noteOnce(site, err) { return false; }", "module.exports = { noteOnce };"].join("\n");
    const out = auditFixture("stub-owner.js", FORWARDING_FIXTURE, {
      "src/runtime/once-log.js": stubOwner,
    });
    expect(out).not.toMatch(/FATAL/);
    expect(out).toMatch(/SILENT\s+src\/stub-owner\.js:/);
  });

  it("admits the cross-file callee only per importing file, never by name alone", () => {
    const src = fs.readFileSync(SCRIPT, "utf8");
    // the admission exists and is gated on the import + on-disk owner check...
    expect(src).toMatch(/VERIFIED_CROSS_FILE_CALLEES/);
    expect(src).toMatch(
      /ONCE_LOG_IMPORT_RE\.test\(src\)\s*&&\s*onceLogOwnerVerified\(\)[\s\S]{0,120}VERIFIED_CROSS_FILE_CALLEES\.add\('noteOnce'\)/,
    );
    // ...and the general helper pass still refuses trail credit (allowTrail=false).
    expect(src).toMatch(/isHandlerCall\(n, false\)[\s\S]{0,160}subtreeMentions\(a, names\)/);
    // the set cannot leak across files
    expect(src).toMatch(/VERIFIED_CROSS_FILE_CALLEES\.clear\(\)/);
  });
});
