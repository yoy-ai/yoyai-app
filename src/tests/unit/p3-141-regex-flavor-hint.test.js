/**
 * [P3-141 2026-10-31] `search_code` invalid pattern — two dialects, one blank error.
 *
 * Fleet rows (byte-for-byte, both zero-hint, SAME agent 10 s apart):
 *   2026-10-31T05:48:23.582Z Brian pattern `(?i)(credit|top-?up|proxy.?key|…)`
 *     -> Invalid pattern: Invalid regular expression: /(?i)(credit|…)/gi: Invalid group
 *   2026-10-31T05:48:33.927Z Brian pattern `*account*setup*`
 *     -> Invalid pattern: Invalid regular expression: … : Nothing to repeat
 *
 * The second row exists because the first one failed without a cause: the agent
 * concluded "regex is broken", switched to a glob, and failed again. Both
 * patterns are legal in other tools (ripgrep / shell globs); the tool compiles
 * with `new RegExp(pattern, 'gi')`.
 *
 * Behaviour locks:
 *  1. row A gets the inline-flag diagnosis: JS has no inline flags, `i` is
 *     already on, DELETE the prefix (and do not escape it)
 *  2. row B gets the glob diagnosis with the regex rewrite
 *  3. the original v8 message is still the FIRST thing in `error` (prefix stable)
 *  4. `(?:` / `(?=` / `(?<name>` / lookbehind are valid JS and never get blamed
 *     for being inline flags (unterminated-group cases stay untouched)
 *  5. Python named groups get their own one-line rewrite
 *  6. unknown compile errors keep the pre-P3-141 message exactly (no guessing)
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { regexPatternHint } = require(path.join(ROOT, "src/memory/regex-pattern-hint.js"));
const { ProjectIntelligence } = require(path.join(ROOT, "src/memory/project-intelligence.js"));

// ── Row A: PCRE inline flag ────────────────────────────────────────────────────
const ROW_A_PATTERN = "(?i)(credit|top-?up|proxy.?key|hosted.?key|bundled.?key|api.?quota)";

function v8Error(pattern) {
  try {
    new RegExp(pattern, "gi");
  } catch (e) {
    return e;
  }
  return null;
}

test("A1 — row A (byte-exact): `(?i)` is named as PCRE-only, and the `i` is already on", () => {
  const err = v8Error(ROW_A_PATTERN);
  assert.ok(err, "row A must still fail to compile (the fleet row depends on it)");
  assert.match(err.message, /Invalid group/);
  const h = regexPatternHint(ROW_A_PATTERN, err);
  assert.ok(h, "row A must get a diagnosis");
  assert.match(h, /\(\?i\)/);
  assert.match(h, /PCRE/);
  assert.match(h, /new RegExp\(pattern, 'gi'\)/);
  assert.match(h, /ALREADY on by default/);
  assert.match(h, /case-insensitivity is ALREADY/); // the sentence must stay grammatical
  assert.match(h, /DELETE the `\(\?i\)` prefix/);
  assert.match(h, /do not escape it/); // `\(?i\)` would match literal parens
  // and it must pre-empt the wrong next move seen 10 s later
  assert.match(h, /glob/);
});

test("A2 — `(?m)` / `(?im)` / `(?-i)` bare inline flags are all caught", () => {
  // NB `(?i:foo)` is NOT in this list: on V8 12.x+ (Node 23+) scoped
  // modifiers compile and never reach the hint — handled at the bottom, per runtime.
  for (const p of ["(?m)foo", "(?im)foo", "(?-i)foo"]) {
    const err = v8Error(p);
    assert.ok(err, `${p} should not compile`);
    const h = regexPatternHint(p, err);
    assert.ok(h && /PCRE/.test(h), `${p} must be diagnosed`);
  }
  // Scoped modifiers ((?i:foo)) are a V8 12.x+ feature (Node 23+). On an older runtime they do
  // NOT compile, and then the hint MUST fire — that is the contract, not "always compiles".
  // Asserting the Node version here made this test fail on the CI runner (Node 20/22) while
  // passing locally (Node 24). Assert the behaviour for whichever runtime we are on.
  const scopedErr = v8Error("(?i:foo)");
  if (scopedErr) {
    const h = regexPatternHint("(?i:foo)", scopedErr);
    assert.ok(h && /PCRE/.test(h), "a rejected scoped modifier must still be diagnosed");
  } else {
    // This runtime accepts scoped modifiers: it never reaches the hint, so there is nothing to assert.
    assert.ok(true, "scoped modifiers compile on this runtime");
  }
});

// ── Row B: glob ───────────────────────────────────────────────────────────────
test("B1 — row B (byte-exact): `*account*setup*` is named as a glob + rewritten", () => {
  const err = v8Error("*account*setup*");
  assert.ok(err, "row B must still fail to compile");
  assert.match(err.message, /Nothing to repeat/);
  const h = regexPatternHint("*account*setup*", err);
  assert.ok(h, "row B must get a diagnosis");
  assert.match(h, /GLOB, not a regex/);
  assert.match(h, /`\.\*account\.\*setup\.\*`/);
  assert.match(h, /no glob mode/);
  // it must NOT be told to delete an inline flag it never wrote
  assert.ok(!/inline flag in PCRE/.test(h), "glob row must not get the inline-flag text");
});

test("B2 — other leading-quantifier globs (`+x`, `?x`) are diagnosed; mid-pattern `a*` is not", () => {
  assert.ok(regexPatternHint("+x", v8Error("+x")));
  assert.ok(regexPatternHint("?x", v8Error("?x")));
  // `a**` also says "Nothing to repeat" but it is NOT a glob confusion
  const mid = v8Error("a**");
  assert.ok(mid);
  assert.strictEqual(regexPatternHint("a**", mid), null);
});

// ── dialect 3: Python named group ─────────────────────────────────────────────
test("C1 — `(?P<name>…)` (Python) is rewritten to `(?<name>…)`", () => {
  const h = regexPatternHint("(?P<year>\\d{4})", v8Error("(?P<year>\\d{4})"));
  assert.ok(h);
  assert.match(h, /Python\/PCRE/);
  assert.match(h, /\(\?<name>…\)/);
});

// ── negative controls: valid JS syntax must never be blamed ───────────────────
test("D1 — valid-JS group forms are never blamed, even when the pattern fails for another reason", () => {
  const cases = [
    "(?:foo", // unterminated NON-CAPTURING group — valid prefix, different bug
    "(?=foo", // lookahead, unterminated
    "(?<=foo", // lookbehind, unterminated
    "(?<name>foo", // JS named group, unterminated
  ];
  for (const p of cases) {
    const err = v8Error(p);
    assert.ok(err, `${p} should fail to compile`);
    assert.strictEqual(regexPatternHint(p, err), null, `${p} must not be blamed on inline flags`);
  }
});

test("D2 — unknown compile errors and clean compiles keep the old message (null hint)", () => {
  assert.strictEqual(regexPatternHint("[a-", v8Error("[a-")), null); // Invalid character class
  assert.strictEqual(regexPatternHint("(foo)bar)", v8Error("(foo)bar)")), null); // Unmatched ')'
  const ok = new RegExp(ROW_A_PATTERN.replace("(?i)", ""), "gi");
  assert.ok(ok instanceof RegExp);
  assert.strictEqual(regexPatternHint("credit|top-up", null), null);
});

// ── end-to-end through the real searchCode ───────────────────────────────────
test("E1 — searchCode returns the diagnosis, with the v8 message still first", async () => {
  const pi = new ProjectIntelligence();
  const dir = path.join(ROOT, "src", "memory");
  const res = await pi.searchCode(dir, ROW_A_PATTERN, {});
  assert.strictEqual(res.success, false);
  assert.ok(res.error.startsWith("Invalid pattern: Invalid regular expression:"), res.error);
  assert.ok(res.error.includes("💡 search_code:"), res.error);
  assert.match(res.error, /PCRE/);
});

test("E2 — the glob row through searchCode, and a clean pattern is unaffected", async () => {
  const pi = new ProjectIntelligence();
  const dir = path.join(ROOT, "src", "memory");
  const bad = await pi.searchCode(dir, "*account*setup*", {});
  assert.strictEqual(bad.success, false);
  assert.match(bad.error, /GLOB, not a regex/);

  const good = await pi.searchCode(dir, "regexPatternHint", { maxResults: 3 });
  assert.strictEqual(good.success, true);
  assert.ok(good.results && good.results.length > 0);
});
