// [T15 2026-11-29] zh-HK read-aloud: yue-HK (Cantonese) voice never selected.
// RED-first: run BEFORE the finder fix — exact-match misses Sinji, prefix picks Eddy (zh-CN).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "../../..");
const AUTO = path.join(ROOT, "src/renderer/js/tts-auto-speak.js");

// NOTE: must preserve the `async` prefix — indexOf("function name(") alone
// chops it off and every `await` inside becomes a SyntaxError.
function extractFunction(src, name) {
  let start = src.indexOf(`async function ${name}(`);
  if (start === -1) start = src.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`${name} not found`);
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

const autoSrc = fs.readFileSync(AUTO, "utf8");
const wsFn = extractFunction(autoSrc, "_speakChunksWS");
const nativeFn = extractFunction(autoSrc, "_speakNativeFallback");
const stillMine = extractFunction(autoSrc, "_ttsStillMine");

// macOS voice census (live CDP 2026-11-29): Sinji is the only yue voice.
const SINJI = { name: "Sinji (粵語（香港）)", lang: "yue-HK" };
const EDDY = { name: "Eddy (Chinese (China mainland))", lang: "zh-CN" };
const MEIJIA = { name: "Meijia (Chinese (Taiwan))", lang: "zh-TW" };
const CANTONESE = ["今日天氣好好，我哋一齊去海邊散步。"];

async function runWs(wsLang, voices) {
  const utterances = [];
  class FakeUtt {
    constructor(text) {
      this.text = text;
      utterances.push(this);
    }
  }
  const msgEl = { id: "msg" };
  const fakeWindow = {
    speechSynthesis: {
      getVoices: () => voices,
      speak: (u) => setImmediate(() => u.onend && u.onend()),
      cancel: () => {},
    },
    __YOY_TTS_BUS: { isCurrent: () => true },
  };
  const fn = new Function(
    "window",
    "SpeechSynthesisUtterance",
    "currentSpeakingMessage",
    `${stillMine}\n${nativeFn}\n${wsFn}\nreturn _speakChunksWS;`,
  )(fakeWindow, FakeUtt, msgEl);
  await fn(CANTONESE, wsLang, undefined, msgEl, () => {});
  return utterances;
}

async function runNative(wsLang, nativeVoices) {
  const calls = [];
  const msgEl = { id: "msg" };
  const fakeWindow = {
    __YOY_TTS_BUS: { isCurrent: () => true },
    YOY: {
      invoke: async (ch, arg) => {
        calls.push({ ch, arg });
        if (ch === "tts:native-voices") return { voices: nativeVoices };
        return { success: true, audio: "UklGRiQ=" };
      },
    },
  };
  const fn = new Function(
    "window",
    "currentSpeakingMessage",
    "_playWavBase64",
    `${stillMine}\n${nativeFn}\nreturn _speakNativeFallback;`,
  )(fakeWindow, msgEl, async () => {});
  const ok = await fn(CANTONESE, wsLang, msgEl, () => {});
  return { ok, calls };
}

describe("[T15] zh-HK read-aloud: yue-HK voice never selected", () => {
  it("WS finder assigns Sinji (yue-HK) for wsLang zh-HK — not Eddy (zh-CN)", async () => {
    const utterances = await runWs("zh-HK", [EDDY, MEIJIA, SINJI]);
    expect(utterances.length).toBe(1);
    expect(utterances[0].voice?.lang).toBe("yue-HK");
    expect(utterances[0].voice?.name).toContain("Sinji");
  });

  it("WS finder still prefers a voice reporting zh-HK directly (platform parity)", async () => {
    const GOOGLE = { name: "Google 廣東話（香港）", lang: "zh-HK" };
    const utterances = await runWs("zh-HK", [EDDY, GOOGLE, SINJI]);
    expect(utterances[0].voice?.name).toContain("廣東話");
  });

  it("zh-CN routing unchanged (Eddy, not the yue voice) — negative control", async () => {
    const utterances = await runWs("zh-CN", [EDDY, MEIJIA, SINJI]);
    expect(utterances[0].voice?.lang).toBe("zh-CN");
  });

  it("Native fallback requests Sinji (yue-HK) via tts:native-speak for zh-HK", async () => {
    const { ok, calls } = await runNative("zh-HK", [EDDY, SINJI]);
    expect(ok).toBe(true);
    const speakCall = calls.find((c) => c.ch === "tts:native-speak");
    expect(speakCall?.arg?.voice).toContain("Sinji");
  });

  it("Native fallback: zh-CN with Eddy present still picks Eddy — negative control", async () => {
    const { calls } = await runNative("zh-CN", [EDDY, SINJI]);
    const speakCall = calls.find((c) => c.ch === "tts:native-speak");
    expect(speakCall?.arg?.voice).toContain("Eddy");
  });

  it("Both finder blocks carry the yue-hk ≡ zh-hk equivalence (source pin)", () => {
    expect(wsFn).toMatch(/yue-hk/);
    expect(nativeFn).toMatch(/yue-hk/);
  });
});
