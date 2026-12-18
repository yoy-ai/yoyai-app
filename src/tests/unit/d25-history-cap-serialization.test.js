/**
 * d25-history-cap-serialization.test.js — D25-F001 fail-first
 *
 * D25-F001 (P3): capHistoryBytes() measured the write set with COMPACT JSON
 * (no indent), but BOTH save paths persist with pretty JSON
 * (JSON.stringify(data, null, 2)). The "2MB hard byte cap" the module header
 * promises is therefore measured on a smaller string than what actually lands
 * on disk → for realistic chat histories (many SHORT messages, where the
 * per-message pretty-print overhead is proportionally large) the on-disk file
 * can exceed the promised cap by ~25-40%. Fix: capHistoryBytes() accepts
 * opts.indent and the two call sites pass indent:2 so the measurement matches
 * the persisted format.
 */
const fs = require("fs");
const path = require("path");
const hc = require("../../runtime/history-cap.js");

function prettySize(messages) {
  return JSON.stringify({ messages, savedAt: "2026-10-14T00:00:00.000Z" }, null, 2).length;
}
// Realistic chat: many SHORT messages (pretty-print overhead is proportional).
function mkMsgs(n, size) {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    timestamp: 1000 + i,
    text: "x".repeat(size),
  }));
}

const REPO = path.resolve(__dirname, "../../..");

describe("D25-F001 byte-cap serialization parity", () => {
  it("BEHAVIOURAL: opts.indent=2 bounds the PRETTY-PRINTED (on-disk) size", () => {
    const msgs = mkMsgs(600, 60);
    const cap = 40000;
    const r = hc.capHistoryBytes(msgs, cap, { minKeep: 5, indent: 2 });
    const onDisk = prettySize(r.messages);
    expect(r.evicted).toBeGreaterThan(0);
    expect(onDisk).toBeLessThanOrEqual(cap + 64);
  });

  it("BEHAVIOURAL: compact measurement alone breaches the same cap (proves the bug)", () => {
    const msgs = mkMsgs(600, 60);
    const cap = 40000;
    // legacy (no indent) measurement — what both save paths do today
    const onDiskLegacy = prettySize(hc.capHistoryBytes(msgs, cap, { minKeep: 5 }).messages);
    expect(onDiskLegacy).toBeGreaterThan(cap + 64); // invariant broken today
    // after fix, indent:2 measurement satisfies it
    const onDiskFixed = prettySize(hc.capHistoryBytes(msgs, cap, { minKeep: 5, indent: 2 }).messages);
    expect(onDiskFixed).toBeLessThanOrEqual(cap + 64);
  });

  it("SOURCE-GUARD: exactly ONE cap site passes indent:2 (single-writer)", () => {
    // [AME u311] The topic-side save path was carved out of topic-manager.js into
    // the history-persistence family module. Reading the whole topics/ directory
    // keeps this pin content-anchored: it follows the call site wherever the
    // family lives instead of stranding on one host file.
    const topicsDir = path.join(REPO, "src/main/topics");
    const tm = fs
      .readdirSync(topicsDir)
      .filter((f) => f.endsWith(".js"))
      .map((f) => fs.readFileSync(path.join(topicsDir, f), "utf8"))
      .join("\n");
    const rc = fs.readFileSync(path.join(REPO, "src/chatroom/relay-channel-methods.js"), "utf8");
    // [silent-catch re-anchor 2026-11-08] relay-channel-methods.js +6L (C770/C771
    // observability: swallowed catches surfaced — fallback/cap-failure logging made
    // visible) — indent:2 pin re-verified green same-change per C771 刀3
    // guard-drift union rule; no assertion flips needed.
    expect(/capHistoryBytes[\s\S]{0,200}?indent:\s*2/.test(tm)).toBe(true);
    // MISSION-A (2026-11-12): the byte-cap used to be implemented TWICE — once in
    // the topics family, once inline in relay.saveHistory — which is exactly why
    // a cap fix had to be applied twice. relay now delegates to the single
    // writer, so a second cap call site there is a REGRESSION, not a feature.
    expect(/capHistoryBytes/.test(rc)).toBe(false);
  });
});
