import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// W233 / P9-3 D5d — "zero sites needing attention" becomes a permanent invariant.
//
// W231 (D5b) built the instrument. W232 (D5c) drove GUARDED_WIDE to 0. Both left
//   3 MEDIUM sites behind, and they were the mildest-looking ones in the file:
//     L5512/5513/5514 inside `saveChatSettings`
//     7 bare `localStorage.setItem` calls sharing ONE enclosing try block.
//   `harm` was not "risk" (skippedRisk read 0 for all three) — it was `stmtsAfter`
//   (6 / 5 / 4 > 3). Which is the whole point: a full store throws on the FIRST
//   write, the catch swallows it, and the remaining SIX keys are never attempted.
//   The user's voice language persists; text size, mic toggle and AI response
//   language silently do not — and the sheet still claims the settings were saved.
//   A settings sheet that lies is how a user re-saves the same setting forever.
//
// The fix is structural, not cosmetic: `_lsSet` cannot throw (it returns false),
//   so the seven writes become seven INDEPENDENT guarded outcomes. No write can
//   erase another write's result, and the failure count is surfaced in the toast
//   instead of being swallowed by an empty catch.
//
// What this file pins:
//   (1) METRIC   — live chat.js: zero sites with severity !== 'OK'.
//   (2) CAUSE    — `saveChatSettings` contains no `localStorage.*` write and no
//                  enclosing try; all 7 keys go through `_lsSet`.
//   (3) NO LOSS  — exactly 7 `_lsSet` calls, and all 7 key names still present.
//                  A refactor that drops a key is the one regression a "0 MEDIUM"
//                  number cannot see.
//   (4) TEETH    — the pre-D5d shape (one try, 7 writes) still reports MEDIUM when
//                  fed to the same instrument. If that assertion ever goes quiet,
//                  the 0 in (1) is worthless.
//   (5) HONESTY  — the success toast is conditional, not unconditional.
//
// LESSON BAKED IN (W233, cost me 3 reds): every source-shape assertion here runs
//   on `codeOnly()`, because v1 assertions scanned RAW source and matched the
//   words "try{" and "Settings saved" inside THIS file's own explanatory comments.
//   A test that can be broken by prose is measuring prose.

const REPO = path.resolve(__dirname, "../../..");
const TOOL = path.join(REPO, "scripts/chat-link-rig/ls-write-guard-audit.js");
const LIVE_CHAT = path.join(REPO, "deploy/chat-web/chat.js");

function audit(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w233-"));
  const file = path.join(dir, "input.js");
  fs.writeFileSync(file, source);
  const out = path.join(dir, "report.json");
  const r = spawnSync(process.execPath, [TOOL, "--file", file, "--out", out, "--quiet"], {
    timeout: 120000,
    cwd: REPO,
    encoding: "utf8",
  });
  const report = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : null;
  return { status: r.status, stderr: r.stderr, report };
}

// Remove block comments and full-line // comments so assertions measure CODE.
// Line-based on purpose: chat.js has inline comments we want to keep (they carry
// no assertion vocabulary) and full-line comment prose we must not measure.
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");
}

function fnBody() {
  const src = codeOnly(fs.readFileSync(LIVE_CHAT, "utf8"));
  const start = src.indexOf("window.saveChatSettings = function()");
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf("\n};", start);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

function badSites(report) {
  return report.sites.filter((s) => s.severity !== "OK");
}

// Single owner for the settings vocabulary. BEFORE, AFTER and the "no key was
// lost" assertion all read THIS table, so a key can no longer be added to one
// shape and forgotten in another. That drift was real: an 8th key appended to
// AFTER with the assertion loop still iterating 7 stayed green.
const SETTINGS_KEYS = [
  { key: "yoy-speech-lang", before: "lang", after: "'en-US'" },
  { key: "YOY-speech-lang-primary", before: "lang", after: "'en-US'" },
  { key: "yoy-voice-gender", before: "gender", after: "'auto'" },
  { key: "yoy-text-size", before: "size", after: "'medium'" },
  { key: "yoy-mic-enabled", before: "micOn ? '1' : '0'", after: "'0'" },
  { key: "yoy-mic-lang", before: "micLang", after: "'en-US'" },
  { key: "yoy-ai-response-lang", before: "aiLang", after: "'auto'" },
];

// The exact PRE-D5d shape (re-indented to 2 spaces): seven bare writes sharing
// one try block, followed by the apply/toast lines that used to be reachable.
const BEFORE = `window.saveChatSettings = function() {
  const lang = 'en-US';
  const gender = 'auto';
  const size = 'medium';
  const micOn = false;
  const micLang = lang;
  const aiLang = 'auto';
  try {
${SETTINGS_KEYS.map(({ key, before }) => `    localStorage.setItem('${key}', ${before});`).join("\n")}
  } catch(e) {}
  applyChatTextSize(size);
  applyMicSetting(micOn);
  closeChatSettings();
  showToastChat('saved');
};
`;

// The POST-D5d shape: seven independent guarded outcomes, counted not swallowed.
const AFTER = `window.saveChatSettings = function() {
  let _csFailed = 0;
${SETTINGS_KEYS.map(({ key, after }) => `  if (!_lsSet('${key}', ${after})) _csFailed++;`).join("\n")}
  applyChatTextSize('medium');
  applyMicSetting(false);
  closeChatSettings();
  if (_csFailed) showToastChat('degraded');
};
`;

describe("W233 / D5d — one failing write may not skip six settings", () => {
  it("the pre-D5d shape really was MEDIUM (the instrument bites)", () => {
    const { report, status } = audit(BEFORE);
    expect(status).toBe(0); // MEDIUM must not be exit 1; only CRITICAL is fatal
    expect(report).not.toBeNull();

    // derive expected line numbers from the fixture itself — never hardcode them
    // (v1 hardcoded [12,13,14] and was off by two; the fixture is the source of truth)
    const lines = BEFORE.split("\n");
    const writeLines = lines.map((l, i) => (/localStorage\.setItem\(/.test(l) ? i + 1 : 0)).filter(Boolean);
    expect(writeLines.length).toBe(SETTINGS_KEYS.length);

    const bad = badSites(report);
    // the first three writes carry 6/5/4 statements behind them -> harm -> MEDIUM
    expect(bad.map((s) => s.line)).toEqual(writeLines.slice(0, 3));
    for (const s of bad) {
      expect(s.verdict).toBe("GUARDED_NARROW");
      expect(s.severity).toBe("MEDIUM");
      // the tell: nothing "risky" follows, only volume. Volume alone is enough harm.
      expect(s.skippedRisk).toBe(0);
      expect(s.stmtsAfter).toBeGreaterThan(3);
    }
  });

  it("the post-D5d shape reports zero sites needing attention", () => {
    const { report } = audit(AFTER);
    expect(report).not.toBeNull();
    expect(report.sites.length).toBe(0); // `_lsSet` is a helper; no bare write remains
    expect(badSites(report)).toEqual([]);
  });

  it("LIVE chat.js has zero sites needing attention (the invariant)", () => {
    const src = fs.readFileSync(LIVE_CHAT, "utf8");
    const { report } = audit(src);
    expect(report).not.toBeNull();
    // non-vacuity: the tool must actually have parsed a real bundle
    expect(report.sites.length).toBeGreaterThanOrEqual(25);
    expect(badSites(report)).toEqual([]);
    expect(Number(report.summary?.critical ?? 0)).toBe(0);
    expect(Number(report.summary?.high ?? 0)).toBe(0);
  });

  it("saveChatSettings writes through the accessor only — no bare localStorage, no enclosing try", () => {
    const body = fnBody();
    expect(body).not.toMatch(/localStorage\.(setItem|removeItem|clear)\(/);
    // the fix is ISOLATION, not a bigger try: an enclosing try would re-couple them
    expect(body).not.toMatch(/\btry\s*\{/);
    expect(body).not.toMatch(/catch\s*\(\s*e\s*\)\s*\{\s*\}/); // no silent swallow
  });

  it(`no settings key was lost in the refactor (${SETTINGS_KEYS.length} writes, ${SETTINGS_KEYS.length} named keys)`, () => {
    const body = fnBody();
    expect((body.match(/_lsSet\(/g) || []).length).toBe(SETTINGS_KEYS.length);

    for (const { key } of SETTINGS_KEYS) {
      expect(body).toContain(`_lsSet('${key}'`);
    }
    // the loop can no longer silently iterate fewer keys than the table owns
    expect(SETTINGS_KEYS.length).toBe(7);
  });

  it("every write's outcome is counted, and the success toast is conditional", () => {
    const body = fnBody();
    expect(body).toMatch(/let\s+_csFailed\s*=\s*0/);
    const guarded = body.match(/if\s*\(\s*!_lsSet\([^)]*\)\s*\)\s*_csFailed\+\+/g) || [];
    expect(guarded.length).toBe(SETTINGS_KEYS.length);

    // the "saved" claim must sit behind the failure check, never unconditionally
    const failIdx = body.indexOf("if (_csFailed)");
    const savedIdx = body.indexOf("Settings saved");
    expect(failIdx).toBeGreaterThan(-1);
    expect(savedIdx).toBeGreaterThan(failIdx);
    expect(body.indexOf("device storage is full")).toBeLessThan(savedIdx);
  });

  it("the apply-side effects are never gated on persistence", () => {
    const body = fnBody();
    const lastWrite = body.lastIndexOf("_lsSet(");
    for (const call of ["_applyChatTextSize(size)", "_applyMicSetting(micOn)", "closeChatSettings()"]) {
      const i = body.indexOf(call);
      expect(i).toBeGreaterThan(lastWrite); // runs after all writes, unconditional
    }
  });
});
