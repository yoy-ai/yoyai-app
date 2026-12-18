"use strict";
/**
 * w1110-a64-kb-index-reset-trail-pins.test.js
 *
 * Pins the W1110-A64 diagnostic-trail fix in
 * src/runtime/file-agent/knowledge-base.js (4 sites).
 *
 * Re-pinned 2026-11-11 after #1698 KB rewrite/split: record-read catches moved
 * to knowledge-base-read-family.js; activity-log / prune-unlink census comments
 * reworded. Recovery semantics all preserved.
 *
 * [2026-11-11 Boss decision] _loadIndex trail warn RESTORED (the #1698/#1710
 * re-pin had accepted a warn→debug visibility downgrade): this catch fires only
 * when index.json EXISTS but is corrupt — a real anomaly, not startup noise.
 * A64-1 accepts warn or debug; warn is the truth again.
 *
 * Background: _loadIndex() swallowed a corrupt/unreadable index.json with
 * `catch (_) { this._index = {}; }` — the correct recovery (rebuild from
 * empty), but with ZERO trail: a user whose whole KB vanished had no log
 * line explaining why. Three more EMPTY catches (record-read fallback,
 * activity log, prune unlink) were equally invisible.
 *
 * Contract pinned here:
 *  A64-1  _loadIndex catch keeps the bounded warn + sentinel
 *         ("[KnowledgeBase] index.json unreadable", "expected:" /
 *         "safe to ignore" anti-neutering vocabulary).
 *  A64-2  recovery semantics PRESERVED: catch never rethrows, never
 *         returns early, and still resets `_index = {}` (rebuild path).
 *  A64-3  record-read catch keeps the bounded debug trail and still
 *         falls through to the index-entry fallback (no rethrow).
 *  A64-4  activity-log + prune-unlink catches keep sentinel comments
 *         (census vocabulary: expected/best-effort/non-fatal/safe to ignore).
 *  A64-5  syntax floor: file parses under V8 (parse error would hide sites).
 *  A64-6  census: audit-silent-catch reports ZERO findings for this file.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const PART = path.resolve(__dirname, "../../runtime/file-agent/knowledge-base.js");
const src = fs.readFileSync(PART, "utf8");
const ROOT = path.resolve(__dirname, "../../..");

/** All catch bodies in the file: [{ param, body }] — brace-matched. */
function allCatchBodies(srcText) {
  const out = [];
  const re = /catch\s*\(\s*(\w+)\s*\)\s*\{/g;
  let m;
  while ((m = re.exec(srcText))) {
    const open = srcText.indexOf("{", m.index + m[0].length - 1);
    let depth = 0;
    for (let j = open; j < srcText.length; j++) {
      if (srcText[j] === "{") depth++;
      else if (srcText[j] === "}") {
        depth--;
        if (depth === 0) {
          out.push({ param: m[1], body: srcText.slice(open + 1, j) });
          break;
        }
      }
    }
  }
  return out;
}

const PART_RF = path.resolve(__dirname, "../../runtime/file-agent/knowledge-base-read-family.js");
const srcRF = fs.readFileSync(PART_RF, "utf8");

const bodies = allCatchBodies(src);
const bodiesRF = allCatchBodies(srcRF); // #1698 split: record-read catches live here now
const allBodies = [...bodies, ...bodiesRF];
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");

describe("W1110-A64 knowledge-base silent-reset trail", () => {
  // --- A64-1: _loadIndex catch keeps bounded warn + sentinel -------------------
  it('A64-1: loadIndex catch keeps bounded "[KnowledgeBase] index unreadable" trail + sentinel', () => {
    // re-pin 2026-11-11 (#1698) + Boss decision 2026-11-11: marker
    // "📦 index unreadable — starting empty", trail warn (restored from the
    // #1698 interim debug downgrade; recovery semantics unchanged).
    const body = bodies.find((b) => /index unreadable/.test(b.body));
    expect(body, "loadIndex catch (index unreadable marker) not found").toBeTruthy();
    expect(
      /logger\.(warn|debug)\(\s*`\[KnowledgeBase\][^`]*index unreadable[^`]*rebuild/.test(body.body),
      "loadIndex catch must keep the bounded logger trail (warn or debug) + rebuild note",
    ).toBe(true);
    expect(/expected:/.test(body.body) && /safe to ignore/.test(body.body), "sentinel vocabulary must survive").toBe(
      true,
    );
  });

  // --- A64-2: recovery preserved (no rethrow, no early return, reset kept) ------
  it("A64-2: loadIndex catch never rethrows/returns and keeps `_index = {}` reset", () => {
    const body = bodies.find((b) => /index unreadable/.test(b.body));
    expect(body, "loadIndex catch not found").toBeTruthy();
    const code = strip(body.body);
    expect(/\bthrow\b/.test(code), "catch body must not rethrow — init must survive corrupt index").toBe(false);
    expect(/\breturn\b/.test(code), "catch body must not return early").toBe(false);
    expect(/this\._index\s*=\s*\{\}/.test(code), "catch body must keep the empty-index rebuild").toBe(true);
  });

  // --- A64-3: record-read catch keeps debug trail + fallback -------------------
  it("A64-3: record-read catch logs debug trail and never rethrows", () => {
    // re-pin 2026-11-11 (#1698): catch moved to knowledge-base-read-family.js — scan both.
    const body = allBodies.find((b) => /record read failed/.test(b.body));
    expect(body, "record-read catch not found").toBeTruthy();
    const code = strip(body.body);
    expect(/\bthrow\b/.test(code), "record-read catch must not rethrow — fts fallback must still serve").toBe(false);
    expect(
      /logger\.debug\(\s*`\[KnowledgeBase\] record read failed/.test(body.body),
      "bounded debug trail must survive",
    ).toBe(true);
  });

  // --- A64-4: activity-log + prune-unlink catches keep sentinels ---------------
  it("A64-4: activity-log and prune-unlink catches carry census sentinels", () => {
    const logBody = bodies.find((b) => /activity-log append/.test(b.body));
    expect(logBody, "activity-log catch not found").toBeTruthy();
    expect(
      /expected:/.test(logBody.body) && /safe to ignore/.test(logBody.body),
      "activity-log sentinel vocabulary",
    ).toBe(true);
    const pruneBody = bodies.find((b) => /best-effort record-file unlink/.test(b.body));
    expect(pruneBody, "prune-unlink catch not found").toBeTruthy();
    expect(
      /expected:/.test(pruneBody.body) && /safe to ignore/.test(pruneBody.body),
      "prune-unlink sentinel vocabulary",
    ).toBe(true);
  });

  // --- A64-5: syntax floor ------------------------------------------------------
  it("A64-5: file parses clean (V8 syntax floor, vm.Script)", () => {
    expect(() => {
      new vm.Script(src, { filename: PART });
    }, "knowledge-base.js must parse — a syntax error would hide census sites").not.toThrow();
  });

  // --- A64-6: census stays at zero findings for this file ----------------------
  it("A64-6: census audit reports zero findings for knowledge-base.js", async () => {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const hits = out.split("\n").filter((l) => l.includes("knowledge-base.js"));
    expect(hits, "census must report ZERO findings for knowledge-base.js — got: " + hits.join(" | ")).toEqual([]);
  });
});
