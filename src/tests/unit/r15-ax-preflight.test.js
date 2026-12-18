/**
 * r15-ax-preflight.test.js — R15 pass1 regression: AX permission preflight.
 *
 * Contract (Grace E4/E5 audit P1-4 — silent keyboard/mouse failure killer):
 *   AX-1  ax-permission module exists and exports checkAx + axRequirementError
 *   AX-2  checkAx() resolves { granted: boolean } on any platform (never throws)
 *   AX-3  axRequirementError mentions the System Settings fix path
 *   AX-4  _typeText gates on AX BEFORE any injection attempt
 *   AX-5  _mouseClick gates on AX BEFORE any injection attempt
 *   AX-6  _pressKey gates on AX BEFORE any injection attempt
 *   SG-1  source guard: all three injectors require ax-permission (no removal)
 */
const fs = require("fs");
const path = require("path");

const repoRoot = path.resolve(__dirname, "../../..");
const axPath = path.join(repoRoot, "src/tools/ax-permission.js");
const dtPath = path.join(repoRoot, "src/tool-handlers/desktop-tools.js");

describe("R15 pass1 — AX permission preflight (P1-4 silent-failure killer)", () => {
  test("AX-1: ax-permission module exports checkAx + axRequirementError", () => {
    expect(fs.existsSync(axPath)).toBe(true);
    const mod = require(axPath);
    expect(typeof mod.checkAx).toBe("function");
    expect(typeof mod.axRequirementError).toBe("function");
  });

  test("AX-2: checkAx() resolves without throwing (non-mac always granted)", async () => {
    const { checkAx } = require(axPath);
    const r = await checkAx();
    expect(typeof r.granted).toBe("boolean");
    expect(r.granted).toBe(true); // test env is CI/non-blocked; darwin with grant also true
  });

  test("AX-3: axRequirementError gives the user an actionable fix path", () => {
    const { axRequirementError } = require(axPath);
    const msg = axRequirementError("keyboard_type");
    expect(msg).toMatch(/Accessibility/i);
    expect(msg).toMatch(/System Settings/i);
    expect(msg).toMatch(/keyboard_type/);
    expect(msg).toMatch(/Do NOT retry repeatedly/i);
  });

  test("SG-1: _typeText / _mouseClick / _pressKey all gate on AX (source guard)", () => {
    const src = fs.readFileSync(dtPath, "utf8");
    const gates = src.match(/axRequirementError\(/g) || [];
    expect(gates.length).toBeGreaterThanOrEqual(3);
    expect(src).toMatch(/_typeText = async function[\s\S]{0,900}checkAx\(\)/);
    // [debt cc40 2026-11-19] _mouseClick decomposed: AX gate lives in single-owner
    // _mouseClickAxGate (checkAx verbatim); orchestrator must call it first thing.
    expect(src).toMatch(/_mouseClick = async function[\s\S]{0,700}_mouseClickAxGate\(\)/);
    expect(src).toMatch(/_mouseClickAxGate = async function[\s\S]{0,700}checkAx\(\)/);
    expect(src).toMatch(/_pressKey = async function[\s\S]{0,700}checkAx\(\)/);
  });

  test("AX-4/5/6: blocked result shape is { success:false, blocked:'ax-permission' } (source guard)", () => {
    const src = fs.readFileSync(dtPath, "utf8");
    const blocked = src.match(/blocked: "ax-permission"/g) || [];
    expect(blocked.length).toBe(3); // typeText + mouseClick + pressKey
  });
});
