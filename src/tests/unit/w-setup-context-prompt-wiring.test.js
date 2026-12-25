"use strict";
/**
 * Guard — the USER SETUP live block MUST stay wired into buildSystemPrompt().
 *
 * Why this guard exists (2026-12-21):
 *   The "## ⚙️ USER SETUP" block only reaches the LLM if `_appendSetupContext()`
 *   is actually CALLED on both prompt-build paths (cold start + cache hit).
 *   We have already shipped two bugs of this exact "dead wiring" shape:
 *     - global.calendarIntelligence was never assigned at boot → calendar line
 *       in the block + 8 calendar agent tools were dead.
 *     - IntegrationManager.getSystemPrompt() had zero chat-path callers.
 *   buildSetupContext() is unit-tested in isolation, but nothing pinned the
 *   CALL SITES — deleting one line would silently blind the LLM again and no
 *   test would go red.
 *
 * If this test fails: someone removed the wire-in. Re-add
 *   `system = _appendSetupContext(system);` (cold path) and
 *   `out    = _appendSetupContext(out);`    (cache-hit path).
 */

const fs = require("fs");
const path = require("path");

const SRC_FILE = path.join(__dirname, "..", "..", "runtime", "sdk", "system-prompt-builder.js");
const src = fs.readFileSync(SRC_FILE, "utf8");

describe("setup-context block is wired into the system prompt", () => {
  test("the injector function exists", () => {
    expect(src).toContain("function _appendSetupContext(");
  });

  test("both prompt-build paths CALL the injector (>= 2 call sites)", () => {
    const calls = src.match(/^\s*(?:system|out)\s*=\s*_appendSetupContext\(/gm) || [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  test("the injector calls buildSetupContext()", () => {
    expect(src).toContain("buildSetupContext()");
  });

  test("the block marker string stays the documented heading", () => {
    expect(src).toContain("## ⚙️ USER SETUP");
  });
});
