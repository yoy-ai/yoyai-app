// r67 — Parallel Track choreography guard (BOSS DIRECTIVE 2026-10-19 P2, AME Cycle 65)
// Root cause: SMART ROUTING taught ONLY vertical escalation (built-in >
// app control > browser > desktop, "escalate only if current fails").
// Agents serialised naturally-parallel web+native tasks: stale state at the
// seam, or the browser track silently dropped when "escalating to desktop".
// Fix: context.js PARALLEL TRACK section (combination technique, not
// fallback) + curated DNA pack lesson. Locks 7 structural elements so a
// refactor cannot silently remove them (C50 lesson: guards follow code).
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const CONTEXT = path.join(__dirname, "..", "..", "runtime", "sdk", "tool-awareness-block.js"); // [AME C434] PARALLEL TRACK section extracted from system-prompt-builder.js — pin follows the code
const SPB = path.join(__dirname, "..", "..", "runtime", "sdk", "system-prompt-builder.js"); // size-ceiling target (G7)
const MANIFEST = path.join(__dirname, "..", "..", "..", "resources", "yoy-dna", "manifest.json");
// Lesson renamed 2026-12-08 (real title, no sprint codename in the user-visible index).
const LESSON_OUT = "2026-10-19-prod-browser-desktop-parallel-track-combo.md";
const src = fs.readFileSync(CONTEXT, "utf8");

describe("r67 Parallel Track choreography (P2 BOSS DIRECTIVE 2026-10-19)", () => {
  it("G1: PARALLEL TRACK section present exactly once, with core principle", () => {
    expect(src.split("### PARALLEL TRACK").length - 1).toBe(1);
    expect(src).toContain("**Parallel ≠ escalation.**");
    expect(src).toContain("Go parallel when the TASK spans two surfaces");
  });

  it("G2: linear ladder PRESERVED (parallel block must not replace escalation)", () => {
    expect(src).toContain(
      "**Priority:** built-in > app control > browser > desktop. Always escalate to next tier only if current fails.",
    );
    expect(src).toContain("**Never force escalation.**");
  });

  it("G3: ordering — ladder … never-force … PARALLEL TRACK … CLARIFICATION", () => {
    const iLadder = src.indexOf("**Priority:** built-in > app control > browser > desktop");
    const iNever = src.indexOf("**Never force escalation.**");
    const iParallel = src.indexOf("### PARALLEL TRACK");
    const iClarif = src.indexOf("### CLARIFICATION PROTOCOL");
    expect(iLadder).toBeGreaterThan(-1);
    expect(iNever).toBeGreaterThan(iLadder);
    expect(iParallel).toBeGreaterThan(iNever);
    expect(iClarif).toBeGreaterThan(iParallel);
  });

  it("G4: execution-pattern anchors (alternate / re-sync / coordinate-by-state)", () => {
    const body = src.slice(src.indexOf("### PARALLEL TRACK"), src.indexOf("### CLARIFICATION PROTOCOL"));
    expect(body).toContain("small alternating steps");
    expect(body).toContain("re-sync");
    expect(body).toContain("re-perceive after each track switch");
    expect(body).toContain("Coordinate by state");
  });

  it("G5: DNA lesson file exists in curated pack + key headings", () => {
    const p = path.join(path.dirname(MANIFEST), "lessons", LESSON_OUT);
    expect(fs.existsSync(p)).toBe(true);
    const body = fs.readFileSync(p, "utf8");
    expect(body.length).toBeGreaterThan(400);
    expect(body).toContain("Combo, Not a Fallback");
    expect(body).toContain("## Execution pattern");
    expect(body).toContain("## Anti-patterns");
  });

  it("G6: manifest wired — entry {out,cats,tier} present, counters consistent", () => {
    const m = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const e = m.entries.find((x) => x.out === LESSON_OUT);
    expect(e).toBeTruthy();
    expect(e.cats).toContain("llm-behavior");
    expect(e.tier).toBe("A");
    expect(m.total).toBe(m.entries.length);
    const catCount = m.entries.filter((x) => Array.isArray(x.cats) && x.cats.includes("llm-behavior")).length;
    expect(m.cats["llm-behavior"]).toBe(catCount);
  });

  it("G7: bounded growth — spb + extracted module under sanity ceiling, no dup insert", () => {
    expect(fs.statSync(SPB).size).toBeLessThan(90_000); // [AME C434] ceiling follows the shrinking monster
    expect(fs.statSync(CONTEXT).size).toBeLessThan(90_000); // extracted module must not become the new monster
    expect(src.split("### PARALLEL TRACK").length - 1).toBe(1);
  });
});
