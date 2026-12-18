/**
 * D13-F001 — recipe fingerprint must fall back to `app` for object targets.
 *
 * FAIL-FIRST PROOF (regression for the defect fixed 2026-10-12):
 * fingerprintRequest used an if/else-if chain:
 *   if (target is string) …
 *   else if (target is object) target = target.label || target.name || ""
 *   else if (typeof app === "string") target = app
 * When `target` IS an object but exposes neither label nor name, the middle branch
 * matched and produced "", so the `app` fallback was UNREACHABLE — the fingerprint
 * lost all task identity ("click:"). The module's own test advertises
 * "uses object target label/name, falls back to app", so this is a latent logic bug:
 * recipe read-back would treat every such call as the same task.
 *
 * Fix: consult `app` whenever the resolved target is empty (independent of why).
 *
 * Uses Vitest globals (describe/it/expect).
 */
const { fingerprintRequest } = require("../../runtime/automation/recipe-readback.js");

describe("D13-F001 — fingerprintRequest app fallback", () => {
  it("falls back to app when an object target carries no label/name", () => {
    expect(fingerprintRequest({ action: "click", target: { description: "Save" }, app: "Excel" })).toBe("click:excel");
  });

  it("keeps label/name precedence when the object target has one (no regression)", () => {
    expect(fingerprintRequest({ action: "click", target: { label: "OK" } })).toBe(
      fingerprintRequest({ action: "click", target: "ok" }),
    );
  });

  it("keeps the no-target app case (no regression)", () => {
    expect(fingerprintRequest({ action: "open", app: "Blender" })).toBe("open:blender");
  });
});
