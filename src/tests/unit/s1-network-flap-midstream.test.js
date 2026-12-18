/**
 * s1-network-flap-midstream.test.js — A6 :: reliability:network-flap-mid-stream
 *
 * DEFECT measured on main 2d90ddd59 (2026-12-13):
 * applyS1StreamDelivery decided "was real work done?" with toolsUsed.length or
 * fullText.length > 200. A network flap mid-stream (ECONNRESET / socket hang up /
 * stream idle timeout) that landed after a SHORT but real partial answer (0-200
 * chars) therefore took the "no meaningful work" branch. Two user-facing results:
 *
 *   1. The partial answer already rendered on screen was discarded because the
 *      turn failed over to another provider and re-generated from scratch — the
 *      user watched their text disappear.
 *   2. The cascade signal was labelled "Rate limit during streaming: ECONNRESET",
 *      i.e. a dropped WiFi link was reported as a plan/quota problem, which sends
 *      the user to Settings -> API Keys for something that is not a key problem.
 *
 * A network flap is not provider capacity: the LINK failed. The S1 doctrine is
 * "if tools ran or text was generated, DELIVER what we have" — a short partial
 * answer is still generated text. Zero-text flaps keep cascading, because there
 * is genuinely nothing to lose and failover is the correct repair.
 */
const { applyS1StreamDelivery } = require("../../runtime/sdk/s1-stream-delivery");

const noopLogger = { debug() {}, warn() {}, info() {}, error() {} };
const friendlyError = (m) => `Error: ${m}`;

function deliver(streamError, fullText, toolsUsed = []) {
  return applyS1StreamDelivery({
    streamError,
    toolsUsed,
    fullText,
    fullTextIsError: false,
    friendlyError,
    logger: noopLogger,
  });
}

// 106 chars — well under the 200-char "substantial" threshold, and obviously
// real answer content the user can already see on screen.
const PARTIAL = "Here is the summary you asked for: the invoice total is HK$101,220 and the due date is the 18th.";
const NETWORK_FLAP = "ECONNRESET socket hang up";

describe("S1 delivery — network flap mid-stream", () => {
  it("partial answer is short but non-empty (guards the threshold this test exists for)", () => {
    expect(PARTIAL.length).toBeGreaterThan(0);
    expect(PARTIAL.length).toBeLessThan(200);
  });

  it("KEEPS the partial answer a network flap interrupted (does not throw it away)", () => {
    const out = deliver(NETWORK_FLAP, PARTIAL);
    expect(out.throwMessage).toBeNull(); // no failover that re-generates over the user's text
    expect(out.fullText).toContain("the invoice total is HK$101,220");
    expect(out.fullText).toMatch(/stream was interrupted/i); // honest note, not silence
  });

  it("labels a network flap as a NETWORK interruption, never as a rate limit", () => {
    const out = deliver(NETWORK_FLAP, "");
    expect(typeof out.throwMessage).toBe("string"); // zero text -> cascade still allowed
    expect(out.throwMessage).not.toMatch(/rate limit/i);
    expect(out.throwMessage).toMatch(/network/i);
  });

  it("still cascades on a genuine quota error — plan-cap failover unchanged", () => {
    const out = deliver("You have reached the 7-day usage limit.", "");
    expect(out.throwMessage).toMatch(/Rate limit during streaming/);
  });

  it("zero-text network flap still cascades (nothing to deliver, failover is correct)", () => {
    const out = deliver(NETWORK_FLAP, "");
    expect(out.throwMessage).not.toBeNull();
  });

  it("a real quota error with partial text still cascades (quota failover must not be weakened)", () => {
    const out = deliver("You exceeded your current quota, please check your plan and billing details", PARTIAL);
    expect(out.throwMessage).toMatch(/Rate limit during streaming/);
  });

  it("substantial text (>200 chars) keeps its existing delivered-with-note behaviour", () => {
    const long = "x".repeat(250);
    const out = deliver(NETWORK_FLAP, long);
    expect(out.throwMessage).toBeNull();
    expect(out.fullText).toContain("stream was interrupted");
  });

  it("tool work alone is still delivered (no note bolted onto an empty body)", () => {
    const out = deliver(NETWORK_FLAP, "", [{ name: "shell_exec" }]);
    expect(out.throwMessage).toBeNull();
    expect(out.fullText).toBe("");
  });
});
