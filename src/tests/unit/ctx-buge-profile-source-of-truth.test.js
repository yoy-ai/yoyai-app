// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// ctx-buge-profile-source-of-truth.test.js — CTX-V3 BUG-E regression guard
//
// WHAT WENT WRONG
//   The chat send path read
//     document.getElementById("context-profile-btn")?.dataset.profile || "balanced"
//   but #context-profile-btn was REMOVED from index.html. The lookup always
//   resolved to undefined, so every outgoing message shipped
//   contextProfile: "balanced" — the user's light/heavy choice (written to
//   localStorage "yoy-context-profile" AND config.context.profile) was never
//   honoured. That is why the live ACO line logged effUtil=55% (balanced)
//   while the config said "heavy".
//
// CONTRACT NOW
//   1. index.html ships NO #context-profile-btn (documents why the old read was dead).
//   2. index-tail.js send payload reads the SAME source of truth the Settings
//      control writes: window._getContextProfileEntry().profile, with a
//      localStorage "yoy-context-profile" fallback, then "balanced".
//   3. The behaviour is EXECUTED, not just grepped: the extracted expression
//      must return "heavy" when the settings state says heavy.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const INDEX_TAIL = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-tail.js"), "utf8");
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");

function contextProfileExpr() {
  const line = INDEX_TAIL.split("\n").find((l) => /^\s*contextProfile:\s/.test(l));
  if (!line) return null;
  return line
    .trim()
    .replace(/^contextProfile:\s*/, "")
    .replace(/,\s*$/, "");
}

function runExpr(expr, { window, localStorage }) {
  // eslint-disable-next-line no-new-func
  return new Function("window", "localStorage", "return (" + expr + ");")(window, localStorage);
}

describe("CTX-V3 BUG-E — send path honours the user's context profile", () => {
  it("index.html no longer ships #context-profile-btn (the dead source the old read depended on)", () => {
    expect(INDEX_HTML).not.toContain('id="context-profile-btn"');
  });

  it("index-tail.js send payload does NOT read the removed #context-profile-btn dataset", () => {
    expect(INDEX_TAIL).not.toContain('getElementById("context-profile-btn")');
  });

  it("send payload reads the Settings source of truth (_getContextProfileEntry / localStorage)", () => {
    const expr = contextProfileExpr();
    expect(expr).toBeTruthy();
    expect(expr).toContain("_getContextProfileEntry");
    expect(expr).toContain("yoy-context-profile");
  });

  it("EXECUTES: a saved heavy profile is what the payload carries (not balanced)", () => {
    const expr = contextProfileExpr();
    const got = runExpr(expr, {
      window: { _getContextProfileEntry: () => ({ profile: "heavy" }) },
      localStorage: { getItem: () => "heavy" },
    });
    expect(got).toBe("heavy");
  });

  it("falls back to localStorage when the state getter is absent (early boot)", () => {
    const expr = contextProfileExpr();
    const got = runExpr(expr, {
      window: {},
      localStorage: { getItem: () => "light" },
    });
    expect(got).toBe("light");
  });

  it("falls back to balanced when nothing is saved, and survives a throwing localStorage", () => {
    const expr = contextProfileExpr();
    expect(runExpr(expr, { window: {}, localStorage: { getItem: () => null } })).toBe("balanced");
    expect(
      runExpr(expr, {
        window: {},
        localStorage: {
          getItem: () => {
            throw new Error("blocked");
          },
        },
      }),
    ).toBe("balanced");
  });
});
