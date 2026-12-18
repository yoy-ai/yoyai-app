/**
 * [SLOW-STT 2026-11-06] p26-u006 â€” squatter-guard behaviour tests.
 * A foreign full-medium server squatting port 8931 made every PTT 7.0s (vs
 * 3.4s q5_0). The guard must: reuse matching sidecar servers, kill squatters
 * ONLY when a provably better model exists on disk, and never kill when the
 * expected model is unverifiable (client contract).
 */
import { describe, it, beforeEach, afterEach } from "vitest";
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "whisper-server-manager.js"), "utf8");

function extractMethod(name) {
  const start = SRC.indexOf("  " + name + "(");
  assert.ok(start > 0, name + " exists in source");
  let depth = 0,
    end = -1;
  for (let i = SRC.indexOf("{", start); i < SRC.length && end < 0; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}") {
      depth--;
      if (depth === 0) end = i + 1;
    }
  }
  return SRC.slice(start, end);
}

// [SLOW-STT-2 2026-11-06] Use the real class instead of string-extracting one
// method: the reuse contract now spans _serverServesModel/_sidecarModel/
// _sidecarThreads/_serverMatchesOpts and extraction broke on renames.
const { WhisperServerManager, resolveWhisperThreads } = require("../../runtime/whisper-server-manager");
const sidecarFn = new WhisperServerManager();

describe("p26-u006 squatter guard (unit)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wsm-guard-"));
  const goodModel = path.join(tmp, "ggml-medium-q5_0.bin");
  const fullModel = path.join(tmp, "ggml-medium.bin");
  fs.writeFileSync(goodModel, "x");
  fs.writeFileSync(fullModel, "x");

  afterEach(() => {
    // force:true is idempotent — the sidecar is absent for the no-spawn cases,
    // so no catch is needed and a real (EPERM/EBUSY) failure still surfaces.
    fs.rmSync(goodModel + ".serving", { force: true });
  });

  it("sidecar matching the expected model -> reuse (true)", () => {
    fs.writeFileSync(goodModel + ".serving", goodModel);
    assert.strictEqual(sidecarFn._serverServesModel(goodModel), true);
  });

  it("sidecar showing a DIFFERENT model -> squatter (false -> killed by caller when better model on disk)", () => {
    fs.writeFileSync(goodModel + ".serving", fullModel);
    assert.strictEqual(sidecarFn._serverServesModel(goodModel), false);
  });

  it("no sidecar at all -> unknown spawn (false -> conservative kill only with better model on disk)", () => {
    assert.strictEqual(sidecarFn._serverServesModel(goodModel), false);
  });

  it("sidecar read error -> false (fail-closed, never guess)", () => {
    assert.strictEqual(sidecarFn._serverServesModel(path.join(tmp, "missing.bin")), false);
  });

  it("manager source: guard is wired into ensureReady reuse path", () => {
    const i = SRC.indexOf("if (await this._healthCheck(3000)) {");
    assert.ok(i > 0, "reuse branch patched");
    const window = SRC.slice(i, i + 1200);
    // [SLOW-STT-2 2026-11-06] reuse now checks model AND thread count so a
    // stale low-thread squatter (the '-t 8 for hours' regression) is replaced.
    assert.ok(window.includes("_serverMatchesOpts"), "guard call present");
    assert.ok(window.includes("fs.existsSync(_expected)"), "prove-better-model gate present (client contract)");
  });

  it("[SLOW-STT-2] reuse contract rejects a low-thread or legacy sidecar", () => {
    const mgr = new WhisperServerManager();
    fs.writeFileSync(goodModel + ".serving", JSON.stringify({ model: goodModel, threads: 8 }));
    assert.strictEqual(mgr._serverMatchesOpts(goodModel, 24), false, "8-thread squatter must not be reused for 24");
    assert.strictEqual(mgr._serverMatchesOpts(goodModel, 8), true, "matching thread count is reused");
    fs.writeFileSync(goodModel + ".serving", goodModel); // legacy raw-path sidecar
    assert.strictEqual(mgr._serverMatchesOpts(goodModel, 24), false, "legacy sidecar forces one respawn");
    fs.writeFileSync(goodModel + ".serving", JSON.stringify({ model: goodModel, threads: 24 }));
    assert.strictEqual(mgr._serverServesModel(goodModel), true, "JSON sidecar still readable by model check");
  });

  it("[SLOW-STT-2] thread resolver uses all CPUs, capped and floored", () => {
    const prev = process.env.YOY_WHISPER_THREADS;
    process.env.YOY_WHISPER_THREADS = "6";
    assert.strictEqual(resolveWhisperThreads(), 6, "env override respected");
    process.env.YOY_WHISPER_THREADS = "999";
    assert.strictEqual(resolveWhisperThreads(), 24, "capped at MAX_WHISPER_THREADS");
    process.env.YOY_WHISPER_THREADS = "1";
    assert.strictEqual(resolveWhisperThreads(), 4, "floored at 4");
    delete process.env.YOY_WHISPER_THREADS;
    assert.ok(resolveWhisperThreads() >= 4, "default is at least 4");
    if (prev === undefined) delete process.env.YOY_WHISPER_THREADS;
    else process.env.YOY_WHISPER_THREADS = prev;
  });

  it("spawn writes the sidecar", () => {
    assert.ok(
      SRC.includes("JSON.stringify({ model: modelPath, threads: _tt })"),
      "sidecar records model + threads at spawn",
    );
  });
});
