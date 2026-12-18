/**
 * path-args.js — [P3-9 2026-10-27 fleet audit] expand a leading `~` on path
 * arguments before any tool resolves them.
 *
 * Fleet evidence (3×/6h, Brian):
 *   edit_file failed: ENOENT: no such file or directory, open
 *   '/Users/x/YOY/source/~/YOY/source/.skills-trust.json'
 *
 * Node does not expand `~`: path.resolve("~/a") = cwd + "/~/a", so every tool
 * that resolved a `~` path silently targeted a nested directory that cannot
 * exist. save_file carried its own local expansion, which is exactly why the
 * siblings (edit_file, git_*, run_tests, …) kept the bug for so long.
 *
 * Kept in its own module because tool-executor.js sits on a hard byte band
 * (r105–r110 G7 anti-regrowth pins).
 */

const path = require("path");
const os = require("os");

const PATH_KEYS = [
  "path",
  "filePath",
  "file",
  "dirPath",
  "cwd",
  "dir",
  "workdir",
  "directory",
  "folder",
  "target",
  "sourcePath",
  "destPath",
  "outputPath",
  "inputPath",
];

function isTildePath(v) {
  return typeof v === "string" && (v === "~" || v.startsWith("~/") || v.startsWith("~\\"));
}

/** Returns args unchanged (same reference) when nothing needs rewriting. */
function expandTildeArgs(args, homedir) {
  if (!args || typeof args !== "object") return args;
  let out = null;
  for (const key of PATH_KEYS) {
    const v = args[key];
    if (!isTildePath(v)) continue;
    if (!out) out = { ...args };
    const home = homedir || os.homedir();
    out[key] = v === "~" ? home : path.join(home, v.slice(1));
  }
  return out || args;
}

/* ── [P3-27 2026-10-27] source-file tools: sibling-name aliases + actionable
 * missing-path error. ───────────────────────────────────────────────────────
 *
 * Fleet evidence (Brian, 2026-10-27T06:53:49.977Z):
 *
 *   read_file_chunk  args {"path":"~/workspace/AUTONOMOUS-LEDGER.md",
 *                          "offset":0,"limit":6000}
 *   → The "path" argument must be of type string. Received undefined
 *
 * The file existed and the intent was obvious, but the turn died on a raw Node
 * TypeError with zero guidance, so the agent had nothing to correct against.
 *
 * Root cause is naming drift inside one family: read_file / save_file /
 * list_directory all take `path` (read_file also takes `lines`), while
 * read_file_chunk / write_source_file / patch_source_file take `filePath` and
 * read_file_chunk counts 1-based LINES (startLine/endLine). A model that has
 * been calling read_file({path}) all day naturally emits `path` here.
 *
 * So: accept the sibling spellings as aliases (same meaning, zero ambiguity),
 * and when the path is still missing return a message that names the accepted
 * keys and states what was received instead of a Node internal error. The
 * offset/limit case gets called out explicitly because those are NOT line
 * numbers — silently mapping them would corrupt what the model thinks it read.
 */
const SOURCE_FILE_TOOLS = new Set(["read_file_chunk", "write_source_file", "patch_source_file"]);
const FILE_PATH_ALIASES = ["path", "file", "filename", "fileName", "file_path"];

/* ── [P3-38 2026-10-28] read_file: the LAST member of the family that still
 * rejected its siblings' spelling — plus the `lines` param the schema promises
 * but the handler ignored. ───────────────────────────────────────────────────
 *
 * Fleet evidence (Fay, 2026-10-28T05:01:28Z, three calls inside 14ms):
 *   read_file  args {"filePath":"…/ame3/MISSION.md","lines":30}
 *   → No file path provided                      (elapsedMs 1–3)
 * The path was correct and existed; read_file simply only ever read `args.path`.
 * The model had been using read_file_chunk / write_source_file (which take
 * `filePath`) so it emitted the sibling spelling — and got a bare five-word
 * error that names neither the accepted key nor what was received, so the only
 * available move is to guess again (3 wasted calls back-to-back, then the turn
 * dies). edit_file (args.filePath||path||file), list_directory (P3-21) and
 * save_file (P3-28) all accept aliases already; read_file is the odd one out.
 *
 * Second bug found in the same arm: the tool schema advertises `lines`
 * ("Max lines (default: full file)") but the arm calls
 * `_readFile(args.path, args.startLine, args.endLine)` — `lines` was silently
 * dropped, so `lines:30` on a 20K-char file returned the whole 20K dump. Same
 * class as P3-28 (schema and handler disagreeing): the model follows the
 * contract it was given and pays for it. Honor it (lines = 1-based count from
 * the top) only when the caller did not supply startLine/endLine explicitly.
 */
const READ_FILE_TOOLS = new Set(["read_file"]);
const READ_PATH_ALIASES = ["filePath", "file", "filename", "fileName", "file_path"];

/* ── [P3-154 2026-11-01] read_file fed a SHELL command instead of a path. ────
 *
 * Fleet evidence (GraceRoy, 2026-11-01T00:12:21.218Z / 00:13:58.775Z /
 * 00:26:46.979Z — three separate turns, elapsedMs 0/0/1):
 *
 *   read_file  args {"command":"cat /tmp/pm_state1.txt"}
 *   → read_file needs a file path and none was supplied. … You sent: {…}. If you
 *     meant a line range of a big file, read_file takes startLine/endLine or
 *     lines; read_file_chunk is the separate tool (…)
 *
 * elapsedMs 0–1 means the call never touched the disk: it died at the dispatch
 * boundary. The intent is not ambiguous (read /tmp/pm_state1.txt), the path is
 * absolute and correct, all three files existed — nothing about line ranges was
 * ever involved, so the last sentence points the model at a tool it does not
 * want. The model re-sent the same shape three times and lost three turns.
 *
 * Why the shape appears at all: the system prompt literally teaches
 * "read_file > cat", so a model that wants a file's contents can merge the two
 * into read_file({"command":"cat …"}). The same swap shows up in the other
 * direction (`shell_exec {"path": …}`), so it is a model-side merge, not a
 * pipeline routing bug.
 *
 * Fix: when the ONLY thing missing is the path and the args carry a plain
 * single-file read command, take the path out of that command (the intent is
 * identical — same file, same read) instead of failing the turn. Anything that
 * is not a plain read (pipes, redirects, `;`/`&&`, globs, `$`, backticks,
 * several path operands, an unbalanced quote, a relative path with no `cd`) is
 * left alone and gets an honest message naming the swap — guessing there would
 * read a different file than the model asked for.
 */
const SHELL_COMMAND_KEYS = ["command", "cmd", "script", "shell", "shellCommand"];
const SHELL_READ_VERB = /^(?:cat|head|tail|less|more|bat|nl|wc)\b/i;

/** Quote-aware argv split; null when a quote never closes (not a clean read). */
function _shellTokens(s) {
  const out = [];
  let cur = null;
  let quote = null;
  for (const ch of s) {
    if (cur === null) {
      if (/\s/.test(ch)) continue;
      cur = "";
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      out.push(cur);
      cur = null;
      continue;
    }
    cur += ch;
  }
  if (quote) return null;
  if (cur !== null) out.push(cur);
  return out;
}

/**
 * Path of a plain single-file read command, or null. `cd <dir> &&` is honoured
 * for relative operands; `~` is expanded here because this runs after the
 * shared expandTildeArgs pass.
 */
function _pathFromShellRead(raw) {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s) return null;

  let cwd = null;
  const cd = s.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*(?:&&|;)\s*(\S.*)$/i);
  if (cd) {
    cwd = cd[1] || cd[2] || cd[3];
    s = cd[4].trim();
  }
  if (!s) return null;
  // Anything past a plain read means the model wanted a pipeline, not a file read.
  if (/[|;&<>`$()*?\n]/.test(s)) return null;
  if (!SHELL_READ_VERB.test(s)) return null;

  const tokens = _shellTokens(s.replace(SHELL_READ_VERB, ""));
  if (!tokens) return null;
  // `head -n 20 <file>`: the value after a value-taking flag is not an operand.
  const VALUE_FLAGS = new Set(["-n", "-c", "--lines", "--bytes", "--max-count"]);
  const operands = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (VALUE_FLAGS.has(t)) {
      i += 1;
      continue;
    }
    if (t.startsWith("-")) continue;
    operands.push(t);
  }
  if (operands.length !== 1) return null;
  const target = operands[0];
  if (!target || target === "-") return null;

  if (isTildePath(target)) {
    const home = os.homedir();
    return target === "~" ? home : path.join(home, target.slice(1));
  }
  if (path.isAbsolute(target)) return target;
  // Relative operand: only resolvable against an absolute `cd` target.
  if (!cwd || isTildePath(cwd) || !path.isAbsolute(cwd)) return null;
  return path.resolve(cwd, target);
}

function _shellCommandReceived(args) {
  for (const key of SHELL_COMMAND_KEYS) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return { key, value: v };
  }
  return null;
}

/** Recovered path + source key from a plain read command, or null. */
function _recoverReadPath(args) {
  const shell = _shellCommandReceived(args);
  if (!shell) return null;
  const fromCommand = _pathFromShellRead(shell.value);
  return fromCommand ? { key: shell.key, value: fromCommand } : null;
}

/** read_file_chunk counts 1-based LINES — accept snake_case / short spellings. */
function _applyChunkLineAliases(args, out) {
  let changed = false;
  if (out.startLine === undefined) {
    const a = START_LINE_ALIASES.find((k) => args[k] !== undefined);
    if (a) {
      out.startLine = args[a];
      changed = true;
    }
  }
  if (out.endLine === undefined) {
    const a = END_LINE_ALIASES.find((k) => args[k] !== undefined);
    if (a) {
      out.endLine = args[a];
      changed = true;
    }
  }
  return changed;
}
const START_LINE_ALIASES = ["start_line", "fromLine", "from_line", "start"];
const END_LINE_ALIASES = ["end_line", "toLine", "to_line", "end"];

function _firstStringKey(args, keys) {
  for (const key of keys) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return { key, value: v };
  }
  return null;
}

function _receivedSummary(args) {
  try {
    const s = JSON.stringify(args);
    return s.length > 200 ? s.slice(0, 200) + "…" : s;
  } catch (_) {
    return "(unserialisable args)";
  }
}

function normalizeSourceToolArgs(toolName, args) {
  const isRead = READ_FILE_TOOLS.has(toolName);
  if (!isRead && !SOURCE_FILE_TOOLS.has(toolName)) return { args, error: null };
  if (!args || typeof args !== "object") {
    return { args: args || {}, error: `${toolName}: arguments must be an object — got ${typeof args}.` };
  }

  const pathKey = isRead ? "path" : "filePath";
  const out = { ...args };
  let aliasedFrom = null;
  let changed = false;

  // 1. Canonicalise the path key (same meaning on every sibling — safe to alias).
  if (typeof out[pathKey] !== "string" || !out[pathKey].trim()) {
    const alias = _firstStringKey(args, isRead ? READ_PATH_ALIASES : FILE_PATH_ALIASES);
    if (alias) {
      out[pathKey] = alias.value;
      aliasedFrom = alias.key;
      changed = true;
    }
  }

  // 1a'. read_file only [P3-154]: recover the path from a plain `cat <file>`-style
  // command. Same file, same intent — no guessing involved.
  if (isRead && (typeof out[pathKey] !== "string" || !out[pathKey].trim())) {
    const recovered = _recoverReadPath(args);
    if (recovered) {
      out[pathKey] = recovered.value;
      aliasedFrom = recovered.key;
      changed = true;
    }
  }

  // 1b. read_file only: honor the `lines` the schema advertises (max lines from
  // the top). Explicit startLine/endLine always win — never override them.
  if (isRead && out.startLine === undefined && out.endLine === undefined) {
    const n = Number(args.lines);
    if (Number.isFinite(n) && n > 0) {
      out.endLine = Math.round(n);
      changed = true;
    }
  }

  // 2. read_file_chunk counts 1-based LINES — accept the snake_case / short spellings.
  if (toolName === "read_file_chunk" && _applyChunkLineAliases(args, out)) changed = true;

  if (typeof out[pathKey] !== "string" || !out[pathKey].trim()) {
    return { args: out, error: _missingPathMessage(toolName, args) };
  }

  if (!changed) return { args, error: null };
  if (aliasedFrom) out[isRead ? "__aliasedPathFrom" : "__aliasedFilePathFrom"] = aliasedFrom;
  return { args: out, error: null };
}

function _missingPathMessage(toolName, args) {
  const received = _receivedSummary(args);
  if (READ_FILE_TOOLS.has(toolName)) {
    const base =
      `${toolName} needs a file path and none was supplied. ` +
      `Use path — "filePath", "file", "filename" and "file_path" are accepted aliases. ` +
      `Example: read_file({path: "/abs/path.md", lines: 80}). ` +
      `You sent: ${received}.`;
    // [P3-154] A shell command in a read_file call is a tool swap, not a bad
    // line range — say so instead of pointing at read_file_chunk.
    const shell = _shellCommandReceived(args);
    if (shell) {
      return (
        base +
        ` This is a read_file call, not a shell: read_file does not accept ` +
        `"${shell.key}" and never runs commands. Send {path: "<file>"} for the ` +
        `file you want to read; only use shell_exec (args {command}) if you ` +
        `actually need to run a command. A plain \`cat <file>\` is recovered ` +
        `automatically; the one above was not because it had a pipe, a ` +
        `redirect, a glob, several files, or a relative path with no absolute cd.`
      );
    }
    return (
      base +
      ` If you meant a line range of a big file, read_file takes startLine/endLine or lines; ` +
      `read_file_chunk is the separate tool (it requires filePath + startLine/endLine).`
    );
  }
  const example = `{filePath: "/abs/path.md", startLine: 1, endLine: 200}`;
  const base =
    `${toolName} needs a file path and none was supplied. ` +
    `Use filePath — "path", "file", "filename" and "file_path" are accepted aliases. ` +
    `Example: ${toolName}(${example}). ` +
    `You sent: ${received}`;
  if (toolName !== "read_file_chunk") return base;
  const hint =
    " read_file_chunk reads by 1-BASED LINE NUMBER: startLine/endLine (aliases start_line/end_line). " +
    "offset/limit are NOT read_file_chunk params — they look like character offsets, which this tool " +
    "never uses, and mapping them would have returned the wrong slice. Run `grep -n <pattern> <file>` " +
    "to find the lines first, or use read_file({path}) for a whole small file.";
  return base + hint;
}

/* ── [P3-28 2026-10-27] save_file / write_file: the schema and the handler
 * disagreed about the path key, so schema-faithful calls never wrote anything. ──
 *
 * Fleet evidence (7-day window; 4 of the 6 agents; 16 hits — Brian 2,
 * GraceRoy 5, Fay 4, Eric 5), identical every time:
 *
 *   save_file  args {"content":"…","filename":"ssh_journal_v6i.sh",
 *                    "intent":"…","subfolder":"osworld-beats"}
 *   → save_file needs BOTH { path, content }. You sent: path✗ content✓.
 *
 * Those args are exactly what the SDK tool definition advertises (required:
 * content+intent; optional filename/type/subfolder), while the desktop handler
 * (`_writeFile`) only ever read `args.path`. So the model followed the schema
 * it was given and still lost the turn — and the error told it to supply a key
 * that is not in its schema at all.
 *
 * Models also emit the sibling spellings (filePath / file / fileName) because
 * read_file and edit_file take those. Same meaning, zero ambiguity ⇒ alias them
 * at the dispatch boundary rather than teaching 6 agents a new dialect.
 *
 * Placement note: call this BEFORE expandTildeArgs so an aliased `~/x` value
 * still gets the shared `~` expansion (that pass only walks PATH_KEYS).
 */
const FILE_WRITE_TOOLS = new Set(["save_file", "write_file"]);
const WRITE_PATH_ALIASES = ["filename", "filePath", "fileName", "file_path", "file", "name"];

function normalizeFileWriteArgs(toolName, args) {
  if (!FILE_WRITE_TOOLS.has(toolName)) return { args, error: null };
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    const got = Array.isArray(args) ? "array" : typeof args;
    return { args: {}, error: `${toolName}: arguments must be an object — got ${got}.` };
  }

  // Canonical shape already — never touch it.
  if (typeof args.path === "string" && args.path.trim()) return { args, error: null };

  const alias = _firstStringKey(args, WRITE_PATH_ALIASES);
  if (!alias) {
    return {
      args,
      error:
        `${toolName} needs a target path and none was supplied. Send {path, content} — ` +
        `"filename", "filePath", "file" and "fileName" are accepted aliases for path. ` +
        `You sent: ${_receivedSummary(args)}`,
    };
  }

  let target = alias.value;
  // SDK `subfolder` only makes sense for a bare filename; a rooted path or a
  // path that already carries a directory is taken literally.
  const sub = typeof args.subfolder === "string" ? args.subfolder.trim() : "";
  const rooted = isTildePath(target) || path.isAbsolute(target) || target.includes("/") || target.includes("\\");
  if (sub && !rooted) target = path.join(sub, target);

  const out = { ...args, path: target, __aliasedPathFrom: alias.key };
  return { args: out, error: null };
}

module.exports = {
  expandTildeArgs,
  isTildePath,
  PATH_KEYS,
  normalizeSourceToolArgs,
  normalizeFileWriteArgs,
  SOURCE_FILE_TOOLS,
  READ_FILE_TOOLS,
  FILE_WRITE_TOOLS,
  FILE_PATH_ALIASES,
  READ_PATH_ALIASES,
  WRITE_PATH_ALIASES,
  SHELL_COMMAND_KEYS,
};
