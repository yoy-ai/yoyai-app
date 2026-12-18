"use strict";
/**
 * readFile / readFolder with NO argument — the user must be told, in one clear
 * sentence, that the request is missing a path.
 *
 * THE BUG (observed in the running app, not inferred):
 *   `file-read` destructured its payload in the function signature, so an IPC
 *   call with no argument threw BEFORE the body ran:
 *       TypeError: Cannot destructure property 'path' of 'undefined' as it is undefined.
 *   Because the throw happens inside an async ipcMain.handle, the renderer gets a
 *   rejected promise and the raw Node/JS message is what the user sees. `read-folder`
 *   was the same class one step later: boundary.readdir(undefined) throws
 *       TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string.
 *   and `_ipcFail` forwarded it verbatim.
 *
 * This file is FAILING-FIRST. Every assertion reads the VALUE the handler
 * resolves to — no source-text greps, no chat prose.
 */

const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");

/** Register the real module against a fake ipcMain. securityMap: {perm: false} disables a gate. */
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

// Raw Node/JS noise that must never reach the renderer again.
const RAW_NOISE = [
  /Cannot destructure/i,
  /must be of type/i,
  /ERR_INVALID_ARG_TYPE/,
  /TypeError/,
  /undefined is not an object/i,
  /of 'undefined'/i,
];

const CHANNELS = ["file-read", "read-file", "file-write", "write-file", "read-folder"];

describe("path-required file IPC channels called with NO argument", () => {
  let handlers;
  beforeEach(() => {
    handlers = makeIpc();
  });

  it.each(CHANNELS)("%s resolves (does not throw) instead of a rejected promise", async (channel) => {
    const fn = handlers[channel];
    expect(typeof fn).toBe("function");
    await expect(fn({}, undefined)).resolves.toBeTruthy();
  });

  it.each(CHANNELS)("%s returns success:false with a human message that names the path", async (channel) => {
    const res = await handlers[channel]({}, undefined);
    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    // One readable sentence, not a stack-frame dump.
    expect(res.error.trim().length).toBeGreaterThan(10);
    expect(res.error).toMatch(/path/i);
    for (const noise of RAW_NOISE) {
      expect(res.error).not.toMatch(noise);
    }
  });

  // ── THE team sentence, pinned exactly once (single owner = _NO_PATH) ──────
  // Rewording the message must break ONE assertion on purpose. If you change it,
  // change it here and nowhere else — every channel already reads the same const.
  const TEAM_SENTENCE_PIN = "No path was provided — this request needs a file path or folder path to act on.";
  it.each(CHANNELS)("%s answers with THE team sentence, verbatim", async (channel) => {
    const res = await handlers[channel]({}, undefined);
    expect(res.success).toBe(false);
    expect(res.error).toBe(TEAM_SENTENCE_PIN);
  });

  it.each(CHANNELS)("%s gives the SAME sentence for null / {} / [] (one owner, no drift)", async (channel) => {
    const args = [undefined, null, {}, [], ""];
    const seen = new Set();
    for (const arg of args) {
      const res = await handlers[channel]({}, arg);
      expect(res.success).toBe(false);
      seen.add(res.error);
    }
    expect(seen.size).toBe(1);
  });

  it("an empty-string path is rejected, not forwarded to fs", async () => {
    const res = await handlers["read-folder"]({}, "   ");
    expect(res.success).toBe(false);
    for (const noise of RAW_NOISE) expect(res.error).not.toMatch(noise);
  });

  // ── safety boundary UNCHANGED: the gate still speaks first ────────────────
  it.each(CHANNELS)("%s still fails closed on the security gate before argument checks", async (channel) => {
    const gated = makeIpc({ fileAccess: false });
    const res = await gated[channel]({}, undefined);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/disabled/i);
  });

  // ── regression: a real path still works ──────────────────────────────────
  it("read-folder still returns real directory items", async () => {
    // Own dedicated fixture dir — reading os.tmpdir() raced the sibling smoke
    // suite's cleanup and made this assertion flaky under parallel workers.
    const fs = require("fs");
    const os = require("os");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-noparam-folder-"));
    fs.writeFileSync(path.join(dir, "inside.txt"), "x", "utf8");
    try {
      const res = await handlers["read-folder"]({}, dir);
      expect(res.success).toBe(true);
      expect(res.items.map((i) => i.name)).toEqual(["inside.txt"]);
      expect(res.items[0].isDirectory).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("read-file still reads a real file", async () => {
    const fs = require("fs");
    const os = require("os");
    const p = path.join(os.tmpdir(), `yoy-noparam-probe-${process.pid}.txt`);
    fs.writeFileSync(p, "hello-boundary", "utf8");
    try {
      const res = await handlers["read-file"]({}, p);
      expect(res.success).toBe(true);
      expect(res.content).toBe("hello-boundary");
    } finally {
      fs.unlinkSync(p);
    }
  });
});
