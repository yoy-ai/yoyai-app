/**
 * index-inline-ipc-listeners silent-catch sweep pins (AME W1109, Eric Chan 2026-11-09)
 *
 * 背景：census 對呢個檔報 6 個 SILENT 站點。查真之後只有 1 個係真靜音
 * （`catch (e) { _primProv = null; }` — config 讀取失敗時，明明跑緊 fallback
 * provider，API badge 卻顯示「乾淨狀態」冇 fallback 提示），其餘 5 個用裸
 * `log(...)`（= console.log）— 屬 devtools 普通級別。本 tick 全部提升為
 * bounded warn-once + console.warn，並帶 error code/name + stack 第一幀。
 *
 * 兩邊都要 pin：
 *   (A) 診斷軌跡真係會出現（真跑 handler 令佢 throw，唔止 grep 原始碼）
 *   (B) fail-safe 契約零改變（badge 極性、warn-once 上界）
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const PART = path.join(__dirname, "../../renderer/js/index-inline-ipc-listeners.js");
const src = fs.readFileSync(PART, "utf8");

const KEYS = [
  "tool-file-ready",
  "rich-card-ready",
  "stream-replace",
  "refine-status",
  "primary-provider-resolve",
  "ai-engine-event",
  // [debt beat 2026-11-14] W1109 補掃：兩個漏網 inner catch
  "universal-chip-render",
  "routing-cache-parse",
];

function makeSandbox(overrides) {
  const warns = [];
  const catches = {}; // captured IPC callbacks
  const sandbox = {
    console: { log: () => {}, warn: (m) => warns.push(String(m)), error: () => {} },
    // frozen queue -> push() throws TypeError, which is exactly the "handler blew up" case
    _queuedToolImages: Object.freeze([]),
    log: () => {},
    addRichCard: () => {},
    showToast: () => {},
    updateApiStatus: () => {},
    apiKeys: [],
    _formatModelLabel: (m) => m,
    _escapeHTML: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    CSS: { escape: (s) => String(s) },
    localStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: (fn) => (typeof fn === "function" ? 0 : 0), // universal-chip timer never fires
    clearTimeout: () => {},
    document: {
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({ style: { cssText: "" }, textContent: "" }),
      hidden: false,
    },
    window: {
      YOY: {
        onToolFileReady: (cb) => (catches.toolFileReady = cb),
        onRichCardReady: (cb) => (catches.richCardReady = cb),
        onStreamReplace: (cb) => (catches.streamReplace = cb),
        onRefineStatus: (cb) => (catches.refineStatus = cb),
        onAiEngineEvent: (cb) => (catches.aiEngineEvent = cb),
        loadConfig: async () => ({ apiKeys: [], routing: {} }),
        renderMarkdown: (s) => s,
      },
    },
    ...(overrides || {}),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: PART });
  sandbox._yoyRegisterIpcListeners();
  return { sandbox, warns, catches };
}

describe("index-inline-ipc-listeners silent-catch sweep (AME W1109)", () => {
  test("S1: 5 個原本只 log() 嘅站點全部改用 catch body 內嘅 console.warn + bounded warn-once helper", () => {
    for (const k of KEYS) expect(src).toContain(`_ipcWarnOnce("${k}", e)`);
    // 每個站點自己叫 console.warn（stack 指向真站點，亦令審計器見到真 handler）
    // [debt beat 2026-11-14] 6→8：補掃 universal-chip-render（catch (_e)）+ routing-cache-parse（catch (_)）
    expect(src.split("if (_w) console.warn(_w);").length - 1).toBe(8);
    // 舊嘅純 log-only / 全靜音寫法必須絕跡
    expect(src).not.toMatch(
      /log\("(tool-file-ready|rich-card-ready|stream-replace|refine-status|AI engine event) handler error:/,
    );
    // 舊靜音形態：catch body 只有一行 _primProv = null（現已加 warn 在前）
    expect(src).not.toMatch(/\} catch \(e\) \{\s*\n\s*_primProv = null;/);
    // bounded 上界 12（防 handler 每事件 throw 造成 log flood）
    expect(src).toMatch(/size >= 12\) return/);
    // 帶 error code/name + stack 第一幀
    expect(src).toContain("(err.code || err.name)");
    expect(src).toContain('String(err.stack).split("\\n")[1]');
  });

  test("S2: fail-safe 極性保留 — config 讀取失敗仍然 _primProv = null（不會亂認 primary）", () => {
    // warn 之後仍然要見到 null 賦值，順序是 warn -> null
    const i = src.indexOf('_ipcWarnOnce("primary-provider-resolve", e)');
    const j = src.indexOf("_primProv = null;", i);
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
  });

  test("B1: tool-file-ready handler throw → console.warn 一次，帶 TypeError + 站點名（真行為）", () => {
    const { catches, warns } = makeSandbox();
    expect(typeof catches.toolFileReady).toBe("function");
    expect(() =>
      catches.toolFileReady({ fileName: "x.png", isImage: true, dataUri: null, filePath: "/tmp/x.png", size: 10 }),
    ).not.toThrow();
    const hit = warns.filter((w) => w.includes("tool-file-ready failed:"));
    expect(hit.length).toBe(1);
    expect(hit[0]).toContain("TypeError"); // 原本只有 e.message，冇 error 名
    expect(hit[0]).toContain("[YOY UI]");
  });

  test("B2: warn-once — 同一站點第二、三次 throw 唔會再印（防 log flood）", () => {
    const s = makeSandbox();
    const { catches, warns } = s;
    for (let i = 0; i < 5; i++) {
      catches.toolFileReady({ fileName: "x.png", isImage: true, dataUri: null, filePath: "/tmp/x.png", size: 10 });
    }
    expect(warns.filter((w) => w.includes("tool-file-ready failed:")).length).toBe(1);
    // 跨站點仍然要獨立報（唔係全域只報一次）
    s.sandbox.addRichCard = () => {
      throw new Error("rich render boom");
    };
    catches.richCardReady({ html: "<b>x</b>", text: "", fileName: "a" });
    expect(warns.filter((w) => w.includes("rich-card-ready failed:")).length).toBe(1);
  });

  test("B3: primary-provider-resolve — loadConfig throw 時有軌跡，badge 仍走「不明 primary」fail-safe 分支", async () => {
    const s2 = makeSandbox();
    s2.sandbox.window.YOY.loadConfig = async () => {
      throw Object.assign(new Error("ipc down"), { code: "ERR_IPC" });
    };
    const w2 = [];
    s2.sandbox.console.warn = (m) => w2.push(String(m));
    await s2.catches.aiEngineEvent({ event: "provider-info", provider: "glm", model: "glm-5.3" });
    const hit = w2.filter((w) => w.includes("primary-provider-resolve failed:"));
    expect(hit.length).toBe(1);
    expect(hit[0]).toContain("ERR_IPC"); // code 有留低，原本完全冇
    expect(w2.some((w) => /fallback/.test(w))).toBe(false); // 唔會亂認 fallback badge
  });

  test("B4: ai-engine-event 正常 failover 路徑不受影響（只加可觀測性，不改行為）", () => {
    const toasts = [];
    const s = makeSandbox();
    s.sandbox.showToast = (m, t) => toasts.push([m, t]);
    s.catches.aiEngineEvent({ event: "failover", from: "glm", to: "deepseek" });
    expect(toasts.length).toBe(1);
    expect(toasts[0][1]).toBe("failover");
    expect(toasts[0][0]).toContain("glm");
  });

  // ── [debt beat 2026-11-14] W1109 補掃嘅兩個 inner catch：真軌跡 + 極性不變 ──
  test("B5: universal-chip-render — addRichCard throw 於延遲 chip 路徑有軌跡，外層 handler 唔會連坐", () => {
    const s = makeSandbox({
      // setTimeout 即時同步行 → 進入 inner try；addRichCard throw → 原本全靜音
      setTimeout: (fn) => {
        if (typeof fn === "function") fn();
        return 0;
      },
      addRichCard: () => {
        throw new Error("chip render boom");
      },
    });
    const { catches, warns } = s;
    catches.toolFileReady({ fileName: "a.csv", isImage: false, dataUri: null, filePath: "/tmp/a.csv", size: 3 });
    const hit = warns.filter((w) => w.includes("universal-chip-render failed:"));
    expect(hit.length).toBe(1); // 有軌跡（原本零）
    // 外層 catch 唔會連坐報 tool-file-ready（極性不變：chip 失敗唔係 handler 失敗）
    expect(warns.filter((w) => w.includes("tool-file-ready failed:")).length).toBe(0);
  });

  test("B6: routing-cache-parse — localStorage 壞 JSON 有軌跡，極性不變照舊 {} → 走 key-order fallback", async () => {
    // loadConfig 返回 null → 行 routing localStorage fallback → 壞 JSON → parse throw
    const s3 = makeSandbox();
    s3.sandbox.localStorage.getItem = () => "{not-json";
    s3.sandbox.window.YOY.loadConfig = async () => null;
    const w3 = [];
    s3.sandbox.console.warn = (m) => w3.push(String(m));
    await s3.catches.aiEngineEvent({ event: "provider-info", provider: "glm", model: "glm-5.3" });
    const hit = w3.filter((w) => w.includes("routing-cache-parse failed:"));
    expect(hit.length).toBe(1); // 有軌跡（原本零）
    expect(w3.some((w) => /fallback/.test(w))).toBe(false); // 極性不變：唔會亂認 fallback badge
  });
});
