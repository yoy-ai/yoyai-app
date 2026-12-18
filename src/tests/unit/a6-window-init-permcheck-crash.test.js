/**
 * a6-window-init-permcheck-crash — main-process crash found live during row 173
 * (reliability:network-flap-mid-stream E2E, beat 2026-11-22T2242).
 *
 * DEFECT: `const deviceSemantics = require("./shared/security-device-semantics")`
 * was declared INSIDE the setPermissionRequestHandler closure, but the sibling
 * setPermissionCheckHandler callback also referenced `deviceSemantics`. A
 * permission *check* (renderer reload → navigator.mediaDevices query) threw
 * `ReferenceError: deviceSemantics is not defined` and CRASHED the whole main
 * process (evidence: /tmp/uat-inst0.log, fleet bed died mid-E2E).
 *
 * CLASS CONTRACT (scope-level agnostic — fixes may hoist to module scope OR to
 * the enclosing session scope, e.g. the [A2 scope fix] landed on main):
 *   1. Exactly ONE require of the shared semantics module.
 *   2. Exactly ONE `deviceSemantics` declaration in the file (no shadows).
 *   3. The declaration precedes the setPermissionCheckHandler registration, so
 *      the check handler always resolves the same binding (the crash vector).
 *   4. No declaration appears at/after the setPermissionRequestHandler
 *      registration — the original crash shape (closure-local decl inside a
 *      handler callback). RED on parent 5dfa3ca2b, GREEN on fixed main.
 *   5. Every runtime use of `deviceSemantics.` sits after the declaration.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const SRC = fs.readFileSync(path.join(ROOT, "src/window-init.js"), "utf8");

const REQ = 'require("./shared/security-device-semantics")';
const declRe = /\bconst\s+deviceSemantics\b/g;

const decls = [...SRC.matchAll(declRe)].map((m) => m.index);
const reqAt = SRC.indexOf(REQ);
const checkHandlerAt = SRC.indexOf("setPermissionCheckHandler");
const requestHandlerAt = SRC.indexOf("setPermissionRequestHandler");
const uses = [...SRC.matchAll(/\bdeviceSemantics\./g)].map((m) => m.index);

describe("a6 window-init permcheck crash — deviceSemantics single owner", () => {
  it("exactly one require of the shared semantics module", () => {
    expect(SRC.split(REQ).length - 1).toBe(1);
  });

  it("exactly one deviceSemantics declaration (no shadow copies)", () => {
    expect(decls.length).toBe(1);
    expect(reqAt).toBeGreaterThan(-1);
  });

  it("the declaration precedes the setPermissionCheckHandler registration (crash vector)", () => {
    expect(checkHandlerAt).toBeGreaterThan(-1);
    expect(decls[0]).toBeLessThan(checkHandlerAt);
  });

  it("no declaration inside a permission-handler closure (the original crash shape)", () => {
    expect(requestHandlerAt).toBeGreaterThan(-1);
    expect(SRC.slice(requestHandlerAt)).not.toMatch(declRe);
  });

  it("every runtime use of deviceSemantics resolves after the declaration", () => {
    expect(uses.length).toBeGreaterThanOrEqual(3); // cameraAllowed + 2x micAllowed
    for (const u of uses) expect(u, `use at ${u}`).toBeGreaterThan(decls[0]);
  });
});
