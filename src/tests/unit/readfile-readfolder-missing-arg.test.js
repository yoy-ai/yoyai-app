"use strict";
/**
 * read-file / read-folder missing-argument contract — ROW 2026-11-25
 *
 * readFile/readFolder called with NO path used to surface raw Node errors:
 *   read-file  (no arg)  -> boundary.read("")  -> "ENOENT: no such file or directory, open ''"
 *   read-folder(no arg)  -> readdir(undefined) -> TypeError "The \"path\" argument must be of type string..."
 * A user cannot act on either. Contract locked here (real handlers, real fs):
 *   NOTE (2026-11-26, readfile-readfolder-noparam-message / #4709): the wording is
 *   no longer per-channel. ONE owner (_resolvePathArg + _NO_PATH in
 *   file-shell-handlers.js) answers every path-taking channel — file-read,
 *   file-write, read-file, write-file, read-folder — with the same sentence.
 *   The regexes below (/file path|which file/, /folder path|which folder/) are
 *   still satisfied by that one sentence; the exact literal is pinned once, in
 *   readfile-readfolder-noparam-message.test.js (no second literal here: one pin,
 *   one place, so a reword breaks exactly one assertion).
 *   1. missing / empty / whitespace / shapeless path -> { success:false, error: CLEAR SENTENCE }
 *      and the error text must NOT contain raw Node error vocabulary
 *   2. the security gate still fires FIRST (fail-closed envelope unchanged, exact strings pinned)
 *   3. happy paths unchanged (real file round-trip, real folder listing)
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");

/** Register the REAL module against a fake ipcMain. securityMap: {perm: bool} */
function makeIpc(securityMap = {}) {
  const handlers = {};
  const ipcMain = {
    handle(name, fn) {
      handlers[name] = fn;
    },
    removeHandler(name) {
      delete handlers[name];
    },
  };
  delete require.cache[require.resolve(MODULE_PATH)];
  const { register } = require(MODULE_PATH);
  register(ipcMain, {
    checkSecurity: (perm) => securityMap[perm] !== false,
    loadConfig: () => ({}),
  });
  return handlers;
}

// Raw Node error vocabulary that must NEVER reach the user for a missing path.
const RAW_NODE_ERROR = /ENOENT|no such file|EISDIR|EBADF|TypeError|must be of type|received type|invalid arg/i;

describe("read-file / read-folder — missing argument returns a clear sentence", () => {
  let handlers;
  let tmpDir;

  beforeEach(() => {
    handlers = makeIpc({ fileAccess: true });
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-readarg-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {
      /* best-effort cleanup */
    }
  });

  // ── 1. read-file: no usable path -> clear sentence ────────────────────────
  test.each([
    undefined,
    null,
    "",
    "   ",
    {},
    { nope: 1 },
  ])("read-file(%j) -> clear error, never a raw Node error", async (arg) => {
    const res = await handlers["read-file"]({}, arg);
    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    expect(res.error.length).toBeGreaterThan(10);
    expect(res.error).not.toMatch(RAW_NODE_ERROR);
    expect(res.error).toMatch(/file path|which file/i);
  });

  // ── 1. read-folder: no usable path -> clear sentence ──────────────────────
  test.each([undefined, null, "", "   ", {}])("read-folder(%j) -> clear error, never a raw Node error", async (arg) => {
    const res = await handlers["read-folder"]({}, arg);
    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    expect(res.error.length).toBeGreaterThan(10);
    expect(res.error).not.toMatch(RAW_NODE_ERROR);
    expect(res.error).toMatch(/folder path|which folder/i);
  });

  // ── 2. security gate still fires FIRST (boundary unchanged) ──────────────
  test("fileAccess disabled + missing path -> the DISABLED envelope wins (gate first)", async () => {
    const locked = makeIpc({ fileAccess: false });
    const rf = await locked["read-file"]({}, undefined);
    expect(rf).toEqual({ success: false, error: "File access disabled." });
    const rd = await locked["read-folder"]({}, undefined);
    expect(rd).toEqual({ success: false, error: "File access disabled. Enable in Security settings." });
  });

  // ── 3. happy paths unchanged ──────────────────────────────────────────────
  test("read-file happy path unchanged (bare string path)", async () => {
    const target = path.join(tmpDir, "ok.txt");
    fs.writeFileSync(target, "still-works", "utf8");
    await expect(handlers["read-file"]({}, target)).resolves.toEqual({
      success: true,
      content: "still-works",
    });
  });

  test("read-file happy path unchanged (legacy { path } shape)", async () => {
    const target = path.join(tmpDir, "shaped.txt");
    fs.writeFileSync(target, "object-shape", "utf8");
    await expect(handlers["read-file"]({}, { path: target })).resolves.toEqual({
      success: true,
      content: "object-shape",
    });
  });

  test("read-folder happy path unchanged (lists entries with size)", async () => {
    fs.writeFileSync(path.join(tmpDir, "a.txt"), "12345", "utf8");
    fs.mkdirSync(path.join(tmpDir, "sub"));
    const res = await handlers["read-folder"]({}, tmpDir);
    expect(res.success).toBe(true);
    const byName = Object.fromEntries(res.items.map((i) => [i.name, i]));
    expect(byName["a.txt"].size).toBe(5);
    expect(byName["sub"].isDirectory).toBe(true);
  });

  // A real (existing) path with a genuinely-missing FILE keeps the existing
  // error envelope shape — this row only changes the NO-PATH case.
  test("read-file with a real but nonexistent path still returns {success:false,error}", async () => {
    const res = await handlers["read-file"]({}, path.join(tmpDir, "gone.txt"));
    expect(res.success).toBe(false);
    expect(String(res.error).length).toBeGreaterThan(0);
  });
});
