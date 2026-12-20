/**
 * block-run.js — P1 JIT Action Block Engine
 *
 * THE SMOOTHNESS FIX: LLM defines an entire action sequence in ONE tool call.
 * The engine executes it locally, sequentially, with ZERO LLM round-trips
 * between actions. N tool steps = 1 LLM trip instead of N.
 *
 * Flow-metrics note: every action routes through tool-executor.executeTool(),
 * so onToolStart/onToolEnd fire per action. Step gaps inside a block land
 * under GAP_LLM_THRESHOLD_MS → counted as zero-LLM actions. The
 * `zeroLlmActionPct` metric is what Wave 2 must see move.
 *
 * Security (3 gates, matching the approved P1 operations plan):
 *   1. WHITELIST  — only explicitly approved tools may enter a block.
 *   2. PARAM GATE — dangerous shell patterns + protected zones pre-blocked.
 *   3. DRY RUN    — structural validation without execution.
 *
 * Failure policy: default stop-on-first-failure with an honest partial report
 * (commit-barrier semantics: the block NEVER reports success unless every
 * executed action succeeded). on_fail:"continue" runs the rest instead.
 */

"use strict";

// ── Gate 1: whitelist (Wave 1 read/local + Wave 3 write-side, gate-hardened) ──
const WHITELIST = new Set([
  "read_file",
  "read_file_chunk", // read-only ranged read (same safety class as read_file)
  "list_directory",
  "search_code",
  "check_syntax",
  "save_file", // sovereignty redirect is enforced inside save_file itself
  "shell_exec", // guarded by the param gate below
  // ── Wave 3: write-side expansion (param-gate hardened) ──────────────────
  "edit_file", // surgical edits; protected zones enforced below
  "git_status", // read-only git ops
  "git_diff", // read-only git ops
  "git_log", // read-only git ops
  "git_commit", // message checked for command substitution below
  "run_tests", // testArgs checked against DANGEROUS_SHELL below
  // ── [2026-10-23 W7] read-only governance consults — pure reads, zero side
  // effects (tab arbitration reads live tab state; identity reads/asserts
  // login memory). Natural batch companions: arbitrate → read → verify.
  "browser_tab_arbitrate",
  "browser_identity",
  // ── [2026-10-24 W8, landed main 2026-10-27] read-only memory consults — pure
  // reads, zero side effects. Root cause of the recurring "first block_run
  // rejected memory_read (not block-whitelisted)" failed-call noise: the
  // system prompt directs the model to read memory FIRST while block_run
  // advertises read→search→verify batching — the model correctly composes
  // both, then hit this gate. Fixed on window-sandbox as PR #274 and mirrored
  // here as alex/blockrun-single-source (2b8172f95, Boss directive: Mac agents
  // hit the same failure) — but that branch never landed on main, so Mac
  // agents bounced off the gate for 2-3 weeks.
  // [2026-12-05 re-arm] The old W8 guard ("the other five PR #274 names do
  // not exist in the Mac executor and stay out until they do") is STALE for
  // three of those five: memory_query, query_knowledge and list_knowledge now
  // exist and are live (APP-level verified 2026-12-05: memory_query stats
  // returned 15,432 memories; the trio is exposed in the live tool schema).
  // Same failed-call noise pattern re-appeared (block rejected
  // memory_query mid-batch), so the trio is admitted under the same
  // pure-read class. memory_search / memory_list still do not exist in the
  // Mac executor and stay OUT — regression-tested in
  // block-run-mem3-whitelist.test.js.
  "memory_read", // DCI session full-read (jsonl) + KV memory JSON read
  "recall_context", // memory-keeper recall (read-only)
  "memory_query", // KV memory stats/query by domain|priority|tag|recent (read-only)
  "query_knowledge", // knowledge base content search (read-only)
  "list_knowledge", // knowledge base file listing (read-only)
]);

const MAX_ACTIONS = 10; // hard cap — blocks are for tight sequences, not pipelines
const MAX_BLOCK_MS = 300_000; // ceiling: whole block must finish in 5 min

// ── Gate 2: dangerous pattern / protected zone filters ──────────────────────
// rm coverage (P2 hardening): combined short flags (-rf/-fr/-rvf…), separate
// short flags (-r -f), and long flags (--recursive/--force) in any order.
// SECURITY NOTE (T2-BC wave-25): the combined-short-flag arms below are BOUNDED
// ([a-z]{0,32}) instead of [a-z]*. The unbounded inner quantifier made "rm -rrrr…"
// quadratic — measured 4096:7.3ms 8192:27.3ms 16384:110ms 32768:442ms (ratio 4.01
// = O(n²)) on cmd, which is attacker-controlled unbounded shell_exec input. No real
// rm flag cluster exceeds 32 chars, so practical coverage is unchanged.
const DANGEROUS_SHELL =
  // eslint-disable-next-line security/detect-unsafe-regex
  /(\brm\s+(-[a-z]{0,32}r[a-z]{0,32}f\b|-[a-z]{0,32}f[a-z]{0,32}r\b|(-{1,2}\w+\s+)*-{1,2}(r|f|recursive|force)\b)|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|\bsudo\b|\bkill\s+-9|\bpkill\b|\bshutdown\b|\breboot\b|\bchmod\s+777\s+\/|>\s*\/dev\/sd|\bcurl\b[^\n|]*\|\s*(ba)?sh)/i;

const PROTECTED_PATH_PATTERNS = [
  /\/\.git(\/|$)/i, // repo internals (with or without trailing slash)
  /\/\.openclaw/i, // legacy protected area
  /\/profile\/memories\/dci(\/|$)/i, // DCI corpus (memory integrity)
];

// ── [2026-12-05 P1/P3] Shape-slip gate ─────────────────────────────────────
// Recurring fleet failure: a path tool is handed {"command":"..."} (or the
// model swaps the tool inside a block). That shape can NEVER succeed — the
// executor rejects it downstream after a wasted round-trip. Catch it at the
// entry and teach the accepted keys instead.
// Aliases are mirrored from src/runtime/path-args.js so this gate can never
// disagree with the executor's own alias resolution.
const _PA = require("../runtime/path-args");
const _PATH_TOOLS = new Set(["read_file", "read_file_chunk", "check_syntax", "edit_file"]);
const _PATH_KEYS = [...new Set([..._PA.FILE_PATH_ALIASES, ..._PA.READ_PATH_ALIASES, ..._PA.WRITE_PATH_ALIASES])];
const _hasText = (v) => typeof v === "string" && v.trim().length > 0;

/**
 * Returns a teaching error when a path tool was given a shell command and no
 * path, else null. Pure narrowing: only shapes that could never succeed.
 */
function _shapeSlip(i, tool, args) {
  if (!_PATH_TOOLS.has(tool)) return null;
  if (!args || typeof args !== "object") return null;
  if (_PATH_KEYS.some((k) => _hasText(args[k]))) return null;
  const shellKey = _PA.SHELL_COMMAND_KEYS.find((k) => _hasText(args[k]));
  if (!shellKey) return null;
  return (
    "block_run: actions[" +
    i +
    "] (" +
    tool +
    ') got "' +
    shellKey +
    '" but ' +
    tool +
    " reads files and never runs commands — accepted keys: " +
    _PATH_KEYS.join(", ") +
    '. Correct shape: {"tool":"' +
    tool +
    '","args":{"path":"<file>"}}' +
    " (use shell_exec if you actually meant to run a command)."
  );
}

function _violatesParamGate(tool, args) {
  if (!args || typeof args !== "object") return null;
  if (tool === "shell_exec") {
    const cmd = String(args.command || "");
    if (DANGEROUS_SHELL.test(cmd)) return `dangerous shell pattern blocked: ${cmd.slice(0, 120)}`;
  }
  if (tool === "run_tests") {
    // args.args is appended to the shell command line by the executor — gate it
    const ta = String(args.args || "");
    if (ta && DANGEROUS_SHELL.test(ta)) return `dangerous test args blocked: ${ta.slice(0, 120)}`;
  }
  if (tool === "git_commit") {
    // executor shells out with double quotes: $() and backticks stay live in sh
    const msg = String(args.message || "");
    if (/\$\s*\(|`/.test(msg)) return `command substitution in commit message blocked: ${msg.slice(0, 120)}`;
  }
  // Protected-zone check across common path params.
  // [DEEP-249] Normalise separators first: the patterns below are written with
  // forward slashes, so a Windows path (C:\repo\.git\config) never matched and
  // the gate was a silent no-op on Windows. Backslashes are folded to "/" so
  // one pattern set covers both platforms.
  for (const key of ["path", "dirPath", "filePath", "filename", "file"]) {
    const v = args[key];
    if (typeof v === "string") {
      const norm = v.replace(/\\/g, "/");
      for (const rx of PROTECTED_PATH_PATTERNS) {
        if (rx.test(norm)) return `protected zone blocked (${key}): ${v}`;
      }
    }
  }
  return null;
}

// ── Result shaping ───────────────────────────────────────────────────────────
function _actionStatus(raw) {
  if (raw === null || raw === undefined) return { ok: false, note: "no result" };
  if (typeof raw === "string") {
    if (/^\[Tool .*(error|no execute method|executor not)/i.test(raw)) return { ok: false, note: raw.slice(0, 160) };
    // Commit-barrier failure strings (from tools.js _applyCommitBarrier) — treat as failure
    if (/^❌ TOOL FAILED/i.test(raw)) return { ok: false, note: raw.slice(0, 160) };
    return { ok: true, note: "" };
  }
  if (typeof raw === "object") {
    // [R14-F001] A result is only OK when it does NOT declare failure. Before
    // this, only `success === false` counted, so {error} / {ok:false} /
    // {blocked:true} / {aborted:true} / {isError:true} were mis-read as success
    // and the whole block reported success (fake success).
    const _note = (dflt) => String(raw.error || raw.message || dflt).slice(0, 160);
    // [2026-12-13 Boss UX] The rendered block report is read by a HUMAN. When the
    // failure carries a plain user sentence, use it — internal model-facing jargon
    // ("CALL SHAPE ... re-issue it") must never reach the chat, cut mid-word.
    const _plain = (fallback) => {
      const u = typeof raw.userNote === "string" && raw.userNote.trim() ? raw.userNote.trim() : "";
      return u ? u.slice(0, 160) : fallback;
    };
    if (raw.success === false) {
      // [C217-D01] "unknown failure" with zero detail made the 2026-10-23
      // batch-wide 0ms failures un-diagnosable (shared-knowledge lesson).
      // Always surface what the inner tool actually returned so the real
      // trigger cause is captured next time instead of becoming a mystery.
      const keys = Object.keys(raw).slice(0, 8).join(",");
      return { ok: false, note: _plain(_note(`unknown failure [keys=${keys || "none"}]`)) };
    }
    if (raw.ok === false) return { ok: false, note: _plain(_note("not ok")) };
    if (raw.blocked === true) return { ok: false, note: _plain(_note("blocked")) };
    if (raw.aborted === true) return { ok: false, note: _plain(_note("aborted")) };
    if (raw.isError === true) return { ok: false, note: _plain(_note("tool error")) };
    if (typeof raw.error === "string" && raw.error.trim()) return { ok: false, note: _plain(raw.error.slice(0, 160)) };
    return { ok: true, note: "" };
  }
  return { ok: true, note: "" };
}

function _preview(raw) {
  const cap = (s) => (s.length > 100 ? s.slice(0, 100) + "…" : s);
  if (typeof raw === "string") return cap(raw);
  let s;
  try {
    // [D27-F001] JSON.stringify() used to throw on non-serializable results
    // (circular references, BigInt), which REJECTED the whole executeBlock
    // promise — losing the honest partial report even after earlier steps had
    // already run. Cycle-safe + BigInt-safe, and never throws: preview shaping
    // must not be able to break the block's documented return contract.
    const seen = new WeakSet();
    s = JSON.stringify(raw, (_k, v) => {
      if (typeof v === "bigint") return String(v);
      if (typeof v === "object" && v !== null) {
        if (seen.has(v)) return "[Circular]";
        seen.add(v);
      }
      return v;
    });
  } catch (_) {
    s = ""; // getter threw / exotic value — degrade to no preview, never reject
  }
  if (!s) return "";
  return cap(s);
}

/**
 * Repair one action object's known LLM shape-slips. Never rejects — the
 * whitelist/param gates stay the single authority downstream.
 * [row 575 split: extracted verbatim from executeBlock]
 * @param {*} a — raw action
 * @returns {*} repaired action, or the original non-object
 */
function _repairActionInput(a) {
  if (!a || typeof a !== "object") return a;
  let out = { ...a };
  // [M1 2026-10-28 2-day audit] shape-slip repair: the #1 rejected-block
  // shape (5×/2d) was tool-name-as-KEY: {"shell_exec":{...}} or
  // {"args":{...},"shell_exec":{...}}. Teach, don't reject: promote the
  // single known tool key into {tool, args}. Whitelist still gates below.
  if (out.tool == null) {
    // [M1 fix5b2 2026-10-28] derive from WHITELIST (single-source, per the
    // 2026-10-27 guard-test contract). The former hand-copied array here
    // listed two non-whitelisted desktop tool names verbatim — the guard
    // test greps this file's RAW text for exactly that, so the array (and
    // even comments naming them) are forbidden. Non-whitelisted tools fail
    // Gate 2 regardless of input shape, so whitelist-only repair is
    // semantically complete.
    const _KNOWN_KEYS = [...WHITELIST];
    const _keys = Object.keys(out).filter((k) => _KNOWN_KEYS.includes(k));
    if (_keys.length === 1) {
      const _v = out[_keys[0]];
      if (_v && typeof _v === "object" && !Array.isArray(_v)) {
        out = { tool: _keys[0], args: { ...(out.args && typeof out.args === "object" ? out.args : {}), ..._v } };
        out._shapeRepaired = true;
      }
    }
    // [2026-12-19] missing tool ENTIRELY ({"args":{...}}) — the shape that
    // still killed whole blocks after the 2026-10-28 repair (42% of a week's
    // failures). Infer the tool from an UNAMBIGUOUS args signature; guesses
    // are read-only tools only, and the whitelist + param gates still run
    // downstream. A repaired action is flagged so the result line teaches
    // the model the correct shape.
    if (out.tool == null && out.args && typeof out.args === "object" && !Array.isArray(out.args)) {
      const _a = out.args;
      let _guess = null;
      if (typeof _a.command === "string") _guess = "shell_exec";
      else if (typeof _a.dirPath === "string") _guess = "search_code";
      else if (typeof _a.filePath === "string") _guess = "check_syntax";
      else if (typeof _a.path === "string") _guess = "read_file";
      if (_guess && WHITELIST.has(_guess)) {
        out = { tool: _guess, args: _a, _shapeRepaired: true };
      }
    }
  }
  if (typeof out.tool === "string") out.tool = out.tool.trim().toLowerCase();
  if (typeof out.args === "string") {
    try {
      out.args = JSON.parse(out.args);
    } catch (e) {
      console.debug("[block-run] swallowed:", e && e.message);
      // keep the string — param gate/validation will surface a precise error
    }
  }
  // unwrap accidental double nesting: {tool:[{tool,args}]} → {tool,args}
  if (Array.isArray(out.tool) && out.tool.length === 1 && out.tool[0] && out.tool[0].tool) {
    out = { ...out.tool[0], ...(out.args ? { args: out.args } : {}) };
  }
  if (Array.isArray(out.args) && out.args.length === 1 && out.args[0] && typeof out.args[0] === "object") {
    out.args = out.args[0];
  }
  return out;
}

/**
 * Parse a whole-block double-encoding. Single owner of case (a).
 * @param {*} block
 * @returns {{block?:*}|{error?:string}}
 */
function _coerceBlockString(block) {
  if (typeof block !== "string") return { block };
  try {
    return { block: JSON.parse(block) };
  } catch (e) {
    return { error: "block_run: block was a string that is not valid JSON — re-send as a JSON object" };
  }
}

/**
 * Gate 1: structural validation of the block envelope.
 * @param {Object} block
 * @returns {string|null} error summary, or null when structurally valid
 */
function _structureError(block) {
  if (!block || typeof block !== "object") return "block_run: no block provided";
  const actions = block.actions;
  if (!Array.isArray(actions) || actions.length === 0) {
    return "block_run: actions[] required (1–" + MAX_ACTIONS + " items)";
  }
  if (actions.length > MAX_ACTIONS) {
    return `block_run: ${actions.length} actions exceeds cap of ${MAX_ACTIONS}`;
  }
  return null;
}

/**
 * Gate 2: whitelist + param gate on EVERY action (even dry-run).
 * Single owner of preflight admission.
 * @param {Array} actions
 * @returns {{preflight?:Array, error?:string}}
 */
function _preflightGate(actions) {
  const preflight = [];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const tool = a && a.tool;
    if (!tool || typeof tool !== "string") {
      // Teaching text and the empty results MUST travel together: the
      // 2026-10-06 contract test greps this adjacency in RAW source. Do not split.
      return {
        summary:
          `block_run: actions[${i}].tool missing. Correct shape: {"tool":"<name>","args":{...}} — ` +
          `args must be an object; for shell_exec put the command INSIDE args: {"tool":"shell_exec","args":{"command":"...","reason":"..."}}`,
        results: [],
      };
    }
    if (!WHITELIST.has(tool)) {
      return {
        summary:
          `block_run: "${tool}" CANNOT run inside a block — call ${tool} DIRECTLY as a top-level tool now ` +
          `(one direct call, NOT inside block_run). ` +
          `Block-eligible tools only: ${[...WHITELIST].join(", ")}`,
        results: [],
      };
    }
    const _slip = _shapeSlip(i, tool, a.args);
    if (_slip) return { summary: _slip, results: [] };
    const violation = _violatesParamGate(tool, a.args);
    if (violation) {
      return { summary: `block_run: actions[${i}] (${tool}) blocked — ${violation}`, results: [] };
    }
    preflight.push({ tool, args: a.args || {}, _shapeRepaired: a._shapeRepaired === true });
  }
  return { preflight };
}

/**
 * Dispatch one action with the await itself bounded by deadline + abort.
 * Losing promises remain observed so late rejection is handled, but cannot
 * advance this block. Mutates `state` so the caller can report in-flight work.
 * @returns {Promise<{raw?:*, interrupted?:string}>}
 */
async function _awaitAction(execFn, tool, args, remaining, signal, state) {
  let timer;
  let onAbort;
  let outcome;
  try {
    outcome = await new Promise((resolve) => {
      onAbort = () => resolve({ interrupted: "aborted" });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      timer = setTimeout(() => resolve({ interrupted: "timedOut" }), remaining);
      state.inFlight = true;
      state.startedCount++;
      try {
        Promise.resolve(execFn(tool, args)).then(
          (value) => resolve({ raw: value }),
          (error) => resolve({ raw: { success: false, error: String(error?.message || error) } }),
        );
      } catch (error) {
        resolve({ raw: { success: false, error: String(error?.message || error) } });
      }
    });
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
  return outcome;
}

/** Single owner of "the rest never ran" result padding. */
function _pushSkipped(results, preflight, from, note) {
  for (let j = from; j < preflight.length; j++) {
    results.push({ tool: preflight[j].tool, status: "skipped", note });
  }
}

/**
 * Execute actions sequentially — zero LLM between actions.
 * @returns {Promise<Object>} raw run state for _summarizeBlock
 */
/** Human reason string for a stop condition. Single owner of that wording. */
function _stopReason(interrupted) {
  return interrupted === "aborted" ? "block cancelled" : "block time ceiling exceeded";
}

/**
 * Run ONE action and classify it — returns a finished result or a stop signal.
 * Keeps the sequencing loop flat (row 575: CC 35 helper -> 30).
 */
async function _runOneAction({ preflight, i, execFn, dbg, t0, signal, state }) {
  const { tool, args, _shapeRepaired } = preflight[i];
  const aT0 = Date.now();
  const remaining = MAX_BLOCK_MS - (aT0 - t0);
  let outcome;
  if (signal?.aborted || remaining <= 0) {
    outcome = { interrupted: signal?.aborted ? "aborted" : "timedOut" };
  } else {
    outcome = await _awaitAction(execFn, tool, args, remaining, signal, state);
  }
  const interrupted = outcome.interrupted || null;
  const ms = Date.now() - aT0;
  if (interrupted) return { interrupted, tool, ms, inFlight: state.inFlight };
  state.inFlight = false;
  const st = _actionStatus(outcome.raw);
  const note = st.ok
    ? _preview(outcome.raw) +
      (_shapeRepaired ? ' [shape auto-repaired: send {"tool":"...","args":{...}} next time]' : "")
    : st.note;
  dbg(`[block-run] (${i + 1}/${preflight.length}) ${tool} ${st.ok ? "✓" : "✗"} ${ms}ms`);
  return { result: { tool, status: st.ok ? "ok" : "failed", ms, note }, ok: st.ok, tool, ms };
}

async function _runActions({ block, preflight, execFn, dbg, t0, signal }) {
  const onFail = block.on_fail === "continue" ? "continue" : "stop";
  const results = [];
  const state = { inFlight: false, startedCount: 0 };
  let failCount = 0;
  let stopIndex = -1;
  let interrupted = null;

  for (let i = 0; i < preflight.length; i++) {
    const step = await _runOneAction({ preflight, i, execFn, dbg, t0, signal, state });
    if (step.interrupted) {
      // cancellation/deadline always overrides on_fail:"continue"
      interrupted = step.interrupted;
      stopIndex = i;
      failCount++;
      const reason = _stopReason(interrupted);
      if (step.inFlight) {
        results.push({
          tool: step.tool,
          status: "unknown",
          ms: step.ms,
          note: `${reason}; already-started action may still complete; do not automatically replay`,
        });
      }
      _pushSkipped(results, preflight, i + (step.inFlight ? 1 : 0), reason);
      break;
    }
    results.push(step.result);
    if (!step.ok) {
      failCount++;
      if (onFail === "stop") {
        stopIndex = i;
        // mark the rest skipped so the LLM sees exactly what did NOT run
        _pushSkipped(results, preflight, i + 1, "block stopped on earlier failure");
        break;
      }
    }
  }

  return { results, failCount, stopIndex, interrupted, inFlight: state.inFlight, startedCount: state.startedCount };
}

/** Aggregate — honest by construction. Single owner of the block report shape. */
function _summarizeBlock({ results, failCount, stopIndex, interrupted, inFlight, startedCount, preflight, t0 }) {
  const okCount = results.filter((r) => r.status === "ok").length;
  const total = preflight.length;
  const wall = Date.now() - t0;
  const saved = Math.max(0, startedCount - 1); // skipped actions saved no round-trips

  const lines = results.map((r, i) => {
    const icon = r.status === "ok" ? "✓" : r.status === "failed" ? "✗" : r.status === "unknown" ? "?" : "⏭";
    const ms = r.ms != null ? ` (${r.ms}ms)` : "";
    const note = r.note ? ` — ${r.note}` : "";
    return `[${i + 1}] ${r.tool} ${icon}${ms}${note}`;
  });

  const summary =
    `BLOCK RESULT: ${okCount}/${total} actions OK` +
    (stopIndex >= 0 ? ` (stopped at action ${stopIndex + 1})` : "") +
    `\n${lines.join("\n")}` +
    `\nTOTAL: ${wall}ms | LLM round-trips saved: ${saved}`;

  return { success: failCount === 0, summary, results, ...(interrupted ? { [interrupted]: true, inFlight } : {}) };
}

async function executeBlock(block, execFn, log, { signal } = {}) {
  const dbg = typeof log === "function" ? log : () => {};
  const t0 = Date.now();

  // ── Input normalization [2026-10-23 Boss directive: block_run fully functional]
  // Historical fleet failures were LLM arg-encoding quirks (deepseek era:
  // "command went outside the object"). Repair INSTEAD of reject:
  //   (a) whole block double-encoded as a JSON string → parse it
  //   (b) an action's args given as a JSON string → parse it
  //   (c) tool name casing/whitespace ("Shell_Exec ") → normalize
  //   (d) actions nested one level too deep under a single-item array → unwrap
  const coerced = _coerceBlockString(block);
  if (coerced.error) return { success: false, summary: coerced.error, results: [] };
  block = coerced.block;
  if (block && Array.isArray(block.actions)) {
    block.actions = block.actions.map(_repairActionInput);
  }

  // ── Structural validation ─────────────────────────────────────────────────
  const structErr = _structureError(block);
  if (structErr) return { success: false, summary: structErr, results: [] };

  // ── Pre-flight: whitelist + param gate on EVERY action (even dry-run) ────
  const gated = _preflightGate(block.actions);
  if (gated.summary) return { success: false, summary: gated.summary, results: gated.results };
  const preflight = gated.preflight;

  // ── Gate 3: dry run — structure validated, nothing executes ───────────────
  if (block.dry_run) {
    const plan = preflight.map((a, i) => `[${i + 1}] ${a.tool}`).join(" → ");
    return {
      success: true,
      summary: `DRY RUN OK — ${preflight.length} actions validated, none executed: ${plan}`,
      results: preflight.map((a) => ({ tool: a.tool, status: "validated" })),
    };
  }

  // ── Execute sequentially — zero LLM between actions ──────────────────────
  const run = await _runActions({ block, preflight, execFn, dbg, t0, signal });
  return _summarizeBlock({ ...run, preflight, t0 });
}

// [win-sync w1138d] Composition truth for the schema/description generator: lazy-group tools (desktop media,
// browser, email, calendar, coding) are REAL top-level tools but never block-eligible — heavy media work does not
// fit the 5-minute sequence contract, and the lazy self-heal cannot help inside a block (the rejection is an
// executor result, not a provider NoSuchToolError). Saying so up front stops the model composing them into blocks.
const NON_BATCH_HINT =
  "Lazy-group tools (desktop browser/email/calendar/coding families, and media work like record_screen or edit_media) are real top-level tools but must run as DIRECT calls — never inside a block.";

module.exports = { executeBlock, WHITELIST, NON_BATCH_HINT };
