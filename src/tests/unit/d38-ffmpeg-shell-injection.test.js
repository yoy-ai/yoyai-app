/**
 * d38-ffmpeg-shell-injection.test.js — D38 Music/Video 生成 + 轉檔
 *
 * D38-F001: src/ipc/ffmpeg-handlers.js built shell command strings by
 * interpolating renderer-supplied paths/numbers into a template literal handed
 * to `exec()`, which spawns a shell (/bin/sh -c or cmd.exe):
 *     exec(`"${ff}" -y -i "${inputPath}" -crf ${q} -preset fast "${outputPath}"`)
 * A path containing a double-quote breaks out of the quoted argument; any
 * following `;` / `&` / `|` / `$()` then executes as a second command.
 *
 * This violates the locked R05/D32 contract ("NEVER build a shell command from
 * user content") and is inconsistent with the sibling media-convert-handler.js,
 * which was already hardened to the array form `execFile(ff, [args...])`.
 *
 * Behavioural negative test: stub child_process + electron + the ffmpeg
 * resolver, then assert the payload NEVER reaches a shell command string and
 * that the array form (execFile) is used instead.
 */
const path = require("path");

const execCalls = [];
const execFileCalls = [];

const childProcessStub = {
  exec: (cmd, opts, cb) => {
    execCalls.push(String(cmd));
    const done = typeof opts === "function" ? opts : cb;
    if (typeof done === "function") done(null, "", "");
    return { on() {} };
  },
  execFile: (file, args, opts, cb) => {
    execFileCalls.push({ file: String(file), args: (args || []).map(String) });
    const done = typeof opts === "function" ? opts : cb;
    if (typeof done === "function") done(null, "", "");
    return { on() {} };
  },
  shell: {},
};

// Stub the resolver so resolveFfmpeg() returns a fake binary path.
const resolverPath = require.resolve(path.join(__dirname, "..", "..", "ipc", "ffmpeg-resolver.js"));
require.cache[resolverPath] = {
  id: resolverPath,
  filename: resolverPath,
  loaded: true,
  exports: {
    resolveFfmpeg: () => "/usr/local/bin/ffmpeg",
    resolveFfprobe: () => null,
    getFfmpegStatus: () => ({ available: true, path: "/usr/local/bin/ffmpeg" }),
    invalidateCache: () => {},
  },
};

const Module = require("module");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "child_process") return "child_process-stub";
  if (request === "electron") return "electron-stub";
  return origResolve.call(this, request, ...rest);
};
require.cache["child_process-stub"] = {
  id: "child_process-stub", filename: "child_process-stub", loaded: true, exports: childProcessStub,
};
require.cache["electron-stub"] = {
  id: "electron-stub", filename: "electron-stub", loaded: true,
  exports: { shell: { openExternal: async () => true } },
};

const handlerFile = path.join(__dirname, "..", "..", "ipc", "ffmpeg-handlers.js");

function freshHandlers() {
  delete require.cache[require.resolve(handlerFile)];
  const mod = require(handlerFile);
  const ipcMain = {
    _handlers: {},
    handle(n, f) { this._handlers[n] = f; },
    removeHandler(n) { delete this._handlers[n]; },
  };
  mod.registerFfmpegHandlers(ipcMain);
  return ipcMain._handlers;
}

const PAYLOAD = '/tmp/evil" ; touch /tmp/PWNED_D38 ; echo "x.mov';
const PAYLOAD_FRAG = "PWNED_D38";

describe("D38-F001: ffmpeg IPC handlers must not interpolate renderer input into a shell command", () => {
  beforeEach(() => { execCalls.length = 0; execFileCalls.length = 0; });

  const cases = [
    ["ffmpeg.compress", { inputPath: PAYLOAD, outputPath: "/tmp/o.mp4", crf: 23 }],
    ["ffmpeg.extractAudio", { inputPath: PAYLOAD, outputPath: "/tmp/o.mp3" }],
    ["ffmpeg.thumbnail", { inputPath: PAYLOAD, outputPath: "/tmp/o.jpg", time: "1" }],
    ["ffmpeg.trim", { inputPath: PAYLOAD, outputPath: "/tmp/o.mp4", start: "0", duration: "5" }],
    ["ffmpeg.convert", { inputPath: PAYLOAD, outputPath: "/tmp/o.mp4" }],
  ];

  for (const [channel, params] of cases) {
    it(`${channel}: payload NEVER appears in any shell (exec) command string`, async () => {
      const h = freshHandlers();
      await h[channel](null, params).catch(() => {});
      for (const cmd of execCalls) {
        expect(cmd.includes(PAYLOAD_FRAG)).toBe(false);
        expect(cmd.includes("touch")).toBe(false);
      }
    });

    it(`${channel}: uses the array form execFile (no shell), args carry the raw path`, async () => {
      const h = freshHandlers();
      await h[channel](null, params).catch(() => {});
      expect(execFileCalls.length).toBeGreaterThan(0);
      const flat = execFileCalls.flatMap((c) => c.args);
      expect(flat.some((a) => a.includes(PAYLOAD_FRAG))).toBe(true);
    });
  }

  it("numeric fields (crf/start/duration/time) cannot inject either", async () => {
    const h = freshHandlers();
    await h["ffmpeg.compress"](null, { inputPath: "/tmp/i.mov", outputPath: "/tmp/o.mp4", crf: "23; touch /tmp/PWNED_D38" }).catch(() => {});
    await h["ffmpeg.trim"](null, { inputPath: "/tmp/i.mov", outputPath: "/tmp/o.mp4", start: "0; touch /tmp/PWNED_D38", duration: "5" }).catch(() => {});
    for (const cmd of execCalls) expect(cmd.includes(PAYLOAD_FRAG)).toBe(false);
  });

  it("SOURCE GUARD: no template-literal shell command remains in ffmpeg-handlers.js", () => {
    const fs = require("fs");
    const src = fs.readFileSync(handlerFile, "utf8");
    // Must use execFile (array form), not exec(`...`).
    expect(/exec\(\s*`/.test(src)).toBe(false);
    expect(src.includes("execFile")).toBe(true);
  });
});
