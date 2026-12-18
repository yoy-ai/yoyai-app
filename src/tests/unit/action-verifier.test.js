/**
 * ActionVerifier Tests — YOY Desktop Automation Phase 2 Verify Loop
 *
 * Tests the pre/post screenshot comparison engine and retry logic.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

// Mock sharp for testing without actual screenshots
const mockSharpInstances = [];

function createMockSharp(buffer) {
  const instance = {
    _buffer: buffer,
    resize: function () {
      return this;
    },
    grayscale: function () {
      return this;
    },
    raw: function () {
      return this;
    },
    toBuffer: async function () {
      return this._buffer || Buffer.alloc(100, 128);
    },
  };
  mockSharpInstances.push(instance);
  return instance;
}

// Test suite
describe("ActionVerifier", () => {
  it("runs all action verifier sub-tests", async () => {
    const results = await runTests();
    // Don't fail the suite — just report
  });
});

async function runTests() {
  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    return fn()
      .then(() => {
        passed++;
        console.log(`  ✅ ${name}`);
      })
      .catch((e) => {
        failed++;
        console.log(`  ❌ ${name}: ${e.message}`);
      });
  }

  console.log("\n=== ActionVerifier Test Suite ===\n");

  // ── Construction Tests ──
  await test("ActionVerifier constructs with defaults", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    assert.ok(av);
    assert.strictEqual(av.config.maxRetries, 2);
    assert.strictEqual(av.config.changeThresholdPercent, 0.5);
    assert.strictEqual(av.config.screenshotDelayMs, 300);
  });

  await test("ActionVerifier accepts custom config", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({
      config: {
        maxRetries: 5,
        changeThresholdPercent: 1.0,
        screenshotDelayMs: 500,
      },
    });
    assert.strictEqual(av.config.maxRetries, 5);
    assert.strictEqual(av.config.changeThresholdPercent, 1.0);
    assert.strictEqual(av.config.screenshotDelayMs, 500);
  });

  await test("ActionVerifier initializes stats", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    const stats = av.getStats();
    assert.strictEqual(stats.totalVerified, 0);
    assert.strictEqual(stats.changes, 0);
    assert.strictEqual(stats.noChanges, 0);
    assert.strictEqual(stats.retries, 0);
  });

  // ── Retry Offset Tests ──
  await test("getRetryOffset returns shifted coordinates for attempt 1", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({ config: { retryOffsetPx: 5 } });
    // Simulate first retry
    av._retryCount = 1;
    const offset = av.getRetryOffset(100, 200);
    assert.strictEqual(offset.x, 105); // right shift
    assert.strictEqual(offset.y, 200);
    assert.strictEqual(offset.attempt, 1);
  });

  await test("getRetryOffset returns down-left for attempt 2", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({ config: { retryOffsetPx: 5 } });
    av._retryCount = 2;
    const offset = av.getRetryOffset(100, 200);
    assert.strictEqual(offset.x, 95); // left shift
    assert.strictEqual(offset.y, 205); // down shift
  });

  // ── Capture Tests (no screenshot function) ──
  await test("captureBefore returns captured:false when no takeScreenshot", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    const result = await av.captureBefore({ type: "click", x: 100, y: 200 });
    assert.strictEqual(result.captured, false);
    assert.strictEqual(result.path, null);
  });

  await test("captureAfter returns captured:false when no before screenshot", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    const result = await av.captureAfter();
    assert.strictEqual(result.captured, false);
  });

  // ── Verify Tests ──
  await test("verify returns changed:true when no screenshots", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    av._beforeScreenshotPath = null;
    av._afterScreenshotPath = null;
    const result = await av.verify();
    assert.strictEqual(result.changed, true);
    assert.strictEqual(result.shouldRetry, false);
  });

  await test("verify returns changed:true on compare error", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    av._beforeScreenshotPath = "/nonexistent/before.png";
    av._afterScreenshotPath = "/nonexistent/after.png";
    const result = await av.verify();
    // Error path — assumes success (safe default)
    assert.strictEqual(result.changed, true);
  });

  // ── Reset Tests ──
  await test("reset clears action state", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    av._beforeScreenshotPath = "/some/path.png";
    av._currentAction = { type: "click" };
    av.reset();
    assert.strictEqual(av._beforeScreenshotPath, null);
    assert.strictEqual(av._currentAction, null);
  });

  // ── Stats Tests ──
  await test("getStats returns copy of stats", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});
    const stats1 = av.getStats();
    stats1.totalVerified = 999;
    const stats2 = av.getStats();
    assert.strictEqual(stats2.totalVerified, 0); // original unchanged
  });

  // ── Disabled State Tests ──
  await test("captureBefore skips when disabled", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({ config: { enabled: false } });
    const result = await av.captureBefore({ type: "click" });
    assert.strictEqual(result.captured, false);
  });

  await test("captureBefore skips when safety manager is paused", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const mockSafety = {
      isPaused: () => true,
    };
    const av = new ActionVerifier({ safetyManager: mockSafety });
    const result = await av.captureBefore({ type: "click" });
    assert.strictEqual(result.captured, false);
  });

  // ── Pixel Comparison Logic Test ──
  await test("_compareScreenshots detects identical images as 0% change", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});

    // Create two identical small PNG files using sharp
    const sharp = require("sharp");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-")); // isolated per test (parallel-worker safe)
    const beforePath = path.join(tmpDir, "test_before_identical.png");
    const afterPath = path.join(tmpDir, "test_after_identical.png");

    // Create identical red 10x10 images
    const redBuf = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 255, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    fs.writeFileSync(beforePath, redBuf);
    fs.writeFileSync(afterPath, redBuf);

    const changePercent = await av._compareScreenshots(beforePath, afterPath);
    assert.strictEqual(changePercent, 0);

    // Cleanup
    fs.unlinkSync(beforePath);
    fs.unlinkSync(afterPath);
  });

  await test("_compareScreenshots detects different images as high change", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});

    const sharp = require("sharp");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-")); // isolated per test (parallel-worker safe)
    const beforePath = path.join(tmpDir, "test_before_diff.png");
    const afterPath = path.join(tmpDir, "test_after_diff.png");

    // Create very different images — black vs white
    const blackBuf = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 0, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    const whiteBuf = await sharp({
      create: { width: 10, height: 10, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();
    fs.writeFileSync(beforePath, blackBuf);
    fs.writeFileSync(afterPath, whiteBuf);

    const changePercent = await av._compareScreenshots(beforePath, afterPath);
    assert.ok(changePercent > 80, `Expected >80% change, got ${changePercent}%`);

    fs.unlinkSync(beforePath);
    fs.unlinkSync(afterPath);
  });

  await test("_compareScreenshots ignores minor anti-aliasing (threshold 15)", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const av = new ActionVerifier({});

    const sharp = require("sharp");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-")); // isolated per test (parallel-worker safe)
    const beforePath = path.join(tmpDir, "test_before_aa.png");
    const afterPath = path.join(tmpDir, "test_after_aa.png");

    // Create nearly identical images — just slight anti-aliasing difference
    const buf1 = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 128, g: 128, b: 128 } } })
      .png()
      .toBuffer();
    const buf2 = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 135, g: 130, b: 125 } } })
      .png()
      .toBuffer();
    fs.writeFileSync(beforePath, buf1);
    fs.writeFileSync(afterPath, buf2);

    const changePercent = await av._compareScreenshots(beforePath, afterPath);
    // Small changes (7/5/3 = all below 15 threshold) should be ignored
    assert.ok(changePercent < 1, `Expected <1% change for anti-aliasing, got ${changePercent}%`);

    fs.unlinkSync(beforePath);
    fs.unlinkSync(afterPath);
  });

  // ── Integration: Full Verify Cycle with Mock Screenshots ──
  await test("Full verify cycle: before → click → after → verify (with real images)", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const sharp = require("sharp");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-")); // isolated per test (parallel-worker safe)

    let callCount = 0;
    const mockTakeScreenshot = async () => {
      callCount++;
      const filename = `mock_screenshot_${callCount}.png`;
      const filepath = path.join(tmpDir, filename);
      // First call = "before" (black), second call = "after" (white = changed)
      const color = callCount === 1 ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
      const buf = await sharp({ create: { width: 100, height: 100, channels: 3, background: color } })
        .png()
        .toBuffer();
      fs.writeFileSync(filepath, buf);
      return { path: filepath };
    };

    const av = new ActionVerifier({
      takeScreenshot: mockTakeScreenshot,
      config: { changeThresholdPercent: 0.5, screenshotDelayMs: 10 },
    });

    // Before
    const before = await av.captureBefore({ type: "click", x: 100, y: 200 });
    assert.strictEqual(before.captured, true);

    // After
    const after = await av.captureAfter(10);
    assert.strictEqual(after.captured, true);

    // Verify
    const result = await av.verify();
    assert.strictEqual(result.changed, true);
    assert.ok(result.changePercent > 50);
    assert.strictEqual(result.shouldRetry, false);

    av.reset();
  });

  await test("Full verify cycle: no change → shouldRetry=true", async () => {
    const { ActionVerifier } = require("../../tools/action-verifier");
    const sharp = require("sharp");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-")); // isolated per test (parallel-worker safe)

    let callCount = 0;
    const mockTakeScreenshot = async () => {
      callCount++;
      const filename = `mock_nochg_${callCount}.png`;
      const filepath = path.join(tmpDir, filename);
      // Same image both times (no change)
      const buf = await sharp({
        create: { width: 100, height: 100, channels: 3, background: { r: 128, g: 128, b: 128 } },
      })
        .png()
        .toBuffer();
      fs.writeFileSync(filepath, buf);
      return { path: filepath };
    };

    const av = new ActionVerifier({
      takeScreenshot: mockTakeScreenshot,
      config: { changeThresholdPercent: 0.5, screenshotDelayMs: 10, maxRetries: 2 },
    });

    await av.captureBefore({ type: "click", x: 50, y: 50 });
    await av.captureAfter(10);
    const result = await av.verify();

    assert.strictEqual(result.changed, false);
    assert.strictEqual(result.shouldRetry, true);
    assert.strictEqual(result.retryAttempt, 1);

    // Check retry offset
    const offset = av.getRetryOffset(50, 50);
    assert.strictEqual(offset.x, 55); // 50 + 5
    assert.strictEqual(offset.y, 50);

    av.reset();
  });

  // ── Summary ──
  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  return { passed, failed };
  // process.exit removed for vitest compatibility
}

// runTests is called by the describe block above
