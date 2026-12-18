/**
 * SET-09 — Settings ▸ Advanced tab audit guard.
 *
 * The Advanced tab shipped five real defects. All five only appear when the
 * real markup is driven, which is why static review kept missing them:
 *
 *  1. "Local AI role" was write-only. advSaveLocalSettings() has always
 *     persisted advanced.localAI.role (providers.js uses it to decide whether
 *     the local endpoint leads or trails apiKeys), but the <select> had no
 *     onchange and loadAdvancedSettings() never restored it. Picking "Fallback"
 *     did nothing; reopening Settings always showed "Primary".
 *
 *  2. Opening Settings silently changed the active local model. loadAdvancedTab()
 *     restores la.activeModel and then calls advRefreshOllamaStatus(), which
 *     rebuilt the picker with no "keep the current pick" logic — so the
 *     selection snapped to whatever Ollama listed first and the next save
 *     wrote that model into config. An empty model list blanked the picker.
 *
 *  3. Every version readout was dead. System Info read window.YOY.appVersion()
 *     (no such bridge method) and Health Check read window.YOY_APP_VERSION
 *     (never set), so both always rendered "—".
 *
 *  4. Typing in Base URL / Model / API key ran a full get-config + save-config
 *     per keystroke (disk write, secret re-seal, telemetry, provider-cache
 *     clear) plus a success toast — a 30-char URL = ~30 writes and 30 toasts.
 *
 *  5. "Clear Chat History" toasted success but left the transcript on screen:
 *     the IPC only removes the topic file, and this panel never cleared
 *     #messages (personality-profiles.js owns the complete flow).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { JSDOM, VirtualConsole } from "jsdom";

const RENDERER = path.join(process.cwd(), "src", "renderer");
const HTML = fs.readFileSync(path.join(RENDERER, "index.html"), "utf8");
const ADV_JS = fs.readFileSync(path.join(RENDERER, "js", "advanced-tab.js"), "utf8");

/** The <div id="content-advanced"> … next tab-content </div> slice, as shipped. */
function advMarkup() {
  const lines = HTML.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes('id="content-advanced"'));
  expect(start, "content-advanced tab container not found").toBeGreaterThan(-1);
  let end = lines.findIndex((l, i) => i > start && l.includes('class="tab-content"'));
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join("\n");
}

// debt beat 2026-11-13: 7 個盲 await sleep(魔術數字) → 單一 waitFor(condition) owner（#2034 同款），
// 等完成信號（saveConfig 落地 / toast 出現 / config 寫入），唔同計時器賽跑。
// pace() 淨係留畀 negative window：證明 debounce 檔期内冇即時 save。
function waitFor(cond, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  const poll = (resolve) => {
    if (cond()) return resolve(true);
    if (Date.now() >= deadline) return resolve(false);
    const timer = setTimeout(() => poll(resolve), 15);
    if (typeof timer.unref === "function") timer.unref();
  };
  return new Promise((resolve) => poll(resolve));
}
const pace = (ms) => new Promise((r) => setTimeout(r, ms));

// debt beat 2026-11-14: 11 處手抄 call-log predicate（7×saveConfig / 4×toast，其中 2 處同一測試
// 內連寫兩次同一個 needle）→ 3 個 owner。第 12 處唔會再抄錯 channel 名或者漏 String()。
const callsTo = (calls, kind) => calls.filter((c) => c[0] === kind);
const countOf = (calls, kind) => callsTo(calls, kind).length;
const toasted = (calls, needle) => calls.some((c) => c[0] === "toast" && String(c[1]).includes(needle));

/**
 * Build a DOM that mirrors the shipped tab and wire the real advanced-tab.js.
 * runScripts:"dangerously" is deliberate — it compiles the inline onchange /
 * oninput attributes the shipped markup actually uses, so a missing handler
 * binding fails here instead of in a user's face.
 */
function mount(config) {
  const vc = new VirtualConsole();
  const dom = new JSDOM(`<!doctype html><html><body>${advMarkup()}</body></html>`, {
    runScripts: "dangerously",
    virtualConsole: vc,
  });
  const w = dom.window;
  const calls = [];
  const state = { config: JSON.parse(JSON.stringify(config || {})) };

  w.YOY = {
    loadConfig: async () => JSON.parse(JSON.stringify(state.config)),
    saveConfig: async (c) => {
      state.config = c;
      calls.push(["saveConfig"]);
      return true;
    },
    getVersion: async () => ({ version: "2.6.3", electronVersion: "38.0.0" }),
    getWorkspaceStats: async () => ({ memories: 12 }),
    clearChatHistory: async () => {
      calls.push(["clearChatHistory"]);
      return true;
    },
    invoke: async (ch) => {
      calls.push(["invoke", ch]);
      return null;
    },
  };
  w.showToast = (m) => calls.push(["toast", m]);
  w.confirm = () => true;
  w.fetch = async (url) => {
    calls.push(["fetch", url]);
    const models = state.ollamaModels || [];
    return { ok: true, status: 200, json: async () => ({ models: models.map((m) => ({ name: m })) }) };
  };
  if (!w.AbortSignal || !w.AbortSignal.timeout) w.AbortSignal = { timeout: () => undefined };

  w.eval(ADV_JS);

  const $ = (id) => w.document.getElementById(String(id).replace(/^#/, ""));
  return { dom, w, $, calls, state };
}

const SAVED = {
  advanced: {
    localAI: {
      ollamaEnabled: true,
      activeModel: "qwen3:8b",
      role: "fallback",
      customEndpoint: { enabled: false, url: "", model: "", key: "" },
    },
  },
};

// debt beat 2026-11-14: 4 個 spec 手抄同一段「load 還原 activeModel → refresh 重建 picker」序列。
// 次序就係被測嘅機制：load 先、refresh 後。任何一份抄反咗，就算 keepModel 修復被刪咗，
// 該 spec 都會照樣綠（load 事後蓋返正確值）—— 即係假綠。收歸一個 owner，次序只寫一次。
async function mountRefreshed(config, models) {
  const m = mount(config);
  m.state.ollamaModels = models;
  await m.w.loadAdvancedSettings(); // restores la.activeModel
  await m.w.advRefreshOllamaStatus(); // then the tab refreshes the list
  return m;
}

describe("SET-09 — Advanced tab: Local AI role is saved and restored", () => {
  it("load restores the saved role instead of always showing Primary", async () => {
    const { w, $ } = mount(SAVED);
    await w.loadAdvancedSettings();
    expect($("#adv-local-role").value).toBe("fallback");
  });

  it("changing the role alone persists it (no other control needed)", async () => {
    const { w, $, state, calls } = mount({
      advanced: { localAI: { role: "primary" } },
    });
    await w.loadAdvancedSettings();
    expect($("#adv-local-role").value).toBe("primary");

    const sel = $("#adv-local-role");
    sel.value = "fallback";
    sel.dispatchEvent(new w.Event("change"));
    await waitFor(() => countOf(calls, "saveConfig") === 1);

    expect(countOf(calls, "saveConfig")).toBe(1);
    expect(state.config.advanced.localAI.role).toBe("fallback");
  });

  it("switching it back to Primary is persisted too (not just the fallback case)", async () => {
    const { w, $, state } = mount(SAVED);
    await w.loadAdvancedSettings();

    const sel = $("#adv-local-role");
    sel.value = "primary";
    sel.dispatchEvent(new w.Event("change"));
    await waitFor(() => state.config.advanced?.localAI?.role === "primary");

    expect(state.config.advanced.localAI.role).toBe("primary");
  });
});

describe("SET-09 — Advanced tab: refreshing Ollama status keeps the pick", () => {
  it("the saved active model survives the automatic refresh", async () => {
    const { $ } = await mountRefreshed(SAVED, ["llama3.1:8b", "qwen3:8b", "mistral:7b"]);
    expect($("#adv-local-model").value).toBe("qwen3:8b");
  });

  it("saving after that refresh does not rewrite the active model", async () => {
    const { w, state } = await mountRefreshed(SAVED, ["llama3.1:8b", "qwen3:8b"]);
    await w.advSaveLocalSettings();
    expect(state.config.advanced.localAI.activeModel).toBe("qwen3:8b");
  });

  it("an empty model list does not blank the picker", async () => {
    const { $ } = await mountRefreshed(SAVED, []);
    expect($("#adv-local-model").options.length).toBeGreaterThan(0);
    expect($("#adv-local-model").value).toBe("qwen3:8b");
  });

  it("a genuinely different installed set is still shown", async () => {
    const { $ } = await mountRefreshed({ advanced: { localAI: { activeModel: "phi4-mini:3.8b" } } }, [
      "gemma4:12b",
      "phi4-mini:3.8b",
    ]);
    const values = Array.from($("#adv-local-model").options).map((o) => o.value);
    expect(values).toEqual(["gemma4:12b", "phi4-mini:3.8b"]);
    expect($("#adv-local-model").value).toBe("phi4-mini:3.8b");
  });
});

describe("SET-09 — Advanced tab: version readouts use the real bridge", () => {
  it("System Info shows the app version, not an em dash", async () => {
    const { w, $ } = mount(SAVED);
    await w.advLoadSysInfo();
    expect($("#adv-si-version").textContent).toBe("2.6.3");
  });

  it("Health Check reports the same version", async () => {
    const { w, $ } = mount(SAVED);
    await w.advRunHealthCheck();
    const html = $("#adv-diagnostics-result").innerHTML;
    expect(html).toContain("YOY 2.6.3");
    expect(html).not.toContain("YOY —");
  });

  it("falls back to get-app-version when get-version is unavailable", async () => {
    const { w, $ } = mount(SAVED);
    w.YOY.getVersion = undefined;
    w.YOY.getAppVersion = async () => ({ success: true, version: "2.6.4" });
    await w.advLoadSysInfo();
    expect($("#adv-si-version").textContent).toBe("2.6.4");
  });

  it("a throwing bridge does not wedge the panel (renders the fallback)", async () => {
    const { w, $ } = mount(SAVED);
    w.YOY.getVersion = async () => {
      throw new Error("ipc down");
    };
    await w.advLoadSysInfo();
    expect($("#adv-si-version").textContent).toBe("—");
    expect($("#adv-sysinfo").style.display).toBe("block");
  });
});

describe("SET-09 — Advanced tab: typing does not write config per keystroke", () => {
  it("five keystrokes in Base URL produce one save after the debounce", async () => {
    const { w, $, calls } = mount({ advanced: { localAI: {} } });
    await w.loadAdvancedSettings();
    calls.length = 0;

    const url = $("#adv-endpoint-url");
    for (const ch of "http:") {
      url.value += ch;
      url.dispatchEvent(new w.Event("input"));
    }
    await pace(20); // negative window：handler 同步行完，20ms 內唔可以有 save
    expect(countOf(calls, "saveConfig")).toBe(0);

    await waitFor(() => countOf(calls, "saveConfig") === 1); // debounce 落地先斷言
    const saves = callsTo(calls, "saveConfig");
    expect(saves.length).toBe(1);
    // and the typing path must not stack success toasts
    expect(callsTo(calls, "toast")).toEqual([]);
  });

  it("the debounced save still writes what was typed", async () => {
    const { w, $, state } = mount({ advanced: { localAI: {} } });
    await w.loadAdvancedSettings();

    const model = $("#adv-endpoint-model");
    model.value = "local-model";
    model.dispatchEvent(new w.Event("input"));
    await waitFor(() => state.config.advanced?.localAI?.customEndpoint?.model === "local-model");

    expect(state.config.advanced.localAI.customEndpoint.model).toBe("local-model");
  });

  it("a deliberate toggle still saves immediately with confirmation", async () => {
    const { w, $, calls, state } = mount({ advanced: { localAI: {} } });
    await w.loadAdvancedSettings();
    calls.length = 0;

    w.advToggleOllama($("#adv-ollama-toggle"));
    await waitFor(() => countOf(calls, "saveConfig") === 1);

    expect(countOf(calls, "saveConfig")).toBe(1);
    expect(toasted(calls, "Local AI settings saved")).toBe(true);
    expect(state.config.advanced.localAI.ollamaEnabled).toBe(true);
  });

  it("a failed debounced save is still reported (silence is only for success)", async () => {
    const { w, $, calls } = mount({ advanced: { localAI: {} } });
    await w.loadAdvancedSettings();
    w.YOY.saveConfig = async () => {
      throw new Error("disk full");
    };

    const key = $("#adv-endpoint-key");
    key.value = "sk-abc";
    key.dispatchEvent(new w.Event("input"));
    await waitFor(() => toasted(calls, "NOT saved"));

    expect(toasted(calls, "NOT saved")).toBe(true);
  });
});

describe("SET-09 — Advanced tab: Clear Chat History also clears the screen", () => {
  it("delegates to the canonical flow when it exists", async () => {
    const { w, calls } = mount(SAVED);
    let delegated = 0;
    w.clearChatHistory = () => {
      delegated += 1;
    };

    await w.advClearHistory();
    expect(delegated).toBe(1);
    expect(callsTo(calls, "clearChatHistory")).toEqual([]);
  });

  it("without the canonical helper it empties #messages itself", async () => {
    const { w, $, calls } = mount(SAVED);
    const box = w.document.createElement("div");
    box.id = "messages";
    box.innerHTML = "<div class='msg'>hello</div><div class='msg'>world</div>";
    w.document.body.appendChild(box);

    await w.advClearHistory();

    expect(countOf(calls, "clearChatHistory")).toBe(1);
    expect($("#messages").innerHTML).toBe("");
  });
});

describe("SET-09 — Advanced tab: every inline control resolves to a real handler", () => {
  it('each on*="adv…()" in the shipped markup is a function on window', () => {
    const { w } = mount(SAVED);
    const markup = advMarkup();
    const names = new Set();
    // adv* only: the same slice also carries closeConnectWizard(), which lives
    // in the connect-wizard module and is not loaded here.
    for (const m of markup.matchAll(/on(?:click|change|input)="(adv[A-Za-z0-9_$]*)\s*\(/g)) names.add(m[1]);
    expect(names.size).toBeGreaterThan(10);
    const missing = [...names].filter((n) => typeof w[n] !== "function");
    expect(missing).toEqual([]);
  });
});

describe("SET-09 — pins (survive a refactor that fakes the behaviour)", () => {
  it("the role select is wired and the loader restores it", () => {
    expect(HTML).toContain('id="adv-local-role" onchange="advSaveLocalSettings()"');
    expect(ADV_JS).toContain('set("adv-local-role", la.role || "primary");');
  });

  it("no keystroke handler is left pointing at the immediate save", () => {
    expect(HTML).not.toContain('oninput="advSaveLocalSettings()"');
    expect((HTML.match(/oninput="advScheduleLocalSave\(\)"/g) || []).length).toBe(3);
  });

  it("the dead version globals are gone", () => {
    const code = ADV_JS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toContain("YOY_APP_VERSION");
    expect(code).not.toContain("YOY?.appVersion");
    expect(code).toContain("await window.YOY?.getVersion?.()");
  });

  it("the picker rebuild keeps the current selection", () => {
    expect(ADV_JS).toContain("const keepModel = modelSel.value;");
    expect(ADV_JS).toContain("if (keepModel && models.includes(keepModel)) modelSel.value = keepModel;");
  });

  it("W66's loadConfig guard and W60's failure toast are untouched", () => {
    expect(ADV_JS).toContain("cfg = (await window.YOY?.loadConfig?.()) || {};");
    expect(ADV_JS).toContain("Local AI settings NOT saved");
    expect(ADV_JS).toContain("if (!silent) showToast(");
  });
});
