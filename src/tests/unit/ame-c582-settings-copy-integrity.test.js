// AME p23 SET-12 (C582) — Settings copy-integrity guard.
//
// Sweep finding: the Settings surface rendered machine-generated junk as if it were
// translated copy — 899 values across 18 packs were either the i18n key echoed back
// ("per_ukrainian"), a snake_case mash of it ("alamat_email_anda"), a technical id with
// its punctuation stripped ("llama318b" for "llama3.1:8b"), or a translated sentence cut
// mid-word ("Les propres outils intégrés de YOY (diagrammes, docum"). Italian packs also
// carried a leaked "qualsiasi " prefix from the machine pass, and the EN heading
// h_routing shipped with a leading space.
//
// Everything below is derived from the packs themselves — no hardcoded copy except the
// four pinned regressions at the end, so the guard keeps working as packs evolve.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { test, expect } = globalThis;

const ROOT = path.join(__dirname, "../../");
const RENDERER = path.join(ROOT, "renderer");

// Files that draw the nine Settings tabs (account, API, security, personality,
// connect, channels, AI assistant, skills/MCP, advanced) plus the tab host markup.
const SETTINGS_SURFACE = [
  "index.html",
  "js/settings-loaders.js",
  "js/account.js",
  "js/account-profile.js",
  "js/account-billing.js",
  "js/account-signin-methods.js",
  "js/account-email-link.js",
  "js/social-signin.js",
  "js/api-keys.js",
  "js/api-keys-models.js",
  "js/api-keys-health.js",
  "js/api-key-validator.js",
  "js/security-safety.js",
  "js/personality-settings.js",
  "js/personality-profiles.js",
  "js/connect-tab.js",
  "js/connect-cards.js",
  "js/connect-render.js",
  "js/connect-generic.js",
  "js/connect-details.js",
  "js/connect-tail.js",
  "js/connect-capability.js",
  "js/connect-oauth.js",
  "js/connect-oauth-test.js",
  "js/connect-email-wizard.js",
  "js/connect-email-memory.js",
  "js/channel-device.js",
  "js/channel-functions.js",
  "js/channel-save-functions.js",
  "js/channel-tools-integrations-enhancements.js",
  "js/channel-tools-integrations.js",
  "js/channel-parity-notice.js",
  "js/ai-assistant-tab.js",
  "js/skills-mcp.js",
  "js/capabilities-skills.js",
  "js/advanced-tab.js",
  "js/local-ai-setup.js",
  "js/knowledge-settings.js",
  "js/enhancement-stt-settings.js",
  "js/extensions-tab.js",
  "js/export-import.js",
  "js/backup-restore.js",
  "js/hardware-mlx.js",
  "js/voice-picker.js",
];

function loadTranslations() {
  const vmMod = require("vm");
  const packDir = path.join(RENDERER, "i18n/packs");
  const ctx = vmMod.createContext({});
  for (const f of ["en.js"].concat(
    fs
      .readdirSync(packDir)
      .filter((f) => f.endsWith(".js") && f !== "en.js")
      .sort(),
  )) {
    vmMod.runInContext(fs.readFileSync(path.join(packDir, f), "utf8"), ctx, { filename: f });
  }
  return vmMod.runInContext("TRANSLATIONS", ctx);
}

function settingsKeys() {
  const keys = new Set();
  for (const rel of SETTINGS_SURFACE) {
    const abs = path.join(RENDERER, rel);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, "utf8");
    for (const m of src.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\b(?:t|tr|i18n|__t|translate)\(\s*['"]([a-zA-Z][\w.-]*)['"]/g)) keys.add(m[1]);
  }
  return keys;
}

const T = loadTranslations();
const EN = T.en || {};
const KEYS = settingsKeys();
const LANGS = Object.keys(T).filter((L) => L !== "en");

const norm = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[_.\s\-—·:]/g, "");
const alnum = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const isPlaceholderKey = (k) => /_ph_/.test(k);

// Walk every settings key in every pack, collecting {lang, key, value} where the value
// is real copy (non-empty) so each assertion can report a precise offender list.
function eachValue(fn) {
  for (const L of LANGS) {
    const pack = T[L] || {};
    for (const k of KEYS) {
      const v = pack[k];
      if (typeof v !== "string" || !v.trim()) continue;
      fn(L, k, v);
    }
  }
}

test("C582-1: no translated value on the Settings surface echoes its own i18n key", () => {
  const bad = [];
  eachValue((L, k, v) => {
    if (/\s/.test(v) || /[.@/:\\]/.test(v)) return; // sentence/brand values are fine
    if (norm(v) === norm(k)) bad.push(`${L}.${k} = ${JSON.stringify(v)}`);
  });
  expect(bad).toEqual([]);
});

test("C582-2: no snake_case key mash is rendered as copy", () => {
  const bad = [];
  eachValue((L, k, v) => {
    if (/\s/.test(v.trim()) || /[.@/:\\]/.test(v)) return;
    if ((v.match(/_/g) || []).length >= 3) bad.push(`${L}.${k} = ${JSON.stringify(v)}`);
  });
  expect(bad).toEqual([]);
});

test("C582-3: technical identifiers keep their punctuation (model tags, sample ids)", () => {
  const bad = [];
  eachValue((L, k, v) => {
    const e = EN[k];
    if (typeof e !== "string" || !e || isPlaceholderKey(k)) return;
    if (v === e || /\s/.test(v) || !/^[\x20-\x7E]+$/.test(v)) return;
    if (v.length < 6) return; // "Tip:" / "Type:" style labels are shorter by design
    if (!/[:.]/.test(e)) return;
    if (/[\-:,.()/]/.test(v)) return;
    if (alnum(v) === alnum(e)) bad.push(`${L}.${k} = ${JSON.stringify(v)} (en ${JSON.stringify(e)})`);
  });
  expect(bad).toEqual([]);
});

test('C582-4: language/country labels never leak the "per_" key prefix', () => {
  const bad = [];
  eachValue((L, k, v) => {
    if (!k.startsWith("per_")) return;
    if (/^per[ _]/i.test(v)) bad.push(`${L}.${k} = ${JSON.stringify(v)}`);
  });
  expect(bad).toEqual([]);
});

test('C582-5: no machine-pass "qualsiasi" prefix survives in Italian copy', () => {
  const bad = [];
  eachValue((L, k, v) => {
    if (L !== "it") return;
    if (/^qualsiasi\s/i.test(v) && !/^any\b/i.test(EN[k] || "")) bad.push(`it.${k} = ${JSON.stringify(v)}`);
  });
  expect(bad).toEqual([]);
});

test("C582-6: no settings sentence is cut mid-word relative to its English original", () => {
  const bad = [];
  eachValue((L, k, v) => {
    const e = EN[k];
    if (typeof e !== "string" || !e) return;
    if (v.length >= e.length || !e.startsWith(v)) return;
    // Only finished sentences are in scope: single tokens are usually legitimate
    // abbreviations ("Profil" for "Profile") and one- or two-letter words are words.
    if (!/\s/.test(v.trim())) return;
    const lastToken = v.trim().split(/\s+/).pop() || "";
    if (lastToken.length < 3) return;
    const rest = e.slice(v.length);
    if (/^(?:s|es)\b/.test(rest)) return; // plural agreement is a translation choice, not a cut
    if (/[A-Za-z0-9]/.test(e[v.length] || "")) bad.push(`${L}.${k} = ${JSON.stringify(v)} (en ${JSON.stringify(e)})`);
  });
  expect(bad).toEqual([]);
});

test("C582-7: no settings string ends on an open bracket or a dangling list comma", () => {
  const bad = [];
  eachValue((L, k, v) => {
    const t = v.trim();
    const e = String(EN[k] || "").trim();
    // A trailing comma is only broken when English closes or continues the phrase.
    if (/, $|,$/.test(v) && !/,\s*$/.test(e) && /[.!?…]$/.test(e)) bad.push(`${L}.${k} = ${JSON.stringify(v)}`);
    if (/[(\[{]$/.test(t)) bad.push(`${L}.${k} = ${JSON.stringify(v)} (open bracket)`);
  });
  expect(bad).toEqual([]);
});

test("C582-8: no copy ships with stray leading/trailing whitespace", () => {
  const bad = [];
  eachValue((L, k, v) => {
    if (v !== v.trim()) bad.push(`${L}.${k} = ${JSON.stringify(v)}`);
  });
  for (const [k, v] of Object.entries(EN)) {
    if (typeof v === "string" && v !== v.trim()) bad.push(`en.${k} = ${JSON.stringify(v)}`);
  }
  expect(bad).toEqual([]);
});

test("C582-9: no unclosed {placeholder} in settings copy", () => {
  const bad = [];
  eachValue((L, k, v) => {
    if (/\{[^}]*$/.test(v)) bad.push(`${L}.${k} = ${JSON.stringify(v)}`);
  });
  expect(bad).toEqual([]);
});

test("C582-10: pinned regressions stay fixed", () => {
  // The identical sample client id in the Connect > Google OAuth field must be a
  // usable value in every language, not a truncated domain.
  for (const L of Object.keys(T)) {
    const v = T[L].rt_ph_123456789appsgoogleusercontent;
    if (typeof v !== "string") continue;
    expect(v.endsWith(".googleusercontent.com"), `${L}: ${JSON.stringify(v)}`).toBe(true);
  }
  // WeChat blurb: the vendor name is Tencent, never the truncated "Tence".
  for (const L of Object.keys(T)) {
    const v = T[L].any_connect_your_personal_wechat_via_tence;
    if (typeof v !== "string") continue;
    expect(/\bTence\b/.test(v), `${L}: ${JSON.stringify(v)}`).toBe(false);
    // Localised vendor names (텐센트) are fine; Latin-script copy must spell it out.
    if (/^[\x20-\x7E]+$/.test(v)) expect(v).toContain("Tencent");
  }
  // Zhipu endpoint copy must never ship a half-typed host.
  for (const L of Object.keys(T)) {
    const v = T[L].api_zhipu_bigmodel_openbigmodelcn_china_re;
    if (typeof v !== "string") continue;
    expect(v.trim().endsWith("open.bi"), `${L}: ${JSON.stringify(v)}`).toBe(false);
  }
  // The routing heading is a label, not a space-prefixed string.
  expect(EN.h_routing).toBe("Priority & Fallback");
});
