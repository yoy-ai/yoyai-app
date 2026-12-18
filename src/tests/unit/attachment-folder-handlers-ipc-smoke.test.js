// attachment-folder-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C778)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census re-derived fresh from disk (2026-11-09 11:12): of the 44
//   modules in src/ipc/, `attachment-folder-handlers.js` was the LAST one with
//   ZERO test references. It is the folder-ingest surface: it recursively COPIES
//   a user-chosen directory onto disk, writes __MANIFEST.txt, and caps the walk.
//   A silent regression here = the LLM receives a manifest that lies about what
//   was copied (or a runaway copy floods the disk). Neither shows up in chat.
//
// WHAT THIS GUARDS (outside contract only — real fs, real temp dirs, no internals):
//   1. Register wiring: exactly one channel `attachments:ingestFolder`
//   2. Missing / non-string folderPath → {success:false, error:"No folder path provided"}
//   3. Nonexistent path → {success:false, error:"Folder not found: …"}
//   4. Path is a FILE → probeOnly:false gives "Not a directory"; probeOnly:true
//      gives {success:false, notADirectory:true}
//   5. probeOnly on a real dir → {success:true, isDirectory:true} and copies NOTHING
//   6. Happy path: real tree (file + subdir file + node_modules + .DS_Store)
//      → copies exactly the real files, skips SKIP_DIRS/SKIP_EXT, writes the
//        manifest, returns fileCount/totalBytes/skipped/tree
//   7. file:// prefix is stripped before resolve (Electron drag-drop payload shape)
//   8. Non-ASCII folder name survives via safeStem (D44-F001 regression guard)
//   9. Write failure (data dir is a file) → {success:false, error} — never throws

const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const CHANNEL = "attachments:ingestFolder";

const { state, ipcMain } = vi.hoisted(() => {
  const state = { handled: {}, removed: [] };
  const ipcMain = {
    removeHandler: (n) => {
      state.removed.push(n);
    },
    handle: (n, fn) => {
      state.handled[n] = fn;
    },
  };
  return { state, ipcMain };
});

const __origLoad = Module._load;
Module._load = function (request) {
  if (request === "electron") return { ipcMain };
  return __origLoad.apply(this, arguments);
};

const tmpRoots = [];
function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-attach-" + prefix + "-"));
  tmpRoots.push(d);
  return d;
}

let register;
let handler;

beforeAll(() => {
  // Point the real paths module at an isolated data dir (getDataDir() honours
  // YOY_DATA_DIR first — no module mocking needed, so paths.js stays un-faked).
  const dataRoot = mkTmp("data");
  process.env.YOY_DATA_DIR = dataRoot;
  register = require(path.join(__dirname, "..", "..", "ipc", "attachment-folder-handlers.js")).register;
  register();
  handler = state.handled[CHANNEL];
});

afterAll(() => {
  Module._load = __origLoad;
  delete process.env.YOY_DATA_DIR;
  for (const d of tmpRoots) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (_) {
      /* best-effort cleanup */
    }
  }
});

function listCopied(destDir) {
  const out = [];
  (function walk(dir, depth) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === "__MANIFEST.txt") continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p, depth + 1);
      else out.push(path.relative(destDir, p));
    }
  })(destDir, 0);
  return out.sort();
}

describe("[G1] register wiring", () => {
  test("registers exactly one channel: " + CHANNEL, () => {
    expect(state.removed).toEqual([]);
    expect(Object.keys(state.handled)).toEqual([CHANNEL]);
    expect(typeof handler).toBe("function");
  });
});

describe("[G2] argument contract", () => {
  test("no payload → No folder path provided", async () => {
    const r = await handler({}, undefined);
    expect(r).toEqual({ success: false, error: "No folder path provided" });
  });

  test("empty string → No folder path provided", async () => {
    const r = await handler({}, { folderPath: "   " });
    // non-empty whitespace string resolves to a path, so it must be "not found"
    expect(r.success).toBe(false);
    expect(String(r.error)).toMatch(/Folder not found|No folder path/);
  });

  test("non-string folderPath → No folder path provided", async () => {
    const r = await handler({}, { folderPath: 12345 });
    expect(r).toEqual({ success: false, error: "No folder path provided" });
  });
});

describe("[G3] path resolution", () => {
  test("nonexistent path → Folder not found", async () => {
    const missing = path.join(mkTmp("missing"), "nope");
    const r = await handler({}, { folderPath: missing });
    expect(r.success).toBe(false);
    expect(r.error).toBe("Folder not found: " + missing);
  });

  test("file:// prefix is stripped before resolve", async () => {
    const dir = mkTmp("fileurl");
    const r = await handler({}, { folderPath: "file://" + dir, probeOnly: true });
    expect(r).toEqual({ success: true, isDirectory: true });
  });
});

describe("[G4] file-vs-directory contract", () => {
  test("path is a file, probeOnly:false → Not a directory", async () => {
    const dir = mkTmp("filecase");
    const f = path.join(dir, "plain.txt");
    fs.writeFileSync(f, "x");
    const r = await handler({}, { folderPath: f });
    expect(r.success).toBe(false);
    expect(r.error).toBe("Not a directory: " + f);
  });

  test("path is a file, probeOnly:true → notADirectory flag", async () => {
    const dir = mkTmp("filecase2");
    const f = path.join(dir, "plain.txt");
    fs.writeFileSync(f, "x");
    const r = await handler({}, { folderPath: f, probeOnly: true });
    expect(r).toEqual({ success: false, notADirectory: true });
  });
});

describe("[G5] probeOnly copies nothing", () => {
  test("probeOnly on a real dir returns isDirectory and writes no files", async () => {
    const dir = mkTmp("probe");
    fs.writeFileSync(path.join(dir, "a.txt"), "hello");
    const before = fs.readdirSync(dir).sort();

    const r = await handler({}, { folderPath: dir, probeOnly: true });

    expect(r).toEqual({ success: true, isDirectory: true });
    expect(fs.readdirSync(dir).sort()).toEqual(before); // source untouched
    const desktopRoot = path.join(process.env.YOY_DATA_DIR, "workspace", "input", "desktop");
    expect(fs.existsSync(desktopRoot)).toBe(false); // nothing ingested
  });
});

describe("[G6] happy path — real copy + manifest", () => {
  test("copies real files, skips node_modules/.DS_Store, manifest matches counts", async () => {
    const src = mkTmp("happy");
    fs.writeFileSync(path.join(src, "a.txt"), "12345"); // 5 bytes
    const sub = path.join(src, "sub");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "c.txt"), "1234567890"); // 10 bytes
    fs.mkdirSync(path.join(src, "node_modules")); // must be skipped
    fs.writeFileSync(path.join(src, "node_modules", "dep.js"), "x");
    fs.writeFileSync(path.join(src, ".DS_Store"), "junk"); // must be skipped

    const r = await handler({}, { folderPath: src });

    expect(r.success).toBe(true);
    expect(r.folderName).toBe(path.basename(src));
    expect(r.fileCount).toBe(2); // a.txt + sub/c.txt
    expect(r.totalBytes).toBe(15);
    expect(r.skipped).toBeGreaterThanOrEqual(2); // node_modules + .DS_Store
    expect(r.tree).toContain("a.txt");
    expect(r.tree).toContain("sub/");
    expect(r.tree).toContain("c.txt");

    // dest dir really exists under <data>/workspace/input/desktop/<name>__<ts>/
    const expectedRoot = path.join(process.env.YOY_DATA_DIR, "workspace", "input", "desktop");
    expect(path.dirname(r.inputDir)).toBe(expectedRoot);
    expect(path.basename(r.inputDir).startsWith(path.basename(src) + "__")).toBe(true);

    // only the real files landed — no node_modules, no .DS_Store
    expect(listCopied(r.inputDir)).toEqual(["a.txt", path.join("sub", "c.txt")]);
    expect(fs.readFileSync(path.join(r.inputDir, "a.txt"), "utf-8")).toBe("12345");
    expect(fs.statSync(path.join(r.inputDir, "sub", "c.txt")).size).toBe(10);

    // manifest exists, is at manifestPath, and states the same numbers
    expect(fs.existsSync(r.manifestPath)).toBe(true);
    expect(r.manifestPath).toBe(path.join(r.inputDir, "__MANIFEST.txt"));
    const manifest = fs.readFileSync(r.manifestPath, "utf-8");
    expect(manifest).toContain("FOLDER: " + path.basename(src));
    expect(manifest).toContain("FILES: 2");
    expect(manifest).toContain("BYTES: 15");
    expect(manifest).toContain("SOURCE: " + src);
    expect(manifest).toContain("TREE:");
  });
});

describe("[G7] non-ASCII folder names survive (D44-F001)", () => {
  test("CJK folder name is preserved in the destination, not collapsed to _", async () => {
    const parent = mkTmp("cjk");
    const src = path.join(parent, "網站基建報告");
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, "報告.txt"), "data");

    const r = await handler({}, { folderPath: src });

    expect(r.success).toBe(true);
    expect(r.folderName).toBe("網站基建報告");
    const name = path.basename(r.inputDir);
    expect(name).not.toBe("_");
    expect(name.startsWith("網站基建報告__")).toBe(true);
    expect(fs.existsSync(path.join(r.inputDir, "報告.txt"))).toBe(true);
  });
});

describe("[G8] error contract — write failure never throws", () => {
  test("data dir unusable → {success:false, error}, no exception", async () => {
    const src = mkTmp("unwritable");
    fs.writeFileSync(path.join(src, "a.txt"), "x");

    // Make <data>/workspace a FILE so mkdir(input/desktop) must fail.
    const blocked = mkTmp("blocked");
    fs.writeFileSync(path.join(blocked, "workspace"), "not a dir");
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = blocked;

    let threw = null;
    let r;
    try {
      r = await handler({}, { folderPath: src });
    } catch (e) {
      threw = e;
    } finally {
      process.env.YOY_DATA_DIR = prev;
    }

    expect(threw).toBeNull();
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(0);
  });
});
