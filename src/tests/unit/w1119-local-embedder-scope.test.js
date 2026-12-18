/**
 * local-embedder module scope must be complete across the eval split.
 *
 * WHY (2026-11-19 P0): AME u310 moved the lifecycle family into local-embedder-parts.js and executes that file with
 * eval() inside local-embedder.js's module scope. The split moved a FUNCTION that reads `_healthCallbacks` but not
 * the DECLARATION of `_healthCallbacks` — it existed in neither file. So every call to _notifyHealthCallbacks() threw
 * `ReferenceError: _healthCallbacks is not defined`.
 *
 * At startup that call sits inside a guard; on the child-exit handler it does not. When the ONNX child was SIGTERM'd
 * (idle spin-down, restart, OOM) the ReferenceError escaped as an uncaught exception and killed the whole agent.
 * Measured: Hugo died this way minutes after a planned restart and stayed dead, because auto-restart is blocked by
 * policy. Every Mac instance would hit the same exit path.
 *
 * The general lesson is bigger than the one variable: an eval-based split makes the parts file look like a module,
 * but its scope is whatever the host file happens to declare. Nothing was checking that the two halves agree — so a
 * rename or a partial move silently converts a working module into a crash on an unrelated code path. These tests
 * compare the two halves.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const MAIN = fs.readFileSync(path.join(ROOT, "src/memory/local-embedder.js"), "utf8");
const PARTS = fs.readFileSync(path.join(ROOT, "src/memory/local-embedder-parts.js"), "utf8");

/** Strip line and block comments so prose about a deleted symbol is not mistaken for a live reference. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
}

/** Identifiers declared at module scope in a file (var/let/const/function/class). */
function declared(text) {
  const names = new Set();
  const re = /(?:^|\n)\s*(?:async\s+)?(?:var|let|const|function|class)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(text))) names.add(m[1]);
  // destructured declarations: const { a, b } = ... / const [a] = ...
  const re2 = /(?:^|\n)\s*(?:var|let|const)\s*[{[]([^}\]]+)[}\]]/g;
  while ((m = re2.exec(text))) {
    for (const part of m[1].split(",")) {
      const n = part.split(":").pop().trim().replace(/=.*$/, "").trim();
      if (/^[A-Za-z_$][\w$]*$/.test(n)) names.add(n);
    }
  }
  return names;
}

const MAIN_DECL = declared(MAIN);
const PARTS_DECL = declared(PARTS);

describe("local-embedder eval split — scope completeness", () => {
  // [re-pin 2026-12-18, port of window #1153] local-embedder.js touched: the lifecycle spawn option now calls
  // _touchActivity() once the init handshake answered, and the exports gain `ensureRunning: _ensureRunning`. Both
  // are already-declared names (no new declaration, no change to the eval), so scope completeness is unchanged
  // (deliberate re-anchor, guard-drift).
  it("declares _healthCallbacks in the host module (the variable that killed Hugo)", () => {
    expect(MAIN_DECL.has("_healthCallbacks")).toBe(true);
    // var, not let/const: the parts file is eval'd in this scope and must see it regardless of the call position
    expect(MAIN).toMatch(/^\s*var\s+_healthCallbacks\s*=\s*\[\]/m);
  });

  it("every module-scope underscore identifier the parts file reads is declared somewhere visible to it", () => {
    // Names the parts file touches through the shared scope: it references them bare, so it relies on the host file.
    const used = new Set();
    const re = /(?<![\w$.])_([a-z][\w]*)/g;
    let m;
    const liveParts = stripComments(PARTS);
    while ((m = re.exec(liveParts))) used.add("_" + m[1]);

    const missing = [...used].filter((n) => !PARTS_DECL.has(n) && !MAIN_DECL.has(n));
    expect(missing).toEqual([]);
  });

  it("the union of both halves covers the functions the host calls after the eval", () => {
    // _notifyHealthCallbacks / getStats live in parts and are called from main — prove they are declared.
    for (const fn of ["_notifyHealthCallbacks", "getStats", "_startHealthCheck"]) {
      expect(PARTS_DECL.has(fn) || MAIN_DECL.has(fn)).toBe(true);
    }
  });

  it("the eval is still indirect-safe and reads only a first-party file", () => {
    expect(MAIN).toMatch(/eval\(fs\.readFileSync\(require\("path"\)\.join\(__dirname, "local-embedder-parts\.js"\)/);
  });
});
