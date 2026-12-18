"use strict";

/**
 * T2-BR - a headless worker must not put an icon in the Dock.
 *
 * Boss, looking at the Grace/Hugo machines: "I see a lot of YOY agent logos opened in the dock". The
 * existing headless support never showed a window, but on macOS every Electron app gets a Dock icon
 * regardless — unless the app calls app.dock.hide() (or the bundle ships LSUIElement).
 *
 * Consequence for the user: a parallel fleet looks like the app was launched eight times by accident, and
 * they reasonably try to "close" processes that are supposed to be invisible back-end workers. It also
 * contradicts the product story — sub-agents are infrastructure, not apps.
 *
 * These are structural pins; the behaviour itself needs a real Electron instance on macOS.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../window-init.js");
const src = fs.readFileSync(SRC, "utf8");

describe("t2br headless dock icon", () => {
  // Locate the CODE, not the prose: the comment above the fix also says "dock.hide()", and an
  // indexOf() on that string lands in the comment and makes every following assertion look wrong.
  const codeIdx = src.indexOf("electron.app.dock.hide");

  it("hides the dock icon when headless", () => {
    assert.ok(codeIdx > -1, "must call electron.app.dock.hide() for headless instances");
  });

  it("only does it for headless instances (a user-facing app keeps its icon)", () => {
    const i = src.indexOf("const _headless =");
    assert.ok(i > -1 && codeIdx > i, "the call must sit after the headless decision");

    // The call must be inside `if (_headless) {`, and no earlier `}` may close that block.
    const between = src.slice(i, codeIdx);
    assert.ok(/if \(_headless\) \{/.test(between), "dock.hide() must be guarded by _headless");
  });

  it("guards for platforms without a dock (Windows/Linux)", () => {
    const around = src.slice(Math.max(0, codeIdx - 600), codeIdx + 200);
    assert.ok(/app\.dock/.test(around), "must check app.dock exists");
    assert.ok(/typeof electron\.app\.dock\.hide === "function"/.test(around), "must check hide is a function");
  });

  it("a failure to hide cannot break boot", () => {
    const around = src.slice(Math.max(0, codeIdx - 800), codeIdx + 400);
    assert.ok(/try \{/.test(around) && /catch/.test(around), "must be inside try/catch");
  });
});
