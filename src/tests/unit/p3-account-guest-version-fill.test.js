/**
 * p3-account-guest-version-fill.test.js
 *
 * FOUND LIVE 2026-12-07, minutes after PR #4997 merged: the guest version pill still read "—" on a fresh
 * instance, while `window.YOY.getVersionInfo()` returned {"version":"1.7.1"} and calling
 * `_renderAccountVersionLabel()` by hand filled the pill with "v1.7.1".
 *
 * So #4997 fixed WHICH pills get filled, but the renderer was only ever CALLED from
 * `_renderAccountSignedIn()` — the signed-in path. A guest never reaches it.
 *
 * CONTRACT PINNED HERE
 *   1. `loadAccountTab()` renders the version label on EVERY path (guest included), before the
 *      auth branching can return
 *   2. the renderer still fills BOTH pills (guest + signed-in) — #4997's fix is kept
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ACCOUNT = path.resolve(__dirname, "../../renderer/js/account.js");
const src = fs.readFileSync(ACCOUNT, "utf8");

describe("a guest sees a real version, not an em dash", () => {
  it("1. loadAccountTab() calls the version renderer before the auth branching", () => {
    const start = src.indexOf("async function loadAccountTab()");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf("// Alias for legacy DOMContentLoaded call", start));
    const call = body.indexOf("_renderAccountVersionLabel()");
    const firstGuestBranch = body.indexOf('showAccountAuthForm("signup")');
    expect(call).toBeGreaterThan(-1); // called on the shared path…
    expect(firstGuestBranch).toBeGreaterThan(-1);
    expect(call).toBeLessThan(firstGuestBranch); // …before the guest branch can run
  });

  it("2. the renderer fills both pills (guest + signed-in) — #4997 kept", () => {
    const start = src.indexOf("async function _renderAccountVersionLabel()");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, start + 1400);
    expect(body).toContain("acc-guest-version-label");
    expect(body).toContain("acc-version-label");
    expect(body).toMatch(/for \(const id of \[/);
  });
});
