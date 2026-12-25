// R156: i18n terminology glossary consistency guard.
//
// Owner of: src/renderer/i18n/glossary.js
// Why: the same English term was drifting into 3 spellings inside one pack
// (zh-HK had "API key" + "API 金鑰" + "API密鑰"), and 5 CJK packs shipped whole
// English UI sentences. Both defects are invisible to R17 (which only checks key
// coverage, not the wording).
//
// Invariants enforced here:
//   R156-GUARD-1  every locale named in the glossary exists as a pack
//   R156-GUARD-2  no pack contains a NON-canonical spelling of a tracked term
//   R156-GUARD-3  the canonical spelling is actually used in every locale
//   R156-GUARD-4  the CJK packs carry no English-sentence UI copy
//                 (allowlist = product names / cloud-console paths, see glossary)
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { test, expect } = globalThis;

const glossary = require("../../renderer/i18n/glossary.js");
const PACK_DIR = path.join(__dirname, "../../renderer/i18n/packs");

function loadPacks() {
  const ctx = vm.createContext({});
  vm.runInContext("globalThis.TRANSLATIONS = {};", ctx);
  const files = ["en.js"].concat(
    fs
      .readdirSync(PACK_DIR)
      .filter((f) => f.endsWith(".js") && f !== "en.js")
      .sort(),
  );
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  }
  return vm.runInContext("globalThis.TRANSLATIONS", ctx);
}

const T = loadPacks();
const values = (lang) => Object.values(T[lang] || {}).map((v) => String(v || ""));

test("R156-GUARD-1: every glossary locale has a pack", () => {
  const missing = glossary.LOCALES.filter(
    (l) => !fs.existsSync(path.join(PACK_DIR, l + ".js")) || !T[l],
  );
  expect(missing).toEqual([]);
});

test("R156-GUARD-2: no pack uses a non-canonical spelling of a tracked term", () => {
  const violations = [];
  for (const [termId, term] of Object.entries(glossary.TERMS)) {
    for (const lang of glossary.LOCALES) {
      const canonical = term.canonical[lang] || term.canonical.en;
      for (const bad of term.forbidden) {
        if (bad === canonical) continue;
        const hits = values(lang).filter((v) => v.includes(bad)).length;
        if (hits > 0) violations.push(`${termId} ${lang}: "${bad}" x${hits} (want "${canonical}")`);
      }
    }
  }
  expect(violations).toEqual([]);
});

test("R156-GUARD-3: the canonical spelling is actually used in every locale", () => {
  const missing = [];
  for (const [termId, term] of Object.entries(glossary.TERMS)) {
    for (const lang of glossary.LOCALES) {
      const canonical = term.canonical[lang] || term.canonical.en;
      const hits = values(lang).filter((v) => v.includes(canonical)).length;
      if (hits === 0) missing.push(`${termId} ${lang}: "${canonical}" not found`);
    }
  }
  expect(missing).toEqual([]);
});

test("R156-GUARD-4: CJK packs carry no English-sentence UI copy", () => {
  const allow = new Set(glossary.ENGLISH_LEAK_ALLOW);
  const isSentence = (v) =>
    v.length >= 22 &&
    /\s/.test(v) &&
    v.trim().split(/\s+/).length >= 4 &&
    !/^https?:\/\//i.test(v) &&
    !/[=;{}<>]/.test(v) &&
    /[a-z]{3,}/.test(v);

  const leaks = [];
  for (const lang of glossary.CJK_PACKS) {
    for (const [k, raw] of Object.entries(T[lang] || {})) {
      const v = String(raw || "");
      if (!v || allow.has(k)) continue;
      if (v === T.en[k] && isSentence(v)) leaks.push(`${lang}.${k}: ${v.slice(0, 60)}`);
    }
  }
  expect(leaks).toEqual([]);
});
