// i18n-no-dead-tab-pointer.test.js — no locale may name a Settings tab that doesn't exist.
//
// WHY (2026-11-28, audit D1 / backlog 9.0): the app's Settings tab is labelled "🔑 API"
// (en.js tab_api) and there is no "API Keys" tab. English copy was fixed first (#4740/#4741),
// then ONE locale (zh-HK, #4746) — and the two biggest Chinese packs, zh-CN and zh-TW, were
// still telling users "设置 → API Keys" / "設定 → API Keys" hours later.
//
// That is the recurring failure this pin exists to stop: fixing the class one file at a time
// and calling it done. The rule is per-locale and mechanical, so a new pack cannot arrive
// pre-broken and no fix can be "complete" while a sibling still points at a dead tab.
//
// INVARIANT: in every pack, any guidance string that points at a tab with an arrow
// (→ / -> / ⇒) must not name "API Keys", and must name the tab label that locale ships
// (tab_api), emoji stripped.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PACKS = join(ROOT, "src/renderer/i18n/packs");
const files = readdirSync(PACKS).filter((f) => f.endsWith(".js"));

const stripEmoji = (s) => s.replace(/[^\p{L}\p{N} ]/gu, "").trim();

/** Every pack's declared api-tab label, so the assertion uses what ships. */
const labels = new Map();
for (const f of files) {
  const src = readFileSync(join(PACKS, f), "utf8");
  const m = src.match(/tab_api:\s*"([^"]+)"/);
  if (m) labels.set(f, stripEmoji(m[1]));
}

describe("i18n: no pack points users at a dead Settings tab", () => {
  it("D0: every pack declares its own api-tab label", () => {
    expect(labels.size).toBeGreaterThan(0);
    for (const [f, label] of labels) {
      expect(label.length, `${f} tab_api must name the tab`).toBeGreaterThan(0);
    }
  });

  it("D1: no pack names an 'API Keys' tab in any guidance string", () => {
    const offenders = [];
    for (const f of files) {
      const src = readFileSync(join(PACKS, f), "utf8");
      // a tab pointer is "<something> → <tab>"; "API Keys" as a *concept* (e.g. "add your API
      // keys") stays legal — only the tab-name usage is dead.
      const re = /(?:→|->|⇒)[^"'\\n]{0,40}?API[\s-]?Keys/giu;
      if (re.test(src)) offenders.push(f);
    }
    expect(offenders, `packs naming a nonexistent 'API Keys' tab: ${offenders.join(", ")}`).toEqual([]);
  });

  it("D1b: no pack points at a LOCALIZED 'API keys' tab (ja/ko/ru/uk class)", () => {
    // 2026-11-28: D1 only caught the English phrase. The same dead tab is named
    // "APIキー" (ja), "API 키" (ko), "API-ключ" (ru), "API-ключі" (uk) — all four packs ship
    // tab_api = "🔑 API", so every one of those pointers is wrong. Matching "API" followed by a
    // keys-word (in any shipped locale) after an arrow catches the family without flagging
    // arrows that legitimately point at wizards, external consoles, or other tabs.
    const keysWord =
      /API[\s\u2010\u2011-]{0,2}(?:Keys?|Schl\u00fcssel|Schluessel|sleutels?|kunci|cl\u00e9s|claves|chiavi|chaves?|kh[oó]a|klucze?|kl[íi][čc]e|klju[čc]e|anahtar|\u03ba\u03bb\u03b5\u03b9\u03b4|\u05de\u05e4\u05ea\u05d7|\u30ad\u30fc|\u043a\u043b\u044e\u0447|\u9375|\u952e|\ud0a4|\u0e04\u0e35\u0e22)/iu;
    const offenders = [];
    for (const f of files) {
      const src = readFileSync(join(PACKS, f), "utf8");
      const re = /(?:\u2192|->|\u21d2)([^"'\n]{0,30})/gu;
      let m;
      while ((m = re.exec(src)) !== null) {
        if (keysWord.test(m[1])) offenders.push(`${f}: ${m[0].trim().slice(0, 40)}`);
      }
    }
    expect(offenders, `localized dead-tab pointers -> ${offenders.join(" | ")}`).toEqual([]);
  });

  it("D2: the first-run prereq in every pack names that locale's real tab", () => {
    const bad = [];
    for (const f of files) {
      const src = readFileSync(join(PACKS, f), "utf8");
      const m = src.match(/chat_welcome_prereq:\s*"([^"]*)"/);
      if (!m) continue; // D2b elsewhere owns "no pack left blank"
      const text = m[1];
      if (!/(?:→|->|⇒)/.test(text)) continue; // no tab named at all — nothing to check
      const label = labels.get(f);
      if (!label) continue;
      if (!text.includes(label)) bad.push({ f, text: text.slice(0, 80) });
    }
    expect(bad, `prereq must name the shipped tab label: ${JSON.stringify(bad)}`).toEqual([]);
  });

  it("D1c: no pack names an 'API Keys' tab via a tab-word without an arrow (fil escape)", () => {
    // 2026-11-28: fil.js:1915 escaped D1 AND D1b because it names the dead tab with NO arrow:
    // 'sa tab na "API Keys"'. A tab-word adjacent to an 'API keys' name is naming a tab, arrow
    // or not. Legit concept labels (acc_your_api_keys, api_api_keys_priority_order) never put a
    // tab-word right beside the keys phrase.
    //
    // 2026-11-28 22:05 — the first version only knew the English/Dutch tab-words (`tab`,
    // `tabblad`), so ‘分頁「API Keys」’, ‘タブ「API Keys」’, ‘탭 “API Keys”’, ‘вкладка «API Keys»’ would
    // all have sailed through: the exact same blind spot (an English-only vocabulary) that made
    // this class need six sweeps. Tab-word AND keys-word are now both multilingual, and the two
    // must be ADJACENT (≤ 12 chars apart) so correct copy like "add API keys in the API tab"
    // cannot trip it.
    // [^\p{L}] guards instead of \b: JS \b is ASCII-only, so \b never fires before Cyrillic /
    // CJK, which is how «вкладка “API ключей”» slipped past the first two attempts.
    const TAB_WORD =
      /(?:^|[^\p{L}])(tab\w*|分頁|標籤|标签|タブ|탭|pesta[ñn]a|onglet|scheda|separador|aba|вкладк\w*|вкладц\w*|\u0e41\u0e17\u0e47\u0e1a|\u062a\u0628\u0648\u064a\u0628|\u05db\u05e8\u05d8\u05d9\u05e1\u05d9\u05d9\u05d4|sekme\w*|karta|kart[ıi])/iu;
    const KEYS_WORD =
      /API[\s\u2010\u2011-]{0,2}(?:Keys?|Schl\u00fcssel|Schluessel|sleutels?|kunci|cl\u00e9s|claves|chiavi|chaves?|kh[oó]a|klucze?|kl[\u00edi][\u010dc]e|klju[\u010d]e|anahtar|\u03ba\u03bb\u03b5\u03b9\u03b4|\u05de\u05e4\u05ea\u05d7|\u30ad\u30fc|\u043a\u043b\u044e\u0447|\u9375|\u952e|\ud0a4|\u0e04\u0e35\u0e22)/iu;
    const offenders = [];
    for (const f of files) {
      const src = readFileSync(join(PACKS, f), "utf8");
      src.split("\n").forEach((line, i) => {
        // Collect EVERY match, not just the first: a line like
        //   rt_drag_keys_updown_in_the_api_keys_tab_t: "… на вкладке API ключей."
        // has "tab" inside the JS key NAME, and taking only the first tab-word made the real
        // Cyrillic "вкладке" invisible (48 chars away from the wrong match).
        const tabs = [];
        const keys = [];
        const tRe = new RegExp(TAB_WORD.source, "giu");
        const kRe = new RegExp(KEYS_WORD.source, "giu");
        let m;
        while ((m = tRe.exec(line)) !== null) tabs.push([m.index, m.index + m[0].length]);
        while ((m = kRe.exec(line)) !== null) keys.push([m.index, m.index + m[0].length]);
        outer: for (const [ts, te] of tabs) {
          for (const [ks, ke] of keys) {
            const gap = Math.min(Math.abs(ks - te), Math.abs(ts - ke));
            if (gap <= 12) {
              offenders.push(`${f}:${i + 1} ${line.trim().slice(0, 60)}`);
              break outer;
            }
          }
        }
      });
    }
    expect(offenders, `tab-word + 'API keys' dead-tab pointers -> ${offenders.join(" | ")}`).toEqual([]);
  });
});
