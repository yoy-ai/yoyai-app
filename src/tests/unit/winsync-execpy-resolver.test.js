/**
 * [win-sync w1133d] executePython picked the instance venv, then a bare python3 — without asking whether either can
 * import what the script needs. On a venv-less agent root that meant every document script ran on an interpreter
 * without docx, and the tool reported "capability missing" for a machine that had the library one interpreter away.
 *
 * The caller knows the module; the engine must use that knowledge.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ENGINE = readFileSync(path.join(ROOT, "src/yoy-app-control/index.js"), "utf8");
const DOCS = readFileSync(path.join(ROOT, "src/tool-handlers/creative-doc-family.js"), "utf8");

describe("the python engine resolves on the module hint", () => {
  it("accepts requiredModules", () => {
    expect(ENGINE).toMatch(/async function executePython\(script, timeoutMs = 30000, requiredModules = \[\]\)/);
  });

  it("asks the resolver first, and only falls back to the old venv/python3 order", () => {
    const resolverAt = ENGINE.indexOf("findPython({ requiredModules })");
    const venvAt = ENGINE.indexOf('getPath("venvPython")', ENGINE.indexOf("async function executePython"));
    expect(resolverAt).toBeGreaterThan(-1);
    expect(venvAt).toBeGreaterThan(resolverAt);
  });

  it("a resolver failure cannot break the call (falls back with a trail)", () => {
    expect(ENGINE).toMatch(/python resolver probe failed \(falling back\)/);
  });
});

describe("the document tool names the module its format needs", () => {
  // [fix] the module list is now a PARAMETER of the module-level _docGenRun helper (it used to read `theFmt`,
  // which does not exist there — that threw ReferenceError for every format), and each call site passes its own.
  it("each format passes its real import, in branch order", () => {
    // read the call sites rather than pinning the exact icon escaping: the ORDER is the contract
    const calls = DOCS.split("\n")
      .filter((l) => l.includes("_docGenRun.call("))
      .map((l) => (/\[("[a-z]+")\]\s*\)/.exec(l) || [])[1])
      .filter(Boolean);
    expect(calls).toEqual(['"docx"', '"openpyxl"', '"pptx"', '"fpdf"']);
  });

  it("the helper takes the list as a parameter and never reads a caller-scope format", () => {
    expect(DOCS).toMatch(
      /async function _docGenRun\(ca, script, outFile, icon, errPrefix, errorSource, requiredModules\)/,
    );
    expect(DOCS).toMatch(/Array\.isArray\(requiredModules\) \? requiredModules : \[\]/);
  });

  it("the ODF branch shares the verified-save tail instead of a retired helper", () => {
    expect(DOCS).toMatch(/_verifiedSave\.call\(this, outFile/);
    expect(DOCS).not.toMatch(/_succeed\(/);
  });
});
