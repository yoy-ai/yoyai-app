/**
 * C764 — two launch-blocker regressions found by Brian's post-restart E2E
 * (2026-11-08, David's fleet logs + Boss-reported "Hi → quota message").
 *
 * BUG 1 (content policy misclassified as retryable):
 *   `content exists risk: policy violation` / `content_moderation` matched the
 *   retryable regexes, so the stream asked the whole key cascade to retry a
 *   prompt that EVERY key will reject. Result: N keys burned, then a generic
 *   "all keys failed" instead of telling the user the real reason. Content /
 *   moderation rejections must be NON-retryable and surfaced immediately.
 *
 * BUG 2 (key-truth lost after a key-list edit):
 *   `_recordServedRoute` persisted `idx` but not always `keyFp`. An index is
 *   positional — deleting or reordering keys in Settings shifts it, so /status
 *   and /model start reporting the wrong key forever. The fingerprint must be
 *   derived from the resolved key so the persisted record survives edits.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { normalizeStreamError } = require("../../runtime/sdk/stream-error-normalizer");
const { applySlashFormatHelpers } = require("../../chatroom/relay-slash-format-helpers");

const maskSecrets = (s) => s;
const friendlyError = (m) => "⚠️ AI error: " + m + " " + "x".repeat(180);

function classify(chunk, fullText = "") {
  return normalizeStreamError({
    chunk: typeof chunk === "string" ? { error: { message: chunk } } : chunk,
    fullText,
    fullTextIsError: false,
    maskSecrets,
    friendlyError,
    logger: { debug() {}, warn() {}, error() {}, info() {} },
  });
}

describe("c764 content-policy errors are NOT retryable", () => {
  const nonRetryable = [
    "content exists risk: policy violation",
    "content_moderation flagged the request",
    "blocked by content policy",
    "safety.system: request flagged as harmful",
  ];
  for (const msg of nonRetryable) {
    it(`surfaces instead of cascading: ${msg}`, () => {
      const r = classify(msg);
      expect(r.streamErrRetryable).toBe(false);
      expect(r.fullTextIsError).toBe(true);
      expect(String(r.fullText)).toContain("⚠️");
    });
  }

  const stillRetryable = [
    "429 Too Many Requests",
    "quota exceeded for model glm-5.2",
    "Insufficient balance, please recharge",
    "ECONNRESET socket hang up",
    "fetch failed ETIMEDOUT",
    "overloaded_error upstream capacity",
    "401 unauthorized invalid api key",
    "This model's maximum context length is 200000 tokens",
  ];
  for (const msg of stillRetryable) {
    it(`still cascades: ${msg}`, () => {
      const r = classify(msg);
      // NOTE: assert the CASCADE OUTCOME (empty fullText → S1 throws the
      // cascade signal), not the streamErrRetryable flag. The outer flag and
      // the inner cascade classifier are intentionally different regexes
      // (see file header NOTE): the inner one additionally matches
      // context.length|max.token|too.long|token.limit and the network class,
      // while the flag stays false for those so partial text is still
      // deliverable. Merging them would be a behaviour change.
      expect(r.fullText).toBe("");
      expect(r.fullTextIsError).toBe(true);
    });
  }

  it("plan-cap/quota wording still raises the streamErrRetryable flag", () => {
    expect(classify("429 Too Many Requests").streamErrRetryable).toBe(true);
    expect(classify("Insufficient balance, please recharge").streamErrRetryable).toBe(true);
  });

  it("network-class errors stay flag-false but still cascade (intentional split)", () => {
    // [FLAG-SPLIT 60a631a9d, final design 2026-11-08] A transport blip is not key
    // evidence: the OUTER streamErrRetryable flag excludes econn*/etimedout/
    // epipe/... so a healthy key is never cooled by a network blip. Cascading
    // for transport errors is owned by the inner empty-fullText classifier and
    // s1-stream-delivery's own regex (both keep the full transport class).
    // C767: C766 briefly asserted flag-true off the intermediate 4dc7b57da
    // state; 60a631a9d reverted the outer flag — this is the settled contract.
    const r = classify("ECONNRESET socket hang up");
    expect(r.streamErrRetryable).toBe(false);
    expect(r.fullText).toBe("");
  });

  it("partial text + retryable error keeps the partial text for S1", () => {
    const r = classify("quota exceeded mid-stream", "Here is my partial ans");
    expect(r.fullText).toBe("Here is my partial ans");
    expect(String(r.streamError).length).toBeGreaterThan(0);
  });
});

describe("c764 key-truth survives key-list edits", () => {
  const proto = {};
  applySlashFormatHelpers(proto);
  let dataDir;
  let cfgPath;
  let config;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "c764-"));
    cfgPath = path.join(dataDir, "system", "config.json");
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    config = {
      apiKeys: [
        { provider: "zai-coding", model: "glm-5.2", key: "aaaa1111bbbb2222cccc3333" },
        { provider: "zai-coding", model: "glm-5.2", key: "dddd4444eeee5555ffff6666" },
        { provider: "zai-coding", model: "glm-5.2", key: "gggg7777hhhh8888iiii9999" },
      ],
      routing: { priorityList: ["zai-coding:0"] },
    };
    fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("records the fingerprint even when the caller only supplies an index", () => {
    const self = { config, dataDir };
    proto._recordServedRoute.call(self, { provider: "zai-coding", model: "glm-5.2", idx: 1 });
    const disk = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    expect(disk.routing.lastServed.idx).toBe(1);
    expect(disk.routing.lastServed.keyFp).toBe("fp:ffff6666");
  });

  it("still resolves the served key after the user deletes an earlier key", () => {
    const self = { config, dataDir };
    proto._recordServedRoute.call(self, { provider: "zai-coding", model: "glm-5.2", idx: 2 });
    // User deletes key #1 → indexes shift by one; fingerprint must win.
    const edited = { ...config, apiKeys: config.apiKeys.slice(1) };
    delete self._lastServedRoute;
    const disk = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const r = proto._resolveCurrentKey.call(self, { ...edited, routing: disk.routing });
    expect(r.keyFp || (r.key && r.key.key)).toBe("gggg7777hhhh8888iiii9999");
    expect(r.source).toBe("served");
  });

  it("fp WINS over an in-bounds stale idx after deletion (E2E 2026-11-08)", () => {
    // Served by key idx 1 → user deletes key 0 → stored idx 1 is still in
    // bounds but now points at a DIFFERENT physical key. The fingerprint is
    // the identity that survives; a positional in-bounds idx must NOT win.
    const self = { config, dataDir };
    proto._recordServedRoute.call(self, { provider: "zai-coding", model: "glm-5.2", idx: 1, keyFp: "fp:ffff6666" });
    const edited = { ...config, apiKeys: config.apiKeys.slice(1) };
    delete self._lastServedRoute;
    const disk = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const r = proto._resolveCurrentKey.call(self, { ...edited, routing: disk.routing });
    expect(r.key && r.key.key).toBe("dddd4444eeee5555ffff6666");
    expect(r.idx).toBe(0);
  });

  it("falls back to priorityList only when no served record exists", () => {
    const self = { config, dataDir };
    const r = proto._resolveCurrentKey.call(self, config);
    expect(r.source).toBe("priority");
    expect(r.idx).toBe(0);
  });
});
