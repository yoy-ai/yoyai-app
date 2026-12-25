/**
 * [win-sync w1134] Degradation must never take documents away.
 *
 * Mac before this: memory/embedding escalated straight to L4 (Emergency) and the L1-L3 prune list deleted
 * create_document / create_spreadsheet / create_pdf / createChart / create_diagram / create_svg. One embedder
 * hiccup therefore removed local document generation — no provider, no network, no GPU involved — and the
 * user read it as "YOY can't make documents any more".
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("degradation keeps local document generation", () => {
  it("memory/embedding no longer escalates to L4", () => {
    const src = readFileSync(path.join(ROOT, "src/chatroom/nerve-degradation-family.js"), "utf8");
    const block = src.slice(src.indexOf('case "memory":'), src.indexOf('case "stream":'));
    expect(block).toContain("Math.max(_currentLevel, 3)");
    expect(block).not.toContain("Math.max(_currentLevel, 4)");
  });

  it("the L1-L3 prune list is media only", () => {
    const src = readFileSync(path.join(ROOT, "src/runtime/sdk/tools/tool-composition.js"), "utf8");
    const start = src.indexOf("// L1-L3: prune non-essential heavy tools");
    const list = src.slice(start, src.indexOf("])", start));
    for (const keep of [
      "create_document",
      "create_spreadsheet",
      "create_pdf",
      "create_diagram",
      "create_svg",
      "createChart",
    ]) {
      expect(list, `must not prune ${keep}`).not.toContain(keep);
    }
    expect(list).toContain("generate_video");
  });

  it("the emergency keep-set carries the local generation family", () => {
    const src = readFileSync(path.join(ROOT, "src/runtime/sdk/tools/tool-composition.js"), "utf8");
    const start = src.indexOf("const EMERGENCY = [");
    const block = src.slice(start, src.indexOf("];", start));
    for (const tool of ["create_document", "create_spreadsheet", "create_pdf", "web_search"]) {
      expect(block, `EMERGENCY missing ${tool}`).toContain(tool);
    }
  });

  it("behaviour: a level-3 toolset still exposes create_document", () => {
    const { _applyDegradationGateForTests } = require(path.join(ROOT, "src/runtime/sdk/tools/tool-composition.js"));
    expect(typeof _applyDegradationGateForTests).toBe("function");
    global.__degradationLevel = 3;
    const base = { create_document: { name: "create_document" }, generate_image: { name: "generate_image" } };
    const out = _applyDegradationGateForTests(base);
    expect(out.create_document).toBeTruthy();
    expect(out.generate_image).toBeUndefined();
    global.__degradationLevel = 0;
  });
});

// [guard-drift re-anchor 2026-12-19] src/runtime/sdk/tools/tool-composition.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-23] src/runtime/sdk/tools/tool-composition.js +2 lines (tool-awareness require + applyAwarenessDemotion call);
// assertions unchanged — re-verified green by running the suite.
