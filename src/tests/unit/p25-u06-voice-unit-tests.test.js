// p25-U06 — voice-module unit-test blind-spot coverage (Boss directive 2026-11-05)
// Census finding: STTLanguageMapper + whisper-server-manager had ZERO JS tests.
// (sanitizeTTSText is covered by p25-u05, dictation guards by p25-u04, VAD by p25-u01.)
// Goal: every exported function/method of these two modules has >=1 real-behaviour test.
// NOTE: all CJK literals use \u escapes so no shell/encoding roundtrip can mojibake them.
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import STTLanguageMapper from "../../runtime/sdk/stttts/STTLanguageMapper.js";
import { WhisperServerManager } from "../../runtime/whisper-server-manager.js";

const YUE_NEI_DEI = "\u4f60\u54cb"; // 你哋 — Cantonese "you" (written Cantonese)
const ZH_TW_ZHE = "\u9019"; // 這 — Traditional
const ZH_CN_ZHE = "\u8fd9"; // 这 — Simplified

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// STTLanguageMapper — the Cantonese/mixed-language correctness core
// ─────────────────────────────────────────────────────────────────────────────
describe("U06 — STTLanguageMapper.mapToWhisper", () => {
  const m = new STTLanguageMapper();

  it("maps Cantonese tags to yue (must never collapse to zh)", () => {
    expect(m.mapToWhisper("yue-Hant-HK")).toBe("yue");
    expect(m.mapToWhisper("yue-Hant")).toBe("yue");
    expect(m.mapToWhisper("yue-HK")).toBe("yue");
    expect(m.mapToWhisper("yue")).toBe("yue");
  });

  it("maps zh-HK to zh (local whisper-cli has no yue token — verified 22Aug2026)", () => {
    expect(m.mapToWhisper("zh-HK")).toBe("zh");
    expect(m.mapToWhisper("zh-TW")).toBe("zh");
    expect(m.mapToWhisper("zh-CN")).toBe("zh");
  });

  it("strips unknown region subtags (en-NZ → en) and falls back to iso2 prefix", () => {
    expect(m.mapToWhisper("en-NZ")).toBe("en");
    expect(m.mapToWhisper("fr-FR-x-foo")).toBe("fr");
  });

  it("defaults unknown/empty to en and only returns auto for explicit auto", () => {
    expect(m.mapToWhisper("xx-YY")).toBe("en");
    expect(m.mapToWhisper("")).toBe("en");
    expect(m.mapToWhisper(undefined)).toBe("en");
    expect(m.mapToWhisper(null)).toBe("en");
    expect(m.mapToWhisper("auto")).toBe("auto");
  });

  it("is case-insensitive via iso2 fallback (ZH-HK → zh)", () => {
    expect(m.mapToWhisper("ZH-HK")).toBe("zh");
    expect(m.mapToWhisper("JA")).toBe("ja");
  });
});

describe("U06 — STTLanguageMapper.getSupportedLanguages / isSupported", () => {
  const m = new STTLanguageMapper();

  it("lists supported codes and never includes auto", () => {
    const langs = m.getSupportedLanguages();
    expect(langs).not.toContain("auto");
    expect(langs).toContain("zh-HK");
    expect(langs).toContain("yue");
    expect(langs.length).toBeGreaterThan(50);
  });

  it("isSupported true for mapped and en-family, false for unknown", () => {
    expect(m.isSupported("zh-HK")).toBe(true);
    expect(m.isSupported("ja-JP")).toBe(true);
    expect(m.isSupported("en-US")).toBe(true);
    expect(m.isSupported("xx")).toBe(false);
  });
});

describe("U06 — STTLanguageMapper.isCantonese / isTraditionalChinese", () => {
  const m = new STTLanguageMapper();

  it("detects all Cantonese spellings including underscore", () => {
    for (const t of ["yue", "yue-Hant", "yue-Hant-HK", "yue-HK", "zh-HK", "zh_HK", "zh-Hant-HK", "YUE-Hant-HK"]) {
      expect(m.isCantonese(t), t).toBe(true);
    }
    for (const t of ["zh", "zh-TW", "zh-CN", "en", "", undefined]) {
      expect(m.isCantonese(t), String(t)).toBe(false);
    }
  });

  it("Traditional Chinese excludes Cantonese (Cantonese has its own prompt)", () => {
    expect(m.isTraditionalChinese("zh-TW")).toBe(true);
    expect(m.isTraditionalChinese("zh-Hant")).toBe(true);
    expect(m.isTraditionalChinese("zh-MO")).toBe(true);
    expect(m.isTraditionalChinese("zh-HK")).toBe(false); // Cantonese branch wins
    expect(m.isTraditionalChinese("yue")).toBe(false);
    expect(m.isTraditionalChinese("zh-CN")).toBe(false);
  });
});

describe("U06 — STTLanguageMapper.getSttPrompt (code-switching prompt engine)", () => {
  const m = new STTLanguageMapper();

  it("returns null for English/auto/empty (no prompt needed)", () => {
    expect(m.getSttPrompt("en")).toBeNull();
    expect(m.getSttPrompt("en-US")).toBeNull();
    expect(m.getSttPrompt("auto")).toBeNull();
    expect(m.getSttPrompt(undefined)).toBeNull();
  });

  it("Cantonese prompt is written Cantonese (你哋-style), not Mandarin", () => {
    const p = m.getSttPrompt("zh-HK");
    expect(p).toBe(m.STT_PROMPTS.yue);
    expect(p).toContain(YUE_NEI_DEI);
    expect(p).toContain("check");
  });

  it("Traditional prompt uses Traditional characters, Simplified prompt uses Simplified", () => {
    expect(m.getSttPrompt("zh-TW")).toContain(ZH_TW_ZHE);
    expect(m.getSttPrompt("zh-CN")).toContain(ZH_CN_ZHE);
  });

  it("Asian prompts embed English tech words (Boss: Asian STT must keep English)", () => {
    expect(m.getSttPrompt("ja-JP")).toContain("check");
    expect(m.getSttPrompt("ko-KR")).toContain("config");
    expect(m.getSttPrompt("yue")).toContain("update");
  });

  it("unmapped language falls back to the generic English prompt", () => {
    expect(m.getSttPrompt("sv-SE")).toBe(m.GENERIC_STT_PROMPT);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// WhisperServerManager — health-check, retry/backoff & transcribe contract
// (no real whisper binary involved: real loopback sockets + stubbed fetch)
// ─────────────────────────────────────────────────────────────────────────────
describe("U06 — WhisperServerManager._healthCheck (real loopback socket)", () => {
  it("resolves true when a server listens on the port, false when none", async () => {
    const mgr = new WhisperServerManager();
    const srv = net.createServer();
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    mgr.port = srv.address().port;
    expect(await mgr._healthCheck(1500)).toBe(true);
    await new Promise((r) => srv.close(r));
    await new Promise((r) => setTimeout(r, 100)); // let the OS release the port
    expect(await mgr._healthCheck(500)).toBe(false);
  }, 10000);
});

describe("U06 — WhisperServerManager.ensureReady gates", () => {
  it("returns false on low-RAM machines without spawning anything", async () => {
    const mgr = new WhisperServerManager();
    const orig = os.totalmem;
    os.totalmem = () => 1024; // 1KB — far under the server RAM floor
    try {
      const spawnSpy = vi.fn();
      mgr._spawnServer = spawnSpy;
      expect(await mgr.ensureReady({})).toBe(false);
      expect(spawnSpy).not.toHaveBeenCalled();
    } finally {
      os.totalmem = orig;
    }
  });

  // [Mission B re-pin 2026-11-13] `mgr.starting` (the manual in-flight flag) was
  // deleted with the 6 competing kill mechanisms. The law it protected — never
  // double-spawn — now lives in ChildLifecycle.start() single-flight, so the
  // assertion moves to the new owner instead of dying with the old flag.
  it("single-flight: overlapping starts never double-spawn (was mgr.starting) — owned by ChildLifecycle", async () => {
    const { ChildLifecycle } = await import("../../runtime/child-lifecycle.js");
    let spawns = 0;
    const child = { pid: 4242 };
    const lc = new ChildLifecycle({
      name: "u06-single-flight",
      spawn: async () => {
        spawns += 1;
        return child;
      },
    });
    const [a, b] = await Promise.all([lc.start("call-1"), lc.start("call-2")]);
    expect(spawns).toBe(1); // the law: exactly one spawn
    expect(lc.handle).toBe(child); // one handle, shared by every caller
    expect(a === child || b === child).toBe(true);
  });

  it("returns false when the server binary is missing (spawn → null)", async () => {
    const mgr = new WhisperServerManager();
    mgr._healthCheck = async () => false;
    mgr._spawnServer = () => null;
    expect(await mgr.ensureReady({ whisperBin: "x", whisperDir: "nope", modelPath: "m", threads: 4 })).toBe(false);
  });
});

describe("U06 — WhisperServerManager.transcribe contract", () => {
  const wav = path.join(os.tmpdir(), "p25-u06-test.wav");
  fs.writeFileSync(wav, Buffer.from("RIFF-fake-wav-bytes"));

  it("returns null without calling fetch when health check fails", async () => {
    const mgr = new WhisperServerManager();
    mgr._probe = async () => "timeout"; // not healthy = ambiguous/timeout under load
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await mgr.transcribe({ wavPath: wav, lang: "yue" })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("happy path: posts multipart with temperature=0 ladder + language, returns text", async () => {
    const mgr = new WhisperServerManager();
    mgr._probe = async () => "ok"; // healthy listener
    let capturedUrl = "";
    let capturedBody = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, opts) => {
        capturedUrl = url;
        capturedBody = opts.body;
        return { ok: true, json: async () => ({ text: "hi check API" }) };
      }),
    );
    const out = await mgr.transcribe({ wavPath: wav, lang: "yue", prompt: "p25" });
    expect(out).toBe("hi check API");
    expect(capturedUrl).toBe(`http://127.0.0.1:${mgr.port}/inference`);
    expect(capturedBody.get("temperature")).toBe("0");
    expect(capturedBody.get("temperature_inc")).toBe("0.2");
    expect(capturedBody.get("language")).toBe("yue");
    expect(capturedBody.get("prompt")).toBe("p25");
    clearTimeout(mgr.idleTimer); // don't leave the idle-kill timer dangling
  });

  it("HTTP 200 with {error:...} body is a failure, not a transcript", async () => {
    const mgr = new WhisperServerManager();
    mgr._probe = async () => "ok"; // healthy listener
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ error: "model load failed" }) })),
    );
    expect(await mgr.transcribe({ wavPath: wav, lang: "zh" })).toBeNull();
    expect(mgr.lastError).toContain("model load failed");
    clearTimeout(mgr.idleTimer);
  });

  it("non-ok HTTP sets lastError 'server HTTP <status>' and returns null", async () => {
    const mgr = new WhisperServerManager();
    mgr._probe = async () => "ok"; // healthy listener
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 500 })),
    );
    expect(await mgr.transcribe({ wavPath: wav, lang: "zh" })).toBeNull();
    expect(mgr.lastError).toBe("server HTTP 500");
    clearTimeout(mgr.idleTimer);
  });

  it("fetch rejection is swallowed into lastError (caller falls back to CLI)", async () => {
    const mgr = new WhisperServerManager();
    mgr._probe = async () => "ok"; // healthy listener
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNRESET");
      }),
    );
    expect(await mgr.transcribe({ wavPath: wav, lang: "zh" })).toBeNull();
    expect(mgr.lastError).toBe("ECONNRESET");
    clearTimeout(mgr.idleTimer);
  });
});

// [Mission B re-pin 2026-11-13] `_touchIdleTimer` (the JS timer that re-armed
// itself on every touch) is DELETED — idle spin-down is now a pure decision
// (`evaluate()`), which cannot be undone by an in-flight probe the way a timer
// could. The behaviour is preserved and tested here against the new owner.
describe("U06 — idle spin-down (pure decision, was _touchIdleTimer)", () => {
  it("idle past the limit with zero in-flight work decides shouldShutdown", async () => {
    const { ChildLifecycle } = await import("../../runtime/child-lifecycle.js");
    const lc = new ChildLifecycle({ name: "u06-idle", spawn: async () => ({ pid: 1 }) });
    await lc.start("test");
    const longAfter = Date.now() + lc.limits.idleShutdownMs + 1000;
    const idle = lc.evaluate(longAfter);
    expect(idle.shouldShutdown).toBe(true);
    expect(idle.reason).toBe("idle_shutdown");
  });

  it("in-flight work blocks the idle shutdown (the timer could not express this)", async () => {
    const { ChildLifecycle } = await import("../../runtime/child-lifecycle.js");
    const lc = new ChildLifecycle({ name: "u06-idle-busy", spawn: async () => ({ pid: 2 }) });
    await lc.start("test");
    const release = lc.acquire("work");
    const longAfter = Date.now() + lc.limits.idleShutdownMs + 1000;
    expect(lc.evaluate(longAfter).shouldShutdown).toBeUndefined();
    release();
  });
});
