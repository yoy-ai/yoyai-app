// single owner: dirPath resolution for executor-tail family (was duplicated 5 sites)
function _argsDirPath(args) {
  return args.dirPath || args.path || process.cwd();
}

// single owner: git-family fail envelope — was 4 byte-identical inline twins; output byte-identical
const _gitFail = (tool, e) => ({ success: false, error: tool + " failed: " + e.message });

/**
 * executor-tail-family.js — AME Cycle 39 verbatim extraction from tool-executor.js
 *
 * Two switch-arm families moved byte-for-byte out of ToolExecutor._executeToolCore:
 *   _caseGitTestsFamily      — git_status / git_diff / git_commit / git_log /
 *                              run_tests (_yoyPyBin arrives via deps closure)
 *   _caseEmailCalendarFamily — email_* / calendar_* AI-assistant delegators
 *
 * Excluded on purpose (live-let references — needs accessor refactor first):
 *   plan_project / review_code / challenge_decision / research_topic
 *
 * Contract (locked by src/tests/unit/r44-tool-executor-tail-family-split.test.js):
 *   - method switch bodies are byte-identical to the original arms (G1 vs .bak)
 *   - every case label ALSO stays in tool-executor.js dispatch — r14 ghost-guard
 *     and dispatch-parity scan the MAIN file only; mixin-only labels would be
 *     invisible to them (vacuous-degradation guard, Cycle 18 lesson)
 *   - deps._yoyPyBin is a live module-scope binding from tool-executor,
 *     passed by reference inside deps — never destructured
 */

const { exec, spawn, execSync } = require("child_process");
const { getChildEnv } = require("../runtime/child-env");
const path = require("path");
const logger = require("../runtime/logger");
const { expandUserPath } = require("../runtime/paths");
const boundary = require("../runtime/util/boundary-fs");

// [DEBT 2026-11-16 queue#86] Audited fs boundary for this family — same shape
// as #3302 (shell-exec-engine-family). All three owners are read-only probes
// on agent-supplied paths; none ever writes. The NUL guard rejects the one
// byte that turns a "path" into an argv/option-injection vector.
const _noNul = (p, op) => {
  if (typeof p !== "string" || p.includes("\0")) throw new Error("audited-fs: rejected path for " + op);
  return p;
};
const _statSync = (p) => boundary.stat(_noNul(p, "stat"));
const _existsSync = (p) => boundary.exists(_noNul(p, "exists"));
const _readFileSync = (p) => boundary.read(_noNul(p, "read"), "utf8");

function applyExecutorTailFamily(ToolExecutor, deps = {}) {
  const _yoyPyBin = deps._yoyPyBin;

  /**
   * [DEBT 2026-11-14] Single owner for this family's best-effort swallows.
   * Five catch bodies carried comments only, so the AST census counted them as
   * empty sinks: a real failure on any of these paths left no trail at all.
   * One owner now emits a bounded 200-char trail on the logger warn channel.
   * logger.log() already wraps its own write in a try/catch, so this cannot
   * throw, needs no latch, never retries and never rethrows — each caller's
   * fallback below stays exactly the contract it already was.
   */
  const SWALLOW_TRAIL_MAX = 200;
  function _noteTailSwallowed(site, err) {
    const detail = (err && err.message) || String(err == null ? "" : err);
    logger.warn(`[executor-tail:${site}] swallowed: ${String(detail).slice(0, SWALLOW_TRAIL_MAX)}`);
  }

  /**
   * [P3-8 2026-10-27 fleet audit] Deleted cwd is reported as "/bin/sh ENOENT".
   *
   * Fleet evidence (2-7 rows per window on Brian): `git_status failed:
   * spawnSync /bin/sh ENOENT`. Nothing was wrong with git — the agent's
   * dirPath (or process.cwd()) pointed at a directory that no longer existed
   * (removed worktree / cleaned temp dir), and Node surfaces a bad `cwd` as an
   * ENOENT on the shell it was about to spawn. The bare error gave the model
   * nothing to act on, so it retried the identical call until it burned the turn.
   */
  function _resolveGitCwd(dirPath) {
    // [P3-25 2026-10-27] "~" is ours to expand here too, so the helper stays
    // self-contained for direct callers (tests, future arms).
    const _expanded = expandUserPath(String(dirPath));
    let resolved = null;
    try {
      resolved = path.resolve(String(_expanded));
    } catch (_) {
      // optional: an unparseable dirPath becomes null → actionable error below
      resolved = null;
    }
    if (resolved) {
      try {
        if (_statSync(resolved).isDirectory()) return { dir: resolved };
      } catch (_) {
        /* best-effort: missing dir → fall through to the actionable error */
        _noteTailSwallowed("resolve-git-cwd-stat", _);
      }
    }
    const suggestions = [];
    let probe = resolved || process.cwd();
    for (let i = 0; i < 5 && probe; i++) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
      try {
        if (_statSync(probe).isDirectory()) suggestions.push(probe);
      } catch (_) {
        /* best-effort: skip unreadable ancestors, keep walking up */
        _noteTailSwallowed("resolve-git-cwd-ancestor", _);
      }
      if (suggestions.length >= 3) break;
    }
    const hint = suggestions.length ? ` Existing directories you can pass as dirPath: ${suggestions.join(", ")}.` : "";
    return {
      dir: null,
      error:
        `working directory does not exist: ${resolved}. ` +
        `Node reports this as "spawnSync /bin/sh ENOENT" — it is a deleted or missing cwd, NOT a git problem. ` +
        `Pick an existing folder (git rev-parse --show-toplevel / pwd) and pass it as dirPath.` +
        hint,
    };
  }

  // ── Git family + run_tests (verbatim, AME C39) ──
  ToolExecutor.prototype._caseGitTestsFamily = async function (toolName, args) {
    // [P3-25 2026-10-27] Expand a leading "~" BEFORE the arms run. They hand the
    // value straight to path.resolve(), so "~/YOY/source" became
    // "<cwd>/~/YOY/source" — a directory that can never exist. Fleet evidence
    // (2026-10-27, Brian): 13 git_status/git_log failures in the retained window,
    // every one of them passing "~/YOY/source", i.e. the exact form every other
    // path tool accepts. The agent read "spawnSync /bin/sh ENOENT" as "git is
    // broken" and retried the same call until it burned the turn.
    // Normalising here keeps the C39 arm bodies verbatim (r44 G1).
    if (args && typeof args === "object") {
      let normalized = null;
      for (const key of ["dirPath", "path"]) {
        const value = args[key];
        if (typeof value === "string" && value.startsWith("~")) {
          if (!normalized) normalized = { ...args };
          normalized[key] = expandUserPath(value);
        }
      }
      if (normalized) args = normalized;
    }

    switch (toolName) {
      case "git_status":
        return await this._caseGitStatus(args);
      case "git_diff":
        return await this._caseGitDiff(args);
      case "git_commit":
        return await this._caseGitCommit(args);
      case "git_log":
        return await this._caseGitLog(args);
      case "run_tests":
        return await this._caseRunTests(args);
      default:
        return { success: false, error: `Tool not implemented: ${toolName}` };
    }
  };

  ToolExecutor.prototype._caseGitStatus = async function (args) {
    const dirPath = _argsDirPath(args);
    try {
      const _cwd = _resolveGitCwd(dirPath);
      if (!_cwd.dir) return { success: false, error: _cwd.error };
      const resolved = _cwd.dir;
      const status = execSync("git status --porcelain=v1", { cwd: resolved, encoding: "utf8", timeout: 10000 });
      const branch = execSync("git rev-parse --abbrev-ref HEAD", {
        cwd: resolved,
        encoding: "utf8",
        timeout: 5000,
      }).trim();
      const lines = status.trim().split("\n").filter(Boolean);
      const staged = lines.filter((l) => l[0] !== " " && l[0] !== "?").map((l) => l.trim());
      const unstaged = lines.filter((l) => l[0] === " " && l[1] !== "?").map((l) => l.trim());
      const untracked = lines.filter((l) => l[0] === "?").map((l) => l.trim());
      return {
        success: true,
        branch,
        staged,
        unstaged,
        untracked,
        totalChanges: lines.length,
      };
    } catch (e) {
      return _gitFail("git_status", e);
    }
  };
  ToolExecutor.prototype._caseGitDiff = async function (args) {
    const dirPath = _argsDirPath(args);
    const staged = args.staged !== false;
    try {
      const _cwd = _resolveGitCwd(dirPath);
      if (!_cwd.dir) return { success: false, error: _cwd.error };
      const resolved = _cwd.dir;
      const cmd = staged ? "git diff --cached" : "git diff";
      const diff = execSync(cmd, { cwd: resolved, encoding: "utf8", timeout: 15000, maxBuffer: 1024 * 1024 * 5 });
      return {
        success: true,
        staged,
        diff: diff.slice(0, 10000),
        truncated: diff.length > 10000,
      };
    } catch (e) {
      return _gitFail("git_diff", e);
    }
  };
  ToolExecutor.prototype._caseGitCommit = async function (args) {
    const dirPath = _argsDirPath(args);
    const message = args.message;
    if (!message) return { success: false, error: "message is required" };
    const addAll = args.addAll !== false;
    try {
      const _cwd = _resolveGitCwd(dirPath);
      if (!_cwd.dir) return { success: false, error: _cwd.error };
      const resolved = _cwd.dir;
      if (addAll) execSync("git add -A", { cwd: resolved, encoding: "utf8", timeout: 10000 });
      execSync("git commit -m " + JSON.stringify(message), { cwd: resolved, encoding: "utf8", timeout: 15000 });
      const log = execSync("git log --oneline -1", { cwd: resolved, encoding: "utf8", timeout: 5000 }).trim();
      return { success: true, committed: true, message, logEntry: log };
    } catch (e) {
      return _gitFail("git_commit", e);
    }
  };
  ToolExecutor.prototype._caseGitLog = async function (args) {
    const dirPath = _argsDirPath(args);
    const count = args.count || 10;
    try {
      const _cwd = _resolveGitCwd(dirPath);
      if (!_cwd.dir) return { success: false, error: _cwd.error };
      const resolved = _cwd.dir;
      const log = execSync("git log --oneline -" + count, { cwd: resolved, encoding: "utf8", timeout: 10000 });
      const entries = log
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const match = line.match(/^([a-f0-9]+) (.+)$/);
          return match ? { hash: match[1], message: match[2] } : { raw: line };
        });
      return { success: true, entries, count: entries.length };
    } catch (e) {
      return _gitFail("git_log", e);
    }
  };
  // ── run_tests single-owner steps (extracted verbatim from the old
  // _caseRunTests monolith; guard order, envelopes and failure accumulation
  // unchanged — splitting only, no behaviour edits) ──

  // Owner 1: resolve the runner command from framework arg + repo fingerprints
  // (package.json scripts/deps, pytest.ini / setup.cfg override).
  ToolExecutor.prototype._runTestsResolveCmd = function (resolved, testArgs, testFramework) {
    let cmd = null;
    if (testFramework === "auto") {
      const pkgPath = path.join(resolved, "package.json");
      let hasJest = false,
        hasMocha = false,
        hasVitest = false;
      try {
        const pkg = JSON.parse(_readFileSync(pkgPath));
        if (pkg.devDependencies?.jest || pkg.dependencies?.jest) hasJest = true;
        if (pkg.devDependencies?.mocha || pkg.dependencies?.mocha) hasMocha = true;
        if (pkg.devDependencies?.vitest || pkg.dependencies?.vitest) hasVitest = true;
        if (pkg.scripts?.test && pkg.scripts.test !== 'echo "Error: no test specified" && exit 1') {
          cmd = "npm test -- " + testArgs;
        }
      } catch (_) {
        /* best-effort optional package.json probe — unreadable pkg falls back to the framework heuristics below; safe to ignore */
        _noteTailSwallowed("pkg-json-probe", _);
      }
      if (!cmd) {
        if (hasJest) cmd = "npx jest " + testArgs;
        else if (hasVitest) cmd = "npx vitest run " + testArgs;
        else if (hasMocha) cmd = "npx mocha " + testArgs;
        else cmd = "npm test " + testArgs;
      }
    } else if (testFramework === "jest") cmd = "npx jest " + testArgs;
    else if (testFramework === "vitest") cmd = "npx vitest run " + testArgs;
    else if (testFramework === "mocha") cmd = "npx mocha " + testArgs;
    else if (testFramework === "pytest") cmd = '"' + _yoyPyBin() + '" -m pytest ' + testArgs;
    else cmd = "npm test " + testArgs;

    // Check for Python tests
    if (
      (testFramework === "auto" && _existsSync(path.join(resolved, "pytest.ini"))) ||
      _existsSync(path.join(resolved, "setup.cfg"))
    ) {
      cmd = '"' + _yoyPyBin() + '" -m pytest ' + testArgs;
    }
    return cmd;
  };

  // Owner 2: best-effort process-group SIGTERM with direct-kill fallback
  // (child already gone is expected and swallowed via bounded note).
  ToolExecutor.prototype._runTestsKillTree = function (child) {
    try {
      if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch (_kt) {
      /* best-effort process-group SIGTERM — non-fatal; fall back to direct child.kill */
      try {
        child.kill("SIGTERM");
      } catch (_kt2) {
        /* child already gone — expected, safe to ignore */
        _noteTailSwallowed("kill-tree-child-gone", _kt2);
      }
    }
  };

  // Owner 3: spawn the resolved command via /bin/sh as a detached process-group
  // leader with bounded capture, abort gate and a hard cap. Resolves
  // { out, err, code } exactly like the old inline promise did.
  ToolExecutor.prototype._runTestsSpawn = async function (cmd, resolved, capMs) {
    return await new Promise((resolve) => {
      if (this._abortSignal?.aborted) return resolve({ out: "", err: "Aborted by user." });
      // [R01-F010] spawn+detached is REQUIRED here, not exec: exec IGNORES
      // `detached`, so its shell stayed in OUR process group and
      // killActivePids' process.kill(-pid) failed silently (ESRCH) for
      // every child — a user Stop then left grandchildren (npx vitest →
      // node) orphaned and writing files after cancel. spawn+detached makes
      // the shell a process-group LEADER, so one process.kill(-pid) reaps
      // the whole tree.
      const child = spawn("/bin/sh", ["-c", cmd], {
        env: getChildEnv(), // ROOT-CAUSE FIX 2026-09-27: GUI PATH lacks homebrew
        cwd: resolved,
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const _MAXBUF = 1024 * 1024 * 5;
      let _out = "",
        _err = "",
        _outLen = 0,
        _errLen = 0,
        _settled = false,
        _killTimer = null;
      const _done = (code) => {
        if (_settled) return;
        _settled = true;
        if (_killTimer) clearTimeout(_killTimer);
        this._activePids.delete(child.pid);
        resolve({ out: _out, err: _err, code: typeof code === "number" ? code : null });
      };
      child.stdout.on("data", (d) => {
        if (_outLen < _MAXBUF) {
          _out += d.toString("utf8");
          _outLen += d.length;
        }
      });
      child.stderr.on("data", (d) => {
        if (_errLen < _MAXBUF) {
          _err += d.toString("utf8");
          _errLen += d.length;
        }
      });
      _killTimer = setTimeout(() => {
        this._runTestsKillTree(child);
      }, capMs);
      child.on("close", (code) => _done(code));
      child.on("error", (e) => {
        _err += (e && e.message) || String(e);
        _done();
      });
      if (child?.pid) this._activePids.add(child.pid);
    });
  };

  // Owner 4: parse runner output and build the success/failure envelope.
  // [P3-30 2026-10-27 fleet audit] This arm used to return
  // `success:false` with NO `error` field (only `output`). Telemetry
  // copies `result.error`, so every failing run_tests call across the
  // fleet was logged as `error: undefined` — two such rows in one 6h
  // window (Brian 07:34Z, DavidParker 07:17Z — the latter had to be
  // re-run by hand just to learn which suite broke). The agent also got
  // no headline reason, only raw runner text, and re-called the tool.
  // Every failure branch now names what failed and how to act on it.
  ToolExecutor.prototype._runTestsEnvelope = function (stdout, stderr, ctx) {
    const passedMatch = stdout.match(/(\d+)\s+pass/i);
    const failedMatch = stdout.match(/(\d+)\s+fail/i);
    const passed = passedMatch ? parseInt(passedMatch[1], 10) : 0;
    const failed = failedMatch ? parseInt(failedMatch[1], 10) : 0;
    const success = failed === 0 && passed > 0;

    const _tail = (stdout + (stderr ? "\n" + stderr : "")).slice(0, 5000);

    if (success) {
      return {
        success,
        command: ctx.cmd,
        framework: ctx.framework,
        passed,
        failed,
        exitCode: ctx.exitCode,
        output: _tail,
      };
    }

    let _why;
    if (failed > 0) {
      _why = `${failed} test(s) failed${passed ? `, ${passed} passed` : ""}`;
    } else if (passed === 0) {
      _why = `no test results parsed (0 passed) — the runner may have found no tests, or the framework detection picked the wrong command`;
    } else {
      _why = `runner exited with code ${ctx.exitCode} but no failures were parsed`;
    }
    const _firstFail = stdout
      .split("\n")
      .filter((l) => /(^|\s)(FAIL|✕|×|✗|AssertionError)/.test(l))
      .slice(0, 3)
      .map((l) => l.trim())
      .join(" | ");

    return {
      success: false,
      error:
        `run_tests failed: ${_why}` +
        (_firstFail ? ` — first failures: ${_firstFail.slice(0, 400)}` : "") +
        ` (cmd: ${ctx.cmd})`,
      command: ctx.cmd,
      framework: ctx.framework,
      passed,
      failed,
      exitCode: ctx.exitCode,
      output: _tail,
    };
  };

  ToolExecutor.prototype._caseRunTests = async function (args) {
    const dirPath = _argsDirPath(args);
    const testArgs = args.args || "";
    const testFramework = args.framework || "auto";
    try {
      const resolved = path.resolve(dirPath);
      if (!_existsSync(resolved)) return { success: false, error: "Directory not found: " + resolved };

      // [R01-F009] execSync froze the whole event loop for up to args.timeout
      // (uncapped) — abort, watchdog, UI updates ALL dead while tests ran.
      // Root cause of "agent thinking 5+ min, Stop unresponsive" class bugs.
      // Converted to async exec + PID tracking + hard 10-min cap + abort gate.
      const cmd = this._runTestsResolveCmd(resolved, testArgs, testFramework);
      const _rtCapMs = Math.min(Number(args.timeout) || 120000, 600000);
      let stdout = "",
        stderr = "",
        exitCode = null;
      try {
        const _rt = await this._runTestsSpawn(cmd, resolved, _rtCapMs);
        stdout = _rt.out;
        stderr = _rt.err;
        exitCode = _rt.code;
      } catch (e) {
        /* best-effort partial capture — keep whatever the timed-out run produced; non-fatal, exitCode stays null */
        stdout = e.stdout || "";
        stderr = e.stderr || "";
      }
      return this._runTestsEnvelope(stdout, stderr, { cmd, framework: testFramework, exitCode });
    } catch (e) {
      return {
        success: false,
        error: "run_tests failed: " + e.message,
      };
    }
  };

  // ── AI Email & Calendar Assistant delegators (verbatim, AME C39) ──
  ToolExecutor.prototype._caseEmailCalendarFamily = async function (toolName, args) {
    switch (toolName) {
      // ── AI Email & Calendar Assistant ──────────────────────────────
      case "email_read":
      case "email_summary":
      case "email_search":
      case "email_classify":
      case "email_extract_actions":
      case "email_contact_insights": {
        const mod = this._getAIAssistantModule("emailIntelligence");
        if (!mod)
          return {
            success: false,
            error: "Email Intelligence module not available",
          };
        const fn = {
          email_read: "getSmartSummary",
          email_summary: "getSmartSummary",
          email_search: "searchEmails",
          email_classify: "classifyEmail",
          email_extract_actions: "extractActionItems",
          email_contact_insights: "getContactInsights",
        }[toolName];
        return await mod[fn](args);
      }
      case "email_draft_reply":
      case "email_draft_new":
      case "email_refine_draft": {
        const mod = this._getAIAssistantModule("draftEngine");
        if (!mod) return { success: false, error: "Draft Engine module not available" };
        const fn = {
          email_draft_reply: "draftReply",
          email_draft_new: "draftNew",
          email_refine_draft: "refineDraft",
        }[toolName];
        return await mod[fn](args);
      }
      case "email_submit_draft":
      case "email_approve_draft":
      case "email_reject_draft":
      case "email_cancel_auto_send":
      case "email_get_queued":
      case "email_get_draft": {
        const mod = this._getAIAssistantModule("approvalGateway");
        if (!mod)
          return {
            success: false,
            error: "Approval Gateway module not available",
          };
        const fn = {
          email_submit_draft: "submitDraft",
          email_approve_draft: "approveDraft",
          email_reject_draft: "rejectDraft",
          email_cancel_auto_send: "cancelAutoSend",
          email_get_queued: "getQueuedDrafts",
          email_get_draft: "getDraftById",
        }[toolName];
        return await mod[fn](args);
      }
      case "calendar_today":
      case "calendar_upcoming":
      case "calendar_meeting_prep":
      case "calendar_find_free_slots":
      case "calendar_check_conflicts":
      case "calendar_create_event": {
        const mod = this._getAIAssistantModule("calendarIntelligence");
        if (!mod)
          return {
            success: false,
            error: "Calendar Intelligence module not available",
          };
        // Some calendar functions expect positional params, not a single args object.
        if (toolName === "calendar_find_free_slots") {
          return await mod.findFreeSlots(args?.date, args?.durationMinutes, args?.workHours);
        }
        if (toolName === "calendar_check_conflicts") {
          return await mod.checkConflicts(args?.startTime, args?.endTime);
        }
        if (toolName === "calendar_meeting_prep") {
          return await mod.getMeetingPrep(typeof args === "string" ? args : args?.eventId);
        }
        const fn = {
          calendar_today: "getTodaySchedule",
          calendar_upcoming: "getUpcomingEvents",
          calendar_create_event: "createEvent",
        }[toolName];
        return await mod[fn](args);
      }

      default:
        return { success: false, error: `Tool not implemented: ${toolName}` };
    }
  };

  // ── P3-188: git_commit timeout → measured state ───────────────────────────
  // The verbatim arm above is left byte-identical (r44 G1 zone guard): it caps
  // `git commit` at 15s with no timeout argument, and when it fires the caller
  // got the bare string "git_commit failed: spawnSync /bin/sh ETIMEDOUT" — no
  // state, no next step, while (measured) git itself kept running detached and
  // the tree read clean with the work parked in the hook's backup stash.
  // So wrap the arm instead of editing it: capture HEAD before, and only on a
  // timeout re-read the repo and report what actually happened.
  {
    const _armVerbatim = ToolExecutor.prototype._caseGitTestsFamily;
    if (_armVerbatim && !_armVerbatim.__p3_188) {
      const {
        isGitCommitTimeoutError,
        gitHead,
        describeGitCommitTimeout,
      } = require("../runtime/git-commit-timeout-state");
      const _wrapped = async function _caseGitTestsFamilyP3187(toolName, args) {
        if (toolName !== "git_commit") return _armVerbatim.call(this, toolName, args);
        let _dir = null;
        let _headBefore;
        try {
          const _raw = (args && (args.dirPath || args.path)) || process.cwd();
          const _cwd = _resolveGitCwd(_raw);
          if (_cwd && _cwd.dir) {
            _dir = _cwd.dir;
            _headBefore = gitHead(_dir);
          }
        } catch (_e) {
          /* head-before unavailable — expected; the timeout message says UNKNOWN rather than guessing. safe to ignore */
          _noteTailSwallowed("git-head-before", _e);
        }
        const _t0 = Date.now();
        const res = await _armVerbatim.call(this, toolName, args);
        if (!res || res.success !== false || !_dir) return res;
        const _msg = String(res.error || "");
        if (!isGitCommitTimeoutError(_msg)) return res;
        return {
          ...res,
          error: describeGitCommitTimeout({
            dir: _dir,
            headBefore: _headBefore,
            elapsedMs: Date.now() - _t0,
            originalError: _msg,
          }),
        };
      };
      _wrapped.__p3_188 = true;
      ToolExecutor.prototype._caseGitTestsFamily = _wrapped;
    }
  }
}

module.exports = { applyExecutorTailFamily };
