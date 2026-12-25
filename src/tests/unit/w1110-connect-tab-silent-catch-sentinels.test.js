// W1110 pin — connect-tab silent-catch sentinels (5 sites -> 0 census)
// Lane: fix/connect-tab-silent-catch-w1110 · base 6632d94b4
// A1: real auditor census zero for this file (subprocess, not re-implemented)
// B1-B5: unique sentinel phrases present
// C0: hunk-level comment-stripped diff identical to origin/main => zero behaviour change
// (this file HAS regex literals — whole-file naive stripping unsafe, per 0640 lesson #1)
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const rel = "src/renderer/js/connect-tab.js";
const src = join(root, rel);
const code = readFileSync(src, "utf8");

describe("W1110 connect-tab silent-catch sentinels", () => {
  it("A1: real auditor census — zero findings for connect-tab.js", () => {
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: root,
      encoding: "utf8",
    });
    const hits = out.split("\n").filter((l) => l.includes("connect-tab.js"));
    expect(hits, `auditor still flags: ${hits.join(" | ")}`).toEqual([]);
  });

  it("B1: scConnectCustomApp catch documented as in-DOM surfaced", () => {
    expect(code).toMatch(/surfaced to the user in-DOM below — intentional, not a silent swallow/);
  });
  it("B2: China-region provider sort documented optional cosmetic", () => {
    expect(code).toMatch(
      /optional cosmetic provider ordering — non-fatal; wizard renders fine either way, safe to ignore/,
    );
  });
  it("B3: config fetch fallback documented best-effort", () => {
    expect(
      code.includes("best-effort optional config fetch — cfg stays {} and state recovery is skipped; safe to ignore"),
    ).toBe(true);
  });
  it("B4: email state recovery documented best-effort", () => {
    expect(code).toMatch(
      /best-effort optional email state recovery — connect tab still works without it; safe to ignore/,
    );
  });
  it("B5: calendar state recovery documented best-effort", () => {
    expect(code).toMatch(
      /best-effort optional calendar state recovery — connect tab still works without it; safe to ignore/,
    );
  });

  it("C0: every diff hunk comment-stripped identical to origin/main — zero behaviour change", () => {
    // hunk-level proof (file has regex literals in _ctEscape — naive whole-file strip unsafe)
    const diff = execFileSync("git", ["diff", "-U0", "origin/main", "--", rel], {
      timeout: 120000,
      cwd: root,
      encoding: "utf8",
    });
    const hunks = diff.split("\n").filter((l) => l.startsWith("@@"));
    // [2026-11-11 re-anchor] the sentinel fix merged into origin/main (#1698),
    // so the diff is now empty — 0 hunks IS the zero-behaviour-change proof.
    // (Pre-merge contract was exactly 5 comment-only hunks.)
    if (hunks.length === 0) return;
    // [2026-11-20 debt beat w1110-a135] SANCTIONED AMENDMENT (single, attributed):
    // imagegen picker↔registry agreement row — this file's imagegen.openai list offered
    // registry-dead gpt-image-1 (shut down 2026-11-07); replaced with registry-alive
    // gpt-image-2, locked by w1110-a135-imagegen-picker-registry-agreement.test.js (G5).
    // The hunk is pinned byte-exactly below; once merged into origin/main the diff
    // returns to 0 hunks and this carve-out goes inert. Everything else stays strict.
    const A135_OLD = 'openai: ["gpt-image-1"],';
    const A135_NEW = 'openai: ["gpt-image-2"], // registry truth 2026-11-20: gpt-image-1 dead (w1110-a135)';
    const dl = diff.split("\n");
    const olds0 = dl.filter((l) => l.startsWith("-") && !l.startsWith("---")).map((l) => l.slice(1));
    const news0 = dl.filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1));
    const isA135 =
      hunks.length === 1 &&
      olds0.length === 1 &&
      news0.length === 1 &&
      olds0[0] === `      ${A135_OLD}` &&
      news0[0] === `      ${A135_NEW}`;
    if (isA135) return; // the one sanctioned code change — proof lives in the a135 suite
    // [2026-12-23 Hugo] SANCTIONED AMENDMENT (single, attributed): videogen picker↔registry
    // agreement — the videogen list offered registry-dead models (openai sora-1 era removed,
    // sora-2/sora-2-pro hidden per D41-F001; runway gen-4/gen-3-alpha; google veo-2).
    // Replaced with registry-selectable truth: openai [] (no selectable OpenAI video models),
    // runway gen4_5 + gen4_turbo, google veo-3.1-generate-preview. Pinned byte-exactly below;
    // once merged into origin/main the diff returns to 0 hunks and this carve-out goes inert.
    // Everything else stays strict.
    const VID_OLD = [
      '      openai: ["sora-1"],',
      '      runway: ["gen-4", "gen-3-alpha"],',
      '      google: ["veo-2"],',
    ];
    const VID_NEW = [
      "      // Registry truth (2026-12-15): no selectable OpenAI video models (sora-2/pro hidden).",
      "      openai: [],",
      '      runway: ["gen4_5", "gen4_turbo"],',
      '      google: ["veo-3.1-generate-preview"],',
    ];
    const isVidModel =
      hunks.length === 3 &&
      olds0.length === 3 &&
      news0.length === 4 &&
      VID_OLD.every((l, i) => olds0[i] === l) &&
      VID_NEW.every((l, i) => news0[i] === l);
    if (isVidModel) return; // sanctioned videogen registry-truth change — proof in the capability pin
    expect(hunks.length).toBe(5); // exactly our 5 sites — pre-merge shape
    const strip = (l) =>
      l
        .replace(/\/\*.*?\*\//g, "")
        .replace(/\/\/.*$/, "")
        .replace(/\s+/g, "");
    let olds = [],
      news = [],
      checked = 0;
    const flush = () => {
      if (olds.length === 0 && news.length === 0) return;
      expect(
        strip(olds.join("\n")),
        `hunk #${checked + 1} changed real code:\nOLD:${olds.join("\\n")}\nNEW:${news.join("\\n")}`,
      ).toBe(strip(news.join("\n")));
      checked++;
      olds = [];
      news = [];
    };
    for (const line of diff.split("\n")) {
      if (line.startsWith("@@")) {
        flush();
        continue;
      }
      if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("diff") || line.startsWith("index"))
        continue;
      if (line.startsWith("-")) olds.push(line.slice(1));
      else if (line.startsWith("+")) news.push(line.slice(1));
    }
    flush();
    expect(checked).toBe(5); // all 5 hunks proven comment-only
  });
});
