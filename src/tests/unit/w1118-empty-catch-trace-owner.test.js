/**
 * [2026-11-16 16:2x debt beat W1118] Pin: a literal EMPTY catch (comment-only body,
 * zero statements) can only stop scoring EMPTY by GAINING A STATEMENT that routes
 * the error into a body-verified bounded owner — never by gaining a nicer comment.
 *
 * Failure class: the audit counts `body.length === 0` as EMPTY *before* it ever
 * looks for a handler, so an empty catch can never be "credited" by indirection.
 * That is correct and load-bearing: the fix has to put a real trace on the path.
 * Measured this beat on b59950bd8: 4 literal EMPTY sites in src/tools. TWO are
 * now traced through the shared once-log owner (cdp-registry listTabs URL-origin
 * miss, cdp-browser listWindows close failure). Ratchet 214 -> 212.
 *
 * RESOLVED IN W1119 (deletion-shaped, not instrumentation): browser-privacy-
 * filter.detectCaptcha's per-selector catch lived in page context, where no
 * logger is reachable, so tracing it would have meant threading a collector back
 * through three return objects — a behaviour change wearing a telemetry costume.
 * It was deleted instead, because it was dead: detectCaptcha has an outer guard
 * (catch at :420) and all FIFTEEN selectors are literals in source, empirically
 * verified to throw 0 times against a real DOM (jsdom). Ratchet 212 -> 211.
 * Refusing to launder it here was the point; deleting it was the fix.
 *
 * The one left standing is cdp-launch.js:38 (the guard *around console.warn itself*):
 * reporting a failed reporter has nowhere to go and re-enters the same sink, so it
 * stays a documented EMPTY rather than being muted with a sentinel word.
 *
 * Negative controls below keep this from being a soft pass:
 *  - a stub module merely NAMED once-log must still report (credit is body-verified);
 *  - a comment-only catch must still report even when the comment sounds reassuring.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/audit-silent-catch.cjs");
const REAL_ONCE_LOG = path.join(ROOT, "src/runtime/once-log.js");

/**
 * Run the real audit over a throwaway tree. The audit refuses to grade a tree
 * that looks truncated (FATAL below >400 parsed files / >300 catches), so a
 * one-file fixture is padded with 402 already-handled catches that add no
 * findings and leave the fixture as the only thing under measurement.
 */
function auditFixture(fixtureName, fixtureSource, onceLogSource) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "emptycatch-"));
  try {
    fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "src", "runtime"), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(tmp, "scripts/audit-silent-catch.cjs"));
    fs.writeFileSync(path.join(tmp, "src", "runtime", "once-log.js"), onceLogSource);
    const PAD =
      "// floor padding — one already-credited catch per file\n" + "try { void 0; } catch (e) { console.warn(e); }\n";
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
        env: { ...process.env, NODE_PATH: path.join(ROOT, "node_modules") },
      });
    } catch (e) {
      out = (e.stdout || "") + (e.stderr || "");
    }
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const REAL_ONCE_LOG_SRC = fs.readFileSync(REAL_ONCE_LOG, "utf8");

// Same shape as the shipped transform: statement in the body, delegating to the
// cross-file once-log owner the file actually requires.
// NOTE: no `return` in the catch body on purpose — the audit counts a return as
// settling the caller, which would score the site "handled" even with a stub
// owner and make this negative control vacuous (measured: it did exactly that on
// the first run of this test, which is why the control exists at all).
const ROUTED_FIXTURE = `
const { noteOnce } = require("./runtime/once-log");
function listTabs(t) {
  try {
    return new URL(t.url).origin;
  } catch (e) {
    noteOnce("fixture:listTabs:urlOrigin", e);
  }
  return "no-origin";
}
module.exports = { listTabs };
`;

// Identical call site, but the owner on disk is a do-nothing stub that merely
// shares the module name. Body verification must fail => still reported.
const STUB_ONCE_LOG = `
function noteOnce(site, err) {}
module.exports = { noteOnce };
`;

// The thing this test exists to prevent: a "fix" that is only a comment.
const COMMENT_ONLY_FIXTURE = `
function listTabs(t) {
  try {
    return new URL(t.url).origin;
  } catch (e) {
    /* bounded once trace added — see noteOnce */
  }
}
module.exports = { listTabs };
`;

describe("silent-catch: EMPTY catches need a statement, not a nicer comment", () => {
  it("POSITIVE: routing an EMPTY catch into the verified once-log owner clears the finding", () => {
    const out = auditFixture("routed.js", ROUTED_FIXTURE, REAL_ONCE_LOG_SRC);
    expect(out).not.toMatch(/FATAL/);
    expect(out).not.toMatch(/EMPTY\s+src\/routed\.js:/);
    expect(out).not.toMatch(/SILENT\s+src\/routed\.js:/);
  });

  it("NEGATIVE: a stub module named once-log cannot bootstrap the same site to clean", () => {
    const out = auditFixture("routed.js", ROUTED_FIXTURE, STUB_ONCE_LOG);
    expect(out).toMatch(/(SILENT|EMPTY)\s+src\/routed\.js:/);
  });

  it("NEGATIVE: a comment-only catch still scores EMPTY however reassuring it reads", () => {
    const out = auditFixture("commented.js", COMMENT_ONLY_FIXTURE, REAL_ONCE_LOG_SRC);
    expect(out).toMatch(/EMPTY\s+src\/commented\.js:/);
  });

  it("keeps EMPTY classification ahead of handler detection in the audit", () => {
    const src = fs.readFileSync(SCRIPT, "utf8");
    // body.length === 0 must be checked BEFORE hasHandler(), or an empty catch
    // could be credited by name alone and the transform above would be optional.
    expect(src).toMatch(
      /if \(body\.length === 0\)[\s\S]{0,200}EMPTY[\s\S]{0,200}return;[\s\S]{0,120}if \(!hasHandler\(node\.body\)\)/,
    );
  });
});
