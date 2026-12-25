"use strict";
/**
 * Guard — the USER SITUATION blocks MUST reach the PRIMARY prompt path.
 *
 * Why this guard exists (2026-12-23):
 *   getIdentity / getActions / getBrowserActivity / getKnowledgeSituation /
 *   getScheduleSituation were only ever called from the FALLBACK prompt
 *   (chatroom/personality-prompt.js). The primary path — buildSystemPrompt() —
 *   carried none of them, so on a normal turn the LLM saw only the compact
 *   USER SETUP line and not who the user is, what we already did, where we
 *   already worked, what they already gave us, or what is already armed.
 *
 *   Same "dead wiring" shape as the USER SETUP block pin: the getters are
 *   unit-tested in isolation, but nothing pinned the CALL SITES.
 *
 * If this test fails: someone removed the wire-in. Re-add
 *   `system = _appendSituationContext(system);` (cold path) and
 *   `out    = _appendSituationContext(out);`    (cache-hit path).
 */

const fs = require("fs");
const path = require("path");

const SRC_FILE = path.join(__dirname, "..", "..", "runtime", "sdk", "system-prompt-builder.js");
const src = fs.readFileSync(SRC_FILE, "utf8");

const USR_PATH = require.resolve("../../runtime/sdk/user-situation-registry");
const spb = require("../../runtime/sdk/system-prompt-builder");

/** Swap the registry for a fake for the duration of fn(). */
function withFakeRegistry(fake, fn) {
  const prev = require.cache[USR_PATH];
  require.cache[USR_PATH] = { id: USR_PATH, filename: USR_PATH, loaded: true, exports: fake };
  try {
    return fn();
  } finally {
    if (prev) require.cache[USR_PATH] = prev;
    else delete require.cache[USR_PATH];
  }
}

describe("USER SITUATION is wired into the PRIMARY system prompt path", () => {
  test("the injector function exists", () => {
    expect(src).toContain("function _appendSituationContext(");
  });

  test("both prompt-build paths CALL the injector (>= 2 call sites)", () => {
    const calls = src.match(/^\s*(?:system|out)\s*=\s*_appendSituationContext\(/gm) || [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  test("sits AFTER the staticPrefix cut (per-turn, never baked into the cache)", () => {
    const coldIdx = src.indexOf("system = _appendSituationContext(system)");
    const staticIdx = src.indexOf("_sysPromptCache.staticPrefix = _cutAtPerTurnTail(system)");
    expect(staticIdx).toBeGreaterThan(-1);
    expect(coldIdx).toBeGreaterThan(staticIdx);
  });

  test("appends the registry blocks to the prompt", () => {
    const out = withFakeRegistry(
      {
        getIdentity: () => "## Identity Core (Layer 0)\nOwner: Andy Tse",
        getActions: () => "## RECENT ACTIONS\n- did the thing",
        getBrowserActivity: () => "",
        getKnowledgeSituation: () => "",
        getScheduleSituation: () => "",
      },
      () => spb._appendSituationContext("BASE PROMPT"),
    );
    expect(out.startsWith("BASE PROMPT")).toBe(true);
    expect(out).toContain("Identity Core");
    expect(out).toContain("RECENT ACTIONS");
  });

  test("fail-open: a throwing getter never drops the other blocks", () => {
    const out = withFakeRegistry(
      {
        getIdentity: () => {
          throw new Error("boom");
        },
        getActions: () => "## RECENT ACTIONS\n- still here",
        getBrowserActivity: () => "",
        getKnowledgeSituation: () => "",
        getScheduleSituation: () => "",
      },
      () => spb._appendSituationContext("BASE PROMPT"),
    );
    expect(out).toContain("RECENT ACTIONS");
  });

  test("idempotent: a second call does not duplicate the blocks", () => {
    const fake = {
      getIdentity: () => "## Identity Core (Layer 0)\nOwner: Andy Tse",
      getActions: () => "",
      getBrowserActivity: () => "",
      getKnowledgeSituation: () => "",
      getScheduleSituation: () => "",
    };
    const once = withFakeRegistry(fake, () => spb._appendSituationContext("BASE PROMPT"));
    const twice = withFakeRegistry(fake, () => spb._appendSituationContext(once));
    expect(twice).toBe(once);
  });

  test("no data → prompt returned unchanged", () => {
    const out = withFakeRegistry(
      {
        getIdentity: () => "",
        getActions: () => "",
        getBrowserActivity: () => "",
        getKnowledgeSituation: () => "",
        getScheduleSituation: () => "",
      },
      () => spb._appendSituationContext("BASE PROMPT"),
    );
    expect(out).toBe("BASE PROMPT");
  });
});
