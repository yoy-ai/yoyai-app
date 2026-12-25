/* Extracted from shell-run-command.js — AME C592 monster-file campaign (2026-11-03).
 * Contents: applyShellRunMixin — ToolExecutor.prototype._runCommand shell exec engine
 * Split provenance: band L33-566 @ pin ca4940e4a verified byte-verbatim at split
 * (2026-11-03); zone has since evolved (2026-11-13 debt beat) — lineage now guarded by
 * a ZONE_SHA256 content pin in r141, not a byte-freeze. C591 flat-CJS pattern.
 * Host shell-run-command.js is now a pure re-export facade (consumer: file-ops-tools.js). */

const path = require("path");
const os = require("os");
const _getPath = require("../runtime/paths").getPath; // mixin-local (parent scope not visible)
const _isTempOrLock = require("../runtime/delivery-guard").isTempOrLockName;
const { exec } = require("child_process");
const { getChildEnv, bashSyntaxCheck } = require("../runtime/child-env");
const { shellHint } = require("../runtime/shell-hints"); // [P3-11] name the failure class

// ── audited-fs boundary — single owner per op (precedent #3181/#3185/#3189) ──
// Every fs.* call in this file MUST go through these owners. Documented path
// classes: (a) app-owned — YOY_BUILD_CONFIG (env path set by the launcher),
// Desktop + workspace/projects scan roots computed from os.homedir()/paths.js,
// and the workspace/output/<YYYY-MM>/shell-spill dir with Date/random filenames;
// (b) read-only probes — exists/readdir/stat never write; stat is wrapped in an
// expected-vanish catch at the caller. All args NUL-byte rejected here.
const _noNul = (p, op) => {
  if (typeof p !== "string" || p.includes("\0")) throw new Error("audited-fs: rejected path for " + op);
  return p;
};
const _readSync = (p) => boundary.read(_noNul(p, "read"), "utf8");
const _existsSync = (p) => boundary.exists(_noNul(p, "exists"));
const _readdirSync = (p) => boundary.readdir(_noNul(p, "readdir"));
const _statSync = (p) => boundary.stat(_noNul(p, "stat"));
const _mkdirSync = (p) => boundary.mkdir(_noNul(p, "mkdir"), { recursive: true });
const _writeFileSync = (p, d, e) => boundary.write(_noNul(p, "write"), d, e);

const { gitRepoHint } = require("../runtime/git-repo-suggest"); // [P3-82] name the repos that exist
const { locateAppleScriptFault } = require("../runtime/applescript-offset"); // [P3-60] map -27xx offsets
const {
  classifySelfKill,
  anyElectronKill,
  classifyPidKill,
  classifyGroupKill,
} = require("../runtime/loop-engine/shell-preflight/self-kill"); // [P3-163, P3-201]
// [P2-1 2026-11-07] output-ceiling handling - pure module, unit-tested.
const {
  resolveMaxBufferBytes,
  isOverflowGuardDisabled,
  isBufferOverflow,
  buildOverflowResult,
} = require("../runtime/shell-buffer-overflow");

// [AME C591] timeout/diag helper band (L15-328 @ 2258be8e5) extracted to
// ./shell-timeout-diag-family.js — mixin body calls stay verbatim via destructure.
const {
  _normalizeTimedCmd,
  _noteShellTimeout,
  _buildShellTimeoutMessage,
  _clampDiag,
  _cmdSignature,
} = require("./shell-timeout-diag-family");
// [DEBT-4 STEP 1 2026-11-13] fact recorder (log-only) — runtime/shell-exec-diag.js
const { createShellExecDiag: _createShellExecDiag } = require("../runtime/shell-exec-diag");
const boundary = require("../runtime/util/boundary-fs");

// [2026-11-13 debt] bounded swallow-log — one owner for this engine's catches.
// [2026-11-16 debt] The debug gate made this "owner" a no-op in production: 11 catch
// sites in this file route here, so with YOY_DEBUG unset every one of them still
// destroyed the error — and audit-silent-catch.cjs could not see through the
// indirection, so all 11 were scored SILENT (a real swallow reported as an audit
// blind spot). Always log, bounded to one line and 80 chars, so the error survives
// without turning an error path into a log flood.
function _logCatch(site, e) {
  const _msg = e && e.message ? e.message : String(e);
  console.warn("[catch]", site, _msg.slice(0, 80));
}

// [debt 2237] single owner for the "diagnostics must never break the command path"
// try/catch envelope. It was hand-copied at 8 sites; one copy drifting (or one site
// forgetting the catch) silently kills the exec callback on a diag throw. _logCatch
// already bounds the line, so this owner is the whole mechanism.
function _diagSafe(site, fn) {
  try {
    fn();
  } catch (e) {
    _logCatch(site, e);
  }
}

// ── exec-callback units (debt 0307: callback CC 85 -> cohesive single owners) ──
// Each unit was lifted verbatim out of the exec callback in applyShellRunMixin.
// Behaviour is unchanged: same order of operations, same payload keys, same log
// sites. They live at module scope because they need no engine state except the
// one explicitly-passed injected runtime (timeout budget / notify hook).
const _DELIVERABLE_EXT = [".pdf", ".docx", ".xlsx", ".pptx", ".png", ".jpg", ".jpeg", ".gif", ".csv", ".txt", ".svg"];
// FIX 2026-09-17: exit-code-as-DATA. grep/find/diff/test use exit codes as
// ANSWERS (grep 1 = no matches, diff 1 = differences) — reporting those as TOOL
// FAILED sent the LLM into a redo loop.
const _EXIT_CODE_IS_DATA_CMD = /\b(grep|egrep|fgrep|rg|find|diff|cmp|test)\b/;
const _SPILL_THRESHOLD = 6000;

function _settleExecDiag(diag, command) {
  // [DEBT-4 STEP 1] exec callback = 'close' semantics (process + pipes settled).
  _diagSafe("diag-close", () => {
    diag.markClose();
    console.log(diag.logLine(command));
  });
}

function _scanRootList() {
  // Desktop + the agent's workspace/projects dir: shell/python scripts often
  // write output there (workspace is the master record per the save policy).
  const desktopPath = path.join(os.homedir(), "Desktop");
  const roots = [desktopPath];
  _diagSafe("scan-roots", () => {
    const _paths = require("../runtime/paths");
    const _wsProjects = _paths.getPath("projects", _paths.getDataDir());
    if (_wsProjects && _wsProjects !== desktopPath) roots.push(_wsProjects);
  });
  return roots;
}

function _collectNewDeliverables() {
  const fileSet = new Set();
  for (const root of _scanRootList()) {
    if (!_existsSync(root)) continue;
    for (const f of _readdirSync(root)) {
      // [2026-10-15 FIX] Skip Office lock/temp files (~$foo.docx, ._foo) so
      // Word/Excel lock files never get pushed as deliverables.
      if (_isTempOrLock(f)) continue;
      if (!_DELIVERABLE_EXT.includes(path.extname(f).toLowerCase())) continue;
      const fullP = path.join(root, f);
      let stat = null;
      try {
        stat = _statSync(fullP);
      } catch (_) {
        continue; // expected: file may vanish between readdir and stat — skip is intentional
      }
      // Only files created in the last 10 seconds (during command execution)
      if (Date.now() - stat.mtimeMs < 10000) fileSet.add(fullP);
    }
  }
  return fileSet;
}

async function _deliverNewFiles(engine) {
  try {
    for (const fp of _collectNewDeliverables()) {
      try {
        const fname = path.basename(fp);
        await engine._notifyFileSaved(fp, fname);
        if (global.YOY_DEBUG) console.log("[shell_exec] Delivered new file:", fname);
      } catch (e) {
        _logCatch("deliver-file", e);
      }
    }
  } catch (e) {
    _logCatch("deliver-scan", e);
  }
}

function _spillStdout(outData) {
  // P1 AUTO-SPILL (2026-09-25): <= 6000 chars return in FULL. Larger outputs
  // spill to a workspace file atomically; the agent gets head+tail plus a
  // read_file pointer — ending the 63x/month manual "> /tmp/x && cat" pattern.
  if (outData.length <= _SPILL_THRESHOLD) return outData;
  try {
    const spillDir = path.join(
      (_getPath && _getPath("workspace")) || os.homedir() + "/YOY/workspace",
      "output",
      new Date().toISOString().slice(0, 7),
      "shell-spill",
    );
    _mkdirSync(spillDir);
    const spillFile = path.join(
      spillDir,
      "shell-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10) + ".txt",
    );
    _writeFileSync(spillFile, outData, "utf8");
    return (
      outData.slice(0, 3000) +
      "\n\n[…] OUTPUT TRUNCATED FOR DISPLAY — full output (" +
      outData.length +
      " chars) saved to:\n  " +
      spillFile +
      "\nUse read_file on that path to read any section. […]\n\n" +
      outData.slice(-1500)
    );
  } catch (_spillErr) {
    // best-effort: spill must never break the command result — the 2000-char cap is intentional
    return outData.substring(0, 2000);
  }
}

function _buildSearchExitResult(ec, outData) {
  return {
    success: true,
    stdout: outData.substring(0, 2000),
    stderr: "",
    exitCode: ec,
    note:
      "exit code " +
      ec +
      " \u2014 for search tools exit codes are DATA " +
      "(grep 1 = no matches, diff 1 = differences found). Judge by stdout; " +
      "empty stdout + exit 1 usually means 'no matches'.",
  };
}

function _buildTimeoutPayload(command, stdout, stderr, timeoutMs) {
  const _nthTimeout = _noteShellTimeout(command);
  return {
    success: false,
    error: _buildShellTimeoutMessage(command, _nthTimeout, timeoutMs / 1000, { stdout, stderr }),
  };
}

function _buildExecFailure(error, command, _realErr, _outData) {
  const ec = typeof error.code === "number" ? error.code : null;
  if (ec !== null && ec !== 2 && !_realErr && _EXIT_CODE_IS_DATA_CMD.test(command)) {
    return _buildSearchExitResult(ec, _outData);
  }
  // FIX 2026-09-12: REAL error (stderr) FIRST. node exec() echoes the ENTIRE
  // multi-line command in error.message, eating the 500-char budget and hiding
  // the traceback — so stderr goes first, then a SHORT command signature.
  const cmdFirstLine = _cmdSignature(command, error.message);
  let errMsg;
  if (_realErr) {
    errMsg = _clampDiag(_realErr) + "\n[cmd] " + cmdFirstLine;
  } else {
    // [P1-10 2026-10-26] exit!=0 with EMPTY stderr used to drop stdout entirely;
    // agents run `cmd 2>&1`, so the traceback lived in stdout and vanished
    // (25/140 fleet failures had zero diagnostics). Surface the TAIL of stdout.
    const outTail = _outData.slice(-500).trim();
    errMsg =
      "Exit code " +
      ec +
      " with no stderr." +
      (outTail ? " Last output:\n" + outTail : " No output.") +
      "\n[cmd] " +
      cmdFirstLine;
  }
  // Hint integrations (each unit-tested): [P3-11] shellHint names the failure
  // class; [P3-60] locateAppleScriptFault maps -27xx offsets to line+token;
  // [P3-82] gitRepoHint names which dirs are repos ("" when unmeasurable).
  const _gitHint = gitRepoHint(command, _realErr || _outData, process.cwd());
  const _hint = _gitHint || shellHint(_realErr, _outData);
  const _where = locateAppleScriptFault(command, _realErr || _outData, process.cwd());
  const _hintFull = _where ? [_hint, _where].filter(Boolean).join("\n") : _hint;
  return {
    success: false,
    error: errMsg,
    stderr: _clampDiag(_realErr),
    ...(_hintFull ? { hint: _hintFull } : {}),
  };
}

function applyShellRunMixin(ToolExecutor) {
  // ── [debt 2248] _runCommand pre-execution gate units ─────────────────────────
  // Lifted verbatim out of _runCommand's guard ladder (CC 44 -> thin sequencer +
  // single-owner guards). Contract for every guard: return null to ALLOW, or the
  // exact refusal object to BLOCK. _refuseRun is the one owner of the refusal
  // shape, so no guard can invent its own. Declaration order is NOT execution
  // order — the sequencer below is what decides that, and it is unchanged.
  function _refuseRun(error) {
    return { success: false, error };
  }

  function _guardEmptyCommand(command) {
    if (!command) {
      // [Fleet audit 2026-10-23 — 26× empty-command failures/14d] teach shape
      return _refuseRun(
        'shell_exec: command field is empty. Correct shape: shell_exec { command: "ls -la /path", reason: "why shell", timeout: 120 }. If you meant to run several commands, chain them with && or ; in ONE command string.',
      );
    }
    return null;
  }

  function _guardBashSyntax(command) {
    // ROOT-CAUSE FIX 2026-09-27: heredoc + nested quotes = cryptic SyntaxError.
    // bash -n pre-flight fails FAST with the real error + fix hint instead of
    // executing mangled garbage (10-day misdiagnosis class of bugs).
    const _syn = bashSyntaxCheck(command);
    return _syn.ok ? null : _refuseRun(_syn.error);
  }

  function _guardDangerousCommand(cmdLower, isDevMode) {
    // HQ devMode instances bypass dangerous command filter — they need full shell access.
    if (isDevMode) return null;
    const dangerous = ["del /s", "rd /s", "Remove-Item -Recurse C:\\", "rm -rf"];
    for (const d of dangerous) {
      if (cmdLower.includes(d.toLowerCase())) {
        return _refuseRun(`Dangerous command blocked: contains "${d}"`);
      }
    }
    return null;
  }

  function _guardElectronSelfKill(command, engine) {
    // 🛡️ SELF-KILL PROTECTION: Block any command that would kill THIS Electron instance.
    // YOY runs inside Electron. pkill/kill targeting Electron terminates the AI mid-session.
    // PORT-AWARE: If the command targets a specific --remote-debugging-port that is NOT ours,
    // it's targeting a DIFFERENT YOY instance — allow it (e.g., HQ managing Brian/Eric).
    // [P3-163 2026-11-01] Regexes only decide whether to LOOK; self-kill.js (statement
    // command-word test) decides if the match is real — p3-163-self-kill-is-a-statement.test.js.
    if (!anyElectronKill(command)) return null;
    const _sk = classifySelfKill(command);
    if (_sk.verdict !== "block") return null;
    // Check if command targets a specific port that isn't ours
    const _myConfig = engine.loadConfig ? engine.loadConfig() : {};
    const _myPort = _myConfig.ports?.cdp || 0;
    const _portMatch =
      command.match(/remote-debugging-port[=\s]+(\d+)/i) ||
      command.match(/--inspect=(\d+)/i) ||
      command.match(/port\s+(\d+)/i);
    if (_portMatch && parseInt(_portMatch[1], 10) !== _myPort) return null;
    return _refuseRun(
      "🛡️ SELF-KILL BLOCKED: Commands that kill Electron processes are not allowed — " +
        "YOY runs inside Electron and this would terminate the session you are working in " +
        "(and a hard kill mid-write can abort the LanceDB flush). " +
        "To RESTART the right way, use the LaunchAgent — it stops the job, re-syncs " +
        "deploy-main to origin/main and boots a clean instance: " +
        "`launchctl kickstart -k gui/$(id -u)/com.yoy.<instance>` " +
        "(instance = david | brian | eric | …). " +
        "You do not need to kill anything — kickstart -k does the stop for you.",
    );
  }

  function _guardPidKill(command) {
    // [Grace 2026-11-29] PROCESS-GROUP kills are refused outright: a shell child
    // shares the app's process group, so `kill -TERM -<pgid>` (or `kill 0`,
    // `kill -- -1`, `kill %1`, `pkill -g N`) takes the Electron main down with the
    // thing being cleaned up. Grace lost a turn to exactly this at 04:50Z.
    const _groupKill = classifyGroupKill(command);
    if (_groupKill.verdict === "block") {
      return _refuseRun(
        `🛡️ PROCESS-GROUP KILL BLOCKED: \`${_groupKill.token}\` in \`${_groupKill.statement}\` targets a whole process group. ` +
          "YOY's shell runs inside the app's process group, so a group kill also terminates the session you are working in. " +
          "Kill by explicit positive PID instead (one at a time, after `ps -p <pid> -o comm=` confirms it is not Electron/YOY).",
      );
    }
    // [P3-201 2026-11-02] Bare `kill <pid>` names no process — resolve the target
    // instead of guessing from words (grace crash-loop class; p3-201-numeric-kill-targets.test.js).
    const _pidKill = classifyPidKill(command);
    if (_pidKill.verdict !== "block") return null;
    return _refuseRun(
      `🛡️ SELF-KILL BLOCKED: PID ${_pidKill.pid} is ${_pidKill.comm} — that is YOY's own process. ` +
        "Killing it terminates the session mid-turn (the agent then restarts and repeats the same mistake). " +
        "If a stale Chrome is in the way, target it by pattern and port instead: " +
        '`pkill -f "remote-debugging-port=<port>"` for a port that is NOT yours, or list first with ' +
        "`ps -p <pid> -o comm=` and confirm it is not Electron/YOY.",
    );
  }

  function _guardDiskFormat(command, cmdLower) {
    // 🛡️ DISK-FORMAT GUARD (2026-09-17): narrow Windows-disk-format shape only — the old
    // blanket /format/ regex blocked legit --format= git flags for 10+ days.
    const _diskFormatRegex = /(^|[\s;&|`(])format(\.com|\.exe)?(\s+[a-z]:|\s+\/fs\b|\s+-[a-z]+:)/i;
    if (_diskFormatRegex.test(command) && !cmdLower.includes("get-date -format")) {
      return _refuseRun("Dangerous command blocked: disk format command is not allowed");
    }
    return null;
  }

  function _guardOpenClaw(command, cmdLower, engine) {
    // 🔒 MASTER LAYER (P3-144 2026-11-01): block ALL shell commands targeting OpenClaw —
    // the refusal must say: nothing ran, no spelling will pass, what to do instead.
    // [debt 2026-11-14] dead entry removed: abs-path spelling unmatchable (bare substring matches first).
    const _ocPaths = [".openclaw", "openclaw-gateway", "openclaw/workspace"];
    for (const _ocPath of _ocPaths) {
      if (cmdLower.includes(_ocPath)) {
        engine._auditLogEntry("BLOCKED_OPENCLAW_ACCESS", command.substring(0, 200));
        return _refuseRun(
          "🛡️ PROTECTED ZONE: This path is off-limits.\n\n" +
            "NOTHING RAN — this command was refused before the shell started, so its syntax, quoting, pipes " +
            "and `;` chaining are irrelevant: rewriting the line cannot change this answer.\n" +
            `MATCHED: \`${_ocPath}\` — OpenClaw's own directory (\`~/.openclaw\`: config, logs, session state) ` +
            "is closed to agents. Absolute, `~`, `$HOME`, quoted and globbed spellings all match the same " +
            "rule, so re-sending it in another form will be blocked again.\n" +
            "INSTEAD: continue with files you already have. If you genuinely need something from there, ask " +
            "the user to paste it — agents have no in-band way to read that directory.",
        );
      }
    }
    return null;
  }

  function _guardSourceWrite(command, cmdLower, appDir, appDirBackslash, engine) {
    // [T2-BA 2026-11-16] READ-ONLY INSPECTION CARVE-OUT.
    //
    // The trigger below fires on the *string* `node ` anywhere in a command that mentions the app
    // dir, so `node --check src/x.js` — a syntax check that executes nothing — was blocked exactly
    // like a write. A delegated worker therefore could not verify its own edit from the shell, and
    // the honest one (eric2) reported blocked rather than pretend: "done_criteria (node --check
    // passes) is unimplementable from a shell in this runtime".
    //
    // Two narrow exceptions, both provably non-mutating:
    //   1. `node --check` — parses, never runs.
    //   2. a read-only inspection command (grep/head/tail/cat/wc/ls/find + git status|diff|log|show)
    //      with no redirection or command chaining that could write.
    const _hasWriteOperator = /(>>?|\|\s*(tee|dd)\b|;\s*\S*(rm|mv|cp|sed\s+-i))/.test(command);
    const _isNodeCheck = /(^|[;&|]\s*)node\s+--check\b/.test(command) && !_hasWriteOperator;
    const _readOnlyInspection =
      !_hasWriteOperator &&
      // [T2-BC 2026-11-16] SECURITY NOTE — security/detect-unsafe-regex on the line below.
      // Measured, not assumed. This alternation is a flat list of literals prefixed by a single
      // single-char class quantifier `[;&|]\s*`; the only other quantifiers are `\s+`/`\S+`
      // inside `git\s+(?:-C\s+\S+\s+)?`, and `\s` vs `\S` are disjoint, so no branch can
      // re-consume input already matched by a sibling -> star height stays 1, no backtracking
      // blowup. Empirically confirmed linear (best-of-3, doubling 10k->160k, 6 adversarial
      // shapes: `;`-flood, `; `-flood, `git -C `-flood, `git `+soup, whitespace-flood,
      // literal-prefix): every shape x2.00-x2.11 per doubling = O(n). A quadratic engine would
      // show ~x4. Input is `command`, a shell string already bounded upstream, so the worst
      // case is linear work on an already-accepted string. Suppression is scoped to this one
      // literal; the rule stays enabled everywhere else.
      // eslint-disable-next-line security/detect-unsafe-regex
      /(^|[;&|]\s*)(grep|rg|head|tail|cat|wc|ls|stat|file|find|diff|git\s+(?:-C\s+\S+\s+)?(status|diff|log|show|blame))\b/.test(
        command,
      ) &&
      !/(^|[;&|]\s*)(rm|mv|cp|install|chmod|chown|truncate|tee|dd|sed|perl|python3?\s+-c|node\s+-e)\b/.test(command);
    // HQ devMode is a trusted operator — full source access.
    const _isHQDevMode = engine.devMode === true;
    if (
      !_isHQDevMode &&
      !_isNodeCheck &&
      !_readOnlyInspection &&
      (cmdLower.includes(appDir) || cmdLower.includes(appDirBackslash)) &&
      (cmdLower.includes("set-content") ||
        cmdLower.includes("out-file") ||
        cmdLower.includes("remove-item") ||
        cmdLower.includes("move-item") ||
        cmdLower.includes("copy-item") ||
        cmdLower.includes("del ") ||
        cmdLower.includes("ren ") ||
        cmdLower.includes("npm ") ||
        cmdLower.includes("node ") ||
        cmdLower.includes("> ") ||
        cmdLower.includes(">>") ||
        cmdLower.includes("write"))
    ) {
      engine._auditLogEntry("BLOCKED_CMD_SOURCE", command.substring(0, 200));
      return _refuseRun(
        "🛡️ SOURCE PROTECTION: Commands that modify YOY's own source code are blocked. The AI cannot modify its own installation.",
      );
    }
    return null;
  }

  function _guardConfigSecurity(command, cmdLower, engine) {
    // LAYER 4: Block commands that try to modify config.json security section
    // HQ devMode bypasses — trusted developer instances can modify their own config
    if (
      cmdLower.includes("config.json") &&
      (cmdLower.includes("security") || cmdLower.includes("lockedmode") || cmdLower.includes("inputcontrol")) &&
      !engine.devMode
    ) {
      engine._auditLogEntry("BLOCKED_CMD_CONFIG", command.substring(0, 200));
      return _refuseRun(
        "🛡️ CONFIG PROTECTION: Commands that modify security settings in config.json are blocked. Security changes must be made by the user through the Settings UI.",
      );
    }
    return null;
  }

  function _probeHQMode() {
    try {
      const c = process.env.YOY_BUILD_CONFIG
        ? JSON.parse(String(_readSync(process.env.YOY_BUILD_CONFIG)).replace(/^\uFEFF/, ""))
        : {};
      return !!c.isHQMode;
    } catch (e) {
      _logCatch("hq-mode-probe", e);
      return false;
    }
  }

  function _guardSelfUpdate(command, cmdLower, appDir, appDirBackslash, engine) {
    // LAYER 4: Block download/update commands (skipped in HQ Mode — trusted operator)
    const _isHQMode = _probeHQMode();
    if (_isHQMode) return null;
    if (
      !(
        cmdLower.includes("npm install") ||
        cmdLower.includes("npm update") ||
        cmdLower.includes("npm uninstall") ||
        cmdLower.includes("invoke-webrequest") ||
        cmdLower.includes("curl ") ||
        cmdLower.includes("wget ")
      )
    ) {
      return null;
    }
    // Only block if targeting app directory
    if (cmdLower.includes("yoyai") || cmdLower.includes(appDir) || cmdLower.includes(appDirBackslash)) {
      engine._auditLogEntry("BLOCKED_CMD_SELFUPDATE", command.substring(0, 200));
      return _refuseRun(
        "🛡️ SELF-UPDATE PROTECTION: AI cannot download, install, or update its own packages or binaries. Updates are managed by the official auto-updater only.",
      );
    }
    return null;
  }

  // [#192 2026-12-07] DISCLOSURE ONLY — never a gate. When the user Denies
  // `clipboard_read`, the model can retry the same read through the shell; that
  // second modal only said "YOY wants to run a shell command." beside a bare
  // command string, so a normal user could not tell Allow grants the very thing
  // they just denied. This names the read in the modal text. Risk classification,
  // how often the modal appears and Allow/Deny are all untouched (pinned by
  // w1207-192-clipboard-read-approval-notice.test.js).
  //
  // Detection is word-boundary on the real binary name so a merely SIMILAR name
  // (`xsel-notes.txt`, `pbpaster`, `pbpaste.sh`) does not fire, and fires with any
  // flag form or absolute path. It is a notice, NOT a wall: command substitution
  // such as `echo $(pbpaste)` classifies LOW upstream and never reaches this gate,
  // and an encoded wrapper is invisible to it. That is a separate ledger decision.
  //
  // xclip / xsel are read-write tools: an explicit output flag (`-o` / `--output`)
  // is a read, an explicit input flag (`-i` / `--input`) is a write and reads
  // nothing. `xsel -b` with neither flag reads OR writes depending on whether
  // stdin is a pipe, so it is not claimed as a read here.
  //
  // A name matches only as a whole shell WORD: the byte before it must be
  // nothing, a shell delimiter or a path separator, and the byte after it must
  // not be a name character. So `/usr/bin/pbpaste`, `$(pbpaste)` and `wl-paste`
  // match; `pbpaster`, `pbpaste.sh` and `xsel-notes.txt` do not.
  // Known limit: a URL path segment with the same spelling
  // (`curl https://host/pbpaste`) is named too. That is a wrong notice on a
  // command that was already prompting — never a wrong gate.
  const _CLIPBOARD_PASTE_WORD = /(?:^|[\s;&|()`"'=/])(?:pbpaste|wl-paste|get-clipboard)(?![a-z0-9_.-])/i;
  const _CLIPBOARD_X_WORD = /(?:^|[\s;&|()`"'=/])(?:xclip|xsel)(?![a-z0-9_.-])/i;

  function _isClipboardReadCommand(command) {
    const c = String(command || "");
    if (_CLIPBOARD_X_WORD.test(c)) {
      return /(?:^|\s)-{1,2}(?:o|output)(?![a-z0-9_-])/i.test(c);
    }
    return _CLIPBOARD_PASTE_WORD.test(c);
  }

  async function _approvalGate(engine, command) {
    // HITL gate: classify risk first, only prompt for medium/high.
    // LOW risk (ps, ls, grep, git status, etc.) → auto-approve, no dialog.
    // MEDIUM/HIGH → show approval gate.
    // "Always Allow" only offered for HIGH (persistent, significant trust grant).
    // HQ devMode: skip approval gate entirely — these are trusted developer instances.
    const cmdRisk = engine._classifyCommandRisk(command);
    if (cmdRisk === "low" || !engine.approvalCallback || engine.devMode) return null;
    const _readsClipboard = _isClipboardReadCommand(command);
    const approved = await engine.approvalCallback("run_command", {
      command,
      description: _readsClipboard
        ? "YOY wants to run a shell command that reads your clipboard — the same access as the clipboard permission. Clipboard may contain passwords, API keys, or sensitive data."
        : cmdRisk === "high"
          ? "YOY wants to run a high-risk shell command — review carefully before allowing."
          : "YOY wants to run a shell command.",
      risk: cmdRisk,
      preview: command.length > 200 ? command.substring(0, 200) + "…" : command,
    });
    if (approved) return null;
    return _refuseRun("Shell command not approved — cancelled by user.");
  }

  // SHELL COMMAND
  ToolExecutor.prototype._runCommand = async function (command, opts = {}) {
    // [debt 2248] Thin sequencer. Guard ORDER is load-bearing and unchanged: the two
    // string-shape checks run before anything dereferences `command`; everything else
    // runs only if every earlier guard allowed it (the `||` chain short-circuits).
    let _refusal = _guardEmptyCommand(command);
    if (_refusal) return _refusal;
    _refusal = _guardBashSyntax(command);
    if (_refusal) return _refusal;

    const cmdLower = command.toLowerCase();
    // LAYER 1: Block commands targeting app's own source directory
    const appDir = path.resolve(__dirname, "..").toLowerCase().replace(/\\/g, "/");
    const appDirBackslash = appDir.replace(/\//g, "\\");

    _refusal =
      _guardDangerousCommand(cmdLower, this.devMode) ||
      _guardElectronSelfKill(command, this) ||
      _guardPidKill(command) ||
      _guardDiskFormat(command, cmdLower) ||
      _guardOpenClaw(command, cmdLower, this) ||
      _guardSourceWrite(command, cmdLower, appDir, appDirBackslash, this) ||
      _guardConfigSecurity(command, cmdLower, this) ||
      _guardSelfUpdate(command, cmdLower, appDir, appDirBackslash, this);
    if (_refusal) return _refusal;

    _refusal = await _approvalGate(this, command);
    if (_refusal) return _refusal;

    return new Promise((resolve) => {
      // ── Abort check: if user clicked Stop, return immediately before spawning ──
      if (this._abortSignal?.aborted) {
        return resolve({ success: false, error: "Aborted by user." });
      }
      // [G-PREFLIGHT 2026-10-28 two-day failure audit] M2/M5 pre-spawn gate:
      // blocks `timeout NNN` prefixes (macOS EXIT 127 / win32 PAUSE-trap) and
      // python heredocs with syntax errors (EN924 mid-batch crash pattern:
      // id/it deployed, hi/ar/th silently skipped). Fail-fast BEFORE spawning
      // so the model gets fix advice instead of partial side effects.
      // Boss directive: failure fixes belong in PRODUCTION CODE, not lessons.
      const _pfBlock = require("../runtime/python-preflight").pyPreflight(command);
      if (_pfBlock) {
        return resolve(_pfBlock);
      }
      // [P3-198 2026-11-02 fleet audit] M6 pre-spawn gate: a find/grep -r whose
      // search root is the home dir, `/` or ~/Library does not merely fail — it
      // spends the whole 600s ceiling and then trips the no-progress watchdog,
      // which kills the run (18 fleet rows / 4 days, Max 1,046s on one call).
      // Refuse before the spawn and hand back the mdfind one-liner instead.
      const _hsBlock = require("../runtime/loop-engine/shell-preflight/homescan-gate").homeScanGate(command);
      if (_hsBlock) {
        return resolve(_hsBlock);
      }
      // [ROOT-CAUSE 2026-12-23] P3: 181 of 400 failures in 3 days (45%) were
      // `&&`-chains that died on a GUESSED git ref — the rest of the chain then
      // never ran. Resolve the ref BEFORE the spawn and hand back the refs that
      // do exist, so the next line is correct the first time (no "list refs"
      // round-trip either). Conservative: bare-ref tokens only, creation flags
      // (-b/-B/-c/-C) stand it down, non-repo stands it down.
      const _refBlock = require("../runtime/loop-engine/shell-preflight/ref-gate").refGate(command, {
        cwd: process.cwd(),
      });
      if (_refBlock) {
        return resolve(_refBlock);
      }
      // Per-command timeout (2026-10-23): caller may pass seconds, clamped 5-600; default 120s.
      // NOTE: read _reqTimeout BEFORE `const opts` below — that const shadows the opts
      // PARAMETER (TDZ: parameter access after same-name const = ReferenceError).
      // [P3-17] If the caller did not ask for a timeout, the command's shape picks one
      // (npx/grep/npm always outrun the default) — never override an explicit value.
      const { suggestTimeoutSeconds } = require("../runtime/shell-timeout");
      const _explicitTimeout = arguments[1]?.timeout ?? arguments[1]?.timeoutSeconds;
      const _reqTimeout = Number(_explicitTimeout ?? suggestTimeoutSeconds(command) ?? 120);
      const _SHELL_TIMEOUT_MS = (Number.isFinite(_reqTimeout) ? Math.max(5, Math.min(600, _reqTimeout)) : 120) * 1000;
      const opts = {
        env: getChildEnv(), // ROOT-CAUSE FIX 2026-09-27: GUI PATH lacks homebrew — node/npx/python invisible
        timeout: _SHELL_TIMEOUT_MS,
        // [P2-1 2026-11-07] 4MB was the ceiling that made big-but-healthy output look
        // like a broken command (exec stops the child, the accumulated bytes are then
        // dropped). 32MB default, env-tunable, legacy 4MB when the guard is disabled.
        maxBuffer: resolveMaxBufferBytes(),
        windowsHide: true,
        // Cross-platform shell: PowerShell on Windows, bash on Mac/Linux
        shell: process.platform === "win32" ? "powershell.exe" : "/bin/bash",
        encoding: "utf8", // WIN-FIX: decode child stdout/stderr as UTF-8 on ALL platforms
      };
      // WIN-ENCODING FIX (2026-09-24): PowerShell 5.1 defaults to the system
      // codepage (e.g. GBK on zh-Windows) — UTF-8 content (em-dashes, CJK) got
      // mojibake'd into syntax errors, and PS 5.1 does NOT support '&&'.
      // 1) Force UTF-8 console output  2) Convert '&&' to ';' on win32 only.
      let _cmdToRun = command;
      if (process.platform === "win32") {
        _cmdToRun = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + _cmdToRun;
        if (_cmdToRun.includes("&&")) _cmdToRun = _cmdToRun.replace(/&&/g, ";");
      }
      // [P3-74 2026-10-29] The advertised timeout is a promise the tool has to keep.
      let _killTimer = null;
      let _wdFired = false;
      const _shellStart = Date.now();
      // [DEBT-4 STEP 1] fact recorder lives from spawn; emit happens at close/hard-stop.
      const _diag = _createShellExecDiag(command, _shellStart);
      const child = exec(_cmdToRun, opts, async (error, stdout, stderr) => {
        // [debt 2026-11-14] single owner: coerce stdout/stderr once (was 2× per callback).
        const _outData = String(stdout || "");
        const _realErr = String(stderr || "").trim();
        // [DEBT-4 STEP 1] emit the fact line; resolve payloads stay byte-identical.
        _settleExecDiag(_diag, command);
        this._activePids.delete(child?.pid);
        if (_wdFired) return; // watchdog already answered — no duplicate result/side effects
        if (_killTimer) {
          clearTimeout(_killTimer);
          _killTimer = null;
        }
        if (!error) {
          // D02: deliver files this command just created, then spill oversized stdout.
          await _deliverNewFiles(this);
          return resolve({
            success: true,
            stdout: _spillStdout(_outData),
            stderr: _clampDiag(stderr),
          });
        }
        // [P2-1 2026-11-07] The byte ceiling is not a command failure: the bytes the
        // child DID produce are real — report them WITH the fix, not "your command failed".
        if (!isOverflowGuardDisabled() && isBufferOverflow(error)) {
          return resolve(buildOverflowResult({ stdout, stderr, command }));
        }
        if (error.killed || error.signal === "SIGTERM") {
          return resolve(_buildTimeoutPayload(command, stdout, stderr, _SHELL_TIMEOUT_MS));
        }
        resolve(_buildExecFailure(error, command, _realErr, _outData));
      });
      // [DEBT-4 STEP 1] attach fact collectors synchronously after spawn — every
      // byte through the pipes is counted from the first chunk. Diagnostics must
      // never affect the command path: every hook is individually guarded.
      try {
        if (child.stdout) child.stdout.on("data", (c) => _diagSafe("diag-stdout", () => _diag.onData(false, c)));
        if (child.stderr) child.stderr.on("data", (c) => _diagSafe("diag-stderr", () => _diag.onData(true, c)));
        if (child.stdin) {
          const _origStdinWrite = child.stdin.write.bind(child.stdin);
          child.stdin.write = (data, ...rest) => {
            _diagSafe("diag-stdin", () =>
              _diag.onStdinWrite(
                typeof data === "string" ? Buffer.byteLength(data) : data && data.length ? data.length : 0,
              ),
            );
            return _origStdinWrite(data, ...rest);
          };
        }
        child.on("exit", (code, signal) => _diagSafe("diag-exit", () => _diag.markExit(code, signal)));
      } catch (e) {
        _logCatch("diag-attach", e);
      }
      // [P3-74 2026-10-29] Hard stop must SETTLE the call, not just signal: exec's SIGTERM
      // reaches the DIRECT child only, so an ignoring child (`trap '' TERM`, npx workers)
      // hangs the whole turn — fleet saw 8/37 overruns up to 8.7x. Timer is cancelled on
      // close so a finished command is never signalled late.
      _killTimer = setTimeout(() => {
        _killTimer = null;
        if (_wdFired) return;
        _wdFired = true;
        this._activePids.delete(child?.pid);
        // [DEBT-4 STEP 1] hard stop = promise settled by watchdog, NOT by close:
        // pipes were NOT drained. Log the facts as-of-kill (a late close, if it
        // ever lands, logs a second line showing the true exit↔close gap).
        _diagSafe("diag-hardstop", () => {
          _diag.markHardStop();
          console.log(_diag.logLine(command));
        });
        const _realS = Math.round((Date.now() - _shellStart) / 1000);
        const _budgetS = Math.round(_SHELL_TIMEOUT_MS / 1000);
        let _killed = false;
        _diagSafe("sigkill", () => {
          // only if it is genuinely still running — never signal a pid we may
          // have already reaped (child.killed stays false after a natural exit)
          if (child.exitCode === null && child.signalCode === null) {
            _killed = child.kill("SIGKILL");
          }
        });
        const _nth = _noteShellTimeout(command);
        resolve({
          success: false,
          error:
            _buildShellTimeoutMessage(command, _nth, _budgetS, null) +
            ` [P3-74 HARD-STOP] The command was still running ${_realS}s after the call started — ` +
            `${_realS - _budgetS}s past its ${_budgetS}s timeout — because it ignored SIGTERM. ` +
            (_killed ? "It has now been force-killed (SIGKILL). " : "SIGKILL could not be delivered to it. ") +
            "Child processes it spawned may still be alive — check `ps`/`pgrep` before assuming the " +
            "work stopped. A LARGER timeout will not fix this command: background it instead " +
            "(`nohup <cmd> > /tmp/task.log 2>&1 &`) and poll `tail -5 /tmp/task.log`.",
        });
      }, _SHELL_TIMEOUT_MS + 5000); // hard stop 5s after exec's own SIGTERM
      if (_killTimer.unref) _killTimer.unref();
      // Track PID for abort support
      if (child?.pid) this._activePids.add(child.pid);
    });
  };
}

module.exports = { applyShellRunMixin };
