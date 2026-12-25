// A5 i18n:zh-hk-correction — regression test (red-first)
// RED on main: zh-HK pack contained simplified-exclusive chars in api_* block
// GREEN on fix/a5-zhhk-i18n-correction: all values use proper Traditional HK Chinese
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import vm from "vm";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACK_PATH = join(__dirname, "../../renderer/i18n/packs/zh-HK.js");
const EN_PATH = join(__dirname, "../../renderer/i18n/packs/en.js");

// Strictly unambiguous simplified-exclusive chars: every char here has a
// distinct Traditional form, so its presence in a zh-HK pack value is
// contamination by definition. Shared-form chars (件/硬/里 etc.) excluded.
const SIMP_EXCLUSIVE =
  "爱发说见时问过还来对们这吗语习边关开门电书长张无写账号级设备应现当盘验证记录删创编辑视试连错误败载确认识继续称态类间户码邮选择标组滤启检装复归导帮档馈报题详暂静测麦扬声摄头闭册单点击运营网络讯议访众云钩页键钮历钟铃灯环让贴转软驱钥锁银联绑换频宽带针队员图库听觉读馆显隐觉风预览结构参数优销实荐费额业专义仅么缀将欢";

function loadPackInto(sandbox, path, name) {
  vm.runInContext(readFileSync(path, "utf8"), sandbox, { filename: name });
  return sandbox;
}

function loadZhHk() {
  const sandbox = { TRANSLATIONS: {}, console };
  vm.createContext(sandbox);
  loadPackInto(sandbox, PACK_PATH, "zh-HK.js");
  return sandbox.TRANSLATIONS["zh-HK"];
}

function collectContaminatedKeys(obj) {
  const hits = [];
  const scan = (o, p = "") => {
    for (const [k, v] of Object.entries(o ?? {})) {
      const path = p ? p + "." + k : k;
      if (typeof v === "string") {
        for (const ch of v) if (SIMP_EXCLUSIVE.includes(ch)) hits.push(`${path}「${ch}」`);
      } else if (v && typeof v === "object") scan(v, path);
    }
  };
  scan(obj);
  return hits;
}

const zhHk = loadZhHk();

describe("A5 i18n:zh-hk-correction — pack purity", () => {
  it('pack registers under TRANSLATIONS["zh-HK"]', () => {
    expect(zhHk).toBeTruthy();
  });

  it("contains zero simplified-exclusive characters in any value", () => {
    const hits = collectContaminatedKeys(zhHk);
    expect(hits, `simplified-exclusive chars found: ${hits.slice(0, 10).join(", ")}`).toHaveLength(0);
  });

  it("key coverage stays complete vs en pack", () => {
    const sb = { TRANSLATIONS: {}, console };
    vm.createContext(sb);
    loadPackInto(sb, EN_PATH, "en.js");
    loadPackInto(sb, PACK_PATH, "zh-HK.js");
    const flat = (o, p = "") =>
      typeof o !== "object" || o === null ? [p] : Object.entries(o).flatMap(([k, v]) => flat(v, p ? p + "." + k : k));
    const ek = new Set(flat(sb.TRANSLATIONS.en));
    const zk = new Set(flat(sb.TRANSLATIONS["zh-HK"]));
    const missing = [...ek].filter((k) => !zk.has(k));
    expect(missing, `missing keys: ${missing.slice(0, 10).join(", ")}`).toHaveLength(0);
  });

  it("api_* block uses Traditional forms after correction", () => {
    // The originally contaminated keys must now carry Traditional/Cantonese text.
    const pack = JSON.stringify(zhHk);
    const checks = {
      api_key_placeholder: "貼上你嘅API key",
      api_key_name_placeholder: "幫佢改個名",
      api_provider_minimax: "編程利器",
      api_provider_anthropic: "擅長推理",
      api_provider_google: "免費額度",
      api_provider_azure: "企業用戶專用",
      api_provider_claude_direct: "高級推理",
      api_provider_ollama: "喺你部電腦",
      api_provider_lmstudio: "本地行AI",
      api_provider_custom: "自訂",
      api_dev_only_title: "只限開發者",
      api_dev_only_desc: "唔肯定",
      api_custom_endpoint: "端點",
      api_custom_header: "標頭",
      api_custom_prefix: "前綴",
      api_custom_model: "名稱",
      api_route_saved_keys: "儲存",
      api_best_allrounder_coding_analysis_handle: "編碼",
    };
    for (const [key, expected] of Object.entries(checks)) {
      const re = new RegExp(`"${key}":\\s*"[^"]*${expected}`);
      expect(re.test(pack), `${key} should contain "${expected}"`).toBe(true);
    }
  });
});
