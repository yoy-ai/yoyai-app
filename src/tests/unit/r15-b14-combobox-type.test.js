/**
 * R15-B14 — autocomplete combobox typing regression
 *
 * Bug locked down: `type()` set the field value via the native setter and
 * dispatched synthetic `input`/`change` events. Autocomplete widgets that
 * listen for REAL keydown/keyup (Booking.com's flight origin field, Google
 * autocomplete, address pickers) IGNORED those synthetic events, so the
 * suggestion dropdown never opened and the agent stalled at the field
 * ("went to the airport/city field then couldn't get in").
 *
 * Fix: real-keystroke typing via the CDP Input domain + dropdown auto-select,
 * engaged automatically when the target looks like a combobox/autocomplete.
 *
 * The live E2E proof (fixture that ignores synthetic events) lives at
 * launch-review/combobox-fixture.html + r15-b14-combobox-e2e.js. This unit
 * test guards the wiring so the fix cannot silently regress.
 */
const { describe, it, expect } = global;
const fs = require("fs");
const path = require("path");

const CDP_PATH = path.join(__dirname, "..", "..", "tools", "cdp-browser.js");
const SRC =
  fs.readFileSync(CDP_PATH, "utf8") +
  fs.readFileSync(CDP_PATH.replace("cdp-browser.js", "cdp-nav.js"), "utf8") +
  fs.readFileSync(CDP_PATH.replace("cdp-browser.js", "cdp-registry.js"), "utf8") +
  fs.readFileSync(CDP_PATH.replace("cdp-browser.js", "cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("R15-B14 autocomplete combobox typing", () => {
  it("defines the real-keystroke + auto-select helper", () => {
    expect(SRC.includes("async function _typeRealAndSelect(")).toBe(true);
  });

  it("types each character as a REAL CDP key event (not synthetic input)", () => {
    // Quote-agnostic (2026-10-16): W1 refactor uses double quotes — the contract
    // is "real CDP key events", not a quote style. Regex locks the behaviour.
    expect(/_cdpInput\.dispatchKeyEvent\(\{\s*type:\s*['"]keyDown['"]/.test(SRC)).toBe(true);
    expect(/_cdpInput\.dispatchKeyEvent\(\{\s*type:\s*['"]keyUp['"]/.test(SRC)).toBe(true);
  });

  it("detects combobox/autocomplete fields inside type()", () => {
    expect(SRC.includes("aria-autocomplete")).toBe(true);
    expect(SRC.includes("isCombobox")).toBe(true);
    expect(SRC.includes("typedValueVerified")).toBe(true);
  });

  it("auto-selects a dropdown option after real-keystroke typing", () => {
    expect(SRC.includes("comboboxPicked")).toBe(true);
    expect(SRC.includes('role="option"')).toBe(true);
  });

  it("type() routes combobox fields through the helper", () => {
    expect(SRC.includes("if (out.isCombobox) out = await _typeRealAndSelect(")).toBe(true);
  });

  it("unmatched anchors never leave a half-applied patch (arity sanity)", () => {
    // exactly one type() definition, one helper definition
    const typeDefs = (SRC.match(/async function type\(selector, text\) \{/g) || []).length;
    const helperDefs = (SRC.match(/async function _typeRealAndSelect\(/g) || []).length;
    expect(typeDefs).toBe(1);
    expect(helperDefs).toBe(1);
  });
});
