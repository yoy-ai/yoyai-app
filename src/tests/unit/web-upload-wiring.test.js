/**
 * web-upload — the file-input attach primitive.
 *
 * Proven gap (2026-12-24 orchestration audit): the browser engine could already
 * attach files (src/tools/file-upload.js → DOM.setFileInputFiles, and
 * cdp-browser.uploadFileToInput exported at :416) but the facade had ZERO
 * production callers and there was no tool definition anywhere — so every
 * "attach a file" step dead-ended on the OS file-chooser dialog.
 *
 * These tests lock the contract:
 *   1. the engine still validates (relative path / missing file / empty list)
 *   2. the tool is wired into EVERY registration table, not just defined
 *   3. the cascade exposes upload() and routes it to the CDP uploadFileToInput
 *   4. the backend (Playwright) lane has its own web_upload entry
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("web_upload — engine validation (file-upload.js)", () => {
  const fu = require(path.join(ROOT, "src/tools/file-upload.js"));

  it("rejects a non-function sender instead of throwing", async () => {
    const r = await fu.uploadFiles(null, "#f", ["/tmp/a.txt"]);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BAD_RUNNER");
  });

  it("rejects an empty file list", async () => {
    const r = await fu.uploadFiles(() => {}, "#f", []);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BAD_ARGS");
  });

  it("rejects a relative path before touching CDP", async () => {
    const r = await fu.uploadFiles(() => {}, "#f", ["relative/a.txt"]);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("NOT_ABSOLUTE");
  });

  it("rejects a path that does not exist on disk", async () => {
    const r = await fu.uploadFiles(() => {}, "#f", ["/tmp/definitely-not-here-92831.txt"]);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("FILE_NOT_FOUND");
  });
});

describe("web_upload — wired into every lane (not just defined)", () => {
  it("has a tool definition and is registered in both tables", () => {
    const defs = read("src/runtime/sdk/tool-defs-browser.js");
    expect(defs).toMatch(/const webUpload = \{/);
    expect(defs).toMatch(/^\s*webUpload,$/m);
    expect(defs).toMatch(/execTool\("web_upload", args\)/);

    const groups = read("src/runtime/sdk/tools/tool-groups.js");
    expect(groups).toMatch(/^\s*webUpload,$/m);
    expect(groups).toMatch(/web_upload: webUpload,/);

    const tier = read("src/runtime/sdk/tools/tool-tables-tier.js");
    expect(tier).toMatch(/^\s*webUpload,$/m);
    expect(tier).toMatch(/web_upload: webUpload,/);
  });

  it("the executor routes the tool name into the browser lane gate", () => {
    const src = read("src/tool-executor.js");
    expect(src).toMatch(/case "web_upload":/);
  });

  it("the CDP lane dispatches web_upload to cdp.upload()", () => {
    const src = read("src/tool-handlers/web-tools.js");
    expect(src).toMatch(/case "web_upload":/);
    expect(src).toMatch(/cdp\.upload\(a\.selector, files\)/);
  });

  it("falls under the browserControl permission family", () => {
    const src = read("src/tool-handlers/executor-prelude-family.js");
    expect(src).toMatch(/web_upload: "browserControl"/);
  });

  it("the cascade exposes upload() and routes it through the CDP tier", () => {
    const src = read("src/tools/browser-cascade.js");
    expect(src).toMatch(/async upload\(selector, filePaths\)/);
    expect(src).toMatch(/case "upload":\s*\n\s*return await this\._cdp\.uploadFileToInput/);
    // [2026-12-25 re-pin] window widened 400 -> 1200: GAP-B added the
    // selector-optional comment + auto-discover branch inside this case, which
    // pushed the first setInputFiles call to 716 chars from `case "upload": {`.
    expect(src).toMatch(/case "upload":\s*\{[\s\S]{0,1200}setInputFiles/);
  });

  it("the backend (Playwright) lane has its own web_upload entry", () => {
    const src = read("src/tools/web-browser-readonly.js");
    expect(src).toMatch(/async web_upload\(\{ selector, filePaths, files \}\)/);
    expect(src).toMatch(/page\.setInputFiles\(selector, list\)/);
  });
});
