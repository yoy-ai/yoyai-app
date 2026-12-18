"use strict";
/**
 * w1110-a91-registry-loader-probe-visibility.test.js
 *
 * Pins W1110-A91: src/ai/registry-loader.js resolveRegistryPath() catch was
 * bare — the workspace-registry probe failed with ZERO trail, so an operator
 * whose dataDir was unreadable (permissions / broken YOY_DATA_DIR / sandbox)
 * saw the registry silently fall back to the bundled copy with no way to
 * diagnose "why are my workspace model edits not loading".
 *
 * Contract pinned here:
 *  1. source   — the probe catch is no longer bare: it console.warn's with a
 *                reason AND a sentinel comment (best-effort … safe to ignore).
 *  2. source   — anti-regression: no empty-handler catch in registry-loader.js
 *                under ANY binding name (fail-first: exactly one, in the probe).
 *  3. behaviour— with a fresh YOY_DATA_DIR, the module loads, seeds the
 *                workspace copy from bundled, and loadRegistry() serves it —
 *                proving the bundled fallback path still works end-to-end.
 *  4. behaviour— a corrupted workspace copy still loads the registry without
 *                throwing (loadRegistry's own CRITICAL handler returns the
 *                empty-registry shape — degrade, never crash).
 *
 * Harness: loadFresh() owns "isolate YOY_DATA_DIR + fresh require + workspace
 * copy path"; one afterEach restores the env var and removes its temp dirs.
 */

import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SRC = path.resolve(__dirname, "../../ai/registry-loader.js");
const src = fs.readFileSync(SRC, "utf8");

// An empty-handler catch: body empty or comment-only — the same definition as
// the debt scanner's silent_catch signal, so pin and scanner cannot drift. The
// old pin matched one literal spelling, so other shapes regressed green.
const EMPTY_CATCH = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/g;

/** Slice one top-level `function name(...)` block; the next bare `function ` ends it. */
function fnBlock(name) {
  const start = src.indexOf(`function ${name}(`);
  expect(start, `function ${name} not found`).toBeGreaterThan(-1);
  const next = src.indexOf("\nfunction ", start);
  return src.slice(start, next === -1 ? undefined : next);
}

let opened = [];

function loadFresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a91-"));
  opened.push(dir);
  process.env.YOY_DATA_DIR = dir;
  delete require.cache[SRC];
  return { mod: require(SRC), ws: path.join(dir, "workspace", "ai-model-registry.json") };
}

afterEach(() => {
  delete process.env.YOY_DATA_DIR;
  for (const dir of opened) fs.rmSync(dir, { recursive: true, force: true });
  opened = [];
});

describe("W1110-A91 registry-loader probe visibility", () => {
  it("A91-1 source: resolveRegistryPath catch warns with reason + sentinel", () => {
    const body = fnBlock("resolveRegistryPath");
    expect(body).toMatch(/catch\s*\(e\)/);
    expect(body).toMatch(/best-effort.*non-fatal.*safe to ignore/s);
    expect(body).toMatch(
      /console\.warn\("\[registry-loader\] workspace registry probe failed, falling back to bundled:",\s*e\.message\)/,
    );
  });

  it("A91-2 anti-regression: no empty-handler catch anywhere in registry-loader.js", () => {
    const bare = src.match(EMPTY_CATCH) || [];
    expect(bare.length, `empty-handler catches: ${bare.join(" | ")}`).toBe(0);
  });

  it("A91-3 behaviour: fresh dataDir seeds workspace copy and loadRegistry serves it", () => {
    const { mod, ws } = loadFresh();
    const reg = mod.loadRegistry();
    expect(reg).toBeTypeOf("object");
    expect(reg).toHaveProperty("providers");
    expect(Object.keys(reg.providers).length).toBeGreaterThan(0);
    expect(fs.existsSync(ws), "workspace copy should be seeded from bundled").toBe(true);
  });

  it("A91-4 behaviour: corrupted workspace copy degrades to empty-registry shape, never throws", () => {
    const { mod, ws } = loadFresh();
    expect(fs.existsSync(ws)).toBe(true);
    fs.writeFileSync(ws, "{ this is not json");
    mod.invalidateCache();
    const reg = mod.loadRegistry(); // must not throw
    expect(reg).toEqual({ _meta: {}, providers: {} });
  });
});
