// stt-hallucination-r8.test.js — regression tests for the 07Nov2026 round-8 fix.
// Boss-reported: (1) ghosts 「謝謝大家觀看」 STILL recurring on non-dictation
// paths — root cause: r1-r7 patterns lived ONLY in stt-local-transcribe.js;
// (2) Cantonese speech transcribed as Mandarin-style standard Chinese on the
// attachment/file + video paths — root cause: no language passed → auto-detect.
// Fix: ONE shared guard module (stt-ghost-guard.js) consumed by all three STT
// paths + language resolution + length-aware cleanup.
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);
const guard = require_("../../runtime/sdk/stttts/stt-ghost-guard.js");

const SRC_ROOT = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(SRC_ROOT, p), "utf8");

describe("r8 shared ghost guard — module behaviour", () => {
  it("SHORT clip: composite ghost blocked full-text (r7 composable, trad+simp)", () => {
    expect(guard.cleanTranscript("謝謝大家觀看")).toBe("");
    expect(guard.cleanTranscript("谢谢大家观看")).toBe("");
    expect(guard.cleanTranscript("多謝各位收看")).toBe("");
  });

  it("SHORT clip: composite-ghost hit anywhere collapses clip to empty (dictation parity)", () => {
    // Dictation r7 semantics shipped 07Nov2026: the composite watch/listen
    // pattern is substring-based — any hit marks the whole SHORT clip
    // hallucinated; the caller (langAlt retry / next provider) recovers.
    expect(guard.cleanTranscript("搞掂晒。謝謝大家觀看")).toBe("");
    expect(guard.cleanTranscript("你哋幫我check下呢個API。谢谢大家观看！")).toBe("");
    expect(guard.cleanTranscript("幫我查下呢個STT。多謝大家")).toBe("");
    // Genuine thanks NOT in the bare-tail CTA form still passes:
    expect(guard.cleanTranscript("多謝你幫手呀，搞掂晒")).toBe("多謝你幫手呀，搞掂晒");
  });

  it("SHORT clip: real Cantonese speech passes through untouched", () => {
    expect(guard.cleanTranscript("你哋幫我check下呢個API")).toBe("你哋幫我check下呢個API");
    expect(guard.cleanTranscript("多謝你幫手呀，搞掂晒")).toBe("多謝你幫手呀，搞掂晒");
    expect(guard.cleanTranscript("我想去睇戲呀")).toBe("我想去睇戲呀");
  });

  it("LONG transcript: genuine outro CTA speech is KEPT (real content)", () => {
    const body = "今日我哋一齊睇下呢個project點做，首先打開個config。".repeat(40);
    const long = body + "片尾：多謝各位收看，下條片再見！";
    const out = guard.cleanTranscript(long);
    expect(out.length).toBeGreaterThan(100);
    expect(out).toContain("多謝各位收看");
    expect(out).toContain("下條片再見");
  });

  it("LONG transcript: non-speech watermarks/artifacts stripped, body kept", () => {
    const body = "內容主體唔斷，我哋繼續睇下一節。".repeat(60);
    const ghosty = body + "\n字幕由Amara.org社區提供\n[音樂]\nforeign language";
    const out = guard.cleanTranscript(ghosty);
    expect(out).toContain("內容主體唔斷");
    expect(out).not.toContain("Amara");
    expect(out).not.toContain("字幕由");
    expect(out.toLowerCase()).not.toContain("foreign language");
  });

  it("isGhostText flags the bare CTA but not real speech", () => {
    expect(guard.isGhostText("謝謝大家觀看")).toBe(true);
    expect(guard.isGhostText("你哋幫我check下呢個API")).toBe(false);
  });

  it("stripTrailingGarbage trims a ghost tail from an otherwise good line", () => {
    const out = guard.stripTrailingGarbage("你哋幫我check下呢個API。謝謝大家觀看");
    expect(out).not.toContain("謝謝大家觀看");
    expect(out).toContain("你哋幫我check下呢個API");
  });
});

describe("r8 shared guard — wiring across ALL STT paths", () => {
  it("dictation path requires the shared module", () => {
    expect(read("ipc/stt-local-transcribe.js")).toContain("stt-ghost-guard");
  });

  it("attachment/file + tool path requires the shared module", () => {
    const src = read("tool-handlers/speech-tools.js");
    expect(src).toContain("stt-ghost-guard");
  });

  it("video-understander requires the shared module", () => {
    // p30 carve: the guard itself lives in runtime/whisper-video-r8.js now;
    // verify the two-hop chain still wires video transcripts through it.
    expect(read("runtime/video-understander.js")).toContain("whisper-video-r8");
    expect(read("runtime/whisper-video-r8.js")).toContain("stt-ghost-guard");
  });

  it("no path keeps a forked stale pattern list", () => {
    const src = read("tool-handlers/speech-tools.js");
    // The stale 13-pattern copy must be gone — guard is the only source.
    expect(src).not.toContain("謝謝觀看，訂閱");
  });
});

// ============================================================================
// [beat 2210 / queue row 4.0 speech-tools CC42] BEHAVIOURAL PINS, added BEFORE
// the _transcribeAudio decomposition. The file/attachment path is a SEPARATE
// STT pipeline from the dictation path and has four deliberate divergences
// from the module-scope owners (_cloudWhisper / _transcribeZai /
// _resolveSttLanguage). A "dedupe" that pointed the inline cascade at those
// owners would silently regress all four, and until now NOTHING pinned them:
// r8 only asserted that stt-ghost-guard is required. These tests call the real
// transcribeAudio with a stubbed fetch, so they survive any refactor that
// keeps behaviour and red on any that does not.
// ============================================================================
describe("r8 file/attachment transcribe path — language + transport pins", () => {
  const os = require_("os");
  const mixin = require_("../../tool-handlers/speech-tools.js");

  let wavPath;
  let origFetch;
  let origTimeout;
  let calls;
  let timeouts;
  let currentTimeout = null;

  const makeExecutor = (config) => {
    class FakeExecutor {}
    mixin.applySpeechMixin(FakeExecutor);
    const inst = new FakeExecutor();
    inst.loadConfig = () => config;
    return inst;
  };

  // Stub fetch + record the AbortSignal timeout each request asked for.
  const stubFetch = (payload) => {
    global.fetch = async (url, opts) => {
      calls.push({ url, opts });
      timeouts.push(opts?.signal ? currentTimeout : null);
      return { ok: true, status: 200, json: async () => payload, text: async () => "" };
    };
  };

  beforeAll(() => {
    wavPath = path.join(os.tmpdir(), `r8-pin-${Date.now()}.wav`);
    fs.writeFileSync(wavPath, Buffer.from("RIFF0000WAVE", "binary"));
    origFetch = global.fetch;
    origTimeout = AbortSignal.timeout;
    // Record the ms argument without changing the returned signal semantics.
    global.AbortSignal.timeout = (ms) => {
      currentTimeout = ms;
      return origTimeout.call(AbortSignal, ms);
    };
  });

  afterAll(() => {
    global.fetch = origFetch;
    AbortSignal.timeout = origTimeout;
    try {
      fs.unlinkSync(wavPath);
    } catch (_) {
      /* best-effort: temp fixture cleanup, absence is not a failure */
    }
  });

  beforeEach(() => {
    calls = [];
    timeouts = [];
  });

  const groqCfg = (extra) => ({
    apiKeys: { groq: [{ provider: "groq", key: "gsk_pin" }] },
    ...extra,
  });
  const zaiCfg = (extra) => ({
    apiKeys: { zai: [{ provider: "zai", key: "zai_pin" }] },
    ...extra,
  });

  it("PIN-1: zh-HK resolves to the ISO-639-3 'yue' code (Cantonese signal NOT collapsed to zh)", async () => {
    stubFetch({ text: "你哋幫我check下呢個API" });
    const out = await makeExecutor(groqCfg({ personality: { langPrimary: "zh-HK" } })).transcribeAudio({
      filePath: wavPath,
    });
    expect(out.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].opts.body.get("language")).toBe("yue");
  });

  it("PIN-2: explicit args.language OUTRANKS config personality.langPrimary", async () => {
    stubFetch({ text: "hello there" });
    // config says Cantonese, caller says English -> English must win.
    await makeExecutor(groqCfg({ personality: { langPrimary: "zh-HK" } })).transcribeAudio({
      filePath: wavPath,
      language: "en-GB",
    });
    expect(calls[0].opts.body.get("language")).toBe("en");
  });

  it("PIN-3: no language anywhere sends NO language param (null restores pre-r8 auto-detect)", async () => {
    stubFetch({ text: "hello there" });
    await makeExecutor(groqCfg({})).transcribeAudio({ filePath: wavPath });
    expect(calls[0].opts.body.get("language")).toBeNull();
  });

  it("PIN-4: groq posts to baseUrl DIRECTLY (no /v1/audio/transcriptions suffix)", async () => {
    stubFetch({ text: "ok" });
    await makeExecutor(groqCfg({})).transcribeAudio({ filePath: wavPath });
    expect(calls[0].url).toBe("https://api.groq.com/openai");
    expect(calls[0].url).not.toContain("/v1/audio/transcriptions");
  });

  it("PIN-5: zai sends NO temperature (owner sends 0.1 — divergence is deliberate)", async () => {
    stubFetch({ choices: [{ message: { content: "ok" } }] });
    await makeExecutor(zaiCfg({})).transcribeAudio({ filePath: wavPath });
    const body = JSON.parse(calls[0].opts.body);
    expect(body.model).toBe("glm-4-flash");
    expect(Object.prototype.hasOwnProperty.call(body, "temperature")).toBe(false);
  });

  it("PIN-6: zai zh-HK emits the Hong Kong colloquial Cantonese instruction", async () => {
    stubFetch({ choices: [{ message: { content: "搞掂" } }] });
    await makeExecutor(zaiCfg({ personality: { langPrimary: "zh-HK" } })).transcribeAudio({
      filePath: wavPath,
    });
    const body = JSON.parse(calls[0].opts.body);
    const textPart = body.messages[0].content[0].text;
    expect(textPart).toContain("Hong Kong colloquial Cantonese");
    expect(textPart).toContain("Traditional Chinese characters");
  });

  it("PIN-7: both file-path transports pin a FIXED 60000ms timeout (TOOLHA-03 hang fix)", async () => {
    stubFetch({ text: "ok" });
    await makeExecutor(groqCfg({})).transcribeAudio({ filePath: wavPath });
    expect(timeouts[0]).toBe(60000);
    calls = [];
    timeouts = [];
    stubFetch({ choices: [{ message: { content: "ok" } }] });
    await makeExecutor(zaiCfg({})).transcribeAudio({ filePath: wavPath });
    expect(timeouts[0]).toBe(60000);
  });
});
