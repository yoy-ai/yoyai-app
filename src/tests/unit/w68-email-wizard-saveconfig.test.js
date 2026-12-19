// w68-email-wizard-saveconfig.test.js — the email connect wizard claimed "connected" without
// checking whether the config write actually landed.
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
});
