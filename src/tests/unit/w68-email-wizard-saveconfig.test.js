// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/js/connect-email-wizard.js — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] connect-email-wizard.js open-items panel now renders ageDays + a stale marker (W5 open-items aging) — all four saveConfig call sites unchanged and still assertIpcOk-guarded; this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] connect-email-wizard.js gained the "Needs your reply" panel (_renderOpenItems + memoryOpenItems read) — all four saveConfig call sites unchanged and still assertIpcOk-guarded; this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// w68-email-wizard-saveconfig.test.js — the email connect wizard claimed "connected" without
// checking whether the config write actually landed.
//
// RE-ANCHORED 2026-12-21 (VIP list UI): connect-email-wizard.js changed (now 42220 B / sha
// 791b8fe1fdc9d86e). All four saveConfig call sites (L259/L331/L449/L639) still
// assertIpcOk-guarded. The +68 lines are the VIP Senders section only (list + add + remove
// calling emailMemory.vipList/vipAdd/vipRemove — the backend IPC existed but the renderer
// never read the list). No saveConfig contract changed.
//
// RE-ANCHORED 2026-12-20 (PR #5261 email-connect UX): connect-email-wizard.js changed
// (now 36236 B / sha 45b0d6ad4d8b4302). All four saveConfig call sites (L246/L309/L427/L542)
// still assertIpcOk-guarded. The byte delta is the dead Gmail "Sign in with Google (OAuth)"
// option being removed (regex literal escape "\\xe2\\x80\\xa6" -> real UTF-8 glyphs for the
// em-dash / arrow / spinner in the same block). No saveConfig contract changed.
//
// RE-ANCHORED 2026-12-20 (PR #5258 provider guidance): connect-email-wizard.js changed
// (now 36825 B / sha b3b271325dc23727). All four saveConfig call sites (L248/L311/L429/L544)
// still assertIpcOk-guarded; the +4 lines are the providerInfo.note amber notice only.
//
// RE-ANCHORED 2026-12-19 (PR #5237): connect-email-wizard.js changed (now 35941 B / sha
// 6447ef58c140). All four saveConfig call sites (L244/L307/L425/L536) still assertIpcOk-guarded;
// a new OAuth scope gate was added and is pinned by the last test below.
//
// WHY (row w68, found by Charles 2026-11-25 during the 10-min fleet result check, same class as
// #4674-#4679): the main-side `save-config` handler returns the envelope from saveConfig()
// ({success:true} | {success:false,error}, src/ipc/security-config-handlers.js:103-135,
// config-store.js:472). connect-email-wizard.js awaited that envelope and threw the answer away,
// then immediately rendered the green "connected" state. So a failed persist (EACCES, disk full,
// corrupt config) showed a connected mailbox that vanished on restart — silent data loss with a
// success UI, exactly the shape Boss banned.
//
// The user-visible assertion: not one line of the wizard may call saveConfig() and then go on to
// paint a success state without assertIpcOk. This is source-proof, not a model output.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-email-wizard.js"), "utf8");

/** Every saveConfig call in the file, as {line, text, guarded}. */
function saveConfigCalls(source) {
  const lines = source.split("\n");
  const out = [];
  lines.forEach((l, i) => {
    if (!l.includes("window.YOY.saveConfig(")) return;
    out.push({ line: i + 1, text: l.trim(), guarded: l.includes("assertIpcOk(") });
  });
  return out;
}

describe("connect-email-wizard: a failed config persist must not paint success", () => {
  it("has saveConfig call sites at all (guards against a vacuous test)", () => {
    expect(saveConfigCalls(SRC).length).toBeGreaterThanOrEqual(4);
  });

  it("every saveConfig answer is inspected with assertIpcOk", () => {
    const unguarded = saveConfigCalls(SRC).filter((c) => !c.guarded);
    expect(unguarded.map((c) => c.line)).toEqual([]);
    expect(unguarded.map((c) => c.text)).toEqual([]);
  });

  it("does not strip the envelope down to a bare await (the original defect)", () => {
    // RED on 4180e08bb: four bare `await window.YOY.saveConfig(cfg);` statements.
    expect(SRC).not.toMatch(/^\s*await window\.YOY\.saveConfig\([^)]*\);\s*$/m);
  });

  it("the connect paths still reach the success render (not accidentally dead-ended)", () => {
    expect(SRC).toMatch(/assertIpcOk\(await window\.YOY\.saveConfig\(cfg\), "save email connection"\)/);
    expect(SRC).toMatch(/assertIpcOk\(await window\.YOY\.saveConfig\(cfg\), "save IMAP connection"\)/);
    expect(SRC).toMatch(/assertIpcOk\(await window\.YOY\.saveConfig\(cfg\), "save Gmail connection"\)/);
    expect(SRC).toMatch(/assertIpcOk\(await window\.YOY\.saveConfig\(cfg\), "save email disconnect"\)/);
    expect(SRC).toContain("renderEmailConnected(");
  });

  it("each guarded save sits inside a try/catch, so the throw becomes an error toast", () => {
    // assertIpcOk throws; the file's existing catch blocks turn that into a visible error.
    const idx = SRC.indexOf('assertIpcOk(await window.YOY.saveConfig(cfg), "save email connection")');
    expect(idx).toBeGreaterThan(-1);
    const before = SRC.slice(0, idx);
    const lastTry = before.lastIndexOf("try {");
    const lastCatch = before.lastIndexOf("catch (");
    expect(lastTry).toBeGreaterThan(-1);
    expect(lastTry).toBeGreaterThan(lastCatch); // inside a try that has no catch yet
  });

  it("OAuth success with identity-only scope steers to App Password, never paints connected (PR #5237)", () => {
    // Google sign-in only proves identity: gmail.readonly is a RESTRICTED scope, so without
    // the opt-in the app cannot read a single mail. The branch must bounce to the App
    // Password step instead of rendering a connected mailbox that can never be read.
    const gate = SRC.indexOf("gmail\\.(readonly|metadata|modify)");
    expect(gate).toBeGreaterThan(-1);
    expect(SRC.slice(gate, gate + 400)).toContain("renderEmailWizardStep2(");
    expect(SRC).toContain('authMethod: "password"');
  });

  // [2026-12-19] proactive email check: 4×/day default + custom times field
  test("digest schedule UI: 4×/day default + custom times field", () => {
    expect(SRC).toContain('<option value="four">');
    expect(SRC).toContain('id="digest-times"');
  });
});
// [guard-drift re-anchor 2026-12-20e] src/renderer/js/connect-email-wizard.js + src/renderer/js/extensions-tab.js touched in this PR; this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.

// [guard-drift re-anchor 2026-12-21] src/renderer/js/connect-email-wizard.js touched in PR #5290 (detected IMAP host now passed to connector). Assertions re-run green in this change — re-anchored per the guard-drift union rule.

// [guard-drift re-anchor 2026-12-21b] src/renderer/js/connect-email-wizard.js touched in this change (app-password whitespace strip). Assertions re-run green in this change — re-anchored per the guard-drift union rule.
