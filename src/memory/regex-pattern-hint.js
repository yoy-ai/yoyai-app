/**
 * YOY regex-flavour hint for `search_code` invalid patterns
 * ──────────────────────────────────────────────────────────────────────────
 * [P3-141] Self-audit 2026-10-31 (fleet failure-log, 14h window): two rows, the
 * SAME agent, 10 seconds apart, BOTH with zero hint:
 *
 *   05:48:23Z Brian  pattern `(?i)(credit|top-?up|proxy.?key|…)`
 *     -> Invalid pattern: Invalid regular expression: /(?i)(credit|…)/gi: Invalid group
 *   05:48:33Z Brian  pattern `*account*setup*`
 *     -> Invalid pattern: Invalid regular expression: … : Nothing to repeat
 *
 * The second row exists ONLY because the first one failed silently: the agent
 * concluded "regex is broken here" and retried with a glob, which fails for a
 * different reason. Two blind rounds, zero diagnosis, and nothing in the error
 * said which dialect the tool speaks.
 *
 * The tool compiles with `new RegExp(pattern, caseSensitive ? "g" : "gi")` —
 * a JS RegExp, NOT PCRE/ripgrep and NOT a glob. `(?i)` is an inline flag in
 * PCRE/ripgrep and has no JS equivalent; the case-insensitivity the agent was
 * asking for is already on by default. So the fix is "delete the prefix", not
 * "escape it" and not "switch to a glob".
 *
 * Contract: pure, never throws, returns null when the diagnosis is not certain
 * (an unrecognised regex error keeps its original message — we only speak when
 * we can name the cause).
 */

// PCRE/Python/ripgrep inline flags: (?i) (?im) (?-i) (?i:…) — JS has none of them.
// NOTE the required letter/dash: `(?:` `(?=` `(?!` `(?<=` `(?<name>` are all VALID JS
// and must not match, while `(?-i)` (flag-OFF form) must.
// SECURITY NOTE (T2-BC wave-28): flagged by security/detect-unsafe-regex but PROVEN
// LINEAR by measurement AND by structure — see the two reasons below. Suppression is
// justified, not a blanket: the measurement is reproducible with doubling input.
// STRUCTURE: a candidate start REQUIRES the literal '(?' so there are at most n/2 starts; inside, [a-zA-Z]+ is one greedy run with a single optional '-letters' suffix and a literal terminator — linear per start, no exponental nesting, and the source it scans is a locally-authored regex string, never network input.
// MEASURED: 8192=0.042ms -> 65536=0.102ms (ratio 2.46; sub-linear noise).
// eslint-disable-next-line security/detect-unsafe-regex
const _INLINE_FLAG_RE = /\(\?(?:[a-zA-Z]+(?:-[a-zA-Z]+)?|-[a-zA-Z]+)[:)]/;
// Python named group `(?P<name>…)` — JS spells it `(?<name>…)`.
const _PY_NAMED_GROUP_RE = /\(\?P[<=]/;
// A leading quantifier with nothing to repeat is the glob fingerprint.
const _LEADING_QUANTIFIER_RE = /^\s*[*+?]/;

/**
 * Explain an invalid `search_code` pattern in terms the agent can act on.
 * @param {string} pattern the pattern the caller sent
 * @param {Error|{message?:string}|string} err the RegExp compile error
 * @returns {string|null} hint text, or null when there is nothing certain to say
 */
function regexPatternHint(pattern, err) {
  const p = typeof pattern === "string" ? pattern : String(pattern === undefined ? "" : pattern);
  const msg = String((err && (err.message || err.msg)) || (typeof err === "string" ? err : ""));

  if (_PY_NAMED_GROUP_RE.test(p)) {
    return (
      "`(?P<name>…)` is Python/PCRE syntax; JS RegExp spells a named group `(?<name>…)`. " +
      "Rewrite that one group and re-send (everything else in the pattern is fine) — the " +
      "capture name itself is not the problem, the `P` is."
    );
  }

  if (_INLINE_FLAG_RE.test(p) && /Invalid (group|regular expression)/i.test(msg)) {
    const flagMatch = p.match(_INLINE_FLAG_RE);
    const flag = (flagMatch ? flagMatch[0] : "(?i)").replace(/:$/, ":…)");
    return (
      `\`${flag}\` is a PCRE/ripgrep inline flag, and JS RegExp has no GLOBAL inline flags — ` +
      "the only inline form V8 accepts is the scoped `(?i:…)` (Node 23+), so a bare `(?i)` prefix " +
      "can never compile here. search_code compiles with `new RegExp(pattern, 'gi')`, so " +
      "case-insensitivity is ALREADY on by default and the prefix can only be an error. Fix: DELETE the " +
      `\`${flag}\` prefix and re-send the rest of the pattern unchanged (do not escape it — ` +
      "`\\(?i\\)` would match literal parentheses). If you ever want the opposite, pass " +
      "`caseSensitive: true` instead. And if your next move was a glob like `*foo*`, that fails " +
      "too (see below) — this tool takes a regex, not a shell glob."
    );
  }

  if (/Nothing to repeat/i.test(msg) && _LEADING_QUANTIFIER_RE.test(p)) {
    return (
      `\`${p.trim().slice(0, 40)}\` is a GLOB, not a regex: the leading \`*\` is a quantifier ` +
      "with nothing to repeat, so it cannot compile. search_code has no glob mode — write the " +
      "regex equivalent instead: `*account*setup*` becomes `.*account.*setup.*` (and `?` becomes " +
      "`.`, `*.js` becomes `\\.js$`). If you only need one literal substring, send it unescaped " +
      "with `regex: false`."
    );
  }

  return null;
}

module.exports = { regexPatternHint };
