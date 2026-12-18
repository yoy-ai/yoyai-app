// Truthful failure reporting — regression guard (B1, 2026-09-18)
//
// WHY THIS EXISTS
// relay.js used to fabricate `status = 429` for two failure reports:
//   1. mid-task stream death  (yarResult.streamErrorRetryable)
//   2. cascade failover       (yarResult.cascadeFailover)
// Because the API health monitor classifies by status code FIRST, every one of
// those failures looked like a transient rate limit -> 30 min cooldown -> the
// dead key was re-picked on the next turn and killed that turn too. Auth /
// billing / quota / model-not-found failures never reached DEAD with their long
// cooldown, which is exactly the "agent stops mid-task and never responds" storm.
//
// If these go red, someone has reintroduced fabricated status codes — fix the
// reporting site, do NOT relax this test.
const path = require("path");
const fs = require("fs");

const REPO = path.join(__dirname, "../../..");
// AME C63 family-scope (d15 precedent): cascade consumption migrated to relay-pm-run.js
// AME C462 knife-6: stream-death/cascade health reporting moved verbatim to pm-run-health-report.js
const RELAY_SRC =
  // [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
  fs.readFileSync(path.join(REPO, "src/chatroom/relay.js"), "utf8") +
  fs.readFileSync(path.join(REPO, "src/chatroom/relay-pm-run.js"), "utf8") +
  fs.readFileSync(path.join(REPO, "src/chatroom/pm-run-health-report.js"), "utf8") +
  // C603 (2026-11-06): _deriveFailureStatus moved VERBATIM to relay-config-helpers.js
  fs.readFileSync(path.join(REPO, "src/chatroom/relay-config-helpers.js"), "utf8");
const AGENT_SRC = fs.readFileSync(path.join(REPO, "src/runtime/sdk/agent.js"), "utf8");
// [AME C352 re-point] the cascade failover event shape moved VERBATIM out of
// agent.js into ./cascade-failover.js (performCascadeFailover). Pin the new
// single owner instead of the old site (same precedent as C349 / C302).
  // [A4 re-anchor a13d45654] src/runtime/sdk/cascade-failover.js 6179B/153L -> 5877B/151L (-302B/-2L): #5128 makes the user-facing failure outcome outcome-only — the raw diagnosis moves to the log view, the event shape keeps carrying the real cause. This guard measured 5/5 PASS on a13d45654; no assertion changed.
const CASCADE_SRC = fs.readFileSync(path.join(REPO, "src/runtime/sdk/cascade-failover.js"), "utf8");

function loadDerive() {
  // [#960-d re-anchor 2026-12-09] cascade-failover.js +8L — performCascadeFailover gained an
  // optional `_handoverNote` param, emitted as a per-run extraSystemMessages entry and a
  // truthy `handover` flag on the cascade event. The `cascadeFailover = { from: …` shape
  // pinned in B1 is unchanged: re-verified green in the same change per C771 刀3; no flips.
  const m = RELAY_SRC.match(/function _deriveFailureStatus\(msg\) \{[\s\S]*?\n\}/);
  if (!m) return null;
  // eslint-disable-next-line no-eval
  return eval("(" + m[0] + ")");
}

describe("B1 — truthful failure status reporting", () => {
  it("never fabricates status = 429 at the relay failure sites", () => {
    expect(/_se\.status\s*=\s*429/.test(RELAY_SRC)).toBe(false);
    expect(/_cascErr\.status\s*=\s*429/.test(RELAY_SRC)).toBe(false);
  });

  it("derives status from the real error text", () => {
    const derive = loadDerive();
    expect(typeof derive).toBe("function");
    expect(derive("z.ai: Insufficient balance or no resource package")).toBe(429);
    expect(derive("429 Too Many Requests: rate limit exceeded")).toBe(429);
    expect(derive("401 invalid api key provided")).toBe(401);
    expect(derive("fetch failed")).toBe(0);
    expect(derive("ECONNRESET")).toBe(0);
    expect(derive("weird opaque failure")).toBe(null);
  });

  it("does not stamp a status when the message is unidentifiable", () => {
    const derive = loadDerive();
    // The monitor's message-based classifier works fine with NO status code;
    // fabricating one is worse than passing nothing.
    expect(derive("The supported API model names are deepseek-flash")).toBe(null);
  });

  it("carries the real cause on the cascade failover event", () => {
    // [AME C352 re-point] cascade failover orchestration extracted verbatim to
    // ./cascade-failover.js (performCascadeFailover); the event shape lives
    // there now, agent.js only binds `this` and injects deps.
    expect(
      /cascadeFailover = \{\s*from: failedLabel,\s*to: retryResult\.provider,\s*attempts: _cascadeAttempt \+ 1,\s*error:/.test(
        CASCADE_SRC,
      ),
    ).toBe(true);
  });

  it("relay consumes the real cause from the cascade event", () => {
    expect(/cascadeFailover && yarResult\.cascadeFailover\.error/.test(RELAY_SRC)).toBe(true);
    expect(/cascadeFailover\.status/.test(RELAY_SRC)).toBe(true);
  });
});
