import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * d37-output-watcher-empty-guard.test.js — D37-F001 fail-first
 *
 * D37｜交付管道與回執 — target files per card booklet:
 *   src/runtime/workspace-output-watcher.js
 *   src/tools/generation-registry.js
 *   src/renderer/js/rich-card-media.js
 *   src/ipc/*handlers.js, workspace-project-handlers.js
 * Acceptance dimensions named in the card: 測空檔、損壞、傳送失敗、重名
 * (empty file / corrupt / send-failure / duplicate name).
 *
 * D37-F001 (P1): the workspace output watcher gates files ONLY on size as an
 * UPPER bound —
 *     _onEvent()    : `if (st.size > MAX_FILE_BYTES) return;`
 *     _sweepZones() : `if (st.size > MAX_FILE_BYTES) continue;`
 * There is NO lower bound. A 0-byte deliverable therefore passes every gate,
 * is queued in `_pending`, and `_flush()` hands it to the chatroom-first
 * pipeline. Downstream (src/main.js ≈L4778) does:
 *     const buf = fs.readFileSync(filePath);          // Buffer of length 0
 *     win.webContents.send("rich-card-ready", { …, size: buf.length });
 *     telegramHandler._sendDocumentBuffer(buf, mime, name);
 * with no empty-file check anywhere in the chain.
 *
 * Real-world trigger: a shell_exec deliverable (python-docx / matplotlib /
 * ffmpeg) whose script crashed or was killed mid-write leaves a 0-byte
 * artifact on disk — the user is then pushed a broken file card and a
 * Telegram upload of an empty document. D37 requires empty files be handled,
 * not shipped.
 *
 * Fix: reject zero-byte artifacts at the watcher gates (both the fs.watch
 * event path and the boot sweep path) so nothing empty ever enters the queue.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const REPO = path.resolve(__dirname, "../../..");
const WATCHER = path.join(REPO, "src/runtime/workspace-output-watcher.js");
const MAIN = path.join(REPO, "src/main.js");
const src = fs.readFileSync(WATCHER, "utf8");

const { WorkspaceOutputWatcher } = require(WATCHER);

// Extract a class method body by brace matching from its declaration.
function methodBody(source, name) {
  const re = new RegExp(`\\n\\s*${name}\\s*\\(`);
  const m = re.exec(source);
  if (!m) return "";
  let i = source.indexOf("{", m.index);
  if (i === -1) return "";
  let depth = 0;
  for (let j = i; j < source.length; j++) {
    if (source[j] === "{") depth++;
    else if (source[j] === "}") {
      depth--;
      if (depth === 0) return source.slice(i, j + 1);
    }
  }
  return source.slice(i);
}

const tick = () => new Promise((r) => setTimeout(r, 150));

const tmpDir = () => mkTmpDir("yoy-d37-");

describe("D37-F001 watcher drops empty (0-byte) deliverables", () => {
  // ── FAIL-FIRST: behavioural, fs.watch event path ────────────────────────
  it("BEHAVIOURAL: a 0-byte deliverable is never pushed by _onEvent", async () => {
    const dir = tmpDir();
    const empty = path.join(dir, "broken.docx");
    fs.writeFileSync(empty, "");
    let pushes = 0;
    const w = new WorkspaceOutputWatcher({
      getExecutor: () => ({
        _notifyFileSaved: async () => {
          pushes++;
        },
      }),
    });
    w._onEvent(dir, "broken.docx");
    await tick();
    await w._flush();
    expect(pushes).toBe(0);
    expect(w._pending.size).toBe(0);
    w.stop();
  });

  // ── FAIL-FIRST: behavioural, boot sweep path ────────────────────────────
  it("BEHAVIOURAL: a 0-byte deliverable is never pushed by _sweepZones", async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "empty.pdf"), "");
    let pushes = 0;
    const w = new WorkspaceOutputWatcher({
      getExecutor: () => ({
        _notifyFileSaved: async () => {
          pushes++;
        },
      }),
    });
    w._sweepZones([dir]);
    await w._flush();
    expect(pushes).toBe(0);
    expect(w._pending.size).toBe(0);
    w.stop();
  });

  // ── CONTROL: the guard must not block genuine deliverables ──────────────
  it("CONTROL: a non-empty deliverable IS still pushed", async () => {
    const dir = tmpDir();
    const real = path.join(dir, "report.docx");
    fs.writeFileSync(real, "x".repeat(2048));
    let pushes = 0;
    const w = new WorkspaceOutputWatcher({
      getExecutor: () => ({
        _notifyFileSaved: async () => {
          pushes++;
        },
      }),
    });
    w._onEvent(dir, "report.docx");
    await tick();
    await w._flush();
    expect(pushes).toBe(1);
    w.stop();
  });

  // ── SOURCE GUARD: both gates carry an explicit lower bound ──────────────
  it("SOURCE GUARD: _onEvent and _sweepZones both reject zero-byte files", () => {
    const onEvent = methodBody(src, "_onEvent");
    const sweep = methodBody(src, "_sweepZones");
    expect(onEvent.length).toBeGreaterThan(0);
    expect(sweep.length).toBeGreaterThan(0);
    for (const body of [onEvent, sweep]) {
      expect(body).toMatch(/MIN_FILE_BYTES|size\s*===?\s*0|!\s*st\.size|size\s*<\s*1\b/);
    }
  });

  // ── REGRESSION GUARD: the upper bound must survive the fix ──────────────
  it("REGRESSION GUARD: MAX_FILE_BYTES ceiling is still enforced", () => {
    expect(src).toMatch(/MAX_FILE_BYTES\s*=\s*50\s*\*\s*1024\s*\*\s*1024/);
    expect(methodBody(src, "_onEvent")).toMatch(/>\s*MAX_FILE_BYTES/);
    expect(methodBody(src, "_sweepZones")).toMatch(/>\s*MAX_FILE_BYTES/);
  });

  // ── OBSERVED CONTEXT (documents the blast radius, not a fix assertion) ──
  it("CONTEXT: downstream main.js onFile pushes with no empty-file check", () => {
    // AME C175 re-pin: onFile consumer extracted to src/main/whenready-watcher.js
    const consumer = fs.readFileSync(path.join(REPO, "src/main/whenready-watcher.js"), "utf8");
    expect(consumer).toMatch(/rich-card-ready/);
    expect(consumer).toMatch(/_sendDocumentBuffer/);
    // No size guard exists on the consumer side; the watcher is the only gate.
    expect(consumer).not.toMatch(/buf\.length\s*===?\s*0\s*\)\s*return/);
  });
});
