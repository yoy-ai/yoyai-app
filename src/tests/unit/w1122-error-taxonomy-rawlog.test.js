/**
 * w1122-error-taxonomy-rawlog — 2026-11-22
 *
 * The error taxonomy deliberately never renders the raw exception to the user
 * (client-facing safety). The consequence, proven on Mark Gor/May at 22:51:32:
 * the user saw "YOY hit an unexpected internal error" but main.log had ZERO
 * matching lines, so the cause was untraceable.
 *
 * Lock: every user-visible error ALSO logs the raw cause at warn level.
 */
const assert = require("assert");
const logger = require("../../runtime/logger");

describe("error taxonomy — raw cause is always logged", () => {
  const calls = [];
  let original;
  beforeEach(() => {
    original = logger.warn;
    logger.warn = (...args) => {
      calls.push(args.map((a) => String(a)).join(" "));
    };
  });
  afterEach(() => {
    logger.warn = original;
  });

  it("logs the raw text for an internal-class error while hiding it from the user", () => {
    const { friendlyError } = require("../../runtime/sdk/agent.js");
    calls.length = 0;
    const raw = "Cannot read properties of undefined (reading 'legacyProbe1122')";
    const out = friendlyError(raw);
    assert.match(out, /send it again/i, "user gets the neutral line");
    assert.doesNotMatch(out, /legacyProbe1122/, "raw text never reaches the user");
    assert.ok(
      calls.some((c) => c.includes("legacyProbe1122")),
      `expected a warn log carrying the raw cause, got: ${JSON.stringify(calls)}`,
    );
  });

  it("auth errors still render the key card", () => {
    const { friendlyError } = require("../../runtime/sdk/agent.js");
    calls.length = 0;
    const out = friendlyError("401 invalid api key legacyProbeAuth1122");
    assert.match(out, /Settings → API Keys/);
  });
});
