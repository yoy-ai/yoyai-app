/**
 * P3 IPC smoke — ffmpeg-handlers (C788 ring 11)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/ffmpeg-handlers.js and drives the REAL
 * registerFfmpegHandlers(ipcMain) against a fresh in-memory ipcMain.
 *
 * Why this module (fresh C788 census 2026-11-09 18:12, real disk bytes):
 *   src/ipc/ffmpeg-handlers.js — 6,041B / 8 ipcMain.handle / 0 ipcMain.on
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *   Layer 2 (a test that really calls the registrar) .. ABSENT. d38-ffmpeg-
 *        shell-injection.test.js mentions the module name in comments but
 *        never require()s it (verified: zero require/register hits); it tests
 *        media-convert-handler.js argv shape instead.
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... ABSENT — no ffmpeg
 *        entry at all (autoloop-abort/behaviour/topic/knowledge/window-startup/
 *        registry-proactive have entries; ffmpeg does not).
 *   => TRUE-ZERO on all three layers; 8 channels = the largest remaining
 *   true-zero surface (runner-up file-operation-handlers 5ch; window-startup
 *   10ch / topic 8ch / registry-proactive 7ch / knowledge 4ch are count-only
 *   L3; notebook-gws already has a dedicated L1 smoke).
 *
 * Blast radius: every user-supplied media path flows through these channels,
 * AND the licence-compliance fail-closed contract (GPL+nonfree binary no
 * longer bundled: no resolver => every action must refuse with
 * { success:false, error:"ffmpeg-missing", optIn:true } BEFORE any spawn),
 * AND the D38-F001 shell-injection hardening (execFile array argv, no shell,
 * numeric/time field coercion), AND the opt-in flow contract (YOY only opens
 * the official download page — never downloads/redistributes the binary).
 *
 * The module takes NO deps parameter — its collaborators (child_process,
 * ./ffmpeg-resolver.js, lazy electron) are module-level requires, so they are
 * intercepted via Module._load scoped STRICTLY to requires whose parent is
 * ffmpeg-handlers.js (house pattern: p3-ipc-zero-coverage-call-smoke).
 * No real disk, no network, no spawn, no timers, no electron.
 */
"use strict";

const path = require("path");
const Module = require("module");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "ffmpeg-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  "ffmpeg.info",
  "ffmpeg.optInInstall",
  "ffmpeg.invalidate",
  "ffmpeg.compress",
  "ffmpeg.extractAudio",
  "ffmpeg.thumbnail",
  "ffmpeg.trim",
  "ffmpeg.convert",
];

// ── intercepted collaborators (mutable per test) ─────────────────────────────
const spawns = [];            // every execFile call: { file, args, opts }
let execNext = { err: null, stdout: "", stderr: "" };
function mockExecFile(file, args, opts, cb) {
  if (typeof opts === "function") { cb = opts; opts = undefined; }
  spawns.push({ file, args, opts });
  const r = execNext;
  setImmediate(() => cb(r.err, r.stdout, r.stderr));
}

const ffmpegState = {
  status: { available: false, path: null, optIn: null }, // getFfmpegStatus() return
  bin: null,                                              // resolveFfmpeg() return
  invalidated: 0,                                         // invalidateCache() calls
};
const resolverMock = {
  getFfmpegStatus: () => ffmpegState.status,
  resolveFfmpeg: () => ffmpegState.bin,
  invalidateCache: () => { ffmpegState.invalidated += 1; },
};

const openedUrls = [];
let openExternalErr = null;
const electronMock = {
  shell: {
    openExternal: async (url) => {
      if (openExternalErr) throw openExternalErr;
      openedUrls.push(url);
    },
  },
};

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  if (p.includes("ffmpeg-handlers.js")) {
    if (request === "child_process") return { execFile: mockExecFile };
    if (request.includes("ffmpeg-resolver")) return resolverMock;
    if (request === "electron") return electronMock;
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { registerFfmpegHandlers } = require(MODULE_PATH);


const unhandled = [];
beforeAll(() => { process.on("unhandledRejection", (r) => unhandled.push(r)); });
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _origLoad;
  if (unhandled.length) throw new Error(`unhandled rejections: ${unhandled.length}`);
});

beforeEach(() => {
  spawns.length = 0;
  execNext = { err: null, stdout: "", stderr: "" };
  openedUrls.length = 0;
  openExternalErr = null;
  ffmpegState.status = { available: false, path: null, optIn: null };
  ffmpegState.bin = null;
  ffmpegState.invalidated = 0;
});


// ═══════════════ G-tests: registration surface ═══════════════

describe("G: ffmpeg-handlers registration contract", () => {
  test("G1 registers exactly the 8 census channels in exact source order, handle-only", () => {
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only module
  });

  test("G2 no duplicates, no extras (handle-only count == 8)", () => {
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);
    expect(ipc.handles.length).toBe(8);
    expect(new Set(ipc.handles.map((h) => h.ch)).size).toBe(8);
  });

  test("G3 deterministic across two fresh ipcMain instances", () => {
    const a = makeIpc();
    const b = makeIpc();
    registerFfmpegHandlers(a);
    registerFfmpegHandlers(b);
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
    expect(a.handles.every((h, i) => typeof h.fn === "function" && b.handles[i].fn !== h.fn)).toBe(true);
  });

  test("G4 register() is boot-safe when every collaborator is inert/minimal", () => {
    // resolver returns the bare minimum shape; register must still complete
    ffmpegState.status = {};
    const ipc = makeIpc();
    expect(() => registerFfmpegHandlers(ipc)).not.toThrow();
    expect(ipc.handles.length).toBe(8);
  });
});

// ═══════════════ B-tests: behaviour contracts ═══════════════

describe("B: ffmpeg-handlers behaviour contracts", () => {
  test("B1 licence fail-closed guard: no resolver binary => every action refuses BEFORE any spawn", async () => {
    ffmpegState.bin = null; // resolver found nothing (no bundled, no user, no PATH)
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);
    for (const ch of ["ffmpeg.compress", "ffmpeg.extractAudio", "ffmpeg.thumbnail", "ffmpeg.trim", "ffmpeg.convert"]) {
      await expect(call(ipc, ch, { inputPath: "/tmp/in.mp4", outputPath: "/tmp/out.mp4" })).resolves.toEqual({
        success: false,
        error: "ffmpeg-missing",
        optIn: true,
      });
    }
    expect(spawns).toHaveLength(0); // fail-closed happens before execFile
  });

  test("B2 D38-F001 shell-injection hardening: execFile array argv, numeric coercion, no shell string", async () => {
    ffmpegState.bin = "/fake/ff";
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);
    const poisonPath = '/tmp/x"; $(rm -rf ~).mp4';
    const res = await call(ipc, "ffmpeg.compress", {
      inputPath: poisonPath,
      outputPath: "/tmp/out.mp4",
      crf: "23; rm -rf /", // numeric-field injection attempt
    });
    expect(res).toEqual({ success: true, outputPath: "/tmp/out.mp4" });
    expect(spawns).toHaveLength(1);
    const s = spawns[0];
    expect(s.file).toBe("/fake/ff");          // binary comes from the resolver, never renderer input
    expect(Array.isArray(s.args)).toBe(true); // array form => no shell => quotes can't escape
    expect(s.args).toEqual(["-y", "-i", poisonPath, "-crf", "23", "-preset", "fast", "/tmp/out.mp4"]);
    //   ^ poisoned crf coerced to fallback 23 (_num), poison path passed verbatim as ONE argv element
    expect(s.opts).toEqual({ windowsHide: true });
  });

  test("B3 _time/_num field guards: thumbnail time syntax + trim start/duration coercion", async () => {
    ffmpegState.bin = "/fake/ff";
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);

    // valid time syntax passes through untouched
    await call(ipc, "ffmpeg.thumbnail", { inputPath: "/tmp/a.mp4", time: "00:00:02.500" });
    expect(spawns[0].args).toEqual(["-y", "-i", "/tmp/a.mp4", "-ss", "00:00:02.500", "-vframes", "1", "/tmp/a_thumb.jpg"]);

    // hostile time falls back to 00:00:05; missing outputPath defaults to _thumb.jpg
    await call(ipc, "ffmpeg.thumbnail", { inputPath: "/tmp/a.mp4", time: '"; rm -rf /' });
    expect(spawns[1].args).toContain("-ss");
    expect(spawns[1].args[spawns[1].args.indexOf("-ss") + 1]).toBe("00:00:05");
    expect(spawns[1].args[spawns[1].args.length - 1]).toBe("/tmp/a_thumb.jpg");

    // trim: non-numeric start => 0; poisoned duration "5; x" => Number()=NaN => fallback 0 (fully neutralised); empty duration omitted
    await call(ipc, "ffmpeg.trim", { inputPath: "/tmp/a.mp4", outputPath: "/tmp/t.mp4", start: "abc", duration: "5; x" });
    expect(spawns[2].args).toEqual(["-y", "-i", "/tmp/a.mp4", "-ss", "0", "-t", "0", "-c", "copy", "/tmp/t.mp4"]);
    await call(ipc, "ffmpeg.trim", { inputPath: "/tmp/a.mp4", outputPath: "/tmp/t.mp4", start: 1.5, duration: "" });
    expect(spawns[3].args).toEqual(["-y", "-i", "/tmp/a.mp4", "-ss", "1.5", "-c", "copy", "/tmp/t.mp4"]);
  });

  test("B4 extractAudio defaults outputPath to input.mp3 and reports it back", async () => {
    ffmpegState.bin = "/fake/ff";
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);
    const res = await call(ipc, "ffmpeg.extractAudio", { inputPath: "/tmp/clip.MP4" });
    expect(res).toEqual({ success: true, outputPath: "/tmp/clip.mp3" });
    expect(spawns[0].args).toEqual(["-y", "-i", "/tmp/clip.MP4", "-q:a", "0", "-map", "a", "/tmp/clip.mp3"]);
  });

  test("B5 optInInstall contract: available => no browser; unavailable => opens exactly the official page; failure => capped error envelope", async () => {
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);

    // (a) already available: short-circuits, never touches electron
    ffmpegState.status = { available: true, path: "/opt/ffmpeg", optIn: null };
    await expect(call(ipc, "ffmpeg.optInInstall")).resolves.toEqual({
      success: true,
      alreadyAvailable: true,
      path: "/opt/ffmpeg",
    });
    expect(openedUrls).toEqual([]);

    // (b) unavailable: opens st.optIn.url verbatim (resolver-chosen official page)
    ffmpegState.status = { available: false, path: null, optIn: { url: "https://official.example/ffmpeg" } };
    await expect(call(ipc, "ffmpeg.optInInstall")).resolves.toEqual({
      success: true,
      opened: "https://official.example/ffmpeg",
    });
    expect(openedUrls).toEqual(["https://official.example/ffmpeg"]);

    // (b') no optIn url: platform default (win32 gyan / else evermeet)
    ffmpegState.status = { available: false, path: null, optIn: null };
    await call(ipc, "ffmpeg.optInInstall");
    expect(openedUrls[1]).toBe(process.platform === "win32" ? "https://www.gyan.dev/ffmpeg/builds/" : "https://evermeet.cx/ffmpeg/");

    // (c) openExternal throws: fail-soft error envelope, message capped at 200 chars
    openExternalErr = new Error("x".repeat(300));
    const res = await call(ipc, "ffmpeg.optInInstall");
    expect(res.success).toBe(false);
    expect(res.error).toHaveLength(200);
  });

  test("B6 invalidate re-scans: invalidateCache() then returns fresh status", async () => {
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);
    const fresh = { available: true, path: "/usr/local/bin/ffmpeg" };
    ffmpegState.invalidated = 0;
    ffmpegState.status = fresh;
    await expect(call(ipc, "ffmpeg.invalidate")).resolves.toBe(fresh);
    expect(ffmpegState.invalidated).toBe(1);
  });

  test("B7 info returns resolver status verbatim", async () => {
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);
    ffmpegState.status = { available: false, path: null, optIn: { url: "u" } };
    await expect(call(ipc, "ffmpeg.info")).resolves.toBe(ffmpegState.status);
  });

  test("B8 exec error envelope: prefers stderr, falls back to err.message, rejects (never resolves false)", async () => {
    ffmpegState.bin = "/fake/ff";
    const ipc = makeIpc();
    registerFfmpegHandlers(ipc);

    execNext = { err: new Error("exit 1"), stdout: "", stderr: "conversion failed badly" };
    await expect(call(ipc, "ffmpeg.convert", { inputPath: "/tmp/in.mkv", outputPath: "/tmp/out.mp4" })).rejects.toThrow(
      "conversion failed badly",
    );

    execNext = { err: new Error("spawn ENOENT"), stdout: "", stderr: "" };
    await expect(call(ipc, "ffmpeg.convert", { inputPath: "/tmp/in.mkv", outputPath: "/tmp/out.mp4" })).rejects.toThrow(
      "spawn ENOENT",
    );
    expect(spawns).toHaveLength(2);
  });
});
