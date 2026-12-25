"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("find_local_file wiring (local file resolver)", () => {
  it("defines the tool in tool-defs-desktop.js and exports it", () => {
    const src = read("src/runtime/sdk/tool-defs-desktop.js");
    expect(src).toMatch(/const findLocalFile = \{/);
    expect(src).toMatch(/execTool\("find_local_file"/);
    expect(src).toMatch(/\n  findLocalFile,/);
  });

  it("registers the tool in tool-groups.js", () => {
    const src = read("src/runtime/sdk/tools/tool-groups.js");
    expect(src).toMatch(/\n  findLocalFile,/);
    expect(src).toMatch(/find_local_file: findLocalFile,/);
  });

  it("registers the tool in BOTH tool-tables-tier.js tables", () => {
    const src = read("src/runtime/sdk/tools/tool-tables-tier.js");
    expect(src).toMatch(/\n  findLocalFile,/);
    const hits = src.split("find_local_file: findLocalFile,").length - 1;
    expect(hits).toBeGreaterThanOrEqual(2);
  });

  it("allow-lists and dispatches the tool in tool-executor.js", () => {
    const src = read("src/tool-executor.js");
    const hits = src.split('"find_local_file",').length - 1;
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(src).toMatch(/case "find_local_file":/);
  });

  it("has a handler case and prototype method", () => {
    const src = read("src/tool-handlers/executor-desktop-core-family.js");
    expect(src).toMatch(/case "find_local_file":/);
    expect(src).toMatch(/_localFileFind = async function/);
  });

  it("exposes the resolver module with a verifiable contract", () => {
    const mod = require(path.join(ROOT, "src/tools/local-file-find.js"));
    expect(typeof mod.findLocalFiles).toBe("function");
    expect(mod.MAX_RESULTS).toBe(12);
  });

  it("rejects an empty query instead of guessing", async () => {
    const mod = require(path.join(ROOT, "src/tools/local-file-find.js"));
    const res = await mod.findLocalFiles("");
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/query is required/);
  });
});
