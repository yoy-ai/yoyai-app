/**
 * GAP-B + GAP-C — the two remaining upload / drag-and-drop gaps (2026-12-25).
 *
 * GAP-B  web_upload used to require a CSS selector (`"selector is required"` →
 *        BAD_ARGS), so a hidden <input type=file>, a web component in shadow DOM
 *        or a same-origin iframe dead-ended. Now: omit the selector and the
 *        engine discovers the page's file input. A "" selector is still a
 *        malformed arg (parity with the old contract).
 *
 * GAP-C  drag-drop.js hard-coded `dragData.files: []`, so a real file could
 *        never be dropped on a file drop zone. Now: `filePaths` rides through to
 *        CDP dragData.files (absolute + must exist, same vetting as upload).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const tmpFile = path.join(os.tmpdir(), "gapbc-probe-" + process.pid + ".txt");
fs.writeFileSync(tmpFile, "probe");

afterAll(() => {
  try {
    fs.unlinkSync(tmpFile);
  } catch {}
});

// ── mock CDP send for the auto-discovery lane ────────────────────────────────
function makeDiscoverSend({ count = 1 } = {}) {
  const calls = [];
  const send = async (m, p) => {
    calls.push([m, p]);
    if (m === "Runtime.evaluate") return { result: { objectId: "oid-auto" } };
    if (m === "DOM.requestNode") return { nodeId: 77 };
    if (m === "DOM.setFileInputFiles") return {};
    if (m === "Runtime.callFunctionOn") {
      if (String(p.functionDeclaration).includes("this.files")) {
        return { result: { value: { count, names: ["gapbc-probe.txt"] } } };
      }
      return {};
    }
    return {};
  };
  return { send, calls };
}

describe("GAP-B — web_upload auto-discovers <input type=file> when selector is omitted", () => {
  const fu = require(path.join(ROOT, "src/tools/file-upload.js"));

  it("omitting the selector discovers the input and attaches the file", async () => {
    const { send, calls } = makeDiscoverSend({ count: 1 });
    const r = await fu.uploadFiles(send, undefined, [tmpFile]);
    expect(r.ok).toBe(true);
    expect(r.code).toBe("UPLOADED");
    expect(r.autoDiscovered).toBe(true);
    const set = calls.find(([m]) => m === "DOM.setFileInputFiles");
    expect(set).toBeTruthy();
    expect(set[1].files).toEqual([tmpFile]);
    expect(set[1].nodeId).toBe(77);
  });

  it("uses the discovery expression (walks shadow roots and same-origin iframes)", async () => {
    const { send, calls } = makeDiscoverSend();
    await fu.uploadFiles(send, undefined, [tmpFile]);
    const ev = calls.find(([m]) => m === "Runtime.evaluate");
    expect(String(ev[1].expression)).toContain("shadowRoot");
    expect(String(ev[1].expression)).toContain("IFRAME");
    expect(String(ev[1].expression)).toContain("input[type=file]");
  });

  it("classifies a page with no file input as NO_FILE_INPUT", async () => {
    const send = async (m) => {
      if (m === "Runtime.evaluate") return { result: { value: "NO_FILE_INPUT" } };
      return {};
    };
    const r = await fu.uploadFiles(send, undefined, [tmpFile]);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("NO_FILE_INPUT");
  });

  it("still rejects an empty-string selector (old contract kept)", async () => {
    const { send } = makeDiscoverSend();
    const r = await fu.uploadFiles(send, "", [tmpFile]);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BAD_ARGS");
  });

  it("verifies through callFunctionOn on the discovered node (no selector to re-query)", async () => {
    const { send, calls } = makeDiscoverSend({ count: 0 });
    const r = await fu.uploadFiles(send, undefined, [tmpFile]);
    expect(calls.some(([m]) => m === "Runtime.callFunctionOn")).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("VERIFY_FAIL");
  });

  it("the handler no longer demands a selector", () => {
    const src = read("src/tool-handlers/web-tools.js");
    expect(src).not.toMatch(/selector is required/);
    expect(src).toMatch(/selector must not be empty \(omit it to auto-discover\)/);
  });

  it("the tool schema makes only filePaths required", () => {
    const defs = read("src/runtime/sdk/tool-defs-browser.js");
    expect(defs).toMatch(/required: \["filePaths"\]/);
    expect(defs).toMatch(/Omit to auto-discover the page's file input/);
  });
});

// ── drag & drop with real files ──────────────────────────────────────────────
describe("GAP-C — web_drag_drop carries real files (dragData.files)", () => {
  const dd = require(path.join(ROOT, "src/tools/drag-drop.js"));

  function makeDragSend(record) {
    return async (m, p) => {
      record.push([m, p]);
      if (m === "Runtime.evaluate") return { result: { value: "OK" } };
      return {};
    };
  }

  it("puts filePaths into CDP dragData.files on the trusted lane", async () => {
    const record = [];
    const r = await dd.dragDrop(makeDragSend(record), {
      fromX: 1,
      fromY: 2,
      toX: 30,
      toY: 40,
      filePaths: [tmpFile],
    });
    expect(r.ok).toBe(true);
    expect(r.lane).toBe("trusted");
    expect(r.files).toBe(1);
    expect(r.filesCarried).toBe(true);
    const start = record.find(([m, p]) => m === "Input.dispatchDragEvent" && p.type === "dragStart");
    expect(start[1].data.dragData.files).toEqual([tmpFile]);
  });

  it("leaves dragData.files empty when no filePaths are given (unchanged happy path)", async () => {
    const record = [];
    const r = await dd.dragDrop(makeDragSend(record), { fromX: 1, fromY: 2, toX: 30, toY: 40 });
    expect(r.ok).toBe(true);
    expect(r.files).toBeUndefined();
    const start = record.find(([m, p]) => m === "Input.dispatchDragEvent" && p.type === "dragStart");
    expect(start[1].data.dragData.files).toEqual([]);
  });

  it("rejects a relative file path before touching CDP", async () => {
    const record = [];
    const r = await dd.dragDrop(makeDragSend(record), {
      fromX: 1,
      fromY: 1,
      toX: 5,
      toY: 5,
      filePaths: ["relative/file.pdf"],
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("NOT_ABSOLUTE");
    expect(record.length).toBe(0);
  });

  it("rejects a file path that is not on disk", async () => {
    const r = await dd.dragDrop(makeDragSend([]), {
      fromX: 1,
      fromY: 1,
      toX: 5,
      toY: 5,
      filePaths: ["/tmp/definitely-not-here-gapc-99182.pdf"],
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("FILE_NOT_FOUND");
  });

  it("rejects a non-array filePaths", async () => {
    const r = await dd.dragDrop(makeDragSend([]), {
      fromX: 1,
      fromY: 1,
      toX: 5,
      toY: 5,
      filePaths: "not-an-array",
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BAD_ARGS");
  });

  it("flags filesCarried=false when the JS fallback lane runs", async () => {
    const fallbackSend = async (m) => {
      if (m === "Input.dispatchDragEvent") throw new Error("not enabled");
      return { result: { value: "OK" } };
    };
    const r = await dd.dragDrop(fallbackSend, {
      fromX: 0,
      fromY: 0,
      toX: 10,
      toY: 10,
      filePaths: [tmpFile],
    });
    expect(r.ok).toBe(true);
    expect(r.lane).toBe("js");
    expect(r.filesCarried).toBe(false);
  });

  it("the handler forwards filePaths and the schema exposes it", () => {
    const src = read("src/tool-handlers/web-tools.js");
    expect(src).toMatch(/filePaths: a\.filePaths/);
    const defs = read("src/runtime/sdk/tool-defs-browser.js");
    expect(defs).toMatch(/carried in the drag \(CDP dragData\.files\)/);
  });
});
