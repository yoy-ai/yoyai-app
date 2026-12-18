/**
 * browserwindow-binding-guard.test.js
 *
 * ROOT-CAUSE regression for the `BrowserWindow` BINDING that is not guarded.
 *
 * Observed on main (2026-12-12 launch-eve audit, PR #5079 test log):
 *   Cannot read properties of undefined (reading 'getAllWindows')
 *     at flushStreamDone (src/chatroom/relay-pm-zone-steps/shared.js:132)
 *
 * The old shape at all four sites was `BrowserWindow.getAllWindows?.()`. The
 * optional chain guards the METHOD, not the BINDING. `shared.js` destructures
 * it at module load:
 *
 *     const { BrowserWindow } = require("electron");
 *
 * Where electron is absent or stubbed (unit runs, headless tooling), the
 * destructured binding is `undefined`, so `undefined.getAllWindows` throws
 * BEFORE the optional chain is ever reached. Optional chaining cannot rescue
 * a member access on an undefined *base object*.
 *
 * Why this matters beyond tests: these four sites sit in the relay's delivery
 * path. The throw appears in the same log lines that report real stream
 * delivery failures, so a genuine relay fault is easier to miss during launch
 * monitoring. It is noise of the dangerous kind.
 *
 * FAIL-BEFORE (verified on 98208d457, origin/main at fix time): every test
 * that stubs the binding away throws
 *   TypeError: Cannot read properties of undefined (reading 'getAllWindows')
 * PASS-AFTER: no throw, and delivery is unchanged when the binding IS present.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, test, expect } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.TARGET_REPO || path.resolve(__dirname, "../../..");

const SHARED_REL = "src/chatroom/relay-pm-zone-steps/shared.js";
const SHARED_ABS = path.join(REPO, SHARED_REL);
const source = fs.readFileSync(SHARED_ABS, "utf8");

const req = createRequire(SHARED_ABS);

/**
 * Load shared.js with a controlled electron stub.
 * The production failure mode is reproduced by passing `undefined` as the
 * binding — exactly what `const { BrowserWindow } = require("electron")`
 * yields when the module object exists but carries no BrowserWindow.
 */
function loadShared({ browserWindow }) {
  const electronPath = req.resolve("electron");
  delete req.cache[SHARED_ABS];
  req.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: { BrowserWindow: browserWindow },
  };
  return req(SHARED_ABS);
}

/** A relay ctx that satisfies the stream-done gate without side effects. */
function makeCtx() {
  return {
    _yarStreamDone: true,
    _yarStreamId: "stream-1",
    _yarResponseId: "resp-1",
    _yarT0: Date.now(),
    _requestTopicId: "topic-1",
    _resetYarStreamDone: () => {},
  };
}

describe("BrowserWindow binding is guarded, not just the method", () => {
  // ── the four delivery sites must survive a missing binding ──────────────
  test("sendTrimNotice: missing binding must not throw", () => {
    const shared = loadShared({ browserWindow: undefined });
    expect(() => shared.sendTrimNotice(["…response trimmed — ask me to continue if needed."], makeCtx())).not.toThrow();
  });

  test("flushStreamDone: missing binding must not throw", () => {
    const shared = loadShared({ browserWindow: undefined });
    expect(() => shared.flushStreamDone({}, makeCtx(), { streamId: "stream-1" }, {})).not.toThrow();
  });

  test("flushStreamDone + topicStatus: missing binding must not throw", () => {
    const shared = loadShared({ browserWindow: undefined });
    expect(() => shared.flushStreamDone({}, makeCtx(), { streamId: "stream-1" }, { topicStatus: true })).not.toThrow();
  });

  test("deliverThinking: missing binding must not throw", () => {
    const shared = loadShared({ browserWindow: undefined });
    expect(() => shared.deliverThinking("thinking about it")).not.toThrow();
  });

  // ── no regression: delivery still works when the binding IS present ─────
  test("with a live binding, all four channels still deliver", () => {
    const sent = [];
    const win = { webContents: { send: (channel, payload) => sent.push({ channel, payload }) } };
    const shared = loadShared({ browserWindow: { getAllWindows: () => [win] } });

    shared.sendTrimNotice(["MARKER"], makeCtx());
    shared.flushStreamDone({}, makeCtx(), { streamId: "stream-1" }, { topicStatus: true });
    shared.deliverThinking("deliberating");

    const channels = sent.map((s) => s.channel);
    expect(channels).toContain("stream-chunk");
    expect(channels).toContain("stream-done");
    expect(channels).toContain("topic:status");
    expect(channels).toContain("stream-thinking");

    // payload shapes preserved (topicId carried on the trim notice)
    const chunk = sent.find((s) => s.channel === "stream-chunk").payload;
    expect(chunk.chunk).toBe("\n\nMARKER");
    expect(chunk.topicId).toBe("topic-1");
  });

  // ── census: one accessor owns the binding dereference ───────────────────
  test("census: exactly one BrowserWindow.getAllWindows dereference, via allWindows()", () => {
    const derefs = source.match(/BrowserWindow\.getAllWindows/g) || [];
    expect(derefs.length).toBe(1);

    const accessor = source.match(/function allWindows\(\)/g) || [];
    expect(accessor.length).toBe(1);

    const uses = source.match(/allWindows\(\)/g) || [];
    // 1 declaration + the four former call sites
    expect(uses.length).toBeGreaterThanOrEqual(5);
  });
});
