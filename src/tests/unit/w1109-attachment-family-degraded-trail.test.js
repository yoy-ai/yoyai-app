/**
 * W1109 §5 pin — rich-card-attachment-family.js degraded trail + silent-death fixes.
 *
 * Pre-fix this file had THREE bare empty catches and three paths where a real
 * user action died with zero evidence:
 *
 *   F1  handleFilePick `reader.onerror = () => resolve()`  — an unreadable file
 *       produced NO attachment, NO toast, NO log. Pick a file, nothing happens.
 *   F2  `reader.onload` was `async` with NO outer try/catch — anything throwing
 *       before `resolve()` (pendingAttachments undefined during boot,
 *       showAttachmentPreview boom) escaped as an unhandled rejection AND the
 *       promise never settled → `await Promise.all(tasks)` hung for ever →
 *       `event.target.value` was never reset → the picker silently piled up.
 *   F3  `badge.onclick` swallowed every openFile failure: clicking the file
 *       badge did nothing at all; on a build without openFile, same.
 *   Plus: normalize throw (attachment pushed un-normalised, silently),
 *   getFilePath throw (unguarded at all) and folder-path resolve (empty catch).
 *
 * Fix = the family-wide bounded trail (cap 6, seen-before-cap, identity only:
 * err.code || err.name, never err.message — that carries the user's absolute
 * path / file name) + settle-once onload + a real reader.onerror + a guarded
 * badge click.  Success-path behaviour is unchanged.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const ROOT = process.cwd();
const REL = "src/renderer/js/rich-card-attachment-family.js";
const SRC = fs.readFileSync(path.join(ROOT, REL), "utf8");

const CODES = [
  // [2026-11-23 00:20] attach_too_large added with the 25 MB door check (#4446): an oversized file used to be
  // accepted and then fail later as "No AI configured". It is a real degraded path, so it gets a trail code like the rest.
  "attach_too_large",
  "folder_path_resolve",
  "picker_getfilepath",
  "picker_normalize_failed",
  "picker_attach_failed",
  "picker_reader_failed",
  "badge_open_unavailable",
  "badge_open_failed",
];

const trailSrc = SRC.slice(
  SRC.indexOf("const _ATT_TRAIL_CAP"),
  SRC.indexOf("// 📁 Folder attachment"),
);

// ---------------------------------------------------------------- sandbox ----
function boot(overrides = {}) {
  const log = [];
  const toasts = [];
  const qaEvents = [];
  const pending = [];
  const pickerEl = { value: "stale", clicked: 0, click() { this.clicked++; }, focus() {} };

  const makeEl = (id) => ({
    id,
    style: {},
    classList: { add: () => {}, remove: () => {} },
    appendChild() {},
    addEventListener() {},
  });

  class FakeFileReader {
    constructor() {
      this.error = null;
      this._onload = null;
      this._onerror = null;
    }
    set onload(fn) { this._onload = fn; }
    get onload() { return this._onload; }
    set onerror(fn) { this._onerror = fn; }
    get onerror() { return this._onerror; }
    readAsDataURL(file) {
      Promise.resolve().then(() => {
        if (file && file.__mode === "error") {
          this.error = { name: file.__errName || "NotReadableError" };
          if (this._onerror) this._onerror({ target: {} });
          return;
        }
        if (this._onload) this._onload({ target: { result: "data:image/png;base64,AAAA" } });
      });
    }
  }

  const sandbox = {
    console: {
      debug: (m) => log.push(String(m)),
      error: () => {},
      warn: () => {},
      log: () => {},
    },
    showToast: (msg, kind) => toasts.push([String(msg), kind]),
    restoreChatInputFocus: () => {},
    pendingAttachments: pending,
    FileReader: FakeFileReader,
    setTimeout,
    clearTimeout,
    Promise,
    Object,
    String,
  };
  sandbox.window = {
    YOY: {
      getFilePath: overrides.getFilePath || ((f) => "/tmp/" + f.name),
      qaLogEvent: (name, payload) => qaEvents.push([name, payload]),
      openFile: overrides.openFile,
      mediaNormalize: undefined,
      ingestFolder: undefined,
    },
  };
  sandbox.document = {
    getElementById: (id) => (id === "file-picker" ? pickerEl : makeEl(id)),
    createElement: (tag) => makeEl(tag),
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(SRC, ctx, { filename: REL });
  // showAttachmentPreview builds real DOM nodes; pin tests target the ingest
  // logic, so it is stubbed *after* boot (the file's own declaration wins first).
  ctx.showAttachmentPreview = overrides.showAttachmentPreview || (() => {});
  return { ctx, log, toasts, qaEvents, pending, pickerEl };
}

function pickEvent(files) {
  return { target: { files, value: "stale" } };
}

const tick = (n = 6) =>
  new Promise((r) => {
    let i = 0;
    const step = () => (++i >= n ? r() : setTimeout(step, 0));
    setTimeout(step, 0);
  });

const degraded = (log) => log.filter((l) => l.startsWith("[AttachDegraded]"));

// ------------------------------------------------------- 1. source guards ----
describe("attachment-family — static wiring", () => {
  it("has zero bare empty catch blocks (was 3)", () => {
    expect(SRC.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || []).toHaveLength(0);
  });

  it("notes every one of the 8 failure codes exactly once", () => {
    for (const code of CODES) {
      expect(SRC.split(`_attTrail("${code}"`).length - 1, `site ${code}`).toBe(1);
    }
    expect(SRC.match(/_attTrail\("/g) || []).toHaveLength(CODES.length);
  });

  it("never lets err.message into the trail (absolute-path / filename leak)", () => {
    expect(trailSrc).not.toMatch(/\.message/);
    expect(trailSrc).toMatch(/err\.code \|\| err\.name/);
    expect(trailSrc).toMatch(/slice\(0, 40\)/);
  });

  it("bounds the trail: cap 6, seen map, seen marked BEFORE the cap guard", () => {
    expect(trailSrc).toMatch(/_ATT_TRAIL_CAP = 6/);
    const seenAt = trailSrc.indexOf("_attTrailSeen[key] = true");
    const capGuardAt = trailSrc.indexOf("_attTrailEmitted >= _ATT_TRAIL_CAP");
    expect(seenAt).toBeGreaterThan(-1);
    expect(capGuardAt).toBeGreaterThan(seenAt);
  });

  it("adds a real reader.onerror and settles onload exactly once", () => {
    expect(SRC.split("reader.onerror = ").length - 1).toBe(1);
    expect(SRC).not.toMatch(/reader\.onerror = \(\) => resolve\(\);/);
    expect(SRC).toMatch(/finally \{\s*resolve\(\);\s*\}/);
  });

  it("keeps the success path byte-identical in behaviour", () => {
    expect(SRC).toMatch(/pendingAttachments\.push\(attachment\);/);
    // [2026-11-23 00:26] The wiring is unchanged; the formatter collapsed it onto one line, so the pin must not
    // require a line break that no longer exists. Assert the guard and the assignment, not the whitespace between.
    expect(SRC).toMatch(/if \(pickerPath && !attachment\.localPath\)\s*attachment\.localPath = pickerPath;/);
    expect(SRC).toMatch(/if \(pickerPath\) attachment\.originalPath = pickerPath;/);
    expect(SRC).toMatch(/showAttachmentPreview\(\);/);
    expect(SRC).toMatch(/window\.YOY\.openFile\(_openPath\);/);
  });
});

// ------------------------------------------------- 2. runtime: happy path ----
describe("attachment-family — healthy pick stays silent", () => {
  it("one image lands, zero degraded lines, zero toasts, picker reset", async () => {
    const h = boot();
    const ev = pickEvent([{ name: "cat.png", type: "image/png", size: 12 }]);
    await h.ctx.handleFilePick(ev);
    await tick();
    expect(h.pending).toHaveLength(1);
    expect(h.pending[0].name).toBe("cat.png");
    expect(h.pending[0].localPath).toBe("/tmp/cat.png");
    expect(h.pending[0].originalPath).toBe("/tmp/cat.png");
    expect(degraded(h.log)).toHaveLength(0);
    expect(h.toasts).toHaveLength(0);
    expect(ev.target.value).toBe("");
  });
});

// --------------------------------------------------- 3. runtime: the bugs ----
describe("attachment-family — the three silent deaths now answer", () => {
  it("F1 reader error: no attachment, picker_reader_failed + toast, promise still settles", async () => {
    const h = boot();
    const ev = pickEvent([{ name: "locked.pdf", type: "application/pdf", size: 5, __mode: "error" }]);
    await h.ctx.handleFilePick(ev);
    await tick();
    expect(h.pending).toHaveLength(0);
    expect(degraded(h.log).join("\n")).toContain("picker_reader_failed code=NotReadableError");
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0][1]).toBe("error");
    expect(ev.target.value).toBe(""); // ← proves the await did not hang
  });

  it("F2 preview throws: picker_attach_failed + toast, Promise.all still resolves (no hang)", async () => {
    const h = boot({ showAttachmentPreview: () => { throw new Error("dom gone"); } });
    const ev = pickEvent([{ name: "cat.png", type: "image/png", size: 12 }]);
    await h.ctx.handleFilePick(ev);
    await tick();
    expect(degraded(h.log).join("\n")).toContain("picker_attach_failed");
    expect(h.toasts).toHaveLength(1);
    expect(ev.target.value).toBe("");
  });

  it("F2b normalize throws: attachment still attached (old behaviour) + trail, no toast", async () => {
    const h = boot();
    h.ctx.normalizeAttachmentForYOY = async () => {
      const e = new Error("normalise blew up at /Users/boss/secret/cat.png");
      e.name = "MediaNormalizeError";
      throw e;
    };
    const ev = pickEvent([{ name: "cat.png", type: "image/png", size: 12 }]);
    await h.ctx.handleFilePick(ev);
    await tick();
    expect(h.pending).toHaveLength(1); // unattached? no — behaviour preserved
    expect(h.pending[0].localPath).toBe("/tmp/cat.png");
    const line = degraded(h.log).join("\n");
    expect(line).toContain("picker_normalize_failed code=MediaNormalizeError");
    expect(line).not.toContain("/Users/boss/secret"); // never leak the path
    expect(h.toasts).toHaveLength(0);
  });

  it("getFilePath throws: picker_getfilepath trail, attachment still lands without paths", async () => {
    const h = boot({ getFilePath: () => { const e = new Error("no webUtils"); e.code = "E_NO_WEBUTILS"; throw e; } });
    const ev = pickEvent([{ name: "cat.png", type: "image/png", size: 12 }]);
    await h.ctx.handleFilePick(ev);
    await tick();
    expect(h.pending).toHaveLength(1);
    expect(h.pending[0].localPath).toBeUndefined();
    expect(h.pending[0].originalPath).toBeUndefined();
    expect(degraded(h.log).join("\n")).toContain("picker_getfilepath code=E_NO_WEBUTILS");
  });

  it("folder path resolve failure is noted (and the existing toast still fires)", async () => {
    const h = boot({ getFilePath: () => { throw new Error("boom"); } });
    const ev = { target: { files: [{ name: "a.txt", webkitRelativePath: "d/a.txt" }], value: "stale" } };
    await h.ctx.handleFolderPick(ev);
    await tick();
    expect(degraded(h.log).join("\n")).toContain("folder_path_resolve");
    expect(h.toasts.some(([m]) => m.includes("Could not resolve folder path"))).toBe(true);
    expect(ev.target.value).toBe("");
  });
});

// ------------------------------------------------------------- 4. bounds ----
describe("attachment-family — trail bounds", () => {
  it("dedupes: same site + same code three times = one line", () => {
    const h = boot();
    for (let i = 0; i < 3; i++) h.ctx._attTrail("picker_reader_failed", { name: "NotReadableError" });
    expect(degraded(h.log)).toHaveLength(1);
  });

  it("caps at 6 distinct codes even across many sites", () => {
    const h = boot();
    const sites = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    sites.forEach((s, i) => h.ctx._attTrail(s, { name: "E" + i }));
    expect(degraded(h.log)).toHaveLength(6);
  });

  it("a broken telemetry sink cannot turn the trail into a throw or a storm", () => {
    const h = boot();
    h.ctx.window.YOY.qaLogEvent = () => { throw new Error("sink down"); };
    expect(() => h.ctx._attTrail("picker_reader_failed", { name: "X" })).not.toThrow();
    expect(degraded(h.log).join("\n")).toContain("sink_failed site=picker_reader_failed");
    expect(() => h.ctx._attTrail("picker_reader_failed", { name: "X" })).not.toThrow();
    expect(degraded(h.log).filter((l) => l.includes("sink_failed"))).toHaveLength(1);
  });

  it("_attTrailCode is defensive: null / {} / 200-char / throwing getter", () => {
    const h = boot();
    expect(h.ctx._attTrailCode(null)).toBe("unknown");
    expect(h.ctx._attTrailCode({})).toBe("Object");
    expect(h.ctx._attTrailCode({ code: "E".repeat(200) })).toHaveLength(40);
    const trap = {};
    Object.defineProperty(trap, "code", { get() { throw new Error("getter"); } });
    expect(h.ctx._attTrailCode(trap)).toBe("unknown");
  });
});
