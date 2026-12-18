/**
 * always-allow-save-failure-truthful.test.js — "Always Allow" must not claim permanence it did not store.
 *
 * DEFECT (found by code review 2026-11-24, Charles): src/renderer/js/connect-tail.js alwaysBtn.onclick wrapped
 * window.YOY.saveApprovedTool in try/catch where the catch only console.warn'd, then unconditionally called
 * respond(true, "always") and toasted "⭐ X is now permanently trusted — won't ask again".
 * saveApprovedTool answers {success:false} (not a throw-free success) when the config write fails — read-only data
 * dir, locked keyring, full disk — which assertIpcOk turns into a throw. So on an unwritable config the user was
 * told "permanently trusted" and the very next turn asked again: user-visible as "the app forgets my choice", with
 * no error shown. This is the renderer half of the same family approval-memory.js fixed on the main side.
 *
 * WHAT MUST HOLD: the approval scope handed back to main is "always" ONLY when the save was confirmed; otherwise
 * the click is honoured for this turn ("once") and the user is told the setting was not saved.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "../../renderer/js/connect-tail.js");
const src = fs.readFileSync(SRC, "utf8");

// The alwaysBtn handler block, isolated so assertions cannot accidentally match other handlers.
function alwaysHandlerBlock() {
  const start = src.indexOf('const alwaysBtn = _q("#devmode-always-btn");');
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf("});", src.indexOf("showToast(", start));
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("Always Allow tells the user only what it stored", () => {
  it("tracks whether the save actually succeeded", () => {
    const block = alwaysHandlerBlock();
    expect(block).toMatch(/savedPermanently/);
    // the flag may only be set from the success path of the save call
    const saveIdx = block.indexOf("saveApprovedTool");
    const flagIdx = block.indexOf("savedPermanently = true");
    expect(flagIdx).toBeGreaterThan(saveIdx);
  });

  it('approval scope is "always" only when the save was confirmed', () => {
    const block = alwaysHandlerBlock();
    // must be conditional, not the old unconditional respond(true, "always")
    expect(block).not.toMatch(/catch\s*\([^)]*\)\s*\{[^}]*\}\s*respond\(true,\s*"always"\)/s);
    expect(block).toMatch(/respond\(true,\s*savedPermanently\s*\?\s*"always"\s*:\s*"once"\)/);
  });

  it("the 'permanently trusted' toast is unreachable when the save failed", () => {
    const block = alwaysHandlerBlock();
    const successToastIdx = block.indexOf("is now permanently trusted");
    expect(successToastIdx).toBeGreaterThan(-1);
    // the success toast must sit inside an if (savedPermanently) guard
    const guardIdx = block.lastIndexOf("if (savedPermanently)", successToastIdx);
    expect(guardIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeLessThan(successToastIdx);
    // and an honest failure message must exist
    expect(block).toMatch(/could not be saved/i);
  });
});
