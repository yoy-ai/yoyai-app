/**
 * beat1628 — the desktop-sense invalidation hook must have ONE installer.
 *
 * ROOT CAUSE under test: the constructor guard read
 *     if ((sense && typeof sense._onInvalidate === "undefined") || true) {
 * The `|| true` made the predicate permanently true, so the "already hooked?"
 * check it was plainly written to perform never ran. Every A11yBridge
 * construction therefore re-wrapped sense._onInvalidate and chained the
 * PREVIOUS closure into the new one: handler depth grew with instance count,
 * each instance stayed reachable from the hook forever, and one sense event
 * fanned out once per bridge ever built.
 *
 * NOTE ON MODULE IDENTITY (why this file uses createRequire): the first draft of
 * this test used `import { sense }`. Vitest's ESM interop hands back a wrapper,
 * while a11y-bridge does `require('./desktop-sense')` internally — two distinct
 * objects. Assigning a sentinel to the imported wrapper therefore never reached
 * the object the bridge mutates, and the assertions passed on the BROKEN code.
 * createRequire pins both sides to the same CJS singleton, which is what makes
 * this test discriminate (verified: fails on the `|| true` version).
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { sense } = require("../../tools/desktop-sense.js");
const { A11yBridge } = require("../../tools/a11y-bridge.js");

describe("beat1628 — a11y sense hook single owner", () => {
  it("installs the invalidation hook once, not once per instance", () => {
    let upstream = 0;
    sense._onInvalidate = () => {
      upstream += 1;
    };

    const first = new A11yBridge({ helperPath: "/bin/true" });
    const hookAfterFirst = sense._onInvalidate;
    const second = new A11yBridge({ helperPath: "/bin/true" });
    const hookAfterSecond = sense._onInvalidate;

    expect(typeof hookAfterFirst).toBe("function");
    expect(typeof hookAfterSecond).toBe("function");
    // Installed once. On the `|| true` version this is a fresh chained closure.
    expect(hookAfterSecond).toBe(hookAfterFirst);

    hookAfterSecond({ type: "window-mutation" });

    // The pre-existing handler runs once — no per-instance fan-out.
    expect(upstream).toBe(1);
    // The live dispatch target still does its job: both caches dropped.
    expect(first._cacheExpiry).toBe(0);
    expect(second._cacheExpiry).toBe(0);
  });
});
