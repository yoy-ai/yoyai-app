/**
 * p3-35-voice-route-cantonese-and-warm-kokoro.test.js — [P3-35 2026-10-27]
 *
 * Boss, verbatim: "同佢講嘢…把聲突然斷／好似泰國話…一係冇聲…逼住 restart".
 * Two independent defects behind that, both measured, not guessed:
 *
 * 1. CANTONESE WAS READ BY A MANDARIN VOICE.
 *    detectLanguage() matched Cantonese with a \u escape list, and four of those
 *    escapes pointed at the WRONG characters:
 *        喺 was \u5598 (喘)   咗 was \u54D7 (哗)
 *        哋 was \u54CA (哊)   俾 was \u4FE5 (俥)
 *    Those four are among the most common Cantonese function words ("我哋",
 *    "咗", "喺", "俾"), so a typical sentence matched nothing, fell through to
 *    zh-CN, and Kokoro read Cantonese with a Mandarin G2P — the "sounds like
 *    Thai" complaint (right words, wrong phoneme set). Now the list is written
 *    as literal characters and every one of them is asserted below, so a future
 *    "cleanup" cannot silently reintroduce dead escapes.
 *
 * 2. THE FIRST UTTERANCE AFTER A RESTART HAD NO SOUND AT ALL.
 *    _get_kokoro() loaded the ONNX model inside the first request (measured 78s
 *    on Brian under swap pressure) and raised "Kokoro model is still loading"
 *    if a second request arrived meanwhile — a red banner instead of speech.
 *    The worker now pre-warms in a daemon thread after `ready` and serialises
 *    concurrent callers on a lock instead of failing them.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "../../..");
const RENDERER = path.join(ROOT, "src/renderer/js/tts-auto-speak.js");
const WORKER = path.join(ROOT, "src/voice/kokoro-worker.py");

/** Pull a top-level `function name(...) { ... }` body out by brace matching. */
function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notStrictEqual(start, -1, `${name} not found`);
  const bodyStart = src.indexOf("{", start);
  let depth = 0;
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces for ${name}`);
}

function loadDetectLanguage() {
  const src = fs.readFileSync(RENDERER, "utf8");
  const fnSrc = extractFunction(src, "detectLanguage");
  // [T14 2026-11-29] detectLanguage now delegates its probes to
  // _detectScriptLang (probe owner factored out for the script re-resolve
  // guard, see t14-zh-tts-empty-utterance.test.js). Extract both so the
  // delegation resolves in the eval scope. The assertions below are
  // unchanged — they still verify real routing behavior.
  const probeSrc = extractFunction(src, "_detectScriptLang");
  // ttsLanguage is a global in the renderer; inject it as a parameter.
  return new Function("ttsLanguage", `${probeSrc}\n${fnSrc}; return detectLanguage;`)("auto"); // eslint-disable-line no-new-func
}

describe("P3-35 Cantonese routing (the 'sounds like Thai' bug)", () => {
  const detect = loadDetectLanguage();

  it("every Cantonese marker actually routes to zh-HK", () => {
    // One assertion per character: the old list had 4 dead escapes, and only
    // per-character checks can catch a single wrong codepoint.
    const markers = "嘅喺咗嚟哋啲咁嗰乜唔俾嘢冇咩喎啫喇嘛";
    for (const ch of markers) {
      assert.strictEqual(
        detect(`我${ch}你`),
        "zh-HK",
        `'${ch}' (U+${ch.codePointAt(0).toString(16)}) must detect Cantonese`,
      );
    }
  });

  it("real Cantonese sentences that used to fall through now route to zh-HK", () => {
    const sentences = [
      "我哋今日去公園行下啦", // 哋 was dead before
      "呢個問題我已經睇咗", // 咗 was dead before
      "你喺邊度呀", // 喺 was dead before
      "俾我睇下先", // 俾 was dead before
      "佢話唔得閒喎",
    ];
    for (const s of sentences) assert.strictEqual(detect(s), "zh-HK", s);
  });

  it("Mandarin stays Mandarin (no over-triggering)", () => {
    assert.strictEqual(detect("今天天气很好，我们一起去公园散步吧。"), "zh-CN");
    assert.strictEqual(detect("这个函数返回一个数组"), "zh-CN");
  });

  it("other scripts and the explicit override are untouched", () => {
    assert.strictEqual(detect("hello world"), "en-US");
    assert.strictEqual(detect("こんにちは"), "ja-JP");
    assert.strictEqual(detect("안녕하세요"), "ko-KR");
    const explicit = loadDetectLanguageWith("ja-JP");
    assert.strictEqual(explicit("我哋今日去公園"), "ja-JP", "a manually pinned language must win over detection");
  });

  function loadDetectLanguageWith(lang) {
    const src = fs.readFileSync(RENDERER, "utf8");
    const fnSrc = extractFunction(src, "detectLanguage");
    return new Function("ttsLanguage", `${fnSrc}; return detectLanguage;`)(lang); // eslint-disable-line no-new-func
  }
});

describe("P3-35 Kokoro worker warm-up (the 'no sound after restart' bug)", () => {
  const py = fs.readFileSync(WORKER, "utf8");

  it("no longer fails a concurrent request with 'still loading'", () => {
    assert.ok(
      !/raise RuntimeError\(["']Kokoro model is still loading/.test(py),
      "the raise made a second utterance a red banner instead of speech",
    );
  });

  it("serialises model loading on a lock and pre-warms after ready", () => {
    assert.ok(/_kokoro_lock\s*=\s*threading\.Lock\(\)/.test(py), "loading must be serialised, not racy");
    assert.ok(/_prewarm/.test(py) && /daemon=True/.test(py), "model load must happen off the request path");
    assert.ok(/model pre-warmed/.test(py), "warm-up timing must be observable in the log");
  });

  it("pre-warm cannot take the worker down", () => {
    // The thread body must swallow every exception — a failed warm is a slow
    // first sentence, never a dead worker.
    const i = py.indexOf("def _prewarm()");
    assert.notStrictEqual(i, -1);
    const body = py.slice(i, py.indexOf("threading.Thread", i));
    assert.ok(/except Exception/.test(body), "pre-warm needs a catch-all");
  });
});
