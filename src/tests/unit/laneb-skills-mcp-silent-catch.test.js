/**
 * [LaneB 2026-11-10 b41] Pin tests — skills-mcp.js silent-catch diagnostics (Bible §5).
 *
 * Pins 15 sites against regression (someone re-silencing the catches):
 *   - renderer/js/skills-mcp.js: every catch now logs via console.error/warn
 *     (1 probe-warn + 10 toast-catch logs + 3 render-list logs + 1 empty-catch fixed)
 *   - UX behavior preserved EXACTLY: toasts still fire, probe still falls back
 *     to edition defaults, render-lists still render the error into the container
 *
 * Source-level assertions (no DOM needed — renderer file).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "..", "renderer", "js", "skills-mcp.js"), "utf8");

// ── Single owners for what every pin below used to hand-spell ───────────────
// [2026-11-13 re-pin C988] 82420952a flipped file quotes to double-style, so
// every probe here must stay quote-agnostic. That alternation, the [Skills&MCP]
// tag, and the "count occurrences" idiom were each re-typed into every
// assertion; they now have exactly one owner each.
const LOG_TAG = "[Skills&MCP]";
const TAG_RE = LOG_TAG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const QUOTE = `["']`;

/** Every count probe goes through here, which also owns the `g` flag: without it
 *  match() returns only the first hit, turning a count into a presence check. */
const count = (pattern) =>
  (src.match(pattern.flags.includes("g") ? pattern : new RegExp(pattern.source, `${pattern.flags}g`)) || []).length;

/** Number of `console.<level>("[Skills&MCP]…` trails (either quote style). */
const countTaggedLogs = (level) => count(new RegExp(`console\\.${level}\\(${QUOTE}${TAG_RE}`));

/** The `console.error("[Skills&MCP] <label>:", err)` statement one catch logs. */
const taggedCatchLog = (label) => new RegExp(`console\\.error\\(${QUOTE}${TAG_RE} ${label}:${QUOTE}, err\\)`);

/** container-key -> the message the render-list must still surface to the user. */
const RENDER_CONTAINERS = ["skills", "tools", "installed items"];

describe("[LaneB b41] skills-mcp silent-catch diagnostics", () => {
  it("no discarded-error catches remain (catch (_) gone)", () => {
    expect(src).not.toContain("catch (_)");
    expect(src).not.toMatch(/\} catch \((?:_)?\)\s*\{\s*\}/);
  });

  it("all 15 catches log: 14 console.error + 1 console.warn with [Skills&MCP] tag", () => {
    const errors = countTaggedLogs("error");
    const warns = countTaggedLogs("warn");
    expect(errors).toBe(14);
    expect(warns).toBe(1);
    // The headline "15 sites" is now derived, not a third number to keep in sync.
    expect(errors + warns).toBe(15);
  });

  it("every action catch still shows its toast (UX unchanged)", () => {
    expect(count(new RegExp(`skillShowToast\\(${QUOTE}Error: ${QUOTE}`))).toBe(10);
  });

  it("slot-info probe failure still falls back to edition defaults (warn, not crash)", () => {
    expect(count(/_editionSlotCache = \{ used: 0, max: 3, isUnlimited: false \}/)).toBe(2);
    expect(src).toMatch(/slot info probe failed/);
  });

  it("render-lists still render the error into the container (visibility to user kept)", () => {
    for (const what of RENDER_CONTAINERS) expect(src).toContain(`Error loading ${what}:`);
  });

  it("toolPluginUpdateStats empty catch now logs (was: catch (_) {})", () => {
    expect(count(taggedCatchLog("toolPluginUpdateStats"))).toBe(1);
  });
});
