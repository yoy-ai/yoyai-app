/**
 * W56 guard: both uncaughtException handlers must share ONE benign predicate,
 * and the FIRST-registered handler must apply it BEFORE it kills children.
 *
 * Regression this pins (real, found 2026-10-18):
 *   handler #1 (first registered) called _cleanupAllChildProcesses() with no
 *   filter, so a routine EPIPE SIGKILLed Kokoro + PyWorker before handler #2's
 *   filter could return. Voice dying mid-sentence looked like a random bug.
 *
 * Trap defended: regex-vs-comments (W49/W53/W55). Comment stripping uses the
 * ACORN tokenizer, so a `process.on("uncaughtException")` mentioned inside a
 * doc comment is NOT counted (this test would otherwise report 3 handlers).
 *
 * [AME C221 2026-10-23] Scope widened: the SECOND handler moved to
 * src/main/crash-guard-zone.js (factory DI — _isBenignCrashError injected from
 * main.js, still the single shared definition). This test now scans BOTH files:
 * handler #1 (main.js, registered first) + handler #2 (module, registered at
 * load). Contract unchanged: 2 registrations, 1 predicate, no divergent lists.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const acorn = require("acorn");

const MAIN = path.join(__dirname, "..", "..", "main.js");
const MOD = path.join(__dirname, "..", "..", "main", "crash-guard-zone.js");

function codeOnly(src) {
  const comments = [];
  const tk = acorn.tokenizer(src, {
    ecmaVersion: "latest",
    sourceType: "module",
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    onComment: (b, x, s, e) => comments.push([s, e]),
  });
  try {
    while (tk.getToken().type.label !== "eof") {
      /* drain */
    }
  } catch {
    /* keep whatever offsets we have */
  }
  const chars = src.split("");
  for (const [s, e] of comments) {
    for (let i = s; i < e; i++) if (chars[i] !== "\n") chars[i] = " ";
  }
  return chars.join("");
}

const raw = fs.readFileSync(MAIN, "utf8");
const code = codeOnly(raw);
const rawMod = fs.readFileSync(MOD, "utf8");
const codeMod = codeOnly(rawMod);

function findHandlerBodies(codeSrc, file) {
  const out = [];
  const re = /process\.on\(\s*['"]uncaughtException['"]/g;
  let m;
  while ((m = re.exec(codeSrc)) !== null) {
    // Find the closing of this registration by brace matching from the arrow body.
    const start = m.index;
    const arrow = codeSrc.indexOf("=>", start);
    const ob = codeSrc.indexOf("{", arrow);
    let depth = 0,
      end = -1;
    for (let i = ob; i < codeSrc.length; i++) {
      if (codeSrc[i] === "{") depth++;
      else if (codeSrc[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    out.push({
      start,
      end,
      body: codeSrc.slice(start, end + 1),
      line: codeSrc.slice(0, start).split("\n").length,
      file,
    });
  }
  return out;
}

describe("W56 — shared benign-crash predicate", () => {
  // main.js handler registers FIRST (L337); module handler registers at require/load.
  const handlers = [...findHandlerBodies(code, "main.js"), ...findHandlerBodies(codeMod, "crash-guard-zone.js")];

  test("exactly 2 uncaughtException registrations survive across main.js + crash-guard-zone.js (comment mentions excluded)", () => {
    expect(handlers.length).toBe(2);
    expect(handlers[0].file).toBe("main.js");
    expect(handlers[1].file).toBe("crash-guard-zone.js");
  });

  test("predicate is defined exactly once (single source of truth in main.js, injected via DI)", () => {
    const defs =
      (code.match(/function\s+_isBenignCrashError\s*\(/g) || []).length +
      (codeMod.match(/function\s+_isBenignCrashError\s*\(/g) || []).length;
    expect(defs).toBe(1);
    expect(code).toContain("function _isBenignCrashError");
  });

  test("both handlers call the shared predicate (no divergent inline lists)", () => {
    const calls = handlers.filter((h) => /_isBenignCrashError\s*\(/.test(h.body));
    expect(calls.length).toBe(2);
  });

  test("FIRST-registered handler applies predicate BEFORE _cleanupAllChildProcesses", () => {
    const h1 = handlers[0];
    const idxPredicate = h1.body.indexOf("_isBenignCrashError(");
    const idxCleanup = h1.body.indexOf("_cleanupAllChildProcesses(");
    expect(idxPredicate).toBeGreaterThan(-1);
    expect(idxCleanup).toBeGreaterThan(-1);
    expect(idxPredicate).toBeLessThan(idxCleanup);
  });

  test("FIRST handler also filters before _writeCrashLog (no fake crash entries)", () => {
    const h1 = handlers[0];
    expect(h1.body.indexOf("_isBenignCrashError(")).toBeLessThan(h1.body.indexOf("_writeCrashLog("));
  });

  test("predicate covers all four benign codes", () => {
    const predStart = code.indexOf("function _isBenignCrashError");
    expect(predStart).toBeGreaterThan(-1);
    const predBody = code.slice(predStart, predStart + 800);
    for (const c of ["EIO", "EPIPE", "ECONNRESET", "ENOENT"]) {
      expect(predBody).toContain(c);
    }
  });

  test("anti-neutering: a genuine crash still cleans up children", () => {
    const h1 = handlers[0];
    expect(h1.body).toMatch(/_cleanupAllChildProcesses\s*\(/);
    expect(h1.body).toMatch(/reportPotentialIssue|_writeCrashLog/);
  });

  test("anti-neutering: comment stripper neither truncates nor leaves prose behind (both files)", () => {
    expect(code.length).toBe(raw.length);
    expect(codeMod.length).toBe(rawMod.length);
    expect(code).not.toMatch(/benign noise must NOT kill workers/);
  });
});
