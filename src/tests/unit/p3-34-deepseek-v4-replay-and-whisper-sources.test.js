/**
 * p3-34-deepseek-v4-replay-and-whisper-sources.test.js — [P3-34 2026-10-27]
 *
 * Two independent production failures the Boss reported by name ("a red banner
 * keeps popping up", "voice never works on a fresh agent"), each traced to one
 * wrong assumption in code:
 *
 * 1. DEEPSEEK V4 REVERSED ITS HISTORY CONTRACT.
 *    provider-tuning.js gated Preserved Thinking to moonshot/minimax and left a
 *    comment that DeepSeek "rejects reasoning_content fed back". True for
 *    deepseek-reasoner (V3 era) — FALSE for V4. Official guide
 *    (api-docs.deepseek.com/guides/thinking_mode, retrieved 2026-10-27):
 *      "If the request carries the tools parameter: the reasoning_content of
 *       all previous turns should be passed back to the API and will be
 *       concatenated into the context."
 *    YOY always sends tools, so every multi-turn V4 conversation 400s with
 *    "The reasoning_content in the thinking mode must be passed back to the
 *    API" — the exact banner in Brian's log twice today (06:18Z, 07:37Z). The
 *    fix must be a gate, not a blanket flip: feeding CoT back to V3-era ids is
 *    still rejected, so those must keep the strip path.
 *
 * 2. BOTH WHISPER HOSTS WERE DEAD.
 *    whisper-model-manager.js rotated between a GitHub release asset and a
 *    China mirror. On 2026-10-27 both returned 404 (verified with curl -I), so
 *    a fresh instance could never download ggml-medium.bin and STT was dead on
 *    arrival with no recoverable path. HuggingFace hosts the canonical model
 *    (1,533,763,059 B, HTTP 200) and now sits in every rotation.
 */

const assert = require("assert");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { requiresPreservedThinking, deepseekPreservedThinkingModel } = require("../../ai/provider-tuning");
const { WhisperModelManager } = require("../../runtime/whisper-model-manager");

describe("P3-34 DeepSeek V4 thinking-mode replay", () => {
  // Single owner of the gate assertion. The two arms hand-spelled this same
  // 3-assert block and had drifted: only the V4 arm pinned deepseek-cn.
  const WIRE_IDS = ["deepseek", "deepseek-cn"];
  const assertGate = (model, expected, why) => {
    assert.strictEqual(deepseekPreservedThinkingModel(model), expected, `${model} must ${why} CoT`);
    for (const provider of WIRE_IDS) {
      assert.strictEqual(
        requiresPreservedThinking(provider, model),
        expected,
        `${model} (${provider}) must ${why} CoT`,
      );
    }
  };

  it("V4 thinking ids require reasoning_content replay", () => {
    for (const m of ["deepseek-flash", "deepseek-v4-pro", "deepseek-v4.1-flash", "deepseek-v4"]) {
      assertGate(m, true, "replay");
    }
  });

  it("pre-V4 ids keep the strip contract (a fed-back CoT is rejected there)", () => {
    for (const m of ["deepseek-chat", "deepseek-reasoner", "deepseek-v3", "deepseek-r1"]) {
      assertGate(m, false, "NOT replay");
    }
  });

  it("other providers are untouched", () => {
    assert.strictEqual(requiresPreservedThinking("openai", "gpt-5.2"), false);
    assert.strictEqual(requiresPreservedThinking("zai", "glm-5.3"), false);
    assert.strictEqual(requiresPreservedThinking("deepseek", undefined), false);
    assert.strictEqual(deepseekPreservedThinkingModel(null), false);
  });
});

describe("P3-34 whisper model sources", () => {
  const dir = path.join(os.tmpdir(), `p3-34-${process.pid}`);
  // Bounded log, not a silent catch: a failed rmSync (EBUSY while the model file
  // is still mapped) used to vanish and poison the next arm's fresh-install check.
  let teardownFailures = 0;
  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      if (++teardownFailures <= 3)
        console.warn(`[P3-34] teardown rmSync failed (${teardownFailures}/3): ${e && e.message}`);
    }
  });

  // Single owner of the manager config (both arms hand-spelled these 3 keys).
  const mkMgr = () => new WhisperModelManager({ appVersion: "1.6.0", userModelsDir: dir, log: () => {} });

  it("HuggingFace is in every rotation, so one dead host cannot silence STT", () => {
    const mgr = mkMgr();
    const fresh = mgr._urls();
    assert.ok(
      fresh.some((u) => u.includes("huggingface.co")),
      "HF must be a source on a fresh install",
    );
    assert.strictEqual(fresh[0].includes("github.com"), true, "GitHub stays first until it fails 3×");
    // Simulate the dead-channel state that broke production.
    mgr._ghFails = 3;
    const degraded = mgr._urls();
    assert.ok(
      degraded.some((u) => u.includes("huggingface.co")),
      "HF must survive the degraded rotation",
    );
    assert.strictEqual(degraded[degraded.length - 1].includes("github.com"), true, "GH stays as last resort");
    assert.ok(degraded.length >= 3, "rotation keeps all three channels");
  });

  it("a present model is not re-downloaded (no accidental 1.4GB hit)", async () => {
    fs.mkdirSync(dir, { recursive: true });
    const mgr = mkMgr();
    // Fake a full-size model: hasModel() only trusts ±5% of the expected size.
    fs.writeFileSync(mgr.modelPath, Buffer.alloc(1024));
    const realStat = fs.statSync;
    fs.statSync = (p, o) => (String(p) === mgr.modelPath ? { size: 1495000000 } : realStat(p, o));
    try {
      assert.strictEqual(mgr.hasModel(), true);
      const res = await mgr.ensureModel();
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.skipped, true, "must short-circuit instead of downloading");
    } finally {
      fs.statSync = realStat;
    }
  });
});
