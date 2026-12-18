/**
 * Routing Actions Wiring Test
 * Run: node src/tests/routing_actions_test.js
 */

console.log("🧪 YOY Routing Actions Wiring Test Suite\n");

let passed = 0;
let failed = 0;

const pendingTests = [];

function test(name, fn) {
  const pending = Promise.resolve()
    .then(() => fn())
    .then(() => {
      console.log(`✅ ${name}`);
      passed++;
    })
    .catch((e) => {
      console.log(`❌ ${name}: ${e.message}`);
      failed++;
    });
  pendingTests.push(pending);
}

const { assert } = require("./helpers/micro-harness");

const { executeRoutingActions } = require("../ai/routing-actions");

test("Executes document extraction action", async () => {
  const asset = {
    id: "test-pdf",
    assetType: "pdf",
    name: "test.pdf",
    transport: { localPath: null },
    extraction: { status: "pending" },
  };

  const results = await executeRoutingActions(asset, ["extract-pdf-text-before-send"]);

  assert(results.document !== undefined, "Should have document result");
  assert(results.document.action === "extract-pdf-text-before-send", "Should have correct action");
  assert(results.document.status === "unavailable", "Should be unavailable (no local path)");
});

test("Executes audio extraction action", async () => {
  const asset = {
    id: "test-audio",
    assetType: "audio",
    name: "meeting.mp3",
    transport: { localPath: null },
    extraction: { status: "pending" },
  };

  const results = await executeRoutingActions(asset, ["extract-audio-transcript"]);

  assert(results.audio !== undefined, "Should have audio result");
  assert(results.audio.action === "extract-audio-transcript", "Should have correct action");
  assert(results.audio.status === "skipped", "Should be skipped (no local path)");
});

test("Executes video extraction action", async () => {
  const asset = {
    id: "test-video",
    assetType: "video",
    name: "clip.mp4",
    transport: { localPath: null },
    extraction: { status: "pending" },
  };

  const results = await executeRoutingActions(asset, ["extract-video-transcript", "extract-video-keyframes"]);

  assert(results.video !== undefined, "Should have video result");
  assert(results.video.status === "pending", "Should be pending");
});

test("Handles image compression action", async () => {
  const asset = {
    id: "test-image",
    assetType: "image",
    name: "photo.jpg",
    transport: { localPath: null },
  };

  const results = await executeRoutingActions(asset, ["compress-image-before-send"]);

  assert(results.image !== undefined, "Should have image result");
  assert(results.image.status === "pending", "Should be pending");
});

test("Handles unknown action gracefully", async () => {
  const asset = { id: "test", assetType: "generic_file" };

  const results = await executeRoutingActions(asset, ["unknown-action-xyz"]);

  assert(results["unknown-action-xyz"] !== undefined, "Should have unknown action result");
  assert(results["unknown-action-xyz"].status === "skipped", "Should be skipped");
});

test("Handles multiple actions on same asset", async () => {
  const asset = {
    id: "test-video",
    assetType: "video",
    name: "clip.mp4",
    transport: { localPath: null },
  };

  const results = await executeRoutingActions(asset, ["extract-video-transcript", "extract-video-keyframes"]);

  assert(results.video !== undefined, "Should have video result");
  assert(Object.keys(results).length === 1, "Should have 1 result (both actions on same asset)");
});

Promise.all(pendingTests).then(() => {
  console.log(`\nResults: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0) process.exitCode = 1;
});
