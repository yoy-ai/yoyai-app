"use strict";
/**
 * c769 — same-provider sibling cascade + served-key truth.
 *
 * Regression lock for the Boss-reported launch blocker:
 *   "David's 1st GLM-5.2 key quota exhausted — failover should switch him to
 *    the 2nd GLM-5.2 key that still works. It never worked. And /status always
 *    displays an incorrect current key on Telegram."
 *
 * Two independent defects are pinned here:
 *  1) CASCADE — a terminal-quota failure must park ONLY the failed key entry,
 *     never the whole provider family, so healthy sibling keys of the SAME
 *     provider+model still get tried in the same turn.
 *  2) KEY-TRUTH — every AI turn path must record the key that ACTUALLY served,
 *     otherwise /status + /model fall back to priorityList[0] (static #1
 *     preference) and report the wrong key forever.
 */

const path = require("path");

const AGENT_HELPERS = path.join(__dirname, "../../runtime/sdk/agent-helpers");
const SERVED_PAYLOAD = path.join(__dirname, "../../runtime/sdk/served-route-payload");
const SERVED_SAFE = path.join(__dirname, "../../runtime/sdk/record-served-route-safe");
const FAILOVER = path.join(__dirname, "../../ai/failover");

const { buildCascadeSkipSet, isRetryableProviderError } = require(AGENT_HELPERS);
const { buildServedRoutePayload } = require(SERVED_PAYLOAD);
const { recordServedRouteSafe } = require(SERVED_SAFE);
const { classifyError, ERROR_CLASS } = require(FAILOVER);

// Real-shape config: 4 keys of the SAME provider+model (the David/GraceRoy case)
const KEYS = [
  { provider: "deepseek", model: "deepseek-flash", key: "sk-deepseek-AAA1" },
  { provider: "zai-coding", model: "glm-5.3-flash", key: "zai-key-AAAAkJUA==" },
  { provider: "zai-coding", model: "glm-5.3-flash", key: "zai-key-BBBBqMcw==" },
  { provider: "zai-coding", model: "glm-5.3-flash", key: "zai-key-CCCC5TVA==" },
  { provider: "zai-coding", model: "glm-5.3-flash", key: "zai-key-DDDDkl5w==" },
  { provider: "openai", model: "gpt-5.6-luna", key: "sk-openai-EEE5pyns=" },
];

const quotaErr = () => new Error("Insufficient balance or no resource package. Please recharge. code 1301");

describe("c769 cascade: terminal quota parks the ENTRY, not the provider family", () => {
  test("quota 1301 is retryable and classified as NON_RETRYABLE_QUOTA", () => {
    expect(isRetryableProviderError(quotaErr())).toBe(true);
    expect(classifyError(quotaErr())).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  test("failed key is skipped but SAME-provider siblings stay eligible", () => {
    const skip = buildCascadeSkipSet({
      prevSkip: null,
      failedEntry: KEYS[1],
      apiKeys: KEYS,
      error: quotaErr(),
    });
    expect(skip.has(KEYS[1])).toBe(true); // the exhausted key
    expect(skip.has(KEYS[2])).toBe(false); // sibling must still be tried
    expect(skip.has(KEYS[3])).toBe(false);
    expect(skip.has(KEYS[5])).toBe(false); // downstream provider reachable
  });

  test("sequential burnout still probes >= 2 same-provider keys (David's case)", () => {
    let prev = null;
    const touched = [];
    for (let i = 1; i <= 4; i++) {
      if (prev && prev.has(KEYS[i])) continue;
      touched.push(i);
      prev = buildCascadeSkipSet({
        prevSkip: prev,
        failedEntry: KEYS[i],
        apiKeys: KEYS,
        error: quotaErr(),
      });
    }
    // key 1 (exhausted) parks, key 2 must actually be attempted
    expect(touched.length).toBeGreaterThanOrEqual(2);
    expect(touched).toContain(2);
    // and the provider after the family must not be starved
    expect(prev.has(KEYS[5])).toBe(false);
  });

  test("transient 429 keeps siblings eligible (no family park)", () => {
    const e = new Error("Rate limit reached");
    e.statusCode = 429;
    const skip = buildCascadeSkipSet({ prevSkip: null, failedEntry: KEYS[1], apiKeys: KEYS, error: e });
    expect(skip.has(KEYS[2])).toBe(false);
  });
});

describe("c769 key-truth: served key is recorded, not the pre-turn prediction", () => {
  test("buildServedRoutePayload returns the exact served index", () => {
    const p = buildServedRoutePayload({ selectedEntry: KEYS[3] }, { apiKeys: KEYS });
    expect(p.servedKeyIdx).toBe(3);
    expect(p.servedKeyFp).toBe("fp:CC5TVA==");
  });

  test("fingerprint distinguishes keys of the same provider+model", () => {
    const a = buildServedRoutePayload({ selectedEntry: KEYS[1] }, { apiKeys: KEYS });
    const b = buildServedRoutePayload({ selectedEntry: KEYS[2] }, { apiKeys: KEYS });
    expect(a.servedKeyFp).not.toBe(b.servedKeyFp);
  });

  test("recordServedRouteSafe prefers the SERVED index over the pre-turn route key", () => {
    const relay = {
      _recordServedRoute(r) {
        this.record = r;
      },
    };
    recordServedRouteSafe(
      relay,
      { provider: "zai-coding", model: "glm-5.3-flash", servedKeyIdx: 3, servedKeyFp: "fp:CC5TVA==" },
      { index: 0, keyFp: "fp:deepseekAA1" }, // stale prediction (priorityList[0])
    );
    expect(relay.record.idx).toBe(3);
    expect(relay.record.keyFp).toBe("fp:CC5TVA==");
    expect(relay.record.provider).toBe("zai-coding");
  });

  test("recordServedRouteSafe never throws into a turn", () => {
    expect(recordServedRouteSafe({}, { provider: "zai-coding" }, null)).toBeNull();
    const bad = {
      _recordServedRoute() {
        throw new Error("boom");
      },
    };
    expect(recordServedRouteSafe(bad, { provider: "zai-coding", servedKeyIdx: 2 }, null)).toBeNull();
    expect(recordServedRouteSafe({ _recordServedRoute() {} }, { content: "no provider" }, null)).toBeNull();
  });

  test("every AI turn path calls recordServedRouteSafe", () => {
    const fs = require("fs");
    const readFam = (rel) =>
      // [batch4 c3 2026-11-17] the text-path run() call moved to
      // relay-pm-zone-steps/resolve-route.js — KEY-TRUTH call archived, family concat.
      fs.readFileSync(path.join(__dirname, rel), "utf8") +
      (rel.endsWith("relay-pm-run.js")
        ? fs.readFileSync(
            path.join(__dirname, "..", "..", "chatroom", "relay-pm-zone-steps", "resolve-route.js"),
            "utf8",
          )
        : "");
    for (const rel of [
      "../../chatroom/relay-pm-run.js",
      "../../chatroom/relay-pm-fallback.js",
      "../../chatroom/relay-autoloop-methods.js",
      "../../chatroom/relay-scheduled-executor.js",
      "../../chatroom/relay-yar-delivery-wiring.js",
      // [2026-11-22 Charles] src/runtime/autoloop/ was deleted with the AutoLoop
      // engine (#4324, AME is the only autonomous-work system). The loop-controller
      // was the 6th key-truth call site; it no longer exists, so it is removed from
      // this census rather than re-pointed at dead code. The five live AI-turn
      // paths above still each carry their recordServedRouteSafe call.
    ]) {
      // [batch4 c3 rebase-fix 2026-11-17] use readFam so the zone-steps
      // concat actually applies (helper was defined but never wired in).
      const src0 = readFam(rel);
      // [BATCH4 2026-11-17] the fallback part split into
      // relay-pm-fallback-steps/ — the key-truth recordServedRouteSafe call
      // now lives in yar-fallback-run.js. Read the whole logical part
      // (entry + step modules), r63 liveZone precedent.
      const stepsDir = path.join(__dirname, "..", "..", "chatroom", "relay-pm-fallback-steps");
      const src =
        rel.endsWith("relay-pm-fallback.js") && fs.existsSync(stepsDir)
          ? src0 +
            fs
              .readdirSync(stepsDir)
              .filter((f) => f.endsWith(".js"))
              .map((f) => fs.readFileSync(path.join(stepsDir, f), "utf8"))
              .join("")
          : src0;
      expect(src).toContain("recordServedRouteSafe(");
    }
  });
});
