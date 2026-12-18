/**
 * fact-ops-singlevalued-gate.test.js — production UPDATE gate hazard pin
 *
 * Context (2026-11-08 arm-C corpus simulation, 255-session dci-corpus):
 *   - The ONLY production addFacts caller (memory-dci-pure/index.js ~L468)
 *     passes no opts, so allowSingleValued === false and the UPDATE /
 *     supersession branch never fires on the production ingest path
 *     (A/B holdout canary: superseded = 0 across 3,707 facts).
 *   - Arm C (identical replay, singleValued forced ON): 1,016 UPDATE
 *     verdicts and 6,396 supersessions — dominated by FALSE positives.
 *     Distinct facts sharing only a 2-token object prefix collided:
 *       "issues with the voice test button ..." vs
 *       "issues with the chatroom UI ..." vs
 *       "issues with message delivery on Telegram ..." — three different
 *       problems, one false supersede chain. Same for
 *       "a comprehensive audit of the Connect tab" vs
 *       "a comprehensive audit of the memory system architecture" (4-token
 *       shared prefix — collides even at minPrefix 4).
 *
 * Guards pinned here:
 *   1. classifyIncoming DEFAULT (no opts) returns ADD for prefix-similar
 *      multi-valued restatements — the production contract today.
 *   2. FactIndex.addFacts default (no opts) indexes such facts side by side
 *      with zero superseded flags — no silent data loss.
 *   3. CHARACTERISATION: singleValued:true DOES supersede those distinct
 *      corpus-shaped facts. This asserts the HAZARD, not desired behaviour.
 *      Anyone wiring singleValued into the production path must first
 *      replace the token-prefix heuristic with a curated single-valued
 *      attribute allow-list, then flip these assertions deliberately.
 */
const { FactIndex } = require("../../memory-dci-pure/fact-extractor.js");
const { classifyIncoming } = require("../../memory-dci-pure/fact-ops.js");

function mkIndex() {
  const idx = Object.create(FactIndex.prototype);
  idx._facts = [];
  idx._byEntity = new Map();
  idx._byCategory = new Map();
  idx._bySession = new Map();
  idx._loaded = true;
  idx._idf = null;
  idx._log = { info() {}, warn() {}, error() {}, debug() {} };
  return idx;
}

// Real corpus shapes (from the arm-C false-positive sample, 2026-11-08).
const ISSUE_VOICE = { key: "f-iss-1", subject: "User", object: "issues with the voice test button for multiple languages", category: "technical_issue", date: "2026-03-01" };
const ISSUE_CHATROOM = { key: "f-iss-2", subject: "User", object: "issues with the chatroom UI, including typing cursor instability and right-click context menu failures", category: "technical_issue", date: "2026-03-02" };
const ISSUE_TELEGRAM = { key: "f-iss-3", subject: "User", object: "issues with message delivery on Telegram and Chat Link", category: "technical_issue", date: "2026-03-03" };
const AUDIT_CONNECT = { key: "f-aud-1", subject: "Assistant", object: "a comprehensive audit of the Connect tab", category: "work_done", date: "2026-04-01" };
const AUDIT_MEMORY = { key: "f-aud-2", subject: "Assistant", object: "a comprehensive audit of the memory system architecture", category: "work_done", date: "2026-04-02" };
const CORPUS_SHAPES = [ISSUE_VOICE, ISSUE_CHATROOM, ISSUE_TELEGRAM, AUDIT_CONNECT, AUDIT_MEMORY];

describe("fact-ops single-valued gate: default contract (no opts)", () => {
  it("prefix-similar but distinct objects ⇒ ADD, not UPDATE (classifyIncoming default)", () => {
    const r = classifyIncoming(
      { subject: "User", object: "issues with message delivery on Telegram and Chat Link", category: "technical_issue" },
      [ISSUE_VOICE, ISSUE_CHATROOM],
    );
    expect(r.op).toBe("ADD");
    expect(r.supersededKeys).toBeUndefined();
  });

  it("production addFacts keeps every distinct issue fact and supersedes nothing", () => {
    const idx = mkIndex();
    const st = idx.addFacts("s-issues", CORPUS_SHAPES.map((f) => ({ ...f })));
    expect(st.indexed).toBe(CORPUS_SHAPES.length);
    expect(st.superseded).toBe(0);
    const flagged = idx._facts.filter((f) => f.superseded === true);
    expect(flagged).toHaveLength(0);
    expect(idx._facts).toHaveLength(CORPUS_SHAPES.length);
  });
});

describe("fact-ops single-valued gate: CHARACTERISATION of the hazard (opts.singleValued)", () => {
  it("singleValued:true superseded distinct corpus facts sharing a 2-token prefix", () => {
    const r = classifyIncoming(
      { subject: "User", object: "issues with message delivery on Telegram and Chat Link", category: "technical_issue" },
      [ISSUE_VOICE, ISSUE_CHATROOM],
      { singleValued: true },
    );
    // Hazard documented: both distinct issues are marked for supersession
    // purely because "issues with" is a shared 2-token prefix.
    expect(r.op).toBe("UPDATE");
    expect(r.supersededKeys).toContain("f-iss-1");
    expect(r.supersededKeys).toContain("f-iss-2");
  });

  it("singleValued:true even superseded a 4-token shared prefix (audit family)", () => {
    const r = classifyIncoming(
      { subject: "Assistant", object: "a comprehensive audit of the memory system architecture", category: "work_done" },
      [AUDIT_CONNECT],
      { singleValued: true },
    );
    expect(r.op).toBe("UPDATE");
    expect(r.supersededKeys).toContain("f-aud-1");
  });

  it("intended semantics still work when explicitly declared (lives in Sydney → Melbourne)", () => {
    const r = classifyIncoming(
      { subject: "Boss", object: "lives in Melbourne", category: "personal" },
      [{ key: "f-home-1", subject: "Boss", object: "lives in Sydney", category: "personal" }],
      { singleValued: true },
    );
    expect(r.op).toBe("UPDATE");
    expect(r.supersededKeys).toContain("f-home-1");
  });
});
