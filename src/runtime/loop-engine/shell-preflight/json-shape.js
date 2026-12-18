/**
 * shell-preflight/json-shape.js — JSON shape measurement + null-after-default hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _normPath } = require("./path-utils");
const { _projectRootFromCmd } = require("./path-utils");

// ───────────────────────────────────────────────────────────────────────────
// [P3-50 2026-10-28] "I never looked at the file's shape" — the biggest
// white-turn cluster in the 12h fleet audit: 9 rows, ONE agent, all the same
// DNA. Every row is a fresh probe that assumes a DIFFERENT shape for the same
// data file (kb-rules.json / kb-sources.json / kb-queue.json):
//   `for s in srcs: s.get('url')`        → AttributeError: 'str' object has no attribute 'get'
//   `list(s.keys())[0]`                  → AttributeError: 'str' object has no attribute 'keys'
//   `if 'ramp' in s['id']`               → TypeError: string indices must be integers, not 'str'
// 09:39:46 → 09:39:59 → 10:13:11 → 11:27:24: four turns, one file, four
// guesses. The container's elements are plain STRINGS, so the whole accessor
// chain is wrong — yet the message the agent got was "write it to a file
// first", which is advice to move a script whose bug is its assumption. The
// shape has to be OBSERVED once, not guessed again. Failure-text gated: this
// hint never fires without the exact Python type error.
// ────────────────────────────────────────
// [P3-94 2026-10-30] "the key is missing (or spelled differently)" was a
// diagnosis the traceback cannot support — and it cost one agent an afternoon.
// 14h fleet audit (2026-10-30 08:00, 145 rows / 6 agents): 5 of the 26
// `shell_exec | script-error` rows are ONE agent (GraceRoy, mini1) polling the
// Shopify Admin GraphQL API from 09:56 to 11:47, a new accessor every turn:
//   11:30:46  nodes = d.get("data", {}).get("themes", {}).get("nodes", [])
//   11:37:44  errs  = r.get('data',{}).get('menuDelete',{}).get('userErrors',[])
//   11:40:38  locales = r.get('data',{}).get('shopLocales')
//   11:47:57  nodes = d.get("data",{}).get("themes",{}).get("nodes",[])
// All `AttributeError: 'NoneType' object has no attribute 'get'`, all answered
// with P3-50's "the key is missing (or spelled differently), so the lookup
// returned nothing" — which is IMPOSSIBLE in that shape: `dict.get(k, default)`
// returns the default only when `k` is ABSENT, so a None that survives a
// supplied default proves `k` EXISTS and its value is null. The API had in fact
// answered `{"data": null, "errors": [...]}` (the query asked for a field the
// schema does not have, e.g. `isoCode` on shopLocales) — the QUERY was wrong,
// the accessor never was. Telling the model to re-dump the shape sent it hunting
// a spelling mistake that could not exist.
// ────────────────────────────────────────
// [P3-94b 2026-10-30] Same proof, two more shapes it missed. `len(recs.get('result', []))`
// (`object of type 'NoneType' has no len()`) and `for r in d.get('result', [])`
// (`'NoneType' object is not iterable`) are the SAME bug as the `.get(...).get(...)`
// chain — the default was supplied, so the key exists and reads null — but the old
// predicate demanded a `.get(`/`[` immediately after the default and these errors
// were not in the NoneType list at all, so those rows got no hint whatsoever.
const _GET_WITH_DEFAULT_ARG = /\.get\(\s*(['"])[^'"\n]{1,80}\1\s*,\s*([^()\n]{1,80})\)/g;

const _NULLTYPE_NEEDS_A_VALUE =
  /NoneType' object has no attribute '\w+'|NoneType' object is not (?:subscriptable|iterable)|object of type 'NoneType' has no len\(\)/;

/**
 * Did a None survive a `.get(key, default)`? Provable from the quoted source
 * line alone: a supplied default can only be skipped when the key is PRESENT.
 * `d.get(k, None)` proves nothing, so it does not count as a default here.
 * @param {string} s failure text
 * @returns {boolean}
 */
function _nullAfterDefaultGet(s) {
  const text = String(s || "");
  if (!_NULLTYPE_NEEDS_A_VALUE.test(text)) return false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes(".get(")) continue;
    _GET_WITH_DEFAULT_ARG.lastIndex = 0;
    let m = _GET_WITH_DEFAULT_ARG.exec(line);
    while (m) {
      if (!/^\s*None\s*$/.test(m[2])) return true;
      m = _GET_WITH_DEFAULT_ARG.exec(line);
    }
  }
  return false;
}

function _pythonShapeHint(out) {
  const s = String(out || "");
  const attr = /AttributeError: '(str|list|int|float|NoneType|bool)' object has no attribute '(\w+)'/.exec(s);
  if (attr) {
    return {
      type: attr[1],
      attr: attr[2],
      explicitNull: attr[1] === "NoneType" && _nullAfterDefaultGet(s),
    };
  }
  if (/TypeError: string indices must be integers/.test(s)) return { type: "str", attr: null };
  if (/TypeError: list indices must be integers or slices, not str/.test(s)) return { type: "list", attr: null };
  if (/TypeError: 'NoneType' object is not subscriptable/.test(s)) {
    return { type: "NoneType", attr: null, explicitNull: _nullAfterDefaultGet(s) };
  }
  if (/TypeError: 'NoneType' object is not iterable/.test(s)) {
    return { type: "NoneType", attr: null, explicitNull: _nullAfterDefaultGet(s) };
  }
  if (/TypeError: object of type 'NoneType' has no len\(\)/.test(s)) {
    return { type: "NoneType", attr: null, explicitNull: _nullAfterDefaultGet(s) };
  }
  return null;
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-80 2026-10-29] "Dump the shape ONCE" still made the model guess the path.
// 13.5h fleet audit (2026-10-29 18:00, 223 rows / 6 agents): 8 rows are a
// wrong-shape accessor, and 5 of them are ONE agent (Fay, ame3) reading ONE
// file with a different accessor each turn. `data/kb-qc-report.json` is a dict
// whose `checks` is a LIST of OBJECTS:
//   02:59:22  r.get('checks',{}).keys()  → 'list' object has no attribute 'keys'
//   02:59:44  [f.get(k) for f in …]       → 'str' object has no attribute 'get'
//   03:14:16  same body again inside a heredoc
// P3-50/P3-56 shipped the shape lesson with a literal 'FILE' placeholder, so the
// ONE probe that ends the loop still depended on the model filling in a path it
// had already written in its own command. The runner has the path AND the file:
// measure the shape, name it, and make the probe copy-pasteable.
// Failure-gated and read-only — nothing is re-run or rejected, values are never
// echoed (key names and types only), size-capped, and any absent / unparsable /
// oversized file produces NO claim (the honest generic text stays byte-identical).
const _SHAPE_OPEN_RE = /open\(\s*(?:'([^'\n]{1,300}?\.json)'|"([^"\n]{1,300}?\.json)"|`([^`\n]{1,300}?\.json)`)/g;

// [P3-100] 256 KB silently skipped the fleet's real data files: the ame3 rules
// file that cost 6 turns is 818 KB, and the sibling datasets run 200–800 KB. A
// cap that excludes the evidence is worse than no cap — 4 MB still keeps logs
// and dumps out, and the DISPLAY cap below keeps the hint the same length.
const _SHAPE_MAX_BYTES = 4 * 1024 * 1024;

const _SHAPE_MAX_CHARS = 420;

/** Every `open('<path>.json')` named in the command, in source order. */
function _jsonPathsInCmd(cmd) {
  const src = String(cmd || "");
  const out = [];
  _SHAPE_OPEN_RE.lastIndex = 0;
  for (;;) {
    const m = _SHAPE_OPEN_RE.exec(src);
    if (!m) break;
    const p = m[1] || m[2] || m[3];
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** Python-flavoured type descriptor: `dict` / `list[N] of …` / `str` / `int`. */
function _jsonShapeOf(v, depth) {
  if (v === null) return "None";
  if (Array.isArray(v)) {
    if (!v.length) return "list (empty)";
    return `list[${v.length}] of ${depth >= 3 ? "…" : _jsonShapeOf(v[0], depth + 1)}`;
  }
  const t = typeof v;
  if (t === "string") return "str";
  if (t === "number") return Number.isInteger(v) ? "int" : "float";
  if (t === "boolean") return "bool";
  if (t === "object") {
    const keys = Object.keys(v);
    if (!keys.length) return "dict (empty)";
    const budget = depth === 0 ? 10 : 5;
    const shown = keys.slice(0, budget).map((k) => `${k}: ${depth >= 3 ? "…" : _jsonShapeOf(v[k], depth + 1)}`);
    const more = keys.length > budget ? `, +${keys.length - budget} more` : "";
    return `{${shown.join(", ")}${more}}`;
  }
  return t;
}

/** Read a size-capped text file; null when it is absent, huge, or unreadable. */
function _readCappedText(abs) {
  try {
    const fs = require("fs");
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size === 0 || st.size > _SHAPE_MAX_BYTES) return null;
    return fs.readFileSync(abs, "utf8");
  } catch {
    // best-effort: hint only. An absent/unreadable file is not evidence of a
    // shape, so the caller keeps the honest generic text instead of claiming one.
    return null;
  }
}

/** Shape descriptor for a JSON text, or null when it does not parse. */
function _shapeOfJsonText(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // best-effort: not JSON ⇒ no claim about its shape.
    return null;
  }
  const shape = _jsonShapeOf(parsed, 0);
  return shape.length > _SHAPE_MAX_CHARS ? `${shape.slice(0, _SHAPE_MAX_CHARS)}…` : shape;
}

/**
 * MEASURE the shape of the JSON file a failing python probe was reading.
 * @param {string} cmd raw command (the path is taken from it, never guessed)
 * @param {object} [opts] `cwd` fallback; `_readJson(abs)` test seam
 * @returns {{used: string, shape: string}|null}
 */
function measuredJsonShape(cmd, opts) {
  const paths = _jsonPathsInCmd(cmd);
  if (!paths.length) return null;
  const readJson = opts && typeof opts._readJson === "function" ? opts._readJson : null;
  const base =
    _projectRootFromCmd(cmd) || (opts && typeof opts.cwd === "string" && opts.cwd.startsWith("/") ? opts.cwd : null);
  for (const raw of paths) {
    const abs = raw.startsWith("/") ? _normPath(raw) : base ? _normPath(`${base}/${raw.replace(/^\.\//, "")}`) : null;
    if (!abs) continue;
    const text = readJson ? readJson(abs) : _readCappedText(abs);
    if (typeof text !== "string") continue;
    const shape = _shapeOfJsonText(text);
    if (shape) return { used: raw, abs, base, shape, root: _shapeRootOfJsonText(text) };
  }
  return null;
}

/** Parsed JSON for the iteration lesson (P3-100); null when it does not parse. */
function _shapeRootOfJsonText(text) {
  try {
    return JSON.parse(text);
  } catch {
    // best-effort: no parse ⇒ no iteration claim.
    return null;
  }
}

module.exports = {
  _GET_WITH_DEFAULT_ARG,
  _NULLTYPE_NEEDS_A_VALUE,
  _nullAfterDefaultGet,
  _pythonShapeHint,
  _SHAPE_OPEN_RE,
  _SHAPE_MAX_BYTES,
  _SHAPE_MAX_CHARS,
  _jsonPathsInCmd,
  _jsonShapeOf,
  _readCappedText,
  _shapeOfJsonText,
  measuredJsonShape,
  _shapeRootOfJsonText,
};
