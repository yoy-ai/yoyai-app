// Regression: settings Display Language select must mirror the shipped i18n packs
// and name Chinese variants by SCRIPT (粵/繁/简), not by region flags (🇭🇰/🇹🇼/🇨🇳).
// Red on parent: parent shipped 14 options, region-flag labels, and 10 codes with no pack.
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const html = readFileSync(path.join(root, "src", "renderer", "index.html"), "utf8");
const packsDir = path.join(root, "src", "renderer", "i18n", "packs");

function selectBlock() {
  const m = html.match(/<select id="ui-language"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(m, "ui-language select exists");
  return m[1];
}

test("ui-language select offers exactly the shipped i18n pack codes", () => {
  const codes = readdirSync(packsDir)
    .filter((f) => f.endsWith(".js"))
    .map((f) => f.replace(/\.js$/, ""))
    .sort();
  const opts = [...selectBlock().matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(opts, codes, "select codes must equal pack codes exactly");
});

test("Chinese variants are named by script with glyph badges, no region flags", () => {
  const b = selectBlock();
  assert.ok(!/🇭🇰|🇹🇼|🇨🇳/.test(b), "no region flags in the language select");
  assert.match(b, /value="zh-HK">[^<]*粵[^<]*廣東話/);
  assert.match(b, /value="zh-TW">[^<]*繁[^<]*繁體中文/);
  assert.match(b, /value="zh-CN">[^<]*简[^<]*简体中文/);
});

test("wizard chips and settings select expose the identical code set", () => {
  const chips = [...html.matchAll(/obwPickLang\(this,'([^']+)'\)/g)].map((m) => m[1]).sort();
  const opts = [...selectBlock().matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(opts, chips, "settings select must be in lockstep with onboarding wizard");
});
