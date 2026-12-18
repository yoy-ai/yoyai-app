// ============================================
// iCloud Drive connector — unit tests (vitest format)
// Uses a temp folder as the "iCloud Drive root" so tests never touch the
// user's real iCloud data. Verifies: root detection override, list, search,
// info, read (text + binary guard), create folder, save file, delete guards,
// and path-traversal jail.
//
// Runner note: this file is vitest-native (global describe/it/expect + CJS
// require, the imap-retry.test.js convention) so `npm test` — the CI gate —
// actually executes the 12 assertions. An earlier revision used node:test,
// which vitest collects but reports as "No test suite found", turning the
// whole file red in the standard suite.
// ============================================
const { describe, it, expect, vi } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");

const ICloudDriveConnector = require("../../integrations/connectors/icloud-drive");

function mkTmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-icloud-"));
  fs.mkdirSync(path.join(dir, "Documents", "Reports"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Documents", "notes.txt"), "hello icloud drive");
  fs.writeFileSync(path.join(dir, "Documents", "Reports", "q1-summary.txt"), "Q1 numbers");
  fs.writeFileSync(path.join(dir, "binary.bin"), Buffer.from([0, 1, 2, 3, 0]));
  return dir;
}

function makeConn(root) {
  const c = new ICloudDriveConnector();
  // Override root for testing — simulates a configured custom folder.
  c.credentials = { rootPath: root };
  return c;
}

describe("ICloudDriveConnector", () => {
  it("connector metadata: id/category/tools", () => {
    const c = new ICloudDriveConnector();
    expect(c.id).toBe("icloud-drive");
    expect(c.category).toBe("files");
    expect(c.authType).toBe("local");
    const names = c.toolDefinitions.map((t) => t.name).sort();
    expect(names).toEqual([
      "create_folder",
      "delete_file",
      "get_file_info",
      "list_files",
      "read_file",
      "save_file",
      "search_files",
    ]);
  });

  it("loadCredentials detects an existing root folder", () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const creds = c.loadCredentials();
    expect(creds).toBeTruthy();
    expect(c.connected).toBe(true);
    expect(creds.rootPath).toBe(root);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("testConnection reports item count on a real folder", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const res = await c.testConnection();
    expect(res.success).toBe(true);
    expect(res.message).toMatch(/iCloud Drive connected/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("list_files lists root and a subfolder", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const rootList = await c.executeTool("list_files", {});
    expect(rootList.success).toBe(true);
    const rootNames = rootList.files.map((f) => f.name).sort();
    expect(rootNames).toEqual(["Documents", "binary.bin"]);

    const sub = await c.executeTool("list_files", { folderPath: "Documents/Reports" });
    expect(sub.success).toBe(true);
    expect(sub.files.length).toBe(1);
    expect(sub.files[0].name).toBe("q1-summary.txt");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("search_files finds by name recursively", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const res = await c.executeTool("search_files", { query: "summary" });
    expect(res.success).toBe(true);
    expect(res.total).toBe(1);
    expect(res.results[0].name).toBe("q1-summary.txt");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("get_file_info returns size and type", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const res = await c.executeTool("get_file_info", { filePath: "Documents/notes.txt" });
    expect(res.success).toBe(true);
    expect(res.type).toBe("File");
    expect(res.size).toBe(Buffer.byteLength("hello icloud drive"));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("read_file returns text content", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const res = await c.executeTool("read_file", { filePath: "Documents/notes.txt" });
    expect(res.success).toBe(true);
    expect(res.content).toBe("hello icloud drive");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("read_file rejects binary content", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const res = await c.executeTool("read_file", { filePath: "binary.bin" });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/binary/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("create_folder and save_file write into the root", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const mk = await c.executeTool("create_folder", { folderPath: "New/Deep/Folder" });
    expect(mk.success).toBe(true);
    expect(fs.existsSync(path.join(root, "New", "Deep", "Folder"))).toBe(true);

    const sv = await c.executeTool("save_file", {
      filePath: "New/Deep/Folder/note.txt",
      content: "written by yoy",
    });
    expect(sv.success).toBe(true);
    expect(fs.readFileSync(path.join(root, "New", "Deep", "Folder", "note.txt"), "utf8")).toBe("written by yoy");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("delete_file removes a file but refuses non-empty folders", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const del = await c.executeTool("delete_file", { filePath: "Documents/notes.txt" });
    expect(del.success).toBe(true);
    expect(fs.existsSync(path.join(root, "Documents", "notes.txt"))).toBe(false);

    const refuse = await c.executeTool("delete_file", { filePath: "Documents" });
    expect(refuse.success).toBe(false);
    expect(refuse.error).toMatch(/not empty/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("SECURITY: path traversal escapes are rejected", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    for (const bad of ["../../etc/passwd", "..\\..\\windows\\system32", "/etc/hosts"]) {
      const res = await c.executeTool("read_file", { filePath: bad });
      // "/etc/hosts" is stripped of leading slash then jailed; all must fail to read outside root
      expect(res.success, `expected rejection for ${bad}`).toBeFalsy();
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("does NOT claim connected when the folder exists but macOS TCC blocks readdir", () => {
    // Live-verified on this Mac: ~/Library/Mobile Documents/com~apple~CloudDocs
    // stats fine but readdir throws EPERM until YOY has Full Disk Access.
    // Advertising 7 tools that always fail is the dead-configuration trap.
    const root = mkTmpRoot();
    const c = makeConn(root);
    const eperm = new Error("EPERM: operation not permitted");
    eperm.code = "EPERM";
    const spy = vi.spyOn(fs, "readdirSync").mockImplementation(() => {
      throw eperm;
    });
    try {
      const creds = c.loadCredentials();
      expect(c.connected).toBe(false);
      expect(creds.rootPath).toBe(root); // path still known, for the setup UI
      expect(c.lastError).toMatch(/Full Disk Access/);
    } finally {
      spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("executeTool surfaces the TCC fix instead of a generic 'not connected'", async () => {
    const root = mkTmpRoot();
    const c = makeConn(root);
    const eperm = new Error("EPERM: operation not permitted");
    eperm.code = "EPERM";
    const spy = vi.spyOn(fs, "readdirSync").mockImplementation(() => {
      throw eperm;
    });
    try {
      const res = await c.executeTool("list_files", {});
      expect(res.error).toMatch(/Full Disk Access/);
    } finally {
      spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("executeTool refuses when not connected", async () => {
    const c = new ICloudDriveConnector();
    c.credentials = { rootPath: path.join(os.tmpdir(), "definitely-does-not-exist-yoy-xyz") };
    const res = await c.executeTool("list_files", {});
    expect(res.error).toBeTruthy();
    expect(res.error).toMatch(/not connected/i);
  });
});
