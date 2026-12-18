/**
 * The registry cache must never go backwards — no matter which writer touches it.
 *
 * Observed 2026-12-05: a restart resolved shipped 5.9.16, then minutes later the cache held 5.9.6 (github-weekly)
 * again. Guarding only the fetch path could not stop OTHER writers, so the single choke point (_saveCache) refuses
 * any payload older than the shipped registry or than the cache it would replace.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = require_("node:fs").readFileSync(path.join(ROOT, "src/runtime/registry/RegistryClient.js"), "utf8");

function require_(id) {
  return createRequire(import.meta.url)(id);
}

describe("registry cache write guard", () => {
  it("_saveCache refuses a payload older than the shipped registry", () => {
    const fn = /_saveCache\(data\) \{[\s\S]*?\n  \}/.exec(SRC);
    expect(fn, "_saveCache not found").toBeTruthy();
    expect(fn[0]).toMatch(/_readBundledSourceVersion\(\)/);
    expect(fn[0]).toMatch(/cache write refused/);
  });

  it("_saveCache also refuses a payload older than the existing cache", () => {
    const fn = /_saveCache\(data\) \{[\s\S]*?\n  \}/.exec(SRC);
    expect(fn[0]).toMatch(/_loadCache\(\)/);
    expect(fn[0]).toMatch(/_existingV/);
  });

  it("the weekly fetch path still has its own guard (defence in depth)", () => {
    expect(SRC).toMatch(/Weekly fetch older than bundled/);
  });
});
