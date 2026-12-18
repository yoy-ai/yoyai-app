"use strict";
/**
 * w1110-auto-restart-silent-catch-sentinel.test.js
 *
 * Pin: auto-restart.js 4 audit-flagged catches (L82 EMPTY / L94 EMPTY /
 * L103 SILENT / L259 EMPTY) are INTENTIONAL swallows — comment-only sentinels
 * landed (zero behaviour change, AST-normalised identical). These tests pin:
 *   A1 — electron probe catch degrades to null (module usable outside main)
 *   A2 — marker-read catch = fresh-start semantics (null, no throw)
 *   A3 — marker-write failure IS surfaced via injected logger (the handling
 *        that justified the L103 sentinel)
 *   A4 — anti-regression: all 4 sentinel comments must stay (census stays 0)
 */

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireCJS = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "..", "..", "..", "src", "runtime", "auto-restart.js");
const { AutoRestart } = requireCJS(SRC);

describe("W1110 auto-restart silent-catch pins", () => {
  it("A1: electron probe catch degrades — _getApp() returns null outside electron main", () => {
    const ar = new AutoRestart({ root: "/tmp" });
    // In the vitest process require("electron") throws or lacks app.relaunch
    // — the L82 catch must swallow and return null, never throw.
    expect(ar._getApp()).toBe(null);
  });

  it("A2: marker-read catch = fresh start — absent marker returns null, no throw", () => {
    const ar = new AutoRestart({ root: "/tmp", markerPath: "/tmp/__no_such_marker__.json" });
    expect(ar._readMarker()).toBe(null);
    // corrupt marker also = fresh (same catch, same contract)
    fs.writeFileSync("/tmp/__corrupt_marker__.json", "{not json");
    const ar2 = new AutoRestart({ root: "/tmp", markerPath: "/tmp/__corrupt_marker__.json" });
    expect(ar2._readMarker()).toBe(null);
    fs.unlinkSync("/tmp/__corrupt_marker__.json");
  });

  it("A3: marker-write failure IS surfaced via injected logger (L103 handling pinned)", () => {
    const lines = [];
    const log = (m) => lines.push(m);
    const ar = new AutoRestart({
      root: "/tmp",
      markerPath: "/definitely/not/writable/__marker__.json",
      log,
    });
    ar._writeMarker({ attempt: 1 });
    expect(lines.length).toBe(1);
    expect(/marker write failed/.test(lines[0])).toBe(true);
  });

  it("A4: anti-regression — all 4 sentinel comments present (census must stay clean)", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(/expected: optional electron dependency/.test(src)).toBe(true); // L82
    expect(/expected: marker absent\/corrupt = fresh start/.test(src)).toBe(true); // L94
    expect(/non-fatal: marker write failure is surfaced via logger/.test(src)).toBe(true); // L103
    expect(/expected: already exiting/.test(src)).toBe(true); // L259
  });
});
