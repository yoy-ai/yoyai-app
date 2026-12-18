"use strict";
/**
 * w1110-a62-pm-enrichment-dispatch-trail-pins.test.js
 *
 * Pins the W1110-A62 diagnostic-trail fix in src/chatroom/pm-enrichment-dispatch.js.
 *
 * Background: dispatchImageEnrichment's outer try wrapped the synchronous gate
 * (require of ../ai/image-enrichment + pipeline kick-off) in a bare
 * `catch (_)` whose body was a lone comment. Every OTHER failure path in the file already
 * logged via console.error, but a throw at this sync gate — most commonly a
 * broken require — killed image enrichment PERMANENTLY with zero trail: the
 * chatroom silently never received follow-up images again.
 *
 * Contract pinned here:
 *  A62-1  the outer catch body logs a bounded diagnostic (anti-neutering regex:
 *         the console.error + "[image-enrichment] dispatch aborted" sentinel
 *         must survive any refactor of this file).
 *  A62-2  fire-and-forget semantics are PRESERVED: the catch never rethrows
 *         and never returns early — delivery of the AI reply is never blocked.
 *  A62-3  syntax floor: the file parses under the same espree config the
 *         census auditor uses (a parse error would hide the site from census).
 *  A62-4  census: audit-silent-catch reports ZERO findings for this file
 *         (the sentinel vocabulary satisfies the EMPTY exemption).
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const PART = path.resolve(__dirname, "../../chatroom/pm-enrichment-dispatch.js");
const src = fs.readFileSync(PART, "utf8");

// --- A62-1: the bounded-trail sentinel survived refactors ---------------------
describe("W1110-A62 pm-enrichment-dispatch diagnostic trail", () => {
  it('A62-1: outer catch logs "[image-enrichment] dispatch aborted" via console.error', () => {
    expect(
      /catch\s*\(\s*_\w*\s*\)\s*\{[\s\S]*?console\.error\(\s*\[?"\[image-enrichment\] dispatch aborted:[\s\S]*?\}/.test(
        src,
      ),
      "outer catch must keep the bounded console.error trail — regex failed",
    ).toBe(true);
  });

  // --- A62-2: fire-and-forget preserved (no rethrow, no early return) --------
  it("A62-2: catch body never rethrows and never returns early", () => {
    const m = /catch\s*\(\s*_\w*\s*\)\s*\{/.exec(src);
    expect(m, "outer catch not found").toBeTruthy();
    const open = src.indexOf("{", m.index + m[0].length - 1);
    let depth = 0;
    let body = "";
    for (let j = open; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") {
        depth--;
        if (depth === 0) {
          body = src.slice(open + 1, j);
          break;
        }
      }
    }
    expect(body, "catch body extracted").toBeTruthy();
    // strip comments: prose inside comments is free to SAY "throw"/"return";
    // only real statements are pinned.
    const code = body.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
    expect(/\bthrow\b/.test(code), "catch body must not rethrow").toBe(false);
    expect(/\breturn\b/.test(code), "catch body must not return early — function falls through").toBe(false);
  });

  // --- A62-3: syntax floor ----------------------------------------------------
  it("A62-3: file parses clean (V8 syntax floor, vm.Script)", () => {
    expect(() => {
      new vm.Script(src, { filename: PART });
    }, "pm-enrichment-dispatch.js must parse — a syntax error would hide census sites").not.toThrow();
  });

  // --- A62-4: census stays at zero findings for this file ---------------------
  it("A62-4: census audit reports zero findings for pm-enrichment-dispatch.js", async () => {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: path.resolve(__dirname, "../../.."),
      encoding: "utf8",
    });
    const hits = out.split("\n").filter((l) => l.includes("pm-enrichment-dispatch.js"));
    expect(hits, `census must report 0 findings for this file, got: ${hits.join(" | ")}`).toHaveLength(0);
  });
});
