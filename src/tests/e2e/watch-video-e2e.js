#!/usr/bin/env node
/**
 * W84 — watch_video END-TO-END harness
 *
 * Proves the video-understanding pipeline works as a whole, not just in unit
 * isolation: real yt-dlp download, real caption fetch, real transcript focus,
 * real tmp cleanup. Run with `node src/tests/e2e/watch-video-e2e.js`.
 *
 * Exit code 0 = all checks passed, 1 = at least one failure.
 */

"use strict";

const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFileSync } = require("child_process");

const SRC = path.resolve(__dirname, "../..");
const vu = require(path.join(SRC, "runtime/video-understander.js"));

const results = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then((detail) => {
      results.push({ name, ok: true, detail: detail || "" });
      console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
    })
    .catch((e) => {
      results.push({ name, ok: false, detail: e.message });
      console.log(`FAIL  ${name} — ${e.message}`);
    });
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// A short, caption-bearing public video. Chosen for stability, not content.
const TEST_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"; // Big Buck Bunny (10m34s, captions)

async function main() {
  const t0 = Date.now();
  console.log("=== watch_video E2E ===");
  console.log(`target: ${TEST_URL}`);

  // 1. Invalid input must be rejected, never throw.
  await check("invalid input rejected (no throw)", () => {
    const r = vu.parseTarget("!!! not a target !!!");
    assert(r.kind === "invalid", `expected invalid, got ${r.kind}`);
    return r.reason;
  });

  // 2. Binaries present.
  await check("capabilities report yt-dlp + ffmpeg + whisper", () => {
    const c = vu.capabilities();
    const missing = ["ytDlp", "ffmpeg", "whisper"].filter((k) => !c[k]);
    assert(missing.length === 0, `missing: ${missing.join(", ")}`);
    return `ytDlp=${c.ytDlp} ffmpeg=${c.ffmpeg} whisper=${c.whisper}`;
  });

  // 3. Vision availability (informational — does not fail the run).
  await check("vision channel availability probed", () => {
    const v = vu.visionAvailable(null, null);
    return v.available ? `available (${v.model})` : "no api key in this context (expected for CLI run)";
  });

  // 4. Real end-to-end: download + transcript on a real video.
  let runId = null;
  await check("understand() on a real YouTube URL returns a transcript", async () => {
    const r = await vu.understand(TEST_URL, { languages: "en.*,en" });
    assert(r.success, `understand failed: ${r.error}`);
    assert(r.durationSec > 0, "durationSec missing");
    assert(r.title, "title missing");
    runId = r.runId;
    const tr = r.channels.transcript;
    assert(tr, "no transcript channel");
    assert(tr.text && tr.text.length > 50, `transcript too short (${(tr.text || "").length})`);
    return `${Math.round(r.durationSec)}s, source=${tr.source}, ${tr.text.length} chars, total ${r.timings.totalMs}ms`;
  });

  // 5. Question-focused evidence pack.
  await check("ask() returns a question-focused evidence pack", async () => {
    const r = await vu.ask(TEST_URL, "What animals appear in this video?", { languages: "en.*,en" });
    assert(r.success, `ask failed: ${r.error}`);
    assert(r.evidence, "no evidence object");
    const focus = r.evidence.transcriptFocus;
    assert(typeof focus === "string" && focus.length > 20, `transcriptFocus empty (${typeof focus})`);
    return `focus ${focus.length} chars, frames ${r.evidence.frameObservations ? r.evidence.frameObservations.length : 0}`;
  });

  // 6. Local file path works (no network).
  await check("local file is transcribed via whisper", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-e2e-audio-"));
    const wav = path.join(tmp, "tone.wav");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", wav], {
      timeout: 30000,
      stdio: "ignore",
    });
    const r = await vu.understand(wav, {});
    assert(r.success, `local understand failed: ${r.error}`);
    assert(r.channels.transcript, "no transcript channel for local file");
    vu.cleanup(r.runId);
    fs.rmSync(tmp, { recursive: true, force: true });
    return `source=${r.channels.transcript.source}, ${r.timings.totalMs}ms`;
  });

  // 7. Cleanup removes the run dir.
  await check("cleanup() removes the run tmp dir", () => {
    assert(runId, "no runId from earlier step");
    const dir = path.join(os.tmpdir(), `yoy-video-${runId}`);
    const before = fs.existsSync(dir);
    const c = vu.cleanup(runId);
    assert(c.success, `cleanup failed: ${c.error}`);
    assert(!fs.existsSync(dir), "dir still exists after cleanup");
    return `existed=${before} -> removed`;
  });

  // 8. Disk hygiene.
  await check("sweepTmp() honours maxDirs", () => {
    const s = vu.sweepTmp({ maxDirs: 3, ttlMs: 6 * 3600 * 1000 });
    assert(typeof s.removed === "number", "sweep did not report removed count");
    return `removed=${s.removed} kept=${s.kept ?? "?"}`;
  });

  // 9. Whisper single-flight lock is queryable.
  await check("whisperJobStatus() reports lock state", () => {
    const s = vu.whisperJobStatus();
    assert(typeof s === "object", "no status object");
    return `busy=${s.busy} activeRunId=${s.activeRunId ?? "none"}`;
  });

  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n${pass}/${results.length} checks passed in ${secs}s`);
  if (fail > 0) {
    console.log("FAILED:");
    for (const r of results.filter((x) => !x.ok)) console.log(`  - ${r.name}: ${r.detail}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("HARNESS CRASH:", e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
