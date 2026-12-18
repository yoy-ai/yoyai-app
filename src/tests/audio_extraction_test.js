/**
 * Audio Extraction Test
 * Run: node src/tests/audio_extraction_test.js
 */

console.log("🧪 YOY Audio Extraction Test Suite\n");

let passed = 0;
let failed = 0;
const _pending = [];

function test(name, fn) {
  const p = Promise.resolve()
    .then(() => fn())
    .then(() => {
      console.log(`✅ ${name}`);
      passed++;
    })
    .catch((e) => {
      console.log(`❌ ${name}: ${e.message}`);
      failed++;
    });
  _pending.push(p);
}

const { assert } = require("./helpers/micro-harness");

const { normalizeAttachments } = require("../ai/asset-normalizer");
const { extractAudioAsset, inferAudioMimeType } = require("../ai/audio-extractor");

test("Audio extractor infers correct MIME types", async () => {
  assert(inferAudioMimeType("test.mp3") === "audio/mpeg", "mp3 should be audio/mpeg");
  assert(inferAudioMimeType("test.wav") === "audio/wav", "wav should be audio/wav");
  assert(inferAudioMimeType("test.m4a") === "audio/mp4", "m4a should be audio/mp4");
  assert(inferAudioMimeType("test.webm") === "audio/webm", "webm should be audio/webm");
  assert(inferAudioMimeType("test.ogg") === "audio/ogg", "ogg should be audio/ogg");
  assert(inferAudioMimeType("test.flac") === "audio/flac", "flac should be audio/flac");
});

test("Audio extractor returns skipped when no local path", async () => {
  const result = await extractAudioAsset({ assetType: "audio", name: "test.mp3" }, {});
  assert(result.status === "skipped", "Should be skipped without local path");
  assert(result.reason === "no local path available for extraction", "Should indicate no local path");
});

test("Audio extractor returns skipped when file not found", async () => {
  const result = await extractAudioAsset(
    { assetType: "audio", name: "test.mp3", transport: { localPath: "C:/nonexistent/audio.mp3" } },
    {},
  );
  assert(result.status === "skipped", "Should be skipped for missing file");
  assert(result.reason === "file not found at local path", "Should indicate file not found");
});

test("Normalizer creates audio asset with pending extraction", async () => {
  const assets = await normalizeAttachments(
    [{ type: "audio", filename: "meeting.mp3", mimeType: "audio/mpeg", localPath: null }],
    { extractAudio: true },
  );

  assert(assets.length === 1, "Expected one asset");
  assert(assets[0].assetType === "audio", "Should be audio type");
  assert(assets[0].extraction.status === "skipped", "Should have skipped extraction");
  assert(assets[0].extraction.transcript === null, "Should have no transcript yet");
});

test("Normalizer skips audio extraction when extractAudio is false", async () => {
  const assets = await normalizeAttachments(
    [{ type: "audio", filename: "meeting.mp3", mimeType: "audio/mpeg", localPath: null }],
    { extractAudio: false },
  );

  assert(assets.length === 1, "Expected one asset");
  assert(assets[0].extraction.status === "pending", "Should remain pending when extraction is disabled");
});

Promise.all(_pending).then(() => {
  console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0) {
    // Throw rather than hard-killing the process: a bare hard exit inside a test
    // file tears down the whole runner shard mid-run, turning one red file into a
    // hang for every sibling. Throwing fails this file only, still non-zero.
    throw new Error(`audio-extraction: ${failed} of ${passed + failed} checks failed`);
  }
});
