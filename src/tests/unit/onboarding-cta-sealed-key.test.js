// onboarding-cta-sealed-key.test.js — a configured user must not be nagged to "finish setup".
//
// WHY (code review 2026-11-23 11:45). obwResumeCta decided whether to show the persistent "finish setup" pill from
// `k.key`. Since #4364 a sealed key is stored with its plaintext REMOVED and `_encrypted: true` — that is what sealing
// means — so a fully configured user looked unconfigured and kept a permanent setup CTA on the main screen. The CTA exists
// to rescue someone who dismissed setup, not to nag someone who already has working keys.
//
// The same `k.key`-only test lives in connect-tab's first-run gate (a PINNED file, so it is fixed separately under the pin
// protocol rather than blind-edited here).
//
// RED on parent: the CTA only looked at k.key.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = path.join(ROOT, "src/renderer/js/onboarding-wizard.js");

function ctaSource() {
  const src = fs.readFileSync(SRC, "utf8");
  const at = src.indexOf("async function obwResumeCta()");
  expect(at).toBeGreaterThan(-1);
  return src.slice(at, at + 1600);
}

describe("resume CTA", () => {
  it("treats a sealed key as configured (no nag)", () => {
    expect(ctaSource()).toContain("k._encrypted === true");
  });

  it("treats a failed-to-seal key as configured", () => {
    expect(ctaSource()).toContain("k._sealedFailed === true");
  });

  it("still requires a key entry, not any object", () => {
    expect(ctaSource()).toMatch(/k && \(k\.key \|\|/);
  });
});
