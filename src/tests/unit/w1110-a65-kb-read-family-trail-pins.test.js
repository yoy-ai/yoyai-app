"use strict";
/**
 * w1110-a65-kb-read-family-trail-pins.test.js
 *
 * Pins the W1110-A65 single-owner record-read contract in
 * src/runtime/file-agent/knowledge-base-read-family.js.
 *
 * History: getById() originally hand-copied `JSON.parse(fs.readFileSync(...))`
 * wrapped in `catch (_) {}` at THREE sites (direct fileId lookup, exact
 * filename match, substring match) — a torn record file silently degraded the
 * citation to the thin index entry with ZERO trail. "Why does this citation
 * have no fields?" was undiagnosable. The W1110-A65 fix first added a bounded
 * debug trail per site; the single-owner pass then collapsed the three
 * hand-copies into ONE owner, `_readRecordFull(kb, fid, via)`.
 *
 * Contract pinned here (owner-level, post single-owner pass):
 *  A65-1  the owner's catch keeps the bounded debug trail + sentinel
 *         ("[KnowledgeBase] record read failed", "expected:" / "safe to ignore").
 *  A65-2  each call-site variant is labelled exactly once via the `via` param
 *         (direct / filename / substring) — one vocabulary, sites cannot drift.
 *  A65-3  owner catch never rethrows; it returns null so the caller serves the
 *         index-entry fallback (recovery semantics preserved, now via `||`).
 *  A65-4  all three call sites keep their fallback entries
 *         (return rec / return r / return this._index[bestFid]).
 *  A65-5  syntax floor: file parses under V8 (parse error would hide sites).
 *  A65-6  module loads: the logger require resolves from this dir.
 *  A65-7  census: audit-silent-catch reports ZERO findings for this file.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const PART = path.resolve(__dirname, "../../runtime/file-agent/knowledge-base-read-family.js");
const src = fs.readFileSync(PART, "utf8");
const ROOT = path.resolve(__dirname, "../../..");

/** Brace-matched catch body of the single owner `_readRecordFull`. */
function ownerCatchBody() {
  const fn = src.indexOf("function _readRecordFull");
  expect(fn, "single owner _readRecordFull must exist").toBeGreaterThanOrEqual(0);
  const slice = src.slice(fn);
  const m = slice.match(/catch\s*\(\s*(\w+)\s*\)\s*\{/);
  expect(m, "owner catch must exist").toBeTruthy();
  const open = fn + slice.indexOf("{", m.index + m[0].length - 1);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(open + 1, j);
    }
  }
  return "";
}

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");

describe("W1110-A65 kb-read-family record-read trail (single owner)", () => {
  it("A65-1: owner catch keeps bounded debug trail + sentinel", () => {
    const body = ownerCatchBody();
    expect(
      /logger\.debug\(\s*\n?\s*`\[KnowledgeBase\] record read failed/.test(body),
      "owner must log the [KnowledgeBase] record read failed marker",
    ).toBe(true);
    expect(/logger\.debug/.test(body), "bounded debug trail must survive").toBe(true);
    expect(
      /expected[:,\s]/.test(body) && /safe to ignore/.test(body),
      "sentinel vocabulary (expected / safe to ignore)",
    ).toBe(true);
  });

  it("A65-2: call-site variants labelled once via `via` — direct/filename/substring", () => {
    expect((src.match(/function _readRecordFull/g) || []).length, "exactly one owner").toBe(1);
    for (const v of ["direct", "filename", "substring"]) {
      expect(
        new RegExp(`_readRecordFull\\(this, [A-Za-z]+, "${v}"\\)`).test(src),
        `call site with via="${v}" must exist`,
      ).toBe(true);
    }
  });

  it("A65-3: owner catch returns null, never rethrows — caller serves fallback", () => {
    const code = strip(ownerCatchBody());
    expect(/\bthrow\b/.test(code), "owner catch must not rethrow").toBe(false);
    expect(/return null/.test(code), "owner catch must return null for caller fallback").toBe(true);
  });

  it("A65-4: all three call sites keep index-entry fallbacks", () => {
    expect(
      /return _readRecordFull\(this, fileIdOrName, "direct"\) \|\| rec;/.test(src),
      "direct fallback return rec",
    ).toBe(true);
    expect(/return _readRecordFull\(this, fid, "filename"\) \|\| r;/.test(src), "exact-match fallback return r").toBe(
      true,
    );
    expect(
      /return _readRecordFull\(this, bestFid, "substring"\) \|\| this\._index\[bestFid\];/.test(src),
      "substring fallback return index entry",
    ).toBe(true);
  });

  it("A65-5: file parses clean (V8 syntax floor, vm.Script)", () => {
    expect(() => {
      new vm.Script(src, { filename: PART });
    }, "knowledge-base-read-family.js must parse — a syntax error would hide census sites").not.toThrow();
  });

  it("A65-6: module loads — logger require resolves from this dir", () => {
    expect(() => require(PART)).not.toThrow();
  });

  it("A65-7: census audit reports zero findings for knowledge-base-read-family.js", async () => {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const hits = out.split("\n").filter((l) => l.includes("knowledge-base-read-family.js"));
    expect(hits, "census must report ZERO findings — got: " + hits.join(" | ")).toEqual([]);
  });
});
