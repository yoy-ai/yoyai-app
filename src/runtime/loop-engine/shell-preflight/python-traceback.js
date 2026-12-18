/**
 * shell-preflight/python-traceback.js — python traceback / stdin-script hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _readCappedText } = require("./json-shape");
const { _shapeOfJsonText } = require("./json-shape");

// ───────────────────────────────────────────────────────────────────────────
// [P3-100 2026-10-30] The str-object hint GUESSED the shape ("this is a list of
// strings, or a dict whose values are strings") — and on the fleet's biggest
// wrong-shape class the guess was simply wrong.
// 19 rows / 3 days, 11 of them ONE agent (Fay, ame3) on ONE project:
//   2026-10-28T06:47  srcs = d.get('sources', []);  for s in srcs: s.get('url')
//   2026-10-28T10:13  q=json.load(open('data/kb-queue.json'));  [c for c in q …]
//   2026-10-28T18:18  o=cl.get('outputs', []);  for x in o: x.get('venue')
//   2026-10-27T14:03  for c in d['conditions']: c.get('…')
// Measured on her machine: `kb-rules.json.sources` is the STRING
// "data/kb-sources.json" (a path, not a registry); `kb-queue.json` is a DICT;
// `_kb5_039_checklist.json.outputs` is a DICT; `calc-model-v3.json.conditions`
// is a DICT. Iterating a dict yields its KEYS and iterating a str yields its
// CHARACTERS — every element is then a str, so `.get()` can never work, and
// "maybe it is a list of strings" sends the model hunting for a different
// accessor into a container that is not a list at all.
// The runner already reads the file; it can also read WHICH value the failing
// `for` walks (one level of `NAME = <obj>.get('KEY', …)` / `NAME = <obj>['KEY']`
// binding) and name the true type. Values are never echoed — key names, types
// and file names only.
const _PY_CARET_LINE = /^\s*[\^~]{2,}\s*$/;

const _ASSIGN_LOAD = /^\s*([A-Za-z_]\w*)\s*=\s*json\.load\(\s*open\(\s*(['"])([^'"\n]{1,300})\2/gm;

const _ASSIGN_GET = /^\s*([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\.\s*get\(\s*(['"])([^'"\n]{1,60})\3/gm;

const _ASSIGN_SUB = /^\s*([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\[\s*(['"])([^'"\n]{1,60})\3\s*\]/gm;


/** The traceback's own source line (the one the carets point at), or null. */
function _failingPyLine(out) {
  const lines = String(out || "").split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    if (_PY_CARET_LINE.test(lines[i])) return lines[i - 1];
  }
  return null;
}


/** `NAME = json.load(open('p'))` / `NAME = <obj>.get('k')` / `NAME = <obj>['k']` bindings. */
function _pyAssignments(cmd) {
  const src = String(cmd || "");
  const map = new Map();
  for (const [re, kind] of [
    [_ASSIGN_LOAD, "file"],
    [_ASSIGN_GET, "key"],
    [_ASSIGN_SUB, "key"],
  ]) {
    re.lastIndex = 0;
    for (;;) {
      const m = re.exec(src);
      if (!m) break;
      const name = m[1];
      if (map.has(name)) continue; // first binding wins
      if (kind === "file") map.set(name, { kind, file: m[3] });
      else map.set(name, { kind, base: m[2], key: m[4] });
    }
  }
  return map;
}


/** Key path from a variable to a value inside the measured root, or null. */
function _pyKeyPath(name, map, depth = 0) {
  if (depth > 2) return null;
  if (!map.has(name)) return []; // unbound name: assume the one file we measured
  const b = map.get(name);
  if (b.kind === "file") return [];
  const parent = _pyKeyPath(b.base, map, depth + 1);
  return parent === null ? null : parent.concat([b.key]);
}


/** Walk a key path; undefined when it does not exist. */
function _walkKeys(v, keys) {
  let cur = v;
  for (const k of keys) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur) || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}


/**
 * Which value does the failing `for` walk, and what is it really?
 * @param {string} cmd raw command
 * @param {string} out failure text
 * @param {{used:string, abs:string, root:any}|null} measured
 * @param {object} [opts] `_readJson(abs)` test seam
 * @returns {{ident:string, var:string, expr:string, kind:string, subShape?:string}|null}
 */
function _iterTarget(cmd, out, measured, opts) {
  if (!measured || !measured.root) return null;
  const line = _failingPyLine(out);
  if (!line) return null;
  // The failing line usually only SHOWS the broken accessor (`s.get('url')`);
  // the `for s in …` that produced `s` is on an earlier line of the same body.
  const found = _iterSource(cmd, line);
  if (!found) return null;
  const { var: v, ident, keys, expr, target } = found;
  const value = _walkKeys(measured.root, keys);
  if (value === undefined) return null;
  if (typeof value === "string") {
    const pathLike = /^[\w./-]{1,200}\.json$/.test(value) && !value.startsWith("/");
    const dirs = [measured.base, measured.abs ? require("path").dirname(measured.abs) : null];
    const subShape = pathLike ? _measureRelative(dirs, value, opts) : null;
    return { ident, var: v, target, expr, kind: pathLike ? "path-string" : "string", subShape };
  }
  if (Array.isArray(value)) {
    if (!value.length) return { ident, var: v, target, expr, kind: "empty-list" };
    const el = value[0];
    const elType = el === null ? "None" : Array.isArray(el) ? "list" : typeof el;
    return { ident, var: v, target, expr, kind: `list-of-${elType}` };
  }
  if (value && typeof value === "object") return { ident, var: v, target, expr, kind: "dict" };
  return null;
}


/**
 * Find the `for <var> in <expr>` that produced the str the failing line breaks
 * on, and resolve `<expr>` to a key path inside the measured file.
 * @param {string} cmd raw command (the whole body)
 * @param {string} line the traceback's failing source line
 * @returns {{var:string, ident:string, keys:string[], expr:string}|null}
 */
function _iterSource(cmd, line) {
  const src = String(cmd || "");
  const map = _pyAssignments(src);
  // Every identifier the failing line treats as a container: `x.get(` / `x[`.
  const candidates = [];
  for (const m of String(line).matchAll(/([A-Za-z_]\w*)\s*(?:\.\s*get\(|\[)/g)) {
    if (!candidates.includes(m[1])) candidates.push(m[1]);
  }
  for (const name of candidates) {
    const loop = new RegExp(`\\bfor\\s+${name}\\s+in\\s+([^\\n]+)`).exec(src);
    if (!loop) continue;
    const target = loop[1]
      .trim()
      .replace(/\s*:\s*$/, "")
      .replace(/\s+(?:if|for|and|or)\s+.*$/, "");
    const viaGet = /^([A-Za-z_]\w*)\s*\.\s*get\(\s*(['"])([^'"]{1,60})\2/.exec(target);
    const viaSub = /^([A-Za-z_]\w*)\s*\[\s*(['"])([^'"]{1,60})\2\s*\]/.exec(target);
    if (viaGet || viaSub) {
      const ident = (viaGet || viaSub)[1];
      const key = (viaGet || viaSub)[3];
      const parent = _pyKeyPath(ident, map);
      if (!parent) continue;
      return { var: name, ident, target, keys: parent.concat([key]), expr: `${ident}.get('${key}')` };
    }
    const plainId = /^([A-Za-z_]\w*)\s*(?=$|[,)\]}:;]|\s+(?:if|else|and|or)\b)/.exec(target);
    if (plainId) {
      const ident = plainId[1];
      const keys = _pyKeyPath(ident, map);
      if (!keys) continue;
      const b = map.get(ident);
      return { var: name, ident, target, keys, expr: b && b.kind === "key" ? `${b.base}.get('${b.key}')` : ident };
    }
  }
  return null;
}


/** Shape of a file named by a path-string value (the value is not echoed). */
function _measureRelative(dirs, relPath, opts) {
  for (const dir of dirs || []) {
    if (!dir) continue;
    try {
      const path = require("path");
      const abs = path.resolve(dir, relPath);
      const readJson = opts && typeof opts._readJson === "function" ? opts._readJson : null;
      const text = readJson ? readJson(abs) : _readCappedText(abs);
      const shape = typeof text === "string" ? _shapeOfJsonText(text) : null;
      if (shape) return shape;
    } catch {
      // best-effort: a missing sibling file is not evidence of anything.
    }
  }
  return null;
}


/** Teaching text for the measured iteration target, or null (never a guess). */
function _iterTargetText(t, measured) {
  if (!t) return null;
  const head = `\`${t.expr}\` in \`${measured.used}\``;
  if (t.kind === "path-string") {
    return (
      `${head} is ONE string — a path to another file` +
      (t.subShape ? ` (the file it names is ${t.subShape})` : "") +
      ` — NOT a list of records. \`for ${t.var} in ${t.target}\` walks that path one CHARACTER at a time, ` +
      `which is exactly why ${t.var} is a str. Load the file it names and iterate THAT: ` +
      `\`sub=json.load(open(${t.target})); print(type(sub).__name__, list(sub)[:8] if isinstance(sub,dict) else sub[:3])\`.`
    );
  }
  if (t.kind === "string") {
    return `${head} is a single STRING, not a container — \`for ${t.var} in ${t.target}\` yields its characters, so ${t.var}.get() can never work.`;
  }
  if (t.kind === "dict") {
    return (
      `${head} is a DICT — \`for ${t.var} in ${t.target}\` yields its KEYS (strings), which is exactly why ${t.var} is a str and \`.get()\` fails. ` +
      `Iterate the values instead: \`for ${t.var} in ${t.target}.values()\` (use .items() when you need the key too); \`list(${t.target})[:8]\` prints the keys if you still need to see them.`
    );
  }
  if (t.kind === "list-of-string") {
    return (
      `${head} is a list of STRINGS — the entries themselves ARE the data (a path, a name, a label), so there is no record to index with .get(). ` +
      `Use ${t.var} directly, and if it is a path, read that file.`
    );
  }
  if (t.kind === "empty-list") {
    return `${head} is an EMPTY list — the failing element did not come from here, so check which container your \`for\` really walks.`;
  }
  return null; // a list of OBJECTS: the str came from somewhere else — no claim
}


/** Teaching text for a shape mismatch — reads the type from the traceback. */
function _pythonShapeHintText(hit, measured, iterInfo, env) {
  // [P3-94] Fully explained, and the generic text below would actively mislead:
  // there is no spelling mistake to find, no file shape to re-dump, and no
  // accessor that will work — the value is null because the service said so.
  if (hit.type === "NoneType" && hit.explicitNull) {
    return (
      "that value is a literal null, not a missing key: you wrote `.get(key, default)` and still got None, " +
      "but `.get()` returns the default ONLY when the key is ABSENT — so the key EXISTS and its value is null. " +
      "Nothing is misspelled and `.get()` does not exist on None, so no other accessor will fix it. " +
      (measured
        ? `MEASURED, not guessed: \`${measured.used}\` is ${measured.shape} — key names and types only. `
        : "") +
      "Do NOT send another probe with a different accessor — that is how one API costs four turns. " +
      "Print the PAYLOAD once, before any indexing: `print(json.dumps(r)[:1500])`, or the raw body `print(r.text[:1500])`. " +
      'A null where an object belongs IS the answer: GraphQL returns `{"data": null, "errors": [...]}` and REST returns ' +
      '`{"error": …}`, so read `d.get("errors") or d.get("error")` and fix the QUERY (or the credentials/token) — ' +
      "the accessor was never wrong."
    );
  }
  // [P3-119 2026-10-30] A NUMBER has no accessor AT ALL, so P3-50's remedy
  // ("iterate d.items() for a dict of dicts, or use the string directly when
  // elements are strings") offers nothing that can apply — and the model read it
  // as "try another accessor". Fleet evidence (6 rows, ONE agent = Eric, mini2,
  // 2026-10-28T23:24 → 2026-10-30T11:17, every one while reading
  // `/root/OSWorld/results_*/**/result.txt` over `ssh … wsl -u root python3 -`):
  //   23:24  File "<stdin>", line 5   'float' object has no attribute 'get'
  //   06:48  File "<stdin>", line 10  'float' object has no attribute 'get'
  //   07:28  line 4 `.keys()` / line 3 'int' … 'get' / line 6 'float' … 'get'
  //   10:34  File "<stdin>", line 15  'float' object has no attribute 'get'
  //   11:17  File "<string>", line 7  'float' object has no attribute 'get'
  // All five got the generic shape text with the two dict/str examples. The
  // honest lesson for a scalar is the opposite of "dump and pick an accessor":
  // there is no accessor, so the fix must move UP the path — and in this fleet
  // the number at that position is a SCORE (his own reasons: "讀新分數結構",
  // "recalculate the authoritative pool"), i.e. the container maps ids → scores,
  // so the number IS the answer and descending past it can never work.
  if (hit.type === "float" || hit.type === "int") {
    return (
      `that value is a NUMBER (${hit.type}), not a record: \`.${hit.attr}()\` cannot exist on a scalar, so no accessor — and no accessor-swap — ` +
      "can work at this position. The object you want is NOT here: you are either one level too DEEP (its parent maps ids → scores) or " +
      "reading the wrong key/file. Settle it with ONE print of the CONTAINER you indexed, never of this value: " +
      "`for k,v in d.items(): print(repr(k), type(v).__name__)` (`enumerate(d)` if it is a list). " +
      "If every value is a number then that container IS the id→score map and the number IS the score — take `d[id]` and stop descending; " +
      "if it holds dicts, the number came out of one of their values, so index by the key that printed beside it. " +
      (measured
        ? `MEASURED, not guessed: \`${measured.used}\` is ${measured.shape} — key names and types only. `
        : "") +
      (env?.remote
        ? "This script runs on ANOTHER machine, so put that print inside the SAME remote call — a local `python3` cannot open its `/root/…` paths. "
        : "") +
      "Do NOT resend the same script with a different method name."
    );
  }
  // [P3-100] A measured iteration target is decisive and REPLACES the guess
  // below ("a list of strings, or a dict whose values are strings") — on the
  // fleet's biggest class that guess pointed at a container that is not a list.
  const iterText = hit.type === "str" ? _iterTargetText(iterInfo, measured) : null;
  const what =
    hit.type === "str"
      ? measured
        ? "the failing value is a str, but the file your command loaded is the shape above — NOT a list of strings; the container's ELEMENTS are strings at that level, not the objects the script assumes, so the str came out of how you ITERATED it"
        : "the container's ELEMENTS are strings — so this is a list of strings, or a dict whose values are strings, not the list-of-objects the script assumes"
      : hit.type === "list"
        ? "that value is a LIST, not a dict"
        : hit.type === "NoneType"
          ? "that value is None — the lookup returned nothing: either a key that is absent, or a key that is present and null"
          : `that value is a ${hit.type}, not a dict`;
  const accessor = hit.attr ? `\`.${hit.attr}()\` does not exist on it` : "indexing it by a string key fails";
  // [P3-80] When the runner could read the file itself the shape stops being a
  // question: say it, and make the probe copy-pasteable instead of a 'FILE' slot.
  const measuredLine = measured
    ? `MEASURED, not guessed: \`${measured.used}\` (the file your command loads) is ${measured.shape} — key names and types only. `
    : "";
  const probeFile = measured ? measured.used : "FILE";
  // [P3-119] A LOCAL `python3 -c` cannot open a path that lives on the box the
  // command really runs on. 5 of the 6 numeric rows above read `/root/OSWorld/…`
  // over `ssh … wsl -u root`, so "the one probe that ends the loop" was itself a
  // guaranteed FileNotFoundError — a turn lost instead of saved. When the command
  // ships its data elsewhere, the probe has to ride the SAME transport.
  const remoteBox = !!env?.remote;
  // [P3-56 2026-10-29] P3-50 stopped the re-save loop but still ended in a
  // guess: it stated a shape conclusion the traceback cannot support ("so the
  // file is a list of strings") and told the model to dump the CONTAINER only.
  // Fleet row 2026-10-28T18:2x (Fay, ame3): `outputs.data` is the STRING
  // "site/assets/checklist-data.json" — a PATH, not data. Every hint-compliant
  // move still failed, because the type alone never says which of the three
  // things a string is, so the agent burned 6 turns cycling accessors and
  // finished with `json.loads()` on a path (JSONDecodeError). The one probe
  // that ends the loop prints the VALUE, not just its type.
  const strSplit =
    hit.type === "str"
      ? " A str at the failing point is one of three things and ONLY the value says which: " +
        "(1) a path to another file → read that file, (2) JSON text → `json.loads(v)`, " +
        "(3) a plain label → stop indexing it and use the key you already have."
      : "";
  // [P3-100] A measured iteration target answers the question outright: keep
  // the shape line and the str-split teaching, drop the guessy re-probe advice.
  if (iterText) {
    return (
      `the data shape assumption is wrong: ${iterText} ` +
      measuredLine +
      "Do NOT send another probe with a different accessor — the shape above already answers it. " +
      strSplit
    );
  }
  return (
    `the data shape assumption is wrong: ${what}, and ${accessor}. ` +
    measuredLine +
    "Do NOT send another probe with a different accessor — that is how one file costs four turns. " +
    (remoteBox
      ? "This command reads its data on ANOTHER machine (its paths are `/root/…` / it drives `ssh`, `wsl` or `docker`), so a LOCAL `python3 -c` cannot open them — put the ONE print inside the SAME remote call, on the container you indexed: " +
        "`print(type(d).__name__, list(d)[:8] if isinstance(d,dict) else d[:3])`"
      : `Dump the shape ONCE and read it: \`python3 -c "import json;d=json.load(open('${probeFile}'));print(type(d).__name__, list(d)[:8] if isinstance(d,dict) else d[:3])"\``) +
    ", then write the accessor that matches what it printed (e.g. iterate `d.items()` for a dict of dicts, or use the string directly when elements are strings)." +
    (measuredLine
      ? " The accessor must fit the shape above: a `list[N]` is indexed by INTEGERS and has no `.get()`/`.keys()`, and `for x in d` over a DICT yields its KEYS (strings) — use `d.items()` for the values."
      : "") +
    (strSplit
      ? " Print the VALUE where it broke, in the same probe: `v=d['KEY'];print(repr(v)[:200])`. " + strSplit
      : "")
  );
}


// ───────────────────────────────────────────────────────────────────────────
// [P3-57 2026-10-29] The script was ALREADY a file — and the hint told the
// agent to save it to a file.
// Fleet evidence (12h audit 2026-10-29 07:30, 6 rows, ONE agent = Eric):
//   `ssh … 'wsl -u root python3 -' < /…/osworld_sync/probe_beat444.py`
//   → `Traceback … File "<stdin>", line 9 … ValueError: unsupported format
//      character 'm' (0x6d) at index 22`
//   The body is a real file in the workspace; feeding it on stdin makes Python
//   call it `<stdin>`, so the traceback carries no path. The agent got
//   "your inline script hit a syntax/runtime error — write it to a file first
//   (save_file /tmp/task.py)" — advice to make a COPY of a file it already
//   had, which also destroys the only mapping back to the offending line.
//   5 of the 6 rows are the same `%`-format trap (probe_beat360b/367/368/388/
//   444 → 'y'/'m'), i.e. one undiagnosed line, one turn per retry.
// Both hints below are failure-text gated and purely additive: no command is
// modified, rejected, or re-run.
const _STDIN_REDIRECT =
  /(?:^|[^<])<\s*(?:'([^']+\.(?:py|sh|js|mjs|cjs))'|"([^"]+\.(?:py|sh|js|mjs|cjs))"|(\/[^\s'";|&<>]+\.(?:py|sh|js|mjs|cjs)))/;

const _STDIN_INTERP = [
  /(?:^|[\s/])(python3?|python)\s+-["']?(?=[\s<]|$)/,
  /(?:^|\s)(bash|sh|zsh|dash)\s+-s["']?(?=[\s<]|$)/,
  /(?:^|\s)(node)\s+-["']?(?=[\s<]|$)/,
];


/**
 * Was a real script file piped into an interpreter on stdin? Returns the file
 * and the interpreter name, or null when the evidence is not there.
 * @param {string} cmd raw command (quotes intact)
 * @returns {{file: string, interp: string}|null}
 */
function _stdinScriptSource(cmd) {
  const src = String(cmd || "");
  if (!src || /<<\s*-?\s*['"]?[A-Za-z_]/.test(src)) return null; // heredoc ≠ file
  const redir = _STDIN_REDIRECT.exec(src);
  if (!redir) return null;
  const file = redir[1] || redir[2] || redir[3];
  if (!file?.startsWith("/")) return null; // relative → cannot name honestly
  for (const re of _STDIN_INTERP) {
    const m = re.exec(src);
    if (m) return { file, interp: m[1] };
  }
  return null;
}


/** `<stdin>` line number reported by python/bash, or null. */
function _stdinScriptLine(out) {
  const s = String(out || "");
  const py = /File "<stdin>", line (\d+)/.exec(s);
  if (py) return Number(py[1]);
  const sh = /(?:^|\n)(?:bash|sh|zsh): line (\d+):/.exec(s);
  return sh ? Number(sh[1]) : null;
}


/**
 * Name the file the body actually came from and map `<stdin>` back onto it.
 * Only called when the failure text PROVES the body ran from stdin.
 * @param {{file:string, interp:string, line:number}} hit
 * @returns {string}
 */
function _stdinScriptHintText(hit) {
  return (
    `${hit.file} is ALREADY a file: it was piped into \`${hit.interp}\` on stdin, so the interpreter calls it \`<stdin>\` — ` +
    `line ${hit.line} of \`<stdin>\` IS line ${hit.line} of ${hit.file}. ` +
    "Fix that line in that path (patch_source_file / edit_file) and re-run the SAME command. " +
    "Do NOT save_file a copy: a copy loses this line mapping and leaves the real script broken."
  );
}


/**
 * `ValueError: unsupported format character 'y' (0x79) at index 9` — a strftime
 * code used as a `%`-conversion. 5 of the 6 P3-57 rows; teaches the actual rule
 * instead of the generic "re-save your script".
 * @param {string} out failure text
 * @returns {string|null}
 */
function _pyFormatCharHint(out) {
  const m = /ValueError: unsupported format character '(.)' \(0x[0-9a-fA-F]+\) at index (\d+)/.exec(String(out || ""));
  if (!m) return null;
  const ch = m[1];
  const idx = m[2];
  return (
    `\`unsupported format character '${ch}'\` means that string is being %-formatted, where EVERY bare \`%\` opens a conversion — ` +
    `\`%${ch}\` is not one (index ${idx} is where it sits). A strftime habit is the usual cause: \`%y\`/\`%m\`/\`%H\` are ` +
    "strftime codes, not %-conversions. Fix: build the timestamp first — `datetime.now().strftime('…%y-%m…')` — and insert the RESULT " +
    "(f-string or `%s`); use `%%` for a literal percent."
  );
}


module.exports = {
  _PY_CARET_LINE,
  _ASSIGN_LOAD,
  _ASSIGN_GET,
  _ASSIGN_SUB,
  _failingPyLine,
  _pyAssignments,
  _pyKeyPath,
  _walkKeys,
  _iterTarget,
  _iterSource,
  _measureRelative,
  _iterTargetText,
  _pythonShapeHintText,
  _STDIN_INTERP,
  _STDIN_REDIRECT,
  _stdinScriptSource,
  _stdinScriptLine,
  _stdinScriptHintText,
  _pyFormatCharHint,
};
