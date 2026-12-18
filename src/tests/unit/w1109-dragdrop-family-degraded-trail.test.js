/**
 * W1109 §5 pin — rich-card-dragdrop-family.js degraded trail + silent-loss fixes.
 *
 * Pre-fix this file had FIVE bare `catch (_) {}` sites and, worse, THREE paths
 * where a real user action died with zero evidence:
 *
 *   F1  drop   `reader.onload` was `async` with NO try/catch → preprocess /
 *              normalize throwing escaped as an UNHANDLED rejection. The summary
 *              toast still said "N file(s) added"; the attachment never existed.
 *   F2  paste  identical shape on the clipboard path.
 *   F3  folder `(async () => {...})()` had no `.catch()` → a failed
 *              ingestFolderAttachment was an unhandled rejection. The pre-scan had
 *              already set _folderHandled=true, so the file path bailed out too:
 *              dropping a folder was a total silent no-op.
 *   F4  neither path had `reader.onerror` — an unreadable file produced nothing.
 *   F5  five diagnostic catches logged nothing at all (entry prescan/resolve,
 *              Electron getFilePath, dir→File match, both clipboard qaLogEvent
 *              telemetry writes).
 *
 * Fix = bounded one-line-per-(site,code) trail (identity only: err.code||err.name,
 * never err.message, which carries the user's absolute path / prompt text) plus
 * try/catch around both async onloads, a .catch on the folder IIFE, and
 * reader.onerror on both paths. Behaviour on the SUCCESS path is unchanged.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const ROOT = process.cwd();
const REL = "src/renderer/js/rich-card-dragdrop-family.js";
const SRC = fs.readFileSync(path.join(ROOT, REL), "utf8");

const CODES = [
  "drop_entry_prescan",
  "drop_entry_resolve",
  "drop_getfilepath",
  "drop_dirfile_match",
  "drop_folder_ingest",
  "drop_attach_failed",
  "drop_reader_failed",
  "paste_qa_skip",
  "paste_qa_log",
  "paste_attach_failed",
  "paste_reader_failed",
  // [w1121 #329] admission gate site — one owner for drop AND paste now
  "admit_reject",
];

const trailSrc = SRC.slice(SRC.indexOf("const _DD_TRAIL_CAP"), SRC.indexOf("(function initDragDrop"));

// ---------------------------------------------------------------- sandbox ----
function boot(overrides = {}) {
  const log = [];
  const toasts = [];
  const elListeners = Object.create(null);
  const docListeners = Object.create(null);

  const makeEl = (id) => ({
    id,
    classList: { add: () => {}, remove: () => {} },
    addEventListener: (type, handler) => {
      elListeners[id + ":" + type] = handler;
    },
  });

  class FakeFileReader {
    constructor() {
      this.error = null;
      this._onload = null;
      this._onerror = null;
    }
    set onload(fn) {
      this._onload = fn;
    }
    get onload() {
      return this._onload;
    }
    set onerror(fn) {
      this._onerror = fn;
    }
    get onerror() {
      return this._onerror;
    }
    readAsDataURL(file) {
      Promise.resolve().then(() => {
        if (file && file.__mode === "error") {
          this.error = { name: (file && file.__errName) || "NotReadableError" };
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
      warn: () => {},
      log: () => {},
      error: () => {},
    },
    showToast: (msg, kind) => toasts.push([String(msg), kind]),
    restoreChatInputFocus: () => {},
    showAttachmentPreview: () => {},
    preprocessImageClient: overrides.preprocessImageClient || (async (u) => u),
    normalizeAttachmentForYOY: overrides.normalizeAttachmentForYOY || (async (a) => ({ ...a })),
    ingestFolderAttachment: overrides.ingestFolderAttachment || (async () => {}),
    FileReader: FakeFileReader,
    setTimeout,
    clearTimeout,
    Promise,
  };
  sandbox.window = {
    YOY: {
      getFilePath: overrides.getFilePath || ((f) => (f && f.name ? "/tmp/" + f.name : null)),
      qaLogEvent: overrides.qaLogEvent || (() => {}),
    },
  };
  sandbox.document = {
    getElementById: (id) => makeEl(id),
    addEventListener: (type, handler) => {
      docListeners[type] = handler;
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(SRC, ctx, { filename: REL });
  return { ctx, log, toasts, elListeners, docListeners, sandbox };
}

function dropEvent(files, items) {
  const ev = {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {},
    dataTransfer: { files, items },
  };
  return ev;
}

function fileItem(file, entry) {
  return {
    kind: "file",
    type: file.type,
    getAsFile: () => file,
    webkitGetAsEntry: () => entry,
  };
}

const tick = (n = 4) =>
  new Promise((r) => {
    let i = 0;
    const step = () => (++i >= n ? r() : setTimeout(step, 0));
    setTimeout(step, 0);
  });

// Single owner for "which log lines did the trail emit". This predicate was
// hand-spelled at 11 sites (6 filter / 5 find); the copies are what let the F1
// redaction assertion and the cap assertion drift apart. One owner each shape.
const degradedLines = (h) => h.log.filter((l) => l.includes("degraded"));
const degradedLine = (h) => h.log.find((l) => l.includes("degraded"));
const attachCount = (h) => vm.runInContext("pendingAttachments.length", h.ctx);

// Single owners for the three shapes that were hand-spelled at 3-5 sites each:
// the drop driver, the paste driver, and "an Error carrying a code/name". A copy
// per test is what lets one site keep driving the runtime the old way while the
// rest move on — the assertions then disagree about which path they measured.
const failure = (msg, props) => Object.assign(new Error(msg), props);
const dropFile = (h, file, entry = { isDirectory: false }) =>
  h.elListeners["chat-container:drop"](dropEvent([file], [fileItem(file, entry)]));
const pasteFile = (h, file) =>
  h.docListeners.paste({
    clipboardData: { items: [{ kind: "file", type: file.type, getAsFile: () => file }] },
  });

// ------------------------------------------------------- 1. source guards ----
describe("dragdrop-family — static wiring", () => {
  it("leaves only the reporter's own sink guard as an empty catch", () => {
    // [2026-11-11 re-anchor] the reporter's own sink guard gained a sentinel
    // comment in a later lane (acknowledged > bare). Zero bare catches is the
    // stronger contract now; the sink wrap is still guarded inside _ddTrail.
    const bare = SRC.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || [];
    expect(bare).toHaveLength(0);
    // ...the qaLogEvent sink wrap is inside _ddTrail and stays guarded + acknowledged.
    // [2026-11-25] Accept the multi-line form too: biome expands a single-line
    // `catch (_) { /* optional … */ }` whenever it reformats the file, and the
    // invariant here is "the sink catch is acknowledged, never bare" — which the
    // zero-bare-catch assertion above already enforces. Formatting is not a contract.
    expect(trailSrc).toMatch(/catch \([^)]*\) \{\s*(\/\/|\/\*) ?optional/);
  });

  it("notes every failure code exactly once (4 converged sites dispatch from the single owner)", () => {
    // [w1121 #329] attach/reader failure sites converged into _ddAttachFile:
    // their codes now appear as ternary STRINGS there, not as _ddTrail("literal")
    // call sites. The invariant is: every code is named exactly once anywhere,
    // literal call sites match the un-converged codes, and the converged pair
    // dispatches from ONE place per mechanism (attach-fail / reader-fail).
    const CONVERGED = ["drop_attach_failed", "paste_attach_failed", "drop_reader_failed", "paste_reader_failed"];
    for (const code of CODES) {
      const hits = SRC.split(`"${code}"`).length - 1;
      expect(hits, `site ${code}`).toBe(1);
    }
    const literalCodes = CODES.filter((c) => !CONVERGED.includes(c));
    // [2026-11-25] Count both the single-line and the biome-wrapped form:
    // `_ddTrail("x"` and `_ddTrail(\n  "x"`. The invariant is "one literal call
    // site per un-converged code", not "the call fits on one line".
    expect(SRC.match(/_ddTrail\(\s*"/g) || []).toHaveLength(literalCodes.length);
    expect(SRC.split('source === "paste" ?').length - 1).toBeGreaterThanOrEqual(2);
  });

  it("never lets err.message into the trail (absolute-path / prompt leak)", () => {
    expect(trailSrc).not.toMatch(/\.message/);
    expect(trailSrc).toMatch(/err\.code \|\| err\.name/);
    expect(trailSrc).toMatch(/slice\(0, 40\)/);
  });

  it("bounds the trail: cap 6, seen map, and seen is marked BEFORE the cap check", () => {
    expect(trailSrc).toMatch(/_DD_TRAIL_CAP = 6/);
    expect(trailSrc).toMatch(/_ddTrailSeen\[key\] = true/);
    const seenAt = trailSrc.indexOf("_ddTrailSeen[key] = true");
    const capAt = trailSrc.indexOf("_DD_TRAIL_CAP");
    expect(seenAt).toBeGreaterThan(-1);
    // the *guard* on the cap sits after the seen mark → 12 distinct codes
    const capGuardAt = trailSrc.indexOf("_ddTrailEmitted >= _DD_TRAIL_CAP");
    expect(capGuardAt).toBeGreaterThan(seenAt);
    expect(capAt).toBeGreaterThan(-1);
  });

  it("guards the single-owner onload and adds reader.onerror (drop+paste converged, #329)", () => {
    // [w1121 #329] drop + paste pipelines were consolidated into ONE owner
    // (_ddAttachFile) — so ONE guarded onload + ONE reader.onerror now cover
    // both entry paths. Two hand-copies became one; the guard contract stands.
    expect(SRC.split("reader.onerror = ").length - 1).toBe(1);
    expect(SRC.split("})().catch((_e) => {").length - 1).toBe(1);
    // the one owner onload is wrapped in try { ... } catch
    const onloads = SRC.split("reader.onload = async (ev) => {").length - 1;
    expect(onloads).toBe(1);
    expect(SRC.split("_ddTrailCode(_e)").length - 1).toBeGreaterThanOrEqual(5);
  });

  it("success path is untouched (no behaviour change on healthy attach)", () => {
    expect(SRC).toMatch(/pendingAttachments\.push\(normalized\);/);
    expect(SRC).toMatch(/if \(electronPath && !normalized\.localPath\)/);
    expect(SRC).toMatch(/if \(electronPath\) normalized\.originalPath = electronPath;/);
    expect(SRC).toMatch(/normalized\.localPath = electronPath;/);
    expect(SRC).toMatch(/showAttachmentPreview\(\);/);
    // D19-G002 clipboard text-preview guard must survive
    expect(SRC).toMatch(/if \(hasTextFlavor && item\.type\.startsWith\("image\/"\)\)/);
  });
});

// ------------------------------------------------- 2. runtime: happy path ----
describe("dragdrop-family — healthy paths still work (no trail)", () => {
  it("drop: one image file lands in pendingAttachments, zero degraded lines", async () => {
    const h = boot();
    const file = { name: "cat.png", type: "image/png", size: 12 };
    dropFile(h, file);
    await tick();
    expect(attachCount(h)).toBe(1);
    expect(vm.runInContext("pendingAttachments[0].name", h.ctx)).toBe("cat.png");
    expect(degradedLines(h)).toHaveLength(0);
    expect(h.toasts.some((t) => t[1] === "error")).toBe(false);
  });

  it("paste: clipboard image lands in pendingAttachments, zero degraded lines", async () => {
    const h = boot();
    const file = { name: "shot.png", type: "image/png", size: 34 };
    pasteFile(h, file);
    await tick();
    expect(attachCount(h)).toBe(1);
    expect(degradedLines(h)).toHaveLength(0);
  });
});

// ------------------------------------- 3. runtime: the three silent deaths ----
describe("dragdrop-family — silent-loss fixes (F1/F2/F3/F4)", () => {
  it("F1 drop: normalize throws → trail + error toast, never an unhandled rejection", async () => {
    const h = boot({
      normalizeAttachmentForYOY: async () => {
        throw failure("SECRET-USER-PATH-123 /Users/boss/shot.png", { code: "E_NORMALIZE" });
      },
    });
    const file = { name: "shot.png", type: "image/png", size: 10 };
    dropFile(h, file);
    await tick();
    expect(attachCount(h)).toBe(0);
    const lines = degradedLines(h);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("drop_attach_failed");
    expect(lines[0]).toContain("E_NORMALIZE");
    // redaction: the user's absolute path and the raw message never leak
    expect(lines[0]).not.toContain("SECRET-USER-PATH-123");
    expect(lines[0]).not.toContain("/Users/boss");
    expect(h.toasts.some((t) => t[1] === "error")).toBe(true);
  });

  it("F1b drop: preprocess throws → same guard, identity from err.name", async () => {
    const h = boot({
      preprocessImageClient: async () => {
        throw failure("decode failed", { name: "EncodingError" });
      },
    });
    const file = { name: "big.jpg", type: "image/jpeg", size: 99 };
    dropFile(h, file);
    await tick();
    expect(attachCount(h)).toBe(0);
    const line = degradedLine(h);
    expect(line).toContain("drop_attach_failed");
    expect(line).toContain("EncodingError");
  });

  it("F2 paste: normalize throws → paste_attach_failed trail, zero attachments", async () => {
    const h = boot({
      normalizeAttachmentForYOY: async () => {
        throw failure("nope", { code: "E_PASTE_BOOM" });
      },
    });
    const file = { name: "p.png", type: "image/png", size: 5 };
    pasteFile(h, file);
    await tick();
    expect(attachCount(h)).toBe(0);
    const line = degradedLine(h);
    expect(line).toContain("paste_attach_failed");
    expect(line).toContain("E_PASTE_BOOM");
  });

  it("F4 drop: FileReader error → drop_reader_failed trail (was total silence)", async () => {
    const h = boot();
    const file = { name: "locked.bin", type: "application/x-thing", size: 3, __mode: "error" };
    dropFile(h, file);
    await tick();
    const line = degradedLine(h);
    expect(line).toContain("drop_reader_failed");
    expect(line).toContain("NotReadableError");
    expect(h.toasts.some((t) => t[0].includes("Could not read"))).toBe(true);
  });

  it("F4b paste: FileReader error → paste_reader_failed trail", async () => {
    const h = boot();
    const file = { name: "x.bin", type: "application/x", size: 1, __mode: "error" };
    pasteFile(h, file);
    await tick();
    const line = degradedLine(h);
    expect(line).toContain("paste_reader_failed");
  });

  it("F3 folder: ingest rejection → drop_folder_ingest trail + toast (was unhandled)", async () => {
    const h = boot({
      getFilePath: () => null,
      ingestFolderAttachment: async () => {
        throw failure("manifest write failed", { code: "E_INGEST" });
      },
    });
    const dirEntry = { isDirectory: true, name: "proj", fullPath: "/Users/boss/proj" };
    const zeroByte = { name: "proj", type: "", size: 0 };
    dropFile(h, zeroByte, dirEntry);
    await tick(6);
    const line = degradedLine(h);
    expect(line).toContain("drop_folder_ingest");
    expect(line).toContain("E_INGEST");
    expect(h.toasts.some((t) => t[0].includes("Folder import failed"))).toBe(true);
    // folder handling must NOT also queue a bogus 0-byte file attachment
    expect(attachCount(h)).toBe(0);
  });
});

// ----------------------------------- 4. trail plumbing: dedupe/cap/redaction ----
describe("dragdrop-family — trail plumbing", () => {
  it("dedupes: the same (site,code) firing 3× emits exactly 1 line", async () => {
    const h = boot({
      normalizeAttachmentForYOY: async () => {
        throw failure("x", { code: "E_SAME" });
      },
    });
    for (let i = 0; i < 3; i++) {
      dropFile(h, { name: `f${i}.png`, type: "image/png", size: 1 });
      await tick();
    }
    const lines = degradedLines(h);
    expect(lines).toHaveLength(1);
  });

  it("caps the trail at 6 distinct codes", () => {
    const h = boot();
    const emit = vm.runInContext("_ddTrail", h.ctx);
    for (let i = 0; i < 12; i++) emit("site_" + i, "code_" + i);
    const lines = degradedLines(h);
    expect(lines).toHaveLength(6);
    // and the suppressed ones are remembered — re-emitting hits nothing
    emit("site_0", "code_0");
    expect(degradedLines(h)).toHaveLength(6);
  });

  it("never throws, even when the logger sink explodes", () => {
    const h = boot({
      qaLogEvent: () => {
        throw new Error("sink down");
      },
    });
    let out;
    expect(() => {
      out = vm.runInContext("_ddTrail", h.ctx)("probe_site", "probe_code");
    }).not.toThrow();
    expect(typeof out).toBe("string");
    expect(out).toContain("probe_site");
  });

  it("survives a missing console.debug without throwing", () => {
    const h = boot();
    h.sandbox.console.debug = () => {
      throw new Error("console gone");
    };
    expect(() => vm.runInContext("_ddTrail", h.ctx)("s2", "c2")).not.toThrow();
  });

  it("_ddTrailCode is defensive: null / {} / 200-char code / throwing name getter", () => {
    const h = boot();
    const code = vm.runInContext("_ddTrailCode", h.ctx);
    expect(code(null)).toBe("unknown");
    expect(code({})).toBe("Object");
    expect(code({ name: "X".repeat(200) }).length).toBe(40);
    const hostile = {};
    Object.defineProperty(hostile, "code", {
      get() {
        throw new Error("boom");
      },
    });
    expect(() => code(hostile)).not.toThrow();
  });
});
