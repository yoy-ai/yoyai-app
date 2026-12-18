import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.resolve(__dirname, "../../tools/cdp-browser.js");
const src =
  fs.readFileSync(SRC, "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-nav.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-registry.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("W5 code-editor API-first guard", () => {
  it("W5a: type() detects Monaco/CodeMirror/ACE editor hosts", () => {
    expect(src).toMatch(/\.monaco-editor, \.CodeMirror, \.ace_editor/);
    expect(src).toMatch(/codeEditorDetected: true/);
  });

  it("W5b: virtual-surface detection (inputarea/view-lines/cm-content)", () => {
    expect(src).toMatch(/\[class\*="inputarea"\]/);
    expect(src).toMatch(/\.view-lines/);
    expect(src).toMatch(/\.cm-content/);
  });

  it("W5c: advisory instructs API-first and forbids retry loops", () => {
    expect(src).toMatch(/switch to API-first/);
    expect(src).toMatch(/Do NOT retry typing/);
  });

  it("W5d: guard sits inside type() before el.focus()", () => {
    const guardIdx = src.indexOf("[W5-CODE-EDITOR 2026-10-16]");
    const focusIdx = src.indexOf("el.focus();\n        const t = ");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(focusIdx).toBeGreaterThan(guardIdx);
  });

  it("W5e: editor family reported (monaco/CodeMirror/ace/unknown)", () => {
    expect(src).toMatch(/editorFamily/);
    expect(src).toMatch(/\['unknown'\]\)\[0\]/);
  });
});
