/**
 * [win-sync w1138b] The `tts` tool used to hand the MODEL megabytes of base64 audio, because tool results are
 * stringified straight into the context — while the renderer already had the same bytes. The wav is persisted
 * now and the model receives a filePath. The renderer route is untouched: it keeps its base64.
 */
import { describe, it, expect, afterAll } from "vitest";
import { createRequire } from "node:module";
import { readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { _persistTtsAudio } = require_(path.join(ROOT, "src/main/audio-workers.js"));

const TMP = path.join(os.tmpdir(), "yoy-w1138b-" + process.pid);
afterAll(() => {
  try {
    rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* best-effort cleanup */
  }
});

// 44 bytes of silence-ish wav payload — enough to prove a real write + round-trip
const B64 = Buffer.from("RIFF____WAVEfmt " + "x".repeat(28)).toString("base64");

describe("persist helper writes a real file", () => {
  it("returns a path under the canonical generated-audio dir, with the true byte count", () => {
    const out = _persistTtsAudio(B64, "41", TMP);
    expect(out).toBeTruthy();
    expect(out.filePath).toContain(path.join("workspace", "generated", "audio"));
    expect(out.bytes).toBe(Buffer.from(B64, "base64").length);
    expect(statSync(out.filePath).size).toBe(out.bytes);
  });

  it("round-trips the exact bytes", () => {
    const out = _persistTtsAudio(B64, "42", TMP);
    expect(readFileSync(out.filePath).toString("base64")).toBe(B64);
  });

  it("names are unique across calls (same reqId, different ms)", () => {
    const a = _persistTtsAudio(B64, "43", TMP);
    const b = _persistTtsAudio(B64, "43", TMP);
    expect(a.filePath).not.toBe(b.filePath);
  });

  it("returns null instead of throwing when the write cannot happen", () => {
    // a file where a directory is expected → mkdir fails
    const bad = path.join(TMP, "not-a-dir");
    _persistTtsAudio(B64, "44", TMP);
    const blocker = path.join(TMP, "blocker");
    require_("node:fs").writeFileSync(blocker, "x");
    expect(_persistTtsAudio(B64, "45", blocker)).toBeNull();
    expect(bad).toBeTruthy();
  });
});

describe("the tool arm hands the model a file, never base64", () => {
  const src = readFileSync(path.join(ROOT, "src/tool-handlers/executor-residual-family.js"), "utf8");

  it("strips `audio` before returning", () => {
    expect(src).toMatch(/delete slim\.audio;/);
    expect(src).toMatch(/if \(r && r\.audio\)/);
  });

  it("explains the filePath so the model does not re-run tts", () => {
    expect(src).toMatch(/do not re-run tts for the same text/);
  });

  it("degrades honestly when persisting failed", () => {
    expect(src).toMatch(/persisting it failed/);
    expect(src).toMatch(/the chat voice route still works/);
  });

  it("wiring pin: audio-workers exposes the persist helper additively", () => {
    const aw = readFileSync(path.join(ROOT, "src/main/audio-workers.js"), "utf8");
    expect(aw).toMatch(/module\.exports = \{ registerAudioWorkers, _persistTtsAudio \}/);
    expect(aw).toMatch(/_persistTtsAudio\(_resp\.audio, msg\.id\)/);
  });
});
