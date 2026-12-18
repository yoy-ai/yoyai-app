"use strict";

/**
 * file-syntax-validation.js — [AME C492] extracted verbatim from file-ops-tools.js
 * Family: _SAFE_WRITE_EXTENSIONS / _shouldValidateSyntax / _validateSyntax +
 *         closure helpers (_isToolingLaunchFailure, _PY_SYNTAX_PROBE,
 *         _compactSyntaxReport, _syntaxFailureResult) + _yoyPyBin.
 * All cross-file access goes through ToolExecutor.prototype (this.*) — zero
 * closure leakage, behavior identical (C486/C488 mixin idiom).
 */

const path = require("path");
const { getChildEnv } = require("../runtime/child-env");
const boundary = require("../runtime/util/boundary-fs");

function applySyntaxValidationMixin(ToolExecutor) {
  ToolExecutor.prototype._SAFE_WRITE_EXTENSIONS = {
    ".js": "js",
    ".mjs": "js",
    ".cjs": "js",
    ".json": "json",
    ".py": "py",
    ".html": "html",
    ".css": "css",
  };

  ToolExecutor.prototype._shouldValidateSyntax = function (filePath) {
    const ext = path.extname(filePath).toLowerCase();
    return Object.keys(this._SAFE_WRITE_EXTENSIONS).includes(ext);
  };

  /**
   * [P3-8 2026-10-27 fleet audit] "validator could not be launched" is NOT a
   * syntax error.
   *
   * Fleet evidence (2 rows/3h on Brian, plus a whole class of false blocks):
   * save_file returned "Syntax validation FAILED — write BLOCKED" whose payload
   * was literally `spawnSync node ENOENT`. The file was fine; `node` was simply
   * not on the PATH of the Electron process (Finder-launched apps inherit
   * /usr/bin:/bin:/usr/sbin:/sbin, NOT the user's shell PATH) — and stock users
   * may have no node at all. Result: the agent believed its content was broken,
   * rewrote it repeatedly, and never saved a good file.
   */
  function _isToolingLaunchFailure(e) {
    if (!e) return false;
    if (e.code === "ENOENT" || e.code === "EACCES" || e.code === "EPERM") return true;
    // execFileSync surfaces ENOENT through status/spawnargs on some Node builds
    return (
      /\bENOENT\b|\bEACCES\b|not found|no such file or directory/i.test(String(e.message || "")) &&
      !/SyntaxError/i.test(String(e.stderr || ""))
    );
  }

  /**
   * [P3-39 2026-10-28 fleet audit] A syntax block that names no line is a
   * white turn: the write is refused, so the content is gone AND the model has
   * nothing to fix.
   *
   * Fleet evidence (retained 200-row logs, 4 agents — Fay/Hugo/Brian/GraceRoy,
   * 7 rows): every `.py` save_file refusal carried the SAME 5-line payload,
   * because the old code kept `stderr.split("\n").slice(0, 5)` — the first
   * five lines of a `py_compile` traceback are py_compile's OWN plumbing:
   * `Traceback…` / `py_compile.py line 144 in compile` / `source_to_code(…)` /
   * `<frozen importlib…>` / `_call_with_frames_removed` — and the only line
   * that matters (`SyntaxError: invalid syntax`, the source line and the caret)
   * sits at line 8+. Reproduced byte-for-byte on macOS py3.14. Result: 0 of 7
   * payloads contained the substring `SyntaxError:`; the agent guessed, resent
   * the whole file, and was blocked again.
   *
   * Two-part fix, message-only (the block itself is unchanged):
   *  1. `.py` is compiled in-process by a probe that prints ONLY the real
   *     diagnostic (error class, line, column, offending source line, caret)
   *     and never a traceback. Written with %-formatting + sys.stderr.write so
   *     it also runs on a py2 `python` fallback.
   *  2. Whatever the validator says is passed through `_compactSyntaxReport()`,
   *     which drops runtime plumbing (traceback frames, `<frozen …>`, node
   *     `at …` frames, `Node.js vNN` footer) and maps the throw-away
   *     `.syntaxcheck.<ext>` temp path back to the REAL path the agent asked
   *     for — otherwise the message points at a file the agent never created.
   */
  const _PY_SYNTAX_PROBE = [
    "import sys",
    "p = sys.argv[1]",
    "src = open(p, 'rb').read()",
    "try:",
    "    compile(src, p, 'exec')",
    "except SyntaxError as e:",
    "    sys.stderr.write('%s: %s (line %s, column %s)\\n' % (type(e).__name__, e.msg, e.lineno, e.offset))",
    "    line = (e.text or '').strip()",
    "    if line:",
    "        sys.stderr.write('    %s: %s\\n' % (e.lineno, line))",
    "        sys.stderr.write('    %s^\\n' % (' ' * max((e.offset or 1) - 1, 0)))",
    "    sys.exit(1)",
    "except Exception as e:",
    "    sys.stderr.write('%s: %s\\n' % (type(e).__name__, e))",
    "    sys.exit(1)",
  ].join("\n");

  /** Strip runner plumbing from validator stderr, keeping the diagnostic. */
  function _compactSyntaxReport(raw, realPath, tmpPath) {
    const text = String(raw == null ? "" : raw).replace(/\r/g, "");
    const kept = [];
    for (const line of text.split("\n")) {
      if (/^Traceback \(most recent call last\):$/.test(line)) continue;
      if (/^\s+at\s/.test(line)) continue; // node internals
      if (/^Node\.js v\d/.test(line)) continue; // node footer
      if (/in <frozen |source_to_code|_call_with_frames_removed|raise py_exc/.test(line)) continue;
      if (/^\s*code = loader\.source_to_code/.test(line)) continue;
      if (/^\s*_optimize=optimize\)?\s*$/.test(line)) continue;
      if (/^\s*import py_compile,sys; py_compile\.compile/.test(line)) continue;
      if (/^\s*~+\^+\s*$/.test(line)) continue; // py_compile's own underlines
      if (/^\s*$/.test(line) && kept.length && /^\s*$/.test(kept[kept.length - 1])) continue;
      kept.push(line);
    }
    let out = kept.join("\n").trim();
    // Map the throw-away temp file back to the path the agent actually named.
    // node/python may echo the symlink-resolved dir too (macOS /tmp → private/tmp).
    if (tmpPath && realPath) {
      const variants = new Set([String(tmpPath), String(tmpPath).replace(/^\/private/, "")]);
      // No try/catch: a swallowed catch would trip the W50 ratchet, and the temp
      // file is still on disk here (it is unlinked in the caller's `finally`).
      if (boundary.exists(tmpPath)) variants.add(boundary.realpath(tmpPath));
      // Longest match first: /var/... is a substring of /private/var/..., so a
      // short variant would win and leave a /private prefix on the agent's path.
      for (const v of [...variants].filter(Boolean).sort((a, b) => b.length - a.length))
        out = out.split(v).join(realPath);
      const tmpBase = path.basename(tmpPath);
      const realBase = path.basename(realPath);
      if (tmpBase !== realBase) out = out.split(tmpBase).join(realBase);
    }
    return out.slice(0, 1200);
  }

  /**
   * One failure shape for both validators — and NEVER an empty reason (Boss
   * rule: zero silent failures). An empty `error` here would land the model on
   * "Syntax validation FAILED — write BLOCKED:\n\n⚠️ File was NOT modified",
   * i.e. a refusal with no cause at all.
   */
  function _syntaxFailureResult(e, filePath, tmpFile) {
    const rawText = String(e.stderr || "").trim() || String(e.message || "").trim();
    const detail = _compactSyntaxReport(rawText, filePath, tmpFile);
    if (detail) return { valid: false, error: detail };
    return {
      valid: false,
      error:
        `validator rejected the file but printed no detail (exit code ${e.status == null ? "unknown" : e.status})` +
        " — check for an unbalanced bracket, quote or indentation near the end of the content",
    };
  }

  ToolExecutor.prototype._validateSyntax = function (filePath, content) {
    const ext = path.extname(filePath).toLowerCase();
    try {
      if (ext === ".json") {
        JSON.parse(content);
        return { valid: true };
      }
      if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
        // Use node --check to validate without executing
        // Fix 31Aug2026: tmp file must KEEP the real extension — appending
        // ".syntaxcheck.tmp" made node refuse with ERR_UNKNOWN_FILE_EXTENSION,
        // which blocked EVERY .js write. Insert marker before extension instead.
        const tmpFile = filePath.slice(0, filePath.length - ext.length) + ".syntaxcheck" + ext;
        boundary.write(tmpFile, content, "utf8");
        const { execFileSync } = require("child_process");
        try {
          // P3-8: getChildEnv() augments PATH with homebrew/.local/bin — without
          // it a Finder-launched Electron process cannot resolve `node` at all.
          execFileSync("node", ["--check", tmpFile], {
            encoding: "utf8",
            timeout: 10000,
            stdio: "pipe",
            windowsHide: true,
            env: getChildEnv(),
          });
          return { valid: true };
        } catch (e) {
          if (_isToolingLaunchFailure(e)) {
            // Validator unavailable → allow the write, but say so (never block
            // a good file and never let the model think the syntax is broken).
            return {
              valid: true,
              skipped: true,
              reason: `node --check unavailable (${e.code || "launch error"}) — syntax not verified`,
            };
          }
          // P3-39: node --check already puts file:line + caret first, but the
          // temp path and the `at …`/`Node.js vNN` footer are pure noise.
          return _syntaxFailureResult(e, filePath, tmpFile);
        } finally {
          try {
            boundary.remove(tmpFile);
          } catch (_) {
            /* best-effort: temp-file cleanup after syntax check — non-fatal */
          }
        }
      }
      if (ext === ".py") {
        // Fix 31Aug2026: same extension-preserving pattern for python
        const tmpFile = filePath.slice(0, filePath.length - ext.length) + ".syntaxcheck" + ext;
        boundary.write(tmpFile, content, "utf8");
        const { execFileSync } = require("child_process");
        try {
          execFileSync(
            _yoyPyBin(),
            // P3-39: report the SyntaxError itself, not py_compile's traceback.
            ["-c", _PY_SYNTAX_PROBE, tmpFile],
            {
              encoding: "utf8",
              timeout: 10000,
              stdio: "pipe",
              windowsHide: true,
              env: getChildEnv(),
            },
          );
          return { valid: true };
        } catch (e) {
          if (_isToolingLaunchFailure(e)) {
            return {
              valid: true,
              skipped: true,
              reason: `python py_compile unavailable (${e.code || "launch error"}) — syntax not verified`,
            };
          }
          return _syntaxFailureResult(e, filePath, tmpFile);
        } finally {
          try {
            boundary.remove(tmpFile);
          } catch (_) {
            /* best-effort: temp-file cleanup after syntax check — non-fatal */
          }
        }
      }
      // .html and .css — basic brace/tag balance check
      if (ext === ".html") {
        const opens = (content.match(/<div/g) || []).length;
        const closes = (content.match(/<\/div>/g) || []).length;
        if (Math.abs(opens - closes) > 2) {
          return {
            valid: false,
            error: `HTML div imbalance: ${opens} opens vs ${closes} closes`,
          };
        }
        return { valid: true };
      }
      return { valid: true };
    } catch (e) {
      return { valid: true }; // On unexpected error, allow write (don't block)
    }
  };
}

module.exports = { applySyntaxValidationMixin };

function _yoyPyBin() {
  try {
    return require("../runtime/python-resolver").findPython().bin;
  } catch (_) {
    return process.platform === "win32" ? "python" : "python3";
  }
}
