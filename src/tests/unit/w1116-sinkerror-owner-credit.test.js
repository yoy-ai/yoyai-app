/**
 * [2026-11-16 15:55 debt beat] Pin: the silent-catch ratchet must CREDIT a catch
 * that delegates to a body-verified bounded sink owner (`this._sinkError(...)`),
 * and must still REPORT the identical call when that owner is a do-nothing stub.
 *
 * Failure class this guards is a ratchet that measures file ARRIVAL instead of
 * swallowing. Measured before the fix: src/runtime/ame/runtime-bridge.js scored
 * 3 SILENT sites (164 run.dedup, 228 emit.scheduler, 251 emit.notify) even though
 * every one of them delegates to `_sinkError(where, err)` — counter + warn-once
 * console.warn + bounded (slice 120) detail. The owner was invisible to the
 * class-method trail collector purely because `TRAIL_HELPER_NAME_RE` was
 * suffix-anchored and the sink verb sits in the MIDDLE (`_sinkError` ends "Error").
 *
 * The credit must stay BODY-VERIFIED: widening the NAME gate alone must never be
 * enough, so the negative fixture below (same call, empty owner body) has to keep
 * scoring SILENT. If someone later deletes the `hasHandler(..., false)` check in
 * the class-method branch, that fixture flips to "credited" and this test fails.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/audit-silent-catch.cjs");

/**
 * Run the real audit script over a throwaway tree containing `fixture`.
 *
 * The audit refuses to grade a tree that looks broken (it exits FATAL below
 * >400 parsed files / >300 catch clauses) so that a bad glob can never be
 * mistaken for a clean repo. A one-file fixture cannot clear that floor, so we
 * pad with 402 generated files whose single catch is already handled — they add
 * no findings and leave `fixture` as the only thing under measurement.
 */
function auditFixture(fixtureName, fixtureSource) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sinkcredit-"));
  try {
    fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(tmp, "scripts/audit-silent-catch.cjs"));
    const PAD =
      "// floor padding — one already-credited catch per file\ntry { void 0; } catch (e) { console.warn(e); }\n";
    for (let i = 0; i < 402; i++) {
      fs.writeFileSync(path.join(tmp, "src", `pad-${i}.js`), PAD);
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

// `_sinkError` is named exactly like the real owner, but its body is EMPTY, so it
// surfaces nothing. (Note: `return null` would NOT do — the audit counts a return
// as settling the caller, i.e. handling. Only a truly empty body proves the point.)
const STUB_FIXTURE = `
class StubHost {
  _sinkError(where, err) {}
  emit(ev) {
    try {
      this.scheduler.emit("mission-event", ev);
    } catch (e) {
      this._sinkError("emit.scheduler", e);
    }
  }
}
module.exports = { StubHost };
`;

// Same call site, real owner: counter + warn-once console.warn + bounded detail.
const REAL_FIXTURE = `
class RealHost {
  constructor() {
    this.emitErrors = 0;
    this._emitWarned = false;
  }
  _sinkError(where, err) {
    this.emitErrors += 1;
    try {
      if (!this._emitWarned) {
        this._emitWarned = true;
        console.warn("[RealHost] sink " + where + " failed: " + String((err && err.message) || err).slice(0, 120));
      }
    } catch (_) {
      /* the error reporter must never become the error */
    }
  }
  emit(ev) {
    try {
      this.scheduler.emit("mission-event", ev);
    } catch (e) {
      this._sinkError("emit.scheduler", e);
    }
  }
}
module.exports = { RealHost };
`;

describe("silent-catch: _sinkError delegation credit is body-verified", () => {
  it("NEGATIVE: a stubbed _sinkError owner still scores the catch SILENT", () => {
    const out = auditFixture("stub-host.js", STUB_FIXTURE);
    expect(out).toMatch(/SILENT\s+src\/stub-host\.js:/);
    expect(out).not.toMatch(/FATAL/);
    // padding contributes nothing: the fixture is the only reported site
    expect((out.match(/SILENT\s+src\//g) || []).length).toBe(1);
  });

  it("POSITIVE: a body-verified _sinkError owner is credited (no SILENT finding)", () => {
    const out = auditFixture("real-host.js", REAL_FIXTURE);
    expect(out).not.toMatch(/SILENT\s+src\/real-host\.js:/);
  });

  it("keeps the class-method branch body-verified (name gate alone is not enough)", () => {
    const src = fs.readFileSync(SCRIPT, "utf8");
    // The Sink name gate exists...
    expect(src).toMatch(/\|Sink\/i/);
    // ...and the class-method pass still refuses to credit on name alone.
    expect(src).toMatch(/node\.type === 'MethodDefinition'[\s\S]{0,400}hasHandler\(node\.value\.body, false\)/);
  });

  it("runtime-bridge.js no longer reports its 3 owner-routed sites as SILENT", () => {
    let out = "";
    try {
      out = execFileSync(process.execPath, [SCRIPT], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 120000,
        env: { ...process.env, YOY_SILENT_CATCH_OFFLINE: "1" },
      });
    } catch (e) {
      out = (e.stdout || "") + (e.stderr || "");
    }
    for (const line of [164, 228, 251]) {
      expect(out).not.toContain(`src/runtime/ame/runtime-bridge.js:${line} `);
    }
  });
});
