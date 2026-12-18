/**
 * D42-F001 — dual-updater.js sticky-fallback regression
 *
 * OBSERVED: checkForUpdates() documents "After 3 consecutive GitHub failures,
 * switches permanently to China mirror for the current session" (dual-updater.js
 * header). But switchToChinaMirror() sets the module-level _activeSource = "china"
 * on the FIRST fallback, and the top of checkForUpdates() early-returned whenever
 * _activeSource === "china". Net effect: ONE transient GitHub hiccup permanently
 * pinned every later check to the China mirror — GitHub was never retried, and the
 * MAX_GITHUB_FAILURES = 3 threshold + _githubFailures counter became dead logic.
 *
 * These tests pin the CONTRACT: GitHub must be retried until 3 consecutive
 * failures accrue; only then does the session stick to the China mirror.
 *
 * CJS module with module-level state → reset require.cache between cases.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

function freshModule() {
  const modPath = require.resolve("../../runtime/dual-updater.js");
  delete require.cache[modPath];
  return require(modPath);
}

/**
 * Scripted mock autoUpdater. setFeedURL records the active provider; the first
 * `githubFailFirst` attempted GitHub checks throw, later GitHub checks succeed.
 */
function makeUpdater({ githubFailFirst = 0 } = {}) {
  let activeFeed = null;
  let githubAttempts = 0;
  const updater = {
    setFeedURL(opts) {
      activeFeed = opts.provider;
    },
    async checkForUpdates() {
      if (activeFeed === "github") {
        githubAttempts++;
        if (githubAttempts <= githubFailFirst) {
          throw new Error(`github timeout #${githubAttempts}`);
        }
        return { ok: true, via: "github" };
      }
      return { ok: true, via: "china" };
    },
  };
  return {
    updater,
    get githubAttempts() {
      return githubAttempts;
    },
  };
}

describe("D42 dual-source updater fallback contract", () => {
  it("retries GitHub on the next check after a single transient GitHub failure", async () => {
    const mock = makeUpdater({ githubFailFirst: 1 });
    const mod = freshModule();
    mod.init(mock.updater);

    // Call 1: GitHub fails once, China fallback succeeds.
    const c1 = await mod.checkForUpdates();
    expect(c1.source).toBe("china");
    expect(c1.fellBack).toBe(true);

    // Call 2: only 1 failure so far (< MAX=3) → MUST retry GitHub, which now works.
    const c2 = await mod.checkForUpdates();
    expect(mod.getStatus().githubFailures).toBe(0);
    expect(c2.source).toBe("github");
    expect(c2.fellBack).toBe(false);
    expect(mock.githubAttempts).toBe(2); // proves GitHub was actually re-attempted
  });

  it("sticks to the China mirror only after MAX (3) consecutive GitHub failures", async () => {
    const mock = makeUpdater({ githubFailFirst: Infinity });
    const mod = freshModule();
    mod.init(mock.updater);

    const r1 = await mod.checkForUpdates(); // github #1 fails → china
    const r2 = await mod.checkForUpdates(); // github #2 fails → china
    const r3 = await mod.checkForUpdates(); // github #3 fails → china, now sticky
    expect([r1.source, r2.source, r3.source]).toEqual(["china", "china", "china"]);
    expect(mock.githubAttempts).toBe(3);

    // Call 4: threshold reached → sticky China, GitHub must NOT be attempted.
    const r4 = await mod.checkForUpdates();
    expect(r4.source).toBe("china");
    expect(mock.githubAttempts).toBe(3); // unchanged — GitHub no longer probed
  });

  it("resets the failure counter after a successful GitHub check", async () => {
    const mock = makeUpdater({ githubFailFirst: 1 });
    const mod = freshModule();
    mod.init(mock.updater);

    await mod.checkForUpdates(); // 1 failure
    expect(mod.getStatus().githubFailures).toBe(1);
    await mod.checkForUpdates(); // retry succeeds
    expect(mod.getStatus().githubFailures).toBe(0);
    expect(mod.getStatus().githubThreshold).toBe(3);
  });
});
