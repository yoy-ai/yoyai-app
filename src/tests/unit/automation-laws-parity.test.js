/**
 * automation-laws-parity.test.js — PC-AUTOMATION Wave2 P1 machine lock.
 *
 * WHY THIS TEST EXISTS
 * The automation discipline text used to live in TWO unrelated files, reached
 * the model through TWO entry points, and duplicated one rule in two different
 * wordings. Nothing in CI noticed when they drifted apart. This test is the
 * machine that notices.
 *
 * It fails the build if:
 *   1. a law block is written but never injected (dead law), or injected but
 *      not defined (crash-in-waiting), or listed twice in one domain;
 *   2. law text reappears ANYWHERE in src/ outside the single source of truth;
 *   3. either entry point stops rendering from the registry and inlines text
 *      again (the exact regression that caused the audit failure);
 *   4. the kill switch stops behaving as documented.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "../../"); // …/src
const ROOT = path.resolve(SRC, ".."); // …/source

const SELF = fileURLToPath(import.meta.url); // the lock itself must name markers to detect them
const registryPath = path.join(SRC, "runtime/automation-laws.js");
const registry = require(registryPath);

/** Marker strings that may only ever exist inside the registry. */
const MARKERS = [
  "Browser law 1:",
  "ANTI-LOOP LAW",
  "DIALOG EXIT LADDER",
  "SELECT / FOCUS TRUTH",
  "FILE FORMAT TRUTH",
  "PROOF-OF-STATE LAW",
  "BUFFER-VS-DISK LAW",
  "ARTIFACT-FRESHNESS LAW",
  "COUNT-INVARIANT LAW",
  "NUMERIC-EXACT LAW",
  "QUERY-FIDELITY LAW",
  "BATCH-PARITY LAW",
  "CHECKLIST-DRIFT LAW",
  "REDO-AFTER-DESTRUCTIVE LAW",
  "TYPING-SINK LAW",
  "EXPORT-DIALOG READBACK LAW",
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && /\.(js|mjs|cjs|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("automation-laws registry integrity", () => {
  it("every block is reachable from at least one domain", () => {
    const referenced = new Set(Object.values(registry.DOMAINS).flat());
    const orphans = Object.keys(registry.BLOCKS).filter((id) => !referenced.has(id));
    expect(orphans).toEqual([]);
  });

  it("no domain references an unknown or duplicated block", () => {
    for (const [domain, list] of Object.entries(registry.DOMAINS)) {
      const unknown = list.filter((id) => !registry.BLOCKS[id]);
      const dupes = list.filter((id, i) => list.indexOf(id) !== i);
      expect(unknown, `${domain} references unknown ids`).toEqual([]);
      expect(dupes, `${domain} lists a block twice`).toEqual([]);
    }
  });

  it("every block is non-empty and single-line-per-entry", () => {
    for (const [id, lines] of Object.entries(registry.BLOCKS)) {
      expect(Array.isArray(lines), `${id} must be an array`).toBe(true);
      expect(lines.length, `${id} must not be empty`).toBeGreaterThan(0);
      for (const line of lines) {
        expect(typeof line).toBe("string");
        expect(line).not.toContain("\n"); // one law per array entry
      }
    }
  });
});

describe("law text has exactly one home", () => {
  it("no law marker text exists under src/ outside the registry", () => {
    const offenders = [];
    for (const file of walk(SRC)) {
      if (path.resolve(file) === path.resolve(registryPath)) continue;
      if (path.resolve(file) === path.resolve(SELF)) continue; // the detector owns the marker list
      const body = fs.readFileSync(file, "utf8");
      for (const marker of MARKERS) {
        if (body.includes(marker)) offenders.push(`${path.relative(ROOT, file)} :: ${marker}`);
      }
    }
    expect(offenders, "law text re-scattered outside automation-laws.js").toEqual([]);
  });

  it("prompt-laws-injection.js renders from the registry instead of inlining", () => {
    const body = fs.readFileSync(path.join(SRC, "runtime/sdk/prompt-laws-injection.js"), "utf8");
    expect(body).toContain("automation-laws");
    expect(body).toContain("getBrowserLawLines");
  });

  it("desktop-agent.js renders from the registry instead of inlining", () => {
    const body = fs.readFileSync(path.join(SRC, "runtime/autoloop/desktop-agent.js"), "utf8");
    expect(body).toContain("automation-laws");
    expect(body).toContain("getDesktopLawLines");
  });
});

describe("entry points emit the shared laws", () => {
  it("browser injection carries browser laws plus the cross-domain verify laws", () => {
    delete process.env.YOY_DISABLE_PROMPT_LAWS;
    const out = require(path.join(SRC, "runtime/sdk/prompt-laws-injection.js")).getPromptLawsInjection();
    expect(out.startsWith("\n\n[AUTOMATION LAWS]\n")).toBe(true);
    for (const line of registry.renderBlocks(registry.DOMAINS.browser)) {
      expect(out).toContain(line);
    }
  });

  it("desktop laws cover every failure mode the desktop loop can hit", () => {
    delete process.env.YOY_DISABLE_PROMPT_LAWS;
    const lines = registry.getDesktopLawLines();
    for (const id of ["antiLoop", "dialogExitLadder", "selectFocusTruth", "fileFormatTruth"]) {
      for (const line of registry.BLOCKS[id]) expect(lines).toContain(line);
    }
    // Wave2 additions must reach desktop too — this is the "mutual blindness" fix.
    for (const marker of ["PROOF-OF-STATE LAW", "BUFFER-VS-DISK LAW", "ARTIFACT-FRESHNESS LAW"]) {
      expect(
        lines.some((l) => l.includes(marker)),
        `desktop missing ${marker}`,
      ).toBe(true);
    }
  });
});

describe("kill switch YOY_DISABLE_PROMPT_LAWS", () => {
  it("browser injection goes fully silent when disabled", () => {
    process.env.YOY_DISABLE_PROMPT_LAWS = "1";
    try {
      const mod = require(path.join(SRC, "runtime/sdk/prompt-laws-injection.js"));
      expect(mod.getPromptLawsInjection()).toBe("");
      expect(registry.getBrowserLawLines()).toEqual([]);
    } finally {
      delete process.env.YOY_DISABLE_PROMPT_LAWS;
    }
  });

  it("desktop keeps its legacy safety block set when disabled (no regression)", () => {
    process.env.YOY_DISABLE_PROMPT_LAWS = "1";
    try {
      const lines = registry.getDesktopLawLines();
      expect(lines).toEqual(registry.formatLines(registry.renderBlocks(registry.DESKTOP_LEGACY)));
    } finally {
      delete process.env.YOY_DISABLE_PROMPT_LAWS;
    }
  });
});

describe("prompt cost budget", () => {
  it("stays lean — laws are cheap or they get skipped", () => {
    delete process.env.YOY_DISABLE_PROMPT_LAWS;
    const browserChars = registry.getBrowserLawLines().join("\n").length;
    const desktopChars = registry.getDesktopLawLines().join("\n").length;
    expect(browserChars).toBeLessThan(1600);
    expect(desktopChars).toBeLessThan(3800);
  });
});
