// a1-age-gate-control.test.js — the age gate must be something the user can actually do.
//
// WHY (2026-11-23, row A1-class-repeat, same class as the #acc-beta-gdpr fabrication):
// #acc-beta-age was read at account-billing.js:15 into `ageConfirmed`, but had NO writer anywhere — no inline
// onchange/onclick mirror, no .checked assignment in src/. It was display:none with a hardcoded `checked`, so
// `if (!ageConfirmed)` in doBetaSignUp() was dead code: every signup silently satisfied an age confirmation the
// user was never shown and never performed.
//
// RED on parent (e8a4231da): carrier is hardcoded checked and no visible #acc-su-age control exists.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/account-billing.js"), "utf8");

const tagFor = (id) => {
  const at = HTML.indexOf(`id="${id}"`);
  expect(at).toBeGreaterThan(-1);
  return HTML.slice(HTML.lastIndexOf("<input", at), HTML.indexOf(">", at) + 1);
};

describe("age confirmation gate", () => {
  it("the hidden carrier is never hard-coded checked", () => {
    const tag = tagFor("acc-beta-age");
    expect(tag).toMatch(/display:\s*none/i); // carrier stays hidden
    expect(tag).not.toMatch(/\bchecked\b/); // never claims a confirmation nobody gave
  });

  it("a visible control exists and mirrors into the carrier the submit path reads", () => {
    const tag = tagFor("acc-su-age");
    // the handler legitimately talks about .checked; the ATTRIBUTE is what must be absent
    const attrs = tag.replace(/onchange="[^"]*"/gi, "");
    expect(attrs).not.toMatch(/display:\s*none/i); // the user can see it
    expect(attrs).not.toMatch(/\bchecked\b/); // unticked by default
    expect(tag).toContain("acc-beta-age"); // it is the writer
    expect(tag).toMatch(/onchange/);
  });

  it("the guard in doBetaSignUp is reachable and has its own message", () => {
    const at = SRC.indexOf("async function doBetaSignUp()");
    const block = SRC.slice(at, at + 6000);
    expect(block).toMatch(/if\s*\(\s*!ageConfirmed\s*\)/);
    expect(block).toMatch(/13 or older/i);
  });

  it("an age confirmation is never persisted as a fabricated record", () => {
    const at = SRC.indexOf("async function doBetaSignUp()");
    const block = SRC.slice(at, at + 6000);
    expect(block).not.toMatch(/ageConfirmed:\s*true\b/);
  });
});
