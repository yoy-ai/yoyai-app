/**
 * P3 IPC smoke — media-convert-handler (AME C808 ring 29)
 *
 * OUTSIDE CONTRACT ONLY. This file require()s the REAL
 * src/ipc/media-convert-handler.js and drives the REAL register(ipcMain, deps)
 * against a fresh in-memory ipcMain. No local replica of the module.
 *
 * WHY THIS MODULE (C808 fresh CHANNEL-LEVEL census, 2026-11-10 02:50, disk):
 *   src/ipc/media-convert-handler.js — 2,659B / 1 ipcMain.handle / 0 ipcMain.on
 *   Layer 1 (a *ipc-smoke* file naming it) ................ ABSENT
 *   Layer 2 (a test that really calls the registrar) ...... ABSENT
 *   Layer 3 (ipc-critical-smoke minHandlers count-only) ... ABSENT
 *   Channel "media:to-mp4" literal appears in ZERO files under src/tests/
 *   (verified `grep -rn "media:to-mp4" src/tests/` = 0 hits).
 *   => TRUE-ZERO on every layer. The only sibling mentions are the d38/ffmpeg
 *   tests asserting the SOURCE TEXT of ffmpeg-handlers argv, never this file.
 *
 * NOTE ON CENSUS METHOD (C807 lesson, extended): a naive
 * `handlers["<ch>"]`-invocation count ALSO lies — 6 of the 13 modules on the
 * C807 shortlist (mlx / window-startup / browser-sensor / attachment-folder /
 * file-operation / kb) DO already have a dedicated *-ipc-smoke.test.js and the
 * bracket-count reported 0 only because those suites call through a local
 * handle-map variable. Hard test-file existence is the trustworthy signal.
 *
 * Blast radius: every chatroom video path (mov/avi/mkv/wmv/m4v/flv -> mp4) and
 * the GPL isolation contract — ffmpeg is resolved through the central resolver
 * with a BARE "ffmpeg" PATH fallback (YOY never bundles a nonfree binary).
 *
 * Collaborators (child_process, ./ffmpeg-resolver.js) are module-level requires
 * of the production file, so they are intercepted via Module._load scoped
 * STRICTLY to requires whose parent IS media-convert-handler.js (house pattern:
 * ffmpeg-handlers-ipc-smoke.test.js). fs/os/path/crypto stay REAL (Node core
 * cannot be vi.mock'ed) — all disk work happens in a mkdtemp sandbox plus real
 * 0-byte / dummy artefacts written by the mocked execFile.
 */
"use strict";

const path = require("path");
const os = require("os");
const fs = require("fs");
const Module = require("module");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "media-convert-handler.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = ["media:to-mp4"];

/** Exact ffmpeg argv shape (D38 hardening): head, input, encode tail, output last. */
const ARGV_HEAD = ["-y", "-i"];
const ARGV_TAIL = [
  "-c:v",
  "libx264",
  "-preset",
  "veryfast",
  "-crf",
  "23",
  "-c:a",
  "aac",
  "-b:a",
  "128k",
  "-movflags",
  "+faststart",
];

// ── intercepted collaborators (mutable per test) ─────────────────────────────
const spawns = []; // every execFile call: { file, args, opts }
const outFiles = []; // every output path the mock created
let execNext = { err: null, stdout: "", stderr: "", writeOut: "FAKE_MP4" };

function mockExecFile(file, args, opts, cb) {
  if (typeof opts === "function") {
    cb = opts;
    opts = undefined;
  }
  spawns.push({ file, args, opts });
  const out = Array.isArray(args) ? args[args.length - 1] : null;
  const r = execNext;
  setImmediate(() => {
    if (out && r.writeOut !== null) {
      try {
        fs.writeFileSync(out, r.writeOut);
        outFiles.push(out);
      } catch (_) {
        /* surfaced by handler */
      }
    }
    cb(r.err, r.stdout, r.stderr);
  });
}

const resolverState = { bin: undefined, invalidated: 0 };
const resolverMock = {
  resolveFfmpeg: () => resolverState.bin,
  invalidateCache: () => {
    resolverState.invalidated += 1;
  },
  getFfmpegStatus: () => ({ available: !!resolverState.bin, path: resolverState.bin || null, optIn: null }),
  hasAnyFfmpegOnDisk: () => !!resolverState.bin,
  allCandidates: () => [],
};

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  // strict parent scope: ONLY the production module's own requires are hijacked
  if (p.endsWith(path.sep + "media-convert-handler.js")) {
    if (request === "child_process") return { execFile: mockExecFile };
    if (request.includes("ffmpeg-resolver")) return resolverMock;
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { register } = require(MODULE_PATH);

// ── real sandbox (fs/os are Node core: vi.mock would silently no-op) ─────────
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "c808-media-conv-"));

function makeFile(name, bytes) {
  const p = path.join(SANDBOX, name);
  fs.writeFileSync(p, bytes === undefined ? "SRC" : bytes);
  return p;
}

/** call() always returns a Promise — a sync throw becomes a rejection. */

function freshIpc() {
  const ipc = makeIpc();
  register(ipc);
  return ipc;
}

const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
});

afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _origLoad;
  for (const f of outFiles) {
    try {
      fs.unlinkSync(f);
    } catch (_) {
      /* gone */
    }
  }
  try {
    if (
      fs.realpathSync(SANDBOX).startsWith(fs.realpathSync(os.tmpdir())) &&
      path.basename(SANDBOX).startsWith("c808-media-conv-")
    ) {
      fs.rmSync(SANDBOX, { recursive: true, force: true });
    }
  } catch (_) {
    /* double-guard */
  }
  if (unhandled.length) throw new Error("unhandled rejections: " + unhandled.length);
});

beforeEach(() => {
  spawns.length = 0;
  outFiles.length = 0;
  execNext = { err: null, stdout: "", stderr: "", writeOut: "FAKE_MP4" };
  resolverState.bin = "/opt/homebrew/bin/ffmpeg";
  resolverState.invalidated = 0;
});

// ═══════════════ G: registration surface ═══════════════

describe("G: media-convert-handler registration contract", () => {
  test("G1 registers exactly the 1 census channel, handle-only", () => {
    const ipc = freshIpc();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only module: no ipcMain.on
    expect(ipc.handles.length).toBe(1);
    expect(typeof ipc.handles[0].fn).toBe("function");
  });

  test("G2 register(null) / register({}) / register with non-function handle are boot-safe no-ops", () => {
    // bites removal of: if (!ipcMain || typeof ipcMain.handle !== "function") return;
    expect(() => register(null)).not.toThrow();
    expect(() => register(undefined)).not.toThrow();
    expect(() => register({})).not.toThrow();
    const nofn = {
      handle: "not-a-function",
      on: () => {
        throw new Error("on must not be used");
      },
    };
    expect(() => register(nofn)).not.toThrow();
    expect(nofn.handle).toBe("not-a-function"); // untouched
  });

  test("G3 deps argument is ignored — channel set is identical with/without it", () => {
    const a = makeIpc();
    register(a, { ffmpegPath: "/should/be/ignored" });
    const b = makeIpc();
    register(b);
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
  });

  test("G4 two registrations produce independent handler closures (no shared state)", () => {
    const a = freshIpc();
    const b = freshIpc();
    expect(a.handles[0].ch).toBe(b.handles[0].ch);
    expect(a.handles[0].fn).not.toBe(b.handles[0].fn);
  });
});

// ═══════════════ B: behaviour contracts ═══════════════

describe("B: media-convert-handler behaviour contracts", () => {
  test("B1 source-missing guard: absent params / absent src / non-existent path all refuse BEFORE any spawn", async () => {
    const ipc = freshIpc();
    const cases = [undefined, null, {}, { src: "" }, { src: null }, { src: path.join(SANDBOX, "does-not-exist.mov") }];
    for (const payload of cases) {
      await expect(call(ipc, "media:to-mp4", payload)).resolves.toEqual({ success: false, error: "source-missing" });
    }
    expect(spawns).toHaveLength(0); // guard runs before execFile
  });

  test("B2 unsupported-ext: mp4/webm/txt/no-ext are refused and NEVER spawned — no needless transcode", async () => {
    const ipc = freshIpc();
    for (const name of ["already.mp4", "clip.webm", "notes.txt", "noext"]) {
      const src = makeFile(name);
      await expect(call(ipc, "media:to-mp4", { src })).resolves.toEqual({ success: false, error: "unsupported-ext" });
    }
    expect(spawns).toHaveLength(0);
  });

  test("B3 every allow-listed extension is accepted (mov/avi/mkv/wmv/m4v/flv)", async () => {
    const ipc = freshIpc();
    for (const ext of [".mov", ".avi", ".mkv", ".wmv", ".m4v", ".flv"]) {
      const src = makeFile("src" + ext);
      const res = await call(ipc, "media:to-mp4", { src });
      expect(res.success).toBe(true);
      expect(res.path.endsWith(".mp4")).toBe(true);
    }
    expect(spawns).toHaveLength(6);
  });

  test("B4 extension check is case-insensitive (.MOV upper-case still converts)", async () => {
    const ipc = freshIpc();
    const src = makeFile("LOUD.MOV");
    const res = await call(ipc, "media:to-mp4", { src });
    expect(res.success).toBe(true);
    expect(spawns).toHaveLength(1);
  });

  test("B5 happy path: exact ffmpeg argv (array form, output last) and {success,path,url} envelope", async () => {
    const ipc = freshIpc();
    const src = makeFile("good.mov");
    const res = await call(ipc, "media:to-mp4", { src });

    expect(res).toEqual({ success: true, path: expect.any(String), url: expect.any(String) });
    expect(Object.keys(res).sort()).toEqual(["path", "success", "url"]); // no extra envelope keys
    expect(spawns).toHaveLength(1);

    const { args } = spawns[0];
    expect(Array.isArray(args)).toBe(true); // array argv, never a shell string
    expect(args.slice(0, 2)).toEqual(ARGV_HEAD); // -y -i
    expect(args[2]).toBe(src); // input path immediately after -i
    expect(args.slice(3, 3 + ARGV_TAIL.length)).toEqual(ARGV_TAIL); // exact encode tail
    expect(args[args.length - 1]).toBe(res.path); // output is the LAST arg
    expect(args).toHaveLength(2 + 1 + ARGV_TAIL.length + 1); // 16 args, nothing extra
  });

  test("B6 execFile options pin: 180s timeout, 4MB maxBuffer, windowsHide", async () => {
    const ipc = freshIpc();
    await call(ipc, "media:to-mp4", { src: makeFile("opts.mov") });
    expect(spawns[0].opts).toEqual({ timeout: 180000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  });

  test("B7 output path lands in tmpdir as yoy-conv-<uuid>.mp4", async () => {
    const ipc = freshIpc();
    const res = await call(ipc, "media:to-mp4", { src: makeFile("shape.avi") });
    expect(fs.realpathSync(path.dirname(res.path))).toBe(fs.realpathSync(os.tmpdir()));
    expect(path.basename(res.path)).toMatch(
      /^yoy-conv-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/,
    );
  });

  test("B8 url is a playable file:// URL equal to encodeURI of the returned path", async () => {
    const ipc = freshIpc();
    const res = await call(ipc, "media:to-mp4", { src: makeFile("url.mkv") });
    expect(res.url.startsWith("file://")).toBe(true);
    const posixOut = res.path.split(path.sep).join("/");
    expect(res.url).toBe("file://" + encodeURI(posixOut).replace(/#/g, "%23"));
  });

  test("B9 convert-failed: missing output OR zero-byte output both refuse (no fake success)", async () => {
    const ipc = freshIpc();

    execNext.writeOut = null; // ffmpeg 'succeeded' but wrote nothing
    await expect(call(ipc, "media:to-mp4", { src: makeFile("noout.mov") })).resolves.toEqual({
      success: false,
      error: "convert-failed",
    });

    execNext.writeOut = ""; // ffmpeg wrote a 0-byte file
    await expect(call(ipc, "media:to-mp4", { src: makeFile("empty.mov") })).resolves.toEqual({
      success: false,
      error: "convert-failed",
    });
  });

  test("B10 execFile error is swallowed into an envelope, stderr preferred over err.message", async () => {
    const ipc = freshIpc();
    execNext.err = new Error("spawn-failed");
    execNext.stderr = "ffmpeg: invalid data found";
    const res = await call(ipc, "media:to-mp4", { src: makeFile("err.mov") });
    expect(res.success).toBe(false);
    expect(res.error).toContain("ffmpeg: invalid data found");
    expect(res.error).not.toContain("spawn-failed"); // stderr wins
  });

  test("B11 execFile error with empty stderr falls back to err.message", async () => {
    const ipc = freshIpc();
    execNext.err = new Error("ENOENT: no such file");
    execNext.stderr = "";
    const res = await call(ipc, "media:to-mp4", { src: makeFile("err2.mov") });
    expect(res.success).toBe(false);
    expect(res.error).toContain("ENOENT: no such file");
  });

  test("B12 error text is capped at 300 chars (no unbounded ffmpeg dump to renderer)", async () => {
    const ipc = freshIpc();
    execNext.err = new Error("x");
    execNext.stderr = "z".repeat(1200);
    const res = await call(ipc, "media:to-mp4", { src: makeFile("long.mov") });
    expect(res.success).toBe(false);
    expect(res.error.length).toBe(300);
    expect(res.error).toBe("z".repeat(300));
  });

  test("B13 handler never rejects — every failure is an envelope", async () => {
    const ipc = freshIpc();
    execNext.err = new Error("boom");
    await expect(call(ipc, "media:to-mp4", { src: makeFile("norej.mov") })).resolves.toEqual(
      expect.objectContaining({ success: false }),
    );
  });

  test("B14 ffmpeg resolution: resolver hit wins, null result falls back to bare 'ffmpeg' (PATH)", async () => {
    const ipc = freshIpc();

    resolverState.bin = "/opt/homebrew/bin/ffmpeg";
    await call(ipc, "media:to-mp4", { src: makeFile("res1.mov") });
    expect(spawns[0].file).toBe("/opt/homebrew/bin/ffmpeg");

    resolverState.bin = null;
    await call(ipc, "media:to-mp4", { src: makeFile("res2.mov") });
    expect(spawns[1].file).toBe("ffmpeg"); // bare name => execFile uses PATH

    resolverState.bin = undefined;
    await call(ipc, "media:to-mp4", { src: makeFile("res3.mov") });
    expect(spawns[2].file).toBe("ffmpeg");
  });

  test("B15 resolver is consulted per invocation, NOT cached at module load", async () => {
    const ipc = freshIpc();
    resolverState.bin = "/first/ffmpeg";
    await call(ipc, "media:to-mp4", { src: makeFile("c1.mov") });
    resolverState.bin = "/second/ffmpeg";
    await call(ipc, "media:to-mp4", { src: makeFile("c2.mov") });
    expect(spawns.map((s) => s.file)).toEqual(["/first/ffmpeg", "/second/ffmpeg"]);
  });

  test("B16 no cache invalidation side effect and exactly one spawn per request", async () => {
    const ipc = freshIpc();
    await call(ipc, "media:to-mp4", { src: makeFile("side.mov") });
    expect(resolverState.invalidated).toBe(0); // this module must not bust the resolver cache
    expect(spawns).toHaveLength(1);
  });
});
