/**
 * [P0 2026-11-01] config-store save must not throw TDZ/scope ReferenceError.
 *
 * Boss-visible fleet P0 (since b85f94c8e, Oct 29): EVERY config save failed —
 * red banner "Could not save API keys: writeFileAtomicSync is not defined",
 * reordered keys reverting, no preferences persisting. Cause: the require was
 * parked inside the seal-secrets try{} block (block-scoped const) while
 * saveConfig used the identifier in the outer function scope.
 */
const fs = require("node:fs");
const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const FILE = path.join(SRC, "src/config-store.js");

describe("P0 config-store atomic-write scope (b85f94c8e regression)", () => {
  const src = fs.readFileSync(FILE, "utf8");

  it("1. require lives at module scope (outside any function/try block)", () => {
    const reqLine = 'const { writeFileAtomicSync } = require("./runtime/util/atomic-write");';
    const idx = src.indexOf(reqLine);
    expect(idx).toBeGreaterThan(-1);
    // module scope = appears before the first function declaration
    const firstFn = src.search(/^function /m);
    expect(idx).toBeLessThan(firstFn);
  });

  it("2. exactly one require of atomic-write (no stray duplicate inside saveConfig)", () => {
    const matches = src.match(/writeFileAtomicSync\s*\}\s*=\s*require/g) || [];
    expect(matches.length).toBe(1);
  });

  it("3. saveConfig still calls writeFileAtomicSync for the atomic write", () => {
    expect(src).toMatch(/writeFileAtomicSync\(ctx\.CONFIG_FILE/);
  });
});
