/**
 * W1110-A115 pin test — email-handlers.js silent-catch sentinels
 * Lane: fix/email-handlers-silent-catch-w1110
 * Guarantees: 3 previously-empty catch sites carry on-vocab sentinel
 * comments; control flow (setTimeout 15s prewarm, digest broadcast,
 * VIP push console fallback) unchanged; no empty catch reintroduced.
 *
 * [2026-11-17 08:21 beat] The sentinel checks were LINE-WINDOW pins
 * (lines.slice(500, 510)) plus a total-length pin (720). Both were states, not
 * mechanisms: the moment 42 lines moved out of the file the sentinels were
 * still there and intact, and the test still went red. Removed the length pin
 * and anchored each sentinel to its own implementation line, so the test now
 * fails when the SENTINEL disappears — which is what it always claimed to
 * measure. The envelope owner (A115-6) is the mechanism that replaced them.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, "..", "..", "ipc", "email-handlers.js");
const src = readFileSync(FILE, "utf8");

/** Context that follows a unique implementation line — index-free by design. */
const windowAfter = (needle, span = 400) => {
  const i = src.indexOf(needle);
  expect(i, `anchor not found: ${needle}`).toBeGreaterThan(-1);
  return src.slice(i, i + span);
};

describe("W1110-A115 email-handlers.js silent-catch sentinels", () => {
  it("A115-0: file surface — registerEmailHandlers export intact", () => {
    expect(src).toContain("function registerEmailHandlers(");
    expect(src).toMatch(/module\.exports\s*=\s*function registerEmailHandlers\(/);
  });

  it("A115-1: VIP push console fallback has on-vocab sentinel", () => {
    const ctx = windowAfter("console.info(txt)");
    expect(ctx).toMatch(/catch \(_\) \{[^}]*best-effort[^}]*VIP push[^}]*non-fatal[^}]*\}/);
  });

  it("A115-2: prewarm scheduling guard has on-vocab sentinel", () => {
    const ctx = windowAfter("}, 15000);");
    expect(ctx).toMatch(/catch \(_\) \{[^}]*best-effort[^}]*prewarm[^}]*non-fatal[^}]*\}/);
    expect(ctx).toContain("cold index"); // explains the fallback consequence
  });

  it("A115-3: digest broadcast has on-vocab sentinel", () => {
    const ctx = windowAfter('win.webContents.send("email-digest"');
    expect(ctx).toMatch(/catch \(_\) \{[^}]*best-effort[^}]*broadcast[^}]*non-fatal[^}]*\}/);
  });

  it("A115-4: regression guard — zero empty catch bodies remain", () => {
    // empty catch: catch clause whose body is only whitespace/absent
    const empties = src.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || [];
    expect(empties.length).toBe(0);
  });

  it("A115-5: control-flow pins — prewarm chain + broadcast wiring preserved", () => {
    // 15s delayed prewarm with its own non-fatal .catch surface
    expect(src).toContain("setTimeout(() => {");
    expect(src).toMatch(/\.then\(\(ok\) => console\.info\("\[Email\] semantic prewarm "/);
    expect(src).toMatch(/\.catch\(\(e\) => console\.warn\("\[Email\] semantic prewarm \(non-fatal\): "/);
    // digest engine wiring
    expect(src).toContain("digestEngine.onDigest(_broadcastDigest);");
    expect(src).toContain("global.__emailDigestEngine = digestEngine;");
    // C777 second-chance VIP wiring preserved
    expect(src).toContain("[2026-11-08 fix C777]");
    expect(src).toMatch(/digestEngine\.setVipPush\(deps\.pushToChat \|\|/);
  });

  it("A115-6: one owner for the IPC failure envelope — no hand-rolled copies left", () => {
    // The mechanism: every handler that answered { success:false, ... } in a
    // catch now asks the same owner. Twenty-one copies were twenty-one chances
    // for one of them to answer undefined.
    expect(src).toContain("const _fail = (channel, err) =>");
    // code lines only — the owner's own scar comment quotes the old shape
    const codeLines = src.split("\n").filter((l) => !l.trim().startsWith("//"));
    const handRolled = codeLines.join("\n").match(/success: false, error: (?:e|err)\.message/g) || [];
    expect(handRolled.length).toBe(0);
    const callSites = src.match(/_fail\("/g) || [];
    // [2026-12-20] +2: calendar-set-ics-url / calendar-get-ics-url (Google
    // Calendar secret iCal link — the no-OAuth path) answer through the same
    // _fail owner → 23.
    expect(callSites.length).toBe(23);
  });
});
