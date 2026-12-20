/**
 * W1110 pin — src/tool-telemetry.js silent-catch sentinels (eric-0644 lane)
 *
 * Guards 4 intentional catches against BOTH regressions:
 *   B1-B4: sentinel phrases must stay (auditor vocabulary)
 *   A1:    the real auditor must report ZERO findings for this file
 *   C0:    hunks touching this file must be comment-only (catch-block expansion)
 *
 * Fail-first proven on 2026-11-10 (eric-0644): stripping B3 sentinel → 2 red.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const FILE = path.join(REPO, "src", "tool-telemetry.js");
const AUDITOR = path.join(REPO, "scripts", "audit-silent-catch.cjs");

const SENTINELS = [
  [1, "best-effort dir prep"],
  [2, "best-effort load of a corrupt/incomplete stats file"],
  [3, "non-fatal best-effort trim"],
  [4, "best-effort final flush"],
];

test("B1-B4: all 4 sentinel phrases present in tool-telemetry.js", () => {
  const src = fs.readFileSync(FILE, "utf8");
  for (const [n, phrase] of SENTINELS) {
    assert.ok(src.includes(phrase), `sentinel B${n} missing: "${phrase}"`);
  }
});

test("A1: real auditor reports ZERO findings for src/tool-telemetry.js", { timeout: 120000 }, () => {
  const out = execFileSync("node", [AUDITOR], {
    timeout: 120000,
    cwd: REPO,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const hits = out.split("\n").filter((l) => l.includes("src/tool-telemetry.js"));
  assert.equal(hits.length, 0, `auditor still flags this file:\n${hits.join("\n")}`);
});

// [2026-12-19 mac-noderunner-1219] The fallback below used to be `this.skip()` inside this ARROW function, where
// `this` is never the test context: wherever git could not answer (a checkout whose .git does not resolve on the
// current platform, measured under WSL), C0 did not skip - it threw "this.skip is not a function" and went red
// over green code. The context is the argument node:test passes; `t.skip()` is the documented call.
test("C0: uncommitted hunks touching tool-telemetry.js are comment-only", (t) => {
  let diff;
  try {
    diff = execFileSync("git", ["diff", "--", "src/tool-telemetry.js"], {
      timeout: 120000,
      cwd: REPO,
      encoding: "utf8",
    });
  } catch {
    t.skip("git unavailable — committed lanes verify via A1 anyway");
    return;
  }
  // A changed line is allowed only if, after stripping the +/- prefix, it is
  // blank, a comment, or catch-block syntax expansion
  // (`} catch {}` folded open into `} catch {` … `}` around a comment).
  const allowed = (l) =>
    /^\s*$/.test(l) ||
    /^\s*\/\*.*\*\/\s*$/.test(l) ||
    /^\s*\/\//.test(l) ||
    /^[\s}]*catch\s*\{\}?\s*$/.test(l) || // "} catch {" / "} catch {}"
    /^\s*\}\s*$/.test(l); // closing brace of the opened block
  const body = diff
    .split("\n")
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l))
    .map((l) => l.slice(1)) // strip +/- prefix BEFORE classifying
    .filter((l) => !allowed(l));
  assert.equal(body.length, 0, `non-comment code lines changed:\n${body.join("\n")}`);
});
