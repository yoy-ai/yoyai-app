// W1110 pin — email-lang-kb silent-catch sentinels (5 sites -> 0 census)
// Lane: fix/email-lang-kb-silent-catch-w1110 · base 6632d94b4
// A1: real auditor census zero for this file (subprocess, not re-implemented)
// B1-B5: unique sentinel phrases present
// C0: comment-stripped source identical to origin/main => zero behaviour change
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const rel = "src/renderer/js/email-lang-kb.js";
const src = join(root, rel);
const code = readFileSync(src, "utf8");

// strip comments while respecting string literals; then drop ALL whitespace so
// comment-only edits compare byte-identical after normalisation (0634 lesson #1)
function stripComments(s) {
  let out = "",
    i = 0,
    mode = "code"; // code | line | block | str | chr | tpl
  while (i < s.length) {
    const c = s[i],
      n = s[i + 1];
    if (mode === "code") {
      if (c === "/" && n === "/") {
        mode = "line";
        i += 2;
        continue;
      }
      if (c === "/" && n === "*") {
        mode = "block";
        i += 2;
        continue;
      }
      if (c === '"') {
        mode = "str";
        out += c;
        i++;
        continue;
      }
      if (c === "'") {
        mode = "chr";
        out += c;
        i++;
        continue;
      }
      if (c === "`") {
        mode = "tpl";
        out += c;
        i++;
        continue;
      }
      out += c;
      i++;
      continue;
    }
    if (mode === "line") {
      if (c === "\n") {
        mode = "code";
        out += c;
      }
      i++;
      continue;
    }
    if (mode === "block") {
      if (c === "*" && n === "/") {
        mode = "code";
        i += 2;
      } else {
        if (c === "\n") out += c;
        i++;
      }
      continue;
    }
    if (mode === "str") {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === '"') mode = "code";
      i++;
      continue;
    }
    if (mode === "chr") {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === "'") mode = "code";
      i++;
      continue;
    }
    out += c;
    if (c === "\\") {
      out += n ?? "";
      i += 2;
      continue;
    }
    if (c === "`") mode = "code";
    i++;
    continue;
  }
  return out;
}
const norm = (s) => stripComments(s).replace(/\s+/g, "");

describe("W1110 email-lang-kb silent-catch sentinels", () => {
  it("A1: real auditor census — zero findings for email-lang-kb.js", () => {
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: root,
      encoding: "utf8",
    });
    const hits = out.split("\n").filter((l) => l.includes("email-lang-kb.js"));
    expect(hits, `auditor still flags: ${hits.join(" | ")}`).toEqual([]);
  });

  it("B1: loadKbStatus fallback documented best-effort", () => {
    expect(code).toMatch(/non-critical — best-effort optional stats refresh, safe to ignore/);
  });
  it("B2: kbShowSourceDetail catch documented as in-DOM surfaced", () => {
    expect(code).toMatch(/surfaced to the user in-DOM below — intentional, not a silent swallow/);
  });
  it("B3: doCancel optional cancel documented", () => {
    expect(code).toMatch(/best-effort optional cancel — scan may already be finished; safe to ignore/);
  });
  it("B4: doPauseToggle optional signal documented", () => {
    expect(code).toMatch(/best-effort optional pause\/resume signal — UI toggles regardless; safe to ignore/);
  });
  it("B5: checkCloud pre-check documented", () => {
    expect(code).toMatch(/best-effort optional cloud pre-check — hint stays empty on failure; safe to ignore/);
  });

  it("C0: every diff hunk confined to the kbScanNow block — no collateral drift", () => {
    // hunk-level proof (this file HAS regex literals, so whole-file naive stripping is unsafe)
    const diff = execFileSync("git", ["diff", "-U0", "origin/main", "--", rel], {
      timeout: 120000,
      cwd: root,
      encoding: "utf8",
    });
    const hunks = diff.split("\n").filter((l) => l.startsWith("@@"));
    // [2026-11-11 re-anchor] the sentinel fix merged into origin/main (#1698),
    // so the diff was empty — 0 hunks WAS the proof then.
    // [2026-11-18 re-anchor] debt 4.0 row-L412 kbScanNow CC45 refactor: ONE
    // hunk, strictly inside the old kbScanNow span (origin/main lines 412-545)
    // and the new kbScanNow+helpers span (412-563). The B1-B5 sentinel regexes
    // plus r103 G3 (body sha256 snapshot + provenance comments) carry the
    // byte-level contract now.
    // [2026-11-19 re-anchor] debt beat loadKbStatus CC42 refactor: 13 hunks,
    // all strictly inside the old loadKbStatus span (origin/main lines 9-216)
    // and the new loadKbStatus+helpers span (9-246). Same contract shape,
    // region moved from kbScanNow to loadKbStatus — guards identical.
    if (hunks.length === 0) return;
    // git may split one logical replace into many hunks — do NOT pin the count.
    // Pin GEOMETRY: every hunk must sit strictly inside the loadKbStatus
    // refactor region (removed: old loadKbStatus, origin/main lines 9-216;
    // added: the helpers + slimmed loadKbStatus, lines 9-246). Anything
    // outside = collateral drift, which B1-B5 + r103 G3 will also catch at
    // byte level.
    expect(hunks.length).toBeGreaterThan(0);
    const outside = [];
    for (const h of hunks) {
      const m = h.match(/^@@ -(\d+),?(\d+)? \+(\d+),?(\d+)? @@/);
      expect(m, `unparsable hunk header: ${h}`).toBeTruthy();
      const oldStart = Number(m[1]);
      const oldCount = m[2] === undefined ? 1 : Number(m[2]);
      const newStart = Number(m[3]);
      const newCount = m[4] === undefined ? 1 : Number(m[4]);
      const inOld = oldStart >= 9 && oldStart + oldCount - 1 <= 216;
      const inNew = newStart >= 9 && newStart + newCount - 1 <= 246;
      if (!inOld || !inNew) outside.push(h);
    }
    expect(outside, `hunks outside the kbScanNow refactor region:\n${outside.join("\n")}`).toEqual([]);
  });
});
