/**
 * W58 — External JSON input must fail with PROVENANCE, never silently.
 *
 * Contract under test:
 *   1. Valid JSON parses byte-identically (no behaviour change for happy path).
 *   2. Failure names the boundary label (ms-project / vision-client / …).
 *   3. Failure carries a bounded snippet of the offending payload.
 *   4. Empty payload is a distinct, labelled error (<empty>) — not a SyntaxError.
 *   5. Buffer input is accepted (zip/CLI paths pass Buffers).
 *   6. Non-string input is a loud API misuse error, not a crash from JSON.parse.
 *   7. tryParseExternalJson never throws and returns an explicit error string.
 *   8. Anti-neuter: the real connector files no longer contain a bare
 *      JSON.parse on their external-input sites (source-level ratchet).
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { parseExternalJson, tryParseExternalJson } = require("../../runtime/safe-json.js");

const ROOT = path.join(__dirname, "..", "..", "..");

describe("W58 safe-json helper", () => {
  it("1. parses valid JSON unchanged", () => {
    expect(parseExternalJson('{"a":1,"b":[2,3]}', "t:ok")).toEqual({ a: 1, b: [2, 3] });
    expect(parseExternalJson("[1,2,3]", "t:ok")).toEqual([1, 2, 3]);
    expect(parseExternalJson("42", "t:ok")).toBe(42);
  });

  it("2. failure names the boundary label", () => {
    let err;
    try {
      parseExternalJson("<!DOCTYPE html><html>gateway error</html>", "vision-client:openai");
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(err.message).toContain("vision-client:openai");
    expect(err.message).toContain("invalid JSON");
  });

  it("3. failure carries a bounded snippet of the payload", () => {
    const long = "x".repeat(5000);
    let err;
    try {
      parseExternalJson(`not json ${long}`, "t:snippet");
    } catch (e) {
      err = e;
    }
    expect(err.message).toContain("payload starts:");
    // 120-char cap + ellipsis, so the message stays log-friendly.
    const snippet = err.message.split("payload starts: ")[1];
    expect(snippet.length).toBeLessThanOrEqual(121);
    expect(snippet.endsWith("…")).toBe(true);
  });

  it("4. empty payload is labelled, not a raw SyntaxError", () => {
    for (const empty of ["", "   ", "\n\t"]) {
      let err;
      try {
        parseExternalJson(empty, "t:empty");
      } catch (e) {
        err = e;
      }
      expect(err.message).toContain("t:empty");
      expect(err.message).toContain("empty payload");
    }
  });

  it("5. accepts Buffer input (zip manifest / CLI stdout paths)", () => {
    expect(parseExternalJson(Buffer.from('{"z":9}', "utf8"), "t:buf")).toEqual({ z: 9 });
  });

  it("6. non-string input is a loud API-misuse error", () => {
    expect(() => parseExternalJson({ already: "parsed" }, "t:misuse")).toThrow(
      /expected a JSON string\/Buffer, got object/,
    );
    expect(() => parseExternalJson(null, "t:misuse")).toThrow(/got object/);
  });

  it("7. tryParseExternalJson never throws and reports explicitly", () => {
    expect(tryParseExternalJson('{"k":1}', "t:try")).toEqual({ ok: true, value: { k: 1 } });
    const bad = tryParseExternalJson("<html>", "t:try");
    expect(bad.ok).toBe(false);
    expect(typeof bad.error).toBe("string");
    expect(bad.error).toContain("t:try");
  });
});

describe("W58 anti-neuter: real call sites are hardened", () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

  it("8a. ms-project: 8 CLI parses go through _parseCliJson; zero bare JSON.parse(output)", () => {
    const src = read("src/integrations/connectors/ms-project.js");
    expect(src).toContain("_parseCliJson(output, label)");
    expect((src.match(/JSON\.parse\(output\)/g) || []).length).toBe(0);
    expect((src.match(/this\._parseCliJson\(output,/g) || []).length).toBe(8);
  });

  it("8b. revit: detectRunning cannot throw out of the promise executor", () => {
    const src = read("src/integrations/connectors/revit.js");
    expect(src).not.toContain("process: JSON.parse(stdout)");
    expect(src).toContain("Could not parse PowerShell process JSON");
  });

  it("8c. vision-client: both provider bodies go through parseProviderResponse", () => {
    // u307: HTTP transport + response parsing now live in vision-client-http.js.
    // The anti-neuter guarantee spans both files; expected counts are unchanged.
    const src = read("src/tools/vision-client.js") + "\n" + read("src/tools/vision-client-http.js");
    expect((src.match(/JSON\.parse\(response\)/g) || []).length).toBe(0);
    expect((src.match(/parseProviderResponse\(response,/g) || []).length).toBe(2);
  });

  it("8d. research-orchestrator: 4 LLM sites labelled, none bare", () => {
    const src = read("src/runtime/research-orchestrator.js");
    expect((src.match(/typeof result === "string" \? JSON\.parse\(result\)/g) || []).length).toBe(0);
    expect((src.match(/parseExternalJson\(result, "research-orchestrator:/g) || []).length).toBe(4);
  });

  it("8e. base-connector: corrupt credential blob degrades with a warn, not a throw", () => {
    const src = read("src/integrations/base-connector.js");
    expect(src).toContain("Stored credentials unreadable");
    expect(src).toMatch(/catch \(e\) \{\s*logger\.warn/);
  });

  it("8f. profile-export: corrupt MANIFEST.json returns structured failure", () => {
    const src = read("src/runtime/profile-export.js");
    expect(src).toContain("Corrupt MANIFEST.json in package");
    // Exact 6-space indentation must be gone: the parse now sits inside try {}.
    // (A plain substring check would false-positive, since an 8-space line
    // still CONTAINS a 6-space prefix — the real bug in the first draft.)
    expect(src).not.toMatch(/^ {6}manifest = JSON\.parse/m);
  });

  it("8g. main.js: loadMemory tolerates one corrupt file instead of emptying all (C226 re-pin: moved to src/main/ai-chat-helpers.js)", () => {
    const src = read("src/main/ai-chat-helpers.js");
    expect(src).toContain("loadMemory skipped");
    expect(src).not.toContain(
      '      const content = fs.readFileSync(path.join(MEMORY_DIR, f), "utf8");\n      return JSON.parse(content);',
    );
  });
});
