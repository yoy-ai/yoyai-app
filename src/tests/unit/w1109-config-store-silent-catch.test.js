/**
 * W1109 pin test — config-store silent-catch sweep (7 EMPTY + 3 SILENT -> 0)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex):
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Census contract: file findings = 0 (was 10 — 7 EMPTY saveConfig/_decryptKeys
 * + 3 SILENT _decryptKeys fallback probes). Behaviour contract: save/decrypt
 * degradation now leaves a trail instead of swallowing (config-loss UX bugs).
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "config-store.js");
const { src, unhandled } = unhandledCatches(FILE);

describe("W1109 config-store silent-catch pin", () => {
  test("all catch blocks in config-store.js are acknowledged (census contract: 0 findings)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("customEndpoint decrypt failure leaves a locked-key trail (was silent lock)", () => {
    expect(src).toMatch(/customEndpoint key decrypt failed — left locked/);
  });

  test("skills↔enhancements sync skip and wipe-guard skip leave trails (fail-open but diagnosable)", () => {
    expect(src).toMatch(/skills↔enhancements sync skipped/);
    expect(src).toMatch(/wipe-guard skipped/);
  });

  test("single-owner round-trip probe is documented expected-path (no per-save noise)", () => {
    // 2026-11-14: three hand-copied MS-STORE-CERT probes in saveConfig
    // (apiKeys/enhancements/skills) collapsed into __safeBlobOrKeepPlain.
    const probes = src.match(/expected-path probe: a throw here fails the verify/g) || [];
    expect(probes.length).toBe(1);
    const fallbacks = src.match(/expected-path: safeStorage decrypt failed/g) || [];
    // 2026-11-18 re-anchor: _decryptKeys CC55 split merged enhancements/skills
    // into single owner _decryptKeyedEntry — 3 fallback probes -> 2.
    expect(fallbacks.length).toBe(2);
  });
});
