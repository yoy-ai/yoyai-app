"use strict";
/**
 * P3-91 — the watchdog fires, and the user is told NOTHING.
 *
 * The two-tier progress watchdog (p3-51) aborts after 90s of silence while
 * waiting on the model. That is the fix for "the agent hangs". But the abort
 * only reaches the user through user-abort-delivery.classifyUserAbort, and that
 * module reads `stalledByWatchdog` in exactly ONE branch: `_s3_hasWork`.
 *
 * _s3_hasWork is `toolsUsed.length > 0 || (fullText && fullText.length > 200)`.
 *
 * So consider the case the watchdog exists FOR: the provider never sent a
 * single token. No tools ran. No text accumulated. _s3_hasWork === false.
 * classifyUserAbort takes the "user-initiated abort with no work" branch and
 * returns { content: null, _userAborted: true } — and relay.js SUPPRESSES that
 * by design, because a Stop-button abort should not post a message.
 *
 * Net effect: the stall is detected, the task is aborted, and the user's screen
 * stays blank. The one case the watchdog was built for is the one case it stays
 * silent on. "AI 冇 respond" is not a missing detector — it is a dropped message.
 */

const { classifyUserAbort } = require("../../runtime/sdk/user-abort-delivery");

const noopLog = { debug() {}, warn() {}, info() {} };

function abortErr(msg = "The operation was aborted") {
  const e = new Error(msg);
  e.name = "AbortError";
  return e;
}

function base(overrides = {}) {
  return {
    e: abortErr(),
    toolsUsed: [],
    fullText: "",
    fullTextIsError: false,
    stalledByWatchdog: false,
    provider: "zai-coding",
    modelName: "glm-5.3",
    thinkText: "",
    taskTimeoutHandle: null,
    logger: noopLog,
    ...overrides,
  };
}

test("P3-91: a watchdog stall BEFORE the first token must not be silent", () => {
  const r = classifyUserAbort(base({ stalledByWatchdog: true }));
  const content = r.response && r.response.content;
  expect(typeof content).toBe("string");
  expect(content.length).toBeGreaterThan(20);
});

test("P3-91: that message must say the agent stalled, not that the user cancelled", () => {
  const r = classifyUserAbort(base({ stalledByWatchdog: true }));
  expect(r.response.content).toMatch(/stall/i);
  // A stall is NOT a user abort — relay must not suppress it.
  expect(r.response._userAborted).toBeFalsy();
});

test("P3-91: a real Stop-button abort with no work stays silent (unchanged)", () => {
  const r = classifyUserAbort(base({ stalledByWatchdog: false }));
  expect(r.response._userAborted).toBe(true);
  expect(r.response.content).toBeNull();
});

test("P3-91: the with-work stall note still fires (no regression on p3-51)", () => {
  const r = classifyUserAbort(
    base({ stalledByWatchdog: true, toolsUsed: ["read_file"], fullText: "some partial work" }),
  );
  expect(r.response.content).toMatch(/stall/i);
  expect(r.response.content).toMatch(/partial work|saved/i);
});
