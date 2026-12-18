// ═════════════════════════════════════════════════════════════════════════════
// agent-helpers.js — module-scope helpers extracted from agent.js (AME Cycle 8,
// 2026-10-18). VERBATIM MOVE: zero logic changes, zero renames. agent.js imports
// every symbol back via one destructure require, so all internal callers and
// text-contract tests keep working unchanged.
//
// Zone map (original agent.js line ranges):
//   A 109-150   _extractLessonEssence  — lesson pipeline essence picker
//   B 190-315   _sanitizeBody + _mirrorLearningToHub — shared-hub learning mirror
//   C 318-519   class ActionLedger     — self-verification Layer 1
//   D 541-640   _friendlyError         — raw API error → clean chat message
//   E 642-714   isRetryableProviderError — cascade-failover classifier
// ═════════════════════════════════════════════════════════════════════════════

const logger = require("../logger"); // same relative path as agent.js (same dir)
// [w1121] single error taxonomy + renderer (launch blocker 24.0)
const _ET = require("./error-taxonomy.js");
const { classifyError: _classifyError, renderForUser: _renderForUser } = _ET;

// [AME C573] provider-affinity + terminal-quota state family extracted to its own module.
// Re-exported BY IDENTITY (same Map instances) — tests use them as a direct-access hook.
const {
  TERMINAL_DEAD_TTL_MS,
  _providerAffinity,
  getProviderAffinity,
  noteProviderSuccess,
  clearProviderAffinity,
  clearAllProviderAffinity,
  markProviderTerminal,
  getDeadProviders,
  isProviderTerminalDead,
  clearProviderTerminal,
  markEntryTerminal,
  isEntryTerminalDead,
  isEntryProbeDue,
  getParkedProbeTargets,
  clearEntryTerminal,
  clearAllEntryTerminal,
  getDeadEntryFingerprints,
  maybeResetProviderAffinity,
} = require("./agent-helpers-provider-state");

// [2026-09-13] Lesson essence extractor — the old `fullText.slice(0, 500)` fed the
// lesson pipeline the reply's OPENING (usually pleasantries like "收到，Boss — 開工…"),
// chopping off the root cause / fix / verification that appear later in the reply.
// This picks the most informative section instead, plus any commit hashes.
function _extractLessonEssence(fullText) {
  const text = String(fullText || "");
  if (!text) return "";
  const markers = [
    /root\s*cause/i,
    /根[本源]?原因/,
    /真兇/,
    /元兇/,
    /診斷/,
    /诊断/,
    /\bfix(ed)?\b/i,
    /修[復复]/,
    /修好/,
    /解決/,
    /解决/,
    /已修/,
    /patch/i,
    /驗證/,
    /验证/,
    /commit/i,
  ];
  let bestIdx = -1;
  for (const rx of markers) {
    const m = text.search(rx);
    if (m !== -1 && (bestIdx === -1 || m < bestIdx)) bestIdx = m;
  }
  const start = bestIdx > 0 ? bestIdx : 0;
  let essence = text.slice(start, start + 600);
  // Commit hashes (require at least one a-f char to avoid decimal timestamps)
  const commits = text.match(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g);
  if (commits && commits.length) {
    const uniq = [...new Set(commits)].slice(0, 5).join(", ");
    if (uniq && !essence.includes(uniq.split(", ")[0])) {
      essence = essence + " | commits: " + uniq;
    }
  }
  return essence.trim();
}

// ── SHARED-HUB LEARNING MIRROR (Boss directive 2026-09-19) ──────────────
// Cross-agent memory sharing: every durable lesson/failure extracted by the
// Phase 2 learning loop is mirrored into ~/YOY/internal-docs/learning — the
// shared HQ repo synced to all 6 agents (David/Brian/Eric/Grace/Hugo/Fay)
// via hq-hub.sh launchd sync every 30 min. One file per entry, append-only,
// never overwrites — the same conflict-free pattern hq-hub.sh uses.
// Sanitize learning body: strip garbage evidence lines, stream-interrupt boilerplate,
// and legacy dead paths before writing to the shared hub (Boss directive 2026-09-20).
function _sanitizeBody(body) {
  if (!body) return "";
  var lines = String(body).split("\n");
  // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-10) ─────────
  // GARBAGE and INTERRUPT below are flagged by the unsafe-regex heuristic
  // (star-height 2 from the leading bullet prefix ``\s*(?:[-*]\s*)?`` plus the
  // trailing ``\s*$``). This is MEASURED, not assumed: both were timed against
  // 9 adversarial shapes (prefix-then-flood, bracket / token floods, whitespace
  // floods, bullet floods, near-miss prefixes with no terminator) at doubling
  // sizes 1k->8k units (inputs up to 40KB), best-of-3. Worst observed doubling
  // ratio x2.02, typical x2.00 = LINEAR (x4 would mean quadratic blow-up);
  // worst absolute time 0.007ms at 40KB.
  // Why it is bounded: both are anchored ``^...$`` and every nested quantifier
  // sits over DISJOINT or FIXED-WIDTH atoms (``\s*`` over the [ -*] marker set,
  // literals inside the alternation), so the engine has no ambiguous split it
  // could re-partition exponentially. Input is one already-split body line.
  // Why not "fixed": wave-3 proved narrowing quantifiers is STILL reported by
  // this same analyzer, and wave-9 proved a structural flatten is additive and
  // cannot pass gate rule 2 -- neither buys measurable safety here.
  // Scoped to the exact lines below. RE-MEASURE before removing.
  /* eslint-disable security/detect-unsafe-regex */
  // Remove only transport/evidence boilerplate; preserve prose discussing it.
  var GARBAGE =
    /^\s*(?:[-*]\s*)?Evidence\[[^\]]*\]:\s*(?:\[object Object\]|\[REDACTED-[^\]]*\]|\u274c\s*TOOL FAILED(?:\b|\s).*)\s*$/i;
  var INTERRUPT =
    /^\s*(?:[-*]\s*)?(?:⚠️\s*)?(?:The AI stream was interrupted|Connection interrupted|Partial response shown above|ask me to continue)\.?\s*$/i;
  /* eslint-enable security/detect-unsafe-regex */
  var DEADPATH = /(?:^|[\s'"`])(?:\/Users\/)?andyliteco\.com\.au(?:[\s/:'"`]|$)/i;
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    if (GARBAGE.test(ln)) continue;
    if (INTERRUPT.test(ln)) continue;
    if (DEADPATH.test(ln)) continue;
    out.push(ln);
  }
  return out.join("\n");
}
// HQ-only: silently no-ops when the hub dir does not exist (public builds).
function _mirrorLearningToHub(dataDir, kind, title, body) {
  try {
    // [self-audit-2026 r3] NOISE GATE — stop the self-pollution loop:
    // (a) scheduled-task execution records are logs, not lessons (15 junk files
    //     were being injected back into every daily task prompt);
    // (b) transient transport boilerplate (provider unreachable, retry storms)
    //     is environment weather — other agents learn nothing from it
    //     (11 junk "failure" files across 4 agents in 10 days).
    const _t = String(title || "");
    const _b = String(body || "");
    // [2026-12-09] Reuse the gate's marker so this path cannot drift from
    // lesson-admission-gate again (it was anchored and missed "Task: [SCHEDULED
    // TASK FIRED]" shapes). require() is inside the try: a missing module must
    // never turn a mirror into a crash.
    if (
      /\[\s*(?:SCHEDULED TASK FIRED|SCHEDULED|AME AUTO-FIRE|LATENCY PROBE)\b[^\]]*\]/i.test(
        _t + "\n" + _b.slice(0, 200),
      )
    )
      return false;
    const _TRANSPORT_NOISE =
      /couldn'?t reach the ai provider|ai failed to respond after multiple attempts|connection failed[- ][- ]please check your internet|please check your internet connection|auto[- ]switching:|ai_retryerror/i;
    if (_TRANSPORT_NOISE.test(_b) && !_b.slice(0, 400).match(/root cause|fix|commit |solution|lesson/i)) {
      return false; // pure transport weather, no learning content
    }
    const _fs = require("fs");
    const _path = require("path");
    const _os = require("os");
    const _root = _path.join(_os.homedir(), "YOY", "internal-docs");
    const _hub = _path.join(_root, "learning");
    if (!_fs.existsSync(_hub)) return false;
    // [P2-6 2026-10-25] After the hub unification, getDciLearningDir() resolves
    // to THIS dir, so the raw lesson file (lesson_*/failure_*, written by
    // LessonExtractor/FailureDetector) and this mirror twin
    // (<date>-<slug>-<agent>-<ts>.md) would both land in the same folder — two
    // files per event, same content, doubling a ~300/day growth rate and
    // feeding duplicate entries back into the RECENT LESSONS prompt block.
    // Skip only the WRITE. The git commit below MUST still run: it is what
    // makes the raw lesson reach the rest of the fleet.
    const _dciDir = require("../paths").getDciLearningDir(dataDir);
    const _sameDir = !!_dciDir && _path.resolve(_dciDir) === _path.resolve(_hub);
    const _agent = String(dataDir ? _path.basename(dataDir) : "agent").replace(/[^A-Za-z0-9-]/g, "") || "agent";
    const _title = String(title || kind || "lesson")
      .replace(/["'\\]/g, "")
      .slice(0, 80);
    const _slug =
      _title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50) || "entry";
    const _file = _path.join(
      _hub,
      new Date().toISOString().slice(0, 10) + "-" + _slug + "-" + _agent + "-" + Date.now() + ".md",
    );
    const _md = [
      "# " + _title,
      "",
      "- **Agent:** " + _agent,
      "- **Date:** " + new Date().toISOString(),
      "- **Kind:** " + kind,
      "- **Source:** auto-mirrored from Phase 2 learning (Boss directive 2026-09-19 — cross-agent memory sharing)",
      "",
      _sanitizeBody(body) || "(no detail)",
      "",
    ].join("\n");
    if (!_sameDir) _fs.writeFileSync(_file, _md, "utf8");
    // Commit fire-and-forget — the next hq-hub sync (<=30 min) pushes it to the team.
    try {
      const { spawn } = require("child_process");
      // FIX 2026-09-25: /bin/sh does not exist on Windows — learning commits never fired on Win.
      // Cross-platform: cmd.exe chain on Windows, /bin/sh elsewhere. || true -> || exit 0 for cmd.
      if (process.platform === "win32") {
        const _wcmd =
          'git -C "' +
          _root +
          '" add -A && git -C "' +
          _root +
          '" commit -m "learning(' +
          kind +
          "): " +
          _slug +
          " [" +
          _agent +
          ']" --no-verify || exit 0';
        // [FIX 2026-10-15 RUNTIM-02] windowsHide — without it every mirrored-learning
        // commit flashes a cmd.exe console window on Windows (fire-and-forget spawn).
        // W69: fire-and-forget, but 'error' must still be consumed.
        spawn(_wcmd, { detached: true, stdio: "ignore", shell: "cmd.exe", windowsHide: true })
          .on("error", () => {
            /* learning commit is best-effort */
          })
          .unref();
      } else {
        spawn(
          "/bin/sh",
          [
            "-c",
            "git -C '" +
              _root +
              "' add -A && git -C '" +
              _root +
              "' commit -m 'learning(" +
              kind +
              "): " +
              _slug +
              " [" +
              _agent +
              "]' --no-verify || true",
          ],
          { detached: true, stdio: "ignore" },
        )
          .on("error", () => {
            /* learning commit is best-effort */
          })
          .unref();
      }
    } catch (_) {
      /* commit is best-effort — file is already on disk */
    }
    logger.debug(
      "[SDK:Agent] " +
        (_sameDir ? "Lesson already in hub (no twin written): " : "Mirrored " + kind + " to shared hub: ") +
        _path.basename(_file),
    );
    return true;
  } catch (_) {
    return false; // non-fatal — sharing must never break the turn
  }
}

// ── Action Ledger — Self-Verification Layer 1 (Boss directive May 2026) ────
// Tracks every tool call + result as structured data. NOT regex.
// The ledger is passed to the Delivery Check prompt (Layer 2) so the LLM
// must reconcile its claims against actual tool results before responding.
// Zero overhead for natural chat (no tools = empty ledger = no injection).
class ActionLedger {
  // [FIX 2026-09-25] Tools whose string result IS the payload (file/memory content).
  // Content may legitimately contain failure-marker text (logs, lessons, source
  // code with error handling) — substring checks on these produced false failures.
  static get CONTENT_TOOLS() {
    return new Set([
      "read_file",
      "read_offloaded_result",
      "memory_read",
      "memory_query",
      "recall_context",
      "query_knowledge",
      "list_knowledge",
      "list_directory",
      "search_code",
      "git_status",
      "git_log",
      "git_diff",
      "query_project",
      "module_map",
      "project_report",
      "impact_analysis",
      "lint_code",
      "review_code",
      "check_syntax",
      "analyze_structure",
    ]);
  }

  /**
   * [Wave 4B] Optional persistence: pass { traceDir } to append every tool
   * call/result as JSONL to <traceDir>/<sessionId>.jsonl. Crash-safe
   * (appendFileSync per event). Zero overhead when traceDir is unset or
   * when no tools are called (natural chat never touches disk).
   */
  constructor({ traceDir = null, sessionId = null } = {}) {
    this.entries = new Map(); // callId → { callId, tool, args, status, hasContent, filePath, timing }
    this._counter = 0;
    this._traceDir = traceDir;
    this._traceFile = traceDir ? require("path").join(traceDir, `${sessionId || Date.now()}.jsonl`) : null;
    this._traceStarted = Date.now();
    this._traceWritten = false; // true once session-start line is flushed
  }

  /** [Wave 4B] Append one JSON line to the trace file. Non-fatal by design. */
  _persist(event, data = {}) {
    if (!this._traceFile) return;
    try {
      const fs = require("fs");
      if (!this._traceWritten) {
        fs.mkdirSync(this._traceDir, { recursive: true });
        fs.appendFileSync(
          this._traceFile,
          JSON.stringify({ v: 1, event: "session_start", ts: this._traceStarted }) + "\n",
        );
        this._traceWritten = true;
      }
      fs.appendFileSync(this._traceFile, JSON.stringify({ v: 1, event, ts: Date.now(), ...data }) + "\n");
    } catch (e) {
      console.warn(`[ActionLedger] trace write failed (non-fatal): ${e.message}`);
    }
  }

  /** Record a tool call (from tool-call stream event) */
  recordCall(toolName, args = {}) {
    const callId = `tc_${++this._counter}`;
    const entry = {
      callId,
      tool: toolName,
      argsBrief: this._summarizeArgs(args),
      status: "pending", // pending | ✅ | ❌
      hasContent: false,
      filePath: null,
      errorHint: null,
      startTime: Date.now(),
    };
    this.entries.set(callId, entry);
    this._persist("tool_call", { callId, tool: toolName, argsBrief: entry.argsBrief });
    return callId;
  }

  /** Update entry with tool result (from tool-result stream event) */
  recordResult(toolName, result) {
    // Find the latest pending entry for this tool
    for (const [id, entry] of [...this.entries].reverse()) {
      if (entry.tool === toolName && entry.status === "pending") {
        entry.timing = Date.now() - entry.startTime;
        this._applyResult(entry, toolName, result);
        this._persist("tool_result", {
          callId: id,
          tool: toolName,
          status: entry.status,
          ms: entry.timing,
          filePath: entry.filePath,
          errorHint: entry.errorHint,
        });
        return;
      }
    }
    // No matching pending entry — log for debugging (non-fatal)
    console.warn(`[ActionLedger] recordResult: no pending entry for "${toolName}"`);
  }

  /**
   * Classify one tool result onto its ledger entry (status / hasContent /
   * filePath / errorHint). VERBATIM MOVE out of recordResult — this method is
   * the single owner of the object/null/string/unknown result ladder.
   */
  _applyResult(entry, toolName, result) {
    const res = result?.output ?? result?.result ?? null;
    // ── Structured data detection only (ZERO regex) ──
    // Priority: structured object → falsy/null/undefined → string
    if (res && typeof res === "object") {
      // Structured result — extract path from KNOWN properties only
      entry.status = res.success === false ? "❌" : "✅";
      entry.hasContent = !!(res.content || res.path || res.url || res.data || res.text);
      entry.filePath = res.path || res.filePath || res.output_path || null;
      if (res.error) entry.errorHint = String(res.error).slice(0, 80);
    } else if (res === false || res === null || res === undefined) {
      // Explicit failure or empty result
      entry.status = "❌";
    } else if (typeof res === "string") {
      // String result — check for failure markers (no regex, simple includes)
      // _applyCommitBarrier converts {success:false} → "❌ TOOL FAILED..." strings.
      // [FIX 2026-09-25] Content tools: string IS the payload — always pass.
      // Other tools: failure messages START with the marker (startsWith, not includes).
      const isContentTool = ActionLedger.CONTENT_TOOLS.has(toolName);
      const isFailure =
        !isContentTool && (res.startsWith("❌") || res.startsWith("FAILED") || res.startsWith("TOOL FAILED"));
      entry.status = isFailure ? "❌" : "✅";
      entry.hasContent = res !== "";
      if (isFailure) entry.errorHint = res.slice(0, 80);
    } else {
      // Unknown type — mark success if truthy
      entry.status = res ? "✅" : "❌";
    }
  }

  /** Finalize ledger — resolve any pending entries to ❌ (stream ended before result arrived) */
  finalize() {
    let finalized = 0;
    for (const [, entry] of this.entries) {
      if (entry.status === "pending") {
        entry.status = "❌";
        entry.errorHint = "Stream ended before tool result arrived";
        entry.timing = Date.now() - entry.startTime;
        finalized++;
      }
    }
    if (finalized > 0) {
      console.warn(`[ActionLedger] finalize: ${finalized} pending entry/entries resolved to ❌`);
    }
    // [Wave 4B] Persist session summary (meta line — enables fast listing without full parse)
    if (this.entries.size > 0) {
      const succeeded = [...this.entries.values()].filter((e) => e.status === "✅").length;
      const failed = [...this.entries.values()].filter((e) => e.status === "❌").length;
      this._persist("session_end", {
        tools: this.entries.size,
        ok: succeeded,
        fail: failed,
        durationMs: Date.now() - this._traceStarted,
      });
    }
    return finalized;
  }

  /** Generate a summary for the Delivery Check prompt */
  getDeliveryCheck() {
    if (this.entries.size === 0) return null;
    const lines = [];
    for (const [, e] of this.entries) {
      const path = e.filePath ? ` → ${e.filePath}` : "";
      const err = e.errorHint ? ` (${e.errorHint})` : "";
      lines.push(`${e.status} ${e.tool}(${e.argsBrief})${path}${err}`);
    }
    const succeeded = [...this.entries.values()].filter((e) => e.status === "✅").length;
    const failed = [...this.entries.values()].filter((e) => e.status === "❌").length;
    const pending = [...this.entries.values()].filter((e) => e.status === "pending").length;
    return {
      items: lines,
      summary: `${this.entries.size} tool calls: ${succeeded} ✅ | ${failed} ❌ | ${pending} pending`,
      hasFailures: failed > 0,
      hasFileOutputs: [...this.entries.values()].some((e) => e.filePath),
      filePaths: [...this.entries.values()]
        .filter((e) => e.filePath)
        .map((e) => ({ tool: e.tool, path: e.filePath, status: e.status })),
    };
  }

  /** Compact summary string for logging */
  toLogString() {
    const s = this.getDeliveryCheck();
    return s ? s.summary : "No tool calls";
  }

  _summarizeArgs(args) {
    if (!args || typeof args !== "object") return "";
    const keys = Object.keys(args).slice(0, 3);
    return keys
      .map((k) => {
        const v = String(args[k] || "").slice(0, 30);
        return `${k}=${v}`;
      })
      .join(", ");
  }
}

/**
 * Convert raw API error messages into clean, user-friendly chat messages.
 * Strips JSON blobs, stack traces, and quota metric names.
 */
function _friendlyError(raw) {
  const msg = String(raw || "").trim() || "The AI connection closed unexpectedly (no error details available).";
  // REMOVED: TRIAL_DAILY_LIMIT handler — free API-key trial discontinued
  // (Boss directive 2026-11-01); nothing throws that prefix anymore.
  // Provider content filter rejection (e.g. ZAI "Content Exists Risk")
  if (/content\s*exists\s*risk|content.exists|content_moderation|内容存在风险/i.test(msg)) {
    return (
      `Error: ⚠️ **This message was blocked by the provider's content filter.**\n\n` +
      `💡 **What to do:**\n` +
      `→ Your next message will automatically route to a different provider\n` +
      `→ Or rephrase the request slightly\n` +
      `→ If it happens on every provider, check **Settings → API Keys**`
    );
  }
  // Quota / rate-limit exceeded
  if (/quota.exceeded|rate.limit|free.tier|limit.*0|generativelanguage|exceeded.*quota/i.test(msg)) {
    // Determine provider name from error context for a helpful message
    const _providerHint = (() => {
      const m = msg.toLowerCase();
      if (m.includes("google") || m.includes("gemini") || m.includes("generativelanguage")) return "Google AI";
      if (m.includes("openai") || m.includes("gpt")) return "OpenAI";
      if (m.includes("zai") || m.includes("glm") || m.includes("zhipu")) return "ZAI (GLM)";
      if (m.includes("anthropic") || m.includes("claude")) return "Anthropic";
      if (m.includes("qwen") || m.includes("alibaba") || m.includes("dashscope")) return "Qwen";
      if (m.includes("minimax")) return "MiniMax";
      if (m.includes("deepseek")) return "DeepSeek";
      if (m.includes("groq")) return "Groq";
      return "this provider";
    })();
    return `Error: ⚠️ **AI quota exceeded** — the free-tier limit for ${_providerHint} has been reached.\n\n💡 **Quick fix:**\n→ The system should auto-failover to your next key\n→ If all keys are exhausted, try again later or add a new key in **Settings → API Keys**`;
  }
  // Context window overflow — actionable recovery guidance.
  // YOY design (Boss directive 2026-09-25): manual /compact is REMOVED. YOY uses
  // graduated summarize + ACO to auto-recover, so this message must never tell
  // the user to run a command that does not exist. Auto-recovery is attempted
  // upstream; this only appears if recovery itself could not complete.
  if (
    /context.length.exceeded|context_length_exceeded|max.*token.*exceed|too.long|reduce the length|maximum context|prompt is too long/i.test(
      msg,
    )
  ) {
    return (
      `Error: ⚠️ **This request exceeded the model's context window and auto-recovery could not finish.**\n\n` +
      `💡 **YOY is compressing this topic automatically** — resend your message in a moment and it will go through.\n` +
      `→ If it keeps happening, the model's real window is smaller than advertised; YOY has logged the true cap and will trim earlier next time.\n` +
      `→ To keep this task moving now, start a **New Topic** — nothing is lost.`
    );
  }
  // Auth / invalid key — non-retryable (cascade won't help)
  if (/invalid.api.key|authentication|unauthorized|403|api.key.not.valid/i.test(msg)) {
    return "Error: ⚠️ **API key rejected** — this key is invalid or expired.\n\n💡 **Quick fix:**\n→ Use `/nextkey` to switch to your next key\n→ Or check your key in **Settings → API Keys**";
  }
  // Model not found / unsupported — non-retryable (cascade won't fix wrong model name)
  if (/model.not.found|does.not.exist|not.supported|404/i.test(msg)) {
    return "Error: ⚠️ **Model unavailable** — this model was not found or has been deprecated.\n\n💡 **Quick fix:**\n→ Use `/nextkey` to switch to a different key\n→ Or change the model in **Settings → API Keys**";
  }
  // Network / timeout
  if (/ECONNREFUSED|ENOTFOUND|network|timeout|fetch.failed/i.test(msg)) {
    return "Error: ⚠️ **Couldn't reach the AI provider** — the connection to the model service failed. This is a network/provider issue, not a task failure, so nothing was lost.\n\n💡 **Quick fix:**\n→ Wait a few seconds, then resend your message\n→ Still failing? Use `/nextkey` to switch provider, or check **Settings → API Keys**";
  }
  // Context / token limit
  if (/context.length|max.tokens|too.long|token.*limit/i.test(msg)) {
    return "Error: ⚠️ Message too long — the conversation context exceeded the model's token limit. Try starting a new chat.";
  }
  // Failed after retries — extract the last meaningful line
  if (/failed.after.*attempts/i.test(msg)) {
    const lastLine = msg
      .split(/[\n*]/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("{") && !l.startsWith('"') && l.length < 200)
      .pop();
    // Connection/provider cause — surface it clearly instead of a vague
    // "failed to respond" that looks like a task failure (mid-task-stop UX).
    if (
      lastLine &&
      /cannot.connect|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|network|socket|fetch.failed|unreachable/i.test(lastLine)
    ) {
      return "Error: ⚠️ **Couldn't reach the AI provider** — the connection to the model service failed. This is a network/provider issue, not a task failure, so nothing was lost.\n\n💡 **Quick fix:**\n→ Wait a few seconds, then resend your message\n→ Still failing? Use `/nextkey` to switch provider, or check **Settings → API Keys**";
    }
    return `Error: ⚠️ AI failed to respond after multiple attempts. ${lastLine ? `(${lastLine})` : "Please try again."}`;
  }
  // [w1121 2026-11-21] LAUNCH BLOCKER — ONE ERROR TAXONOMY + ONE RENDERER.
  // Single owner: classifyError()/renderForUser() in error-taxonomy.js. This is the
  // one seam every delivery path already routes through (s1-stream-delivery,
  // s3-partial-delivery, stream-error-normalizer, run-inner-exhausted-error), so
  // wiring here fixes all five evidence classes at once. Raw exception text
  // (the 8x persisted `⚠️ AI error: <internal exception>` defect) never renders.
  const _cls = _classifyError(msg);
  // [w1122 2026-11-22] Diagnosability. The user-facing string deliberately hides the
  // raw exception, so an INTERNAL card ("YOY hit an unexpected internal error") is
  // otherwise UNTRACEABLE - proven on Mark Gor/May: the card appeared at 22:51:32 with
  // zero matching lines in main.log. Log the raw cause here, always, at warn level.
  try {
    const _raw = String(msg == null ? "" : msg)
      .replace(/\s+/g, " ")
      .slice(0, 600);
    logger.warn(`[ErrorTaxonomy] user-visible ${_cls} error (raw): ${_raw}`);
  } catch (_logErr) {
    /* logging must never break the reply path — but a silent swallow here would re-create exactly the blindness this
     * block exists to remove, so the fact that the raw log itself failed is counted on the module for tests/diagnostics. */
    module.exports._errorTaxonomyLogFailures = (module.exports._errorTaxonomyLogFailures || 0) + 1;
  }
  return _renderForUser(_cls);
}

/**
 * Determine if a provider error should trigger cascade failover to the next API key.
 * (Behavior locked by d05-provider-error-classification.test.js — update both together.)
 *
 * YES (retry with next key):
 *   - 401 Unauthorized (S2 multi-key: this key is bad — the NEXT key may be valid)
 *   - 429 Rate limit / Too Many Requests
 *   - 402 Payment Required / quota exhausted
 *   - Any 5xx (500-599) server error (D05-F001: transient upstream — was 502/503 only)
 *   - Model not found / deprecated / no access (2026-09-14: cascade re-picks the
 *     next key's OWN model — the failing model is never reused)
 *   - Quota / billing / daily-limit / exhausted-balance messages
 *   - Network drops (ECONNRESET / EPIPE / fetch failed)
 *
 * NO (don't cascade — problem is not about this specific key):
 *   - "API key not valid" text WITHOUT a 401 status (deterministic key-config error)
 *   - Context-length exceeded (same payload fails on any key — ACO trims instead)
 *   - User content moderation block
 *   - Empty / malformed error objects (default: non-retryable)
 */
function isRetryableProviderError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  const status = err?.statusCode || err?.status || 0;

  // Non-retryable: bad key, moderation, model-not-found, context-too-long
  // S2 FIX: 401 IS retryable for multi-key setups
  if (/api.key.not.valid/i.test(msg) && status !== 401) return false;
  if (status === 401) return true; // Try next key on auth failure
  if (/content.policy|moderated|blocked.by|safety/i.test(msg)) return false;
  // [FIX 2026-09-14] Model-not-found IS retryable — the cascade does NOT reuse
  // the same model. selectModel() picks the NEXT key with ITS OWN model, so a
  // fallback key whose model is inaccessible (e.g. a model the account cannot
  // use, or one no longer served) used to kill the whole turn instead of moving
  // on to the next provider. Bounded by MAX_CASCADE_ATTEMPTS (5) — no runaway.
  if (
    /model.not.found|does.not.exist|model.*deprecated|not.supported|unsupported.model|do(es)? not have access to|no such model|not._?found|模型不存在|不支持.*模型|不支援.*模型/i.test(
      msg,
    )
  )
    return true;
  // S2 REVISED: Context-length is NON-retryable. Cascading to another provider
  // with the same bloated context just wastes tokens. Instead, the S1 revised logic
  // delivers whatever partial work was completed. Context compression (ACO) handles
  // the real fix by trimming history before the next call.
  if (/context.length.exceeded|max.*token.*exceed|too.long|context_length_exceeded/i.test(msg)) return false;

  // Retryable: quota, rate limit, capacity, payment, server errors
  // [D05-F001 2026-10-12] Was {503,502} only — a transient 500 (Internal Server
  // Error) or 504 (Gateway Timeout) from the primary provider returned false and
  // killed the turn instead of cascading to a healthy key. That contradicted the
  // other two classifiers: api-health-monitor (`code>=500 → SERVER_ERROR`,
  // transient) and failover.js (5xx → UNKNOWN → next-key). All 5xx are server-side
  // transients, so cascade on the whole range.
  if (status === 429 || status === 402 || (status >= 500 && status < 600)) return true;
  if (/quota.exceed|rate.limit|too.many.request|daily.limit|monthly.limit|free.tier.limit/i.test(msg)) return true;
  if (
    /insufficient.quota|billing|payment.required|credit.balance|usage.limit|used.up|exhaust|balance|recharge|free.limit|free.tier|arrearage|insufficient.credit/i.test(
      msg,
    )
  )
    return true;
  // ZAI/Zhipu specific error codes
  if (/code.*1301|1301.*quota|4130/i.test(msg)) return true;
  // ZAI/Zhipu content moderation ("Content Exists Risk" = error 1301). The SAME
  // provider will always reject it, but another provider usually accepts the content -
  // so this must CASCADE rather than die silently. [FIX 2026-09-14]
  if (/content\s*exists\s*risk|content.exists|content_moderation|内容存在风险|risk.control/i.test(msg)) return true;
  if (/overload|capacity|service.unavail|temporarily.unavail|upstream.error/i.test(msg)) return true;
  if (
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|ECONNABORTED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR|network.error|connection.reset|socket.hang.up|premature.close|fetch.failed|timeout|stream.idle|idle.timeout|epipe|broken.pipe/i.test(
      msg,
    )
  )
    return true; // [FIX 2026-09-08] EPIPE/broken-pipe = provider dropped connection, MUST cascade

  return false;
}

/**
 * Build the cascade skip-set for the next provider attempt.
 *
 * [P0 2026-10-24] Terminal quota failures ("Insufficient balance or no resource
 * package. Please recharge." / code 1113 / 1301 / insufficient_quota) are
 * account-or-plan level, NOT per-request. The cascade budget (MAX_CASCADE_ATTEMPTS)
 * is consumed one attempt at a time, so a chain like
 *   zai-coding:0..4 → deepseek:5
 * with MAX_CASCADE_ATTEMPTS=5 burns EVERY attempt on sibling keys of the same
 * provider and starves every provider behind it. Fleet-proven on David: 15 hours
 * of "Failed after 4 attempts — Insufficient balance" while a funded DeepSeek key
 * (balance $65.82) sat at index 5 and was never tried.
 *
 * Terminal quota → skip the whole provider (all sibling keys) so the next
 * selectModel() lands on the next PROVIDER. Transient errors (429 rate limit,
 * 5xx, network) keep the old behaviour: only the failed entry is skipped so a
 * sibling key with its own quota pool still gets its turn.
 *
 * @param {{prevSkip?: Set|null, failedEntry?: object|null, apiKeys?: object[], error?: any}} args
 * @returns {Set} skip set for the retry
 */

/**
 * [P2-13] Merge the terminal-dead provider entries into a skip set for
 * selectModel. FAIL-OPEN: when every usable entry is either already skipped
 * this turn or belongs to a dead provider, the dead set is IGNORED (returns
 * the base set) — one wasted probe beats a false "No AI provider configured".
 * Kept OUT of providers.js so the r48 head-size red line stays intact.
 */
function applyCircuitBreaker(apiKeys, prevSkip = null) {
  const base = prevSkip ? new Set(prevSkip) : new Set();
  const dead = getDeadProviders();
  if (!dead.size) return base;
  const entries = Array.isArray(apiKeys) ? apiKeys : [];
  const aliveExists = entries.some(
    (e) =>
      e &&
      e.provider &&
      !dead.has(e.provider) &&
      !base.has(e) &&
      e.key &&
      !(Array.isArray(e.useFor) && e.useFor.length > 0 && !e.useFor.includes("chat")) &&
      !(e.model && /image|dall|gpt-image/i.test(e.model)),
  );
  if (!aliveExists) {
    // fail-open — ignore the dead set entirely
    return base;
  }
  for (const e of entries) {
    if (e && dead.has(e.provider)) base.add(e);
  }
  return base;
}

// Lane B silent-catch observability: failover-classifier degradation trail.
// When the failover module is unavailable, quota classification falls back to a
// narrow inline probe — less accurate key-parking decisions must be visible.
let _failoverClassifierFailures = 0;
let _failoverClassifierWarned = false;

function buildCascadeSkipSet({ prevSkip = null, failedEntry = null, apiKeys = [], error = null } = {}) {
  const nextSkip = prevSkip ? new Set(prevSkip) : new Set();
  if (failedEntry) nextSkip.add(failedEntry);
  if (!failedEntry || !error) return nextSkip;

  // [P0 2026-11-04] Provider-side model/param incompatibility is OUR OWN bad
  // request against ONE key/model, never a family-wide or turn-fatal event:
  //   "Function tools with reasoning_effort are not supported for gpt-5.6-luna
  //    in /v1/chat/completions. To use function tools, use /v1/responses or
  //    set reasoning_effort to 'none'."
  // Boss 2026-11-04: "I don't even use a gpt model, why does Jason die on it?"
  // The last-resort key 400'd and killed the whole turn even though it is the
  // key nobody wants. Park that entry for 30 min (so the tail can never be
  // re-probed every turn) and let the cascade continue instead of dying.
  const _errMsg = String(error?.message || error || "");
  if (
    /function tools with reasoning_effort are not supported|use \/v1\/responses or set reasoning_effort/i.test(_errMsg)
  ) {
    markEntryTerminal(failedEntry, 30 * 60 * 1000);
    console.warn(
      `[SDK:AgentHelpers] ⏸ Parked key ${failedEntry.provider}/${String(failedEntry.key || "local").slice(-6)} for 30min (model rejects tools+reasoning_effort)`,
    );
    return nextSkip;
  }

  let isTerminalQuota = false;
  try {
    const { classifyError, ERROR_CLASS } = require("../../ai/failover");
    isTerminalQuota = classifyError(error) === ERROR_CLASS.NON_RETRYABLE_QUOTA;
  } catch (failoverUnavailable) {
    // failover module unavailable — fall back to a narrow inline probe so the
    // starvation fix still works in stripped builds. Degraded classification
    // accuracy must be visible (Lane B silent-catch), not silent.
    _failoverClassifierFailures += 1;
    if (_failoverClassifierWarned !== true) {
      _failoverClassifierWarned = true;
      console.warn(
        `[SDK:AgentHelpers] ⚠️ failover classifier unavailable (${failoverUnavailable && failoverUnavailable.message}) — using narrow inline quota probe, key-parking accuracy may degrade`,
      );
    }
    const msg = String(error?.message || error || "").toLowerCase();
    isTerminalQuota = /insufficient.?(balance|quota)|please recharge|no resource package/.test(msg);
  }
  if (!isTerminalQuota) return nextSkip;

  // [GapClose P0a G2 2026-12-01] BUDGET_STOPS ≠ ACCOUNT_STOPS: a context-limit blowout
  // classifies as NON_RETRYABLE_QUOTA (tier1 contract — the same payload fails on any
  // key) but is NOT an account death. markEntryTerminal below would park this HEALTHY
  // key for 15-30min; a smaller request would succeed on it instantly. Turn-scope skip
  // only (the entry is already in nextSkip above) — ring stays intact.
  try {
    const { isContextLimitError: _isCtxLimit } = require("../../ai/failover");
    if (_isCtxLimit(error)) {
      console.warn(
        `[SDK:AgentHelpers] 📏 context-limit blowout on ${failedEntry.provider}/${String(failedEntry.key || "local").slice(-6)} — entry skipped this turn, key NOT parked (payload too large, key healthy)`,
      );
      return nextSkip;
    }
  } catch (_foErr) {
    // failover unavailable — fall through to quota parking (degraded accuracy,
    // same trade-off as the classifier fallback above). Visible, not silent.
    console.debug(
      `[SDK:AgentHelpers] context-limit probe unavailable (${_foErr && _foErr.message}) — falling back to quota parking`,
    );
  }

  const failedProvider = failedEntry.provider;
  if (!failedProvider) return nextSkip;
  // [P2-13] Terminal quota also trips the circuit breaker: the provider stays
  // selection-dead for the TTL window so the next turn doesn't re-probe (and
  // re-burn maxRetries) a plan that cannot revive itself. Revives on success
  // or TTL expiry — never permanent.
  //
  // [P0 2026-10-28] When the provider publishes its own reset time
  // ("You can continue using it after 2026-10-28 21:50:00"), park it exactly
  // until then instead of the flat 15 min. A flat TTL on a 7-day plan cap means
  // the fleet re-probes a dead plan every 15 minutes all week, and every probe
  // still costs a cascade slot. Bounded to 7 days so a bogus/absurd date can
  // never park a provider indefinitely.
  const _parkMs = _parkTtlFromError(error);
  // Park the ENTRY (this account/plan) rather than the whole provider so healthy
  // sibling keys of the same provider are still tried on the next turn
  // (Boss: "好多條 key…有一兩條有問題…照計 fall back 到應該 work").
  markEntryTerminal(failedEntry, _parkMs);
  console.warn(
    `[SDK:AgentHelpers] ⏸ Parked key ${failedProvider}/${String(failedEntry.key || "local").slice(-6)} for ${Math.round(_parkMs / 60000)}min (terminal plan cap)`,
  );
  // Same-turn: [P0 2026-11-04] a capped ACCOUNT must not silence its healthy
  // siblings inside the SAME turn. Before this, one 429/1113 on zai:0 skipped
  // every zai key for the rest of the turn, so the cascade fell straight through
  // to the last-resort provider and died there — Boss: "openai 係最底嘅 fallback,
  // 有排都未輪到佢, 點解會跳去 openai?".
  // [W1116 ROOT-CAUSE 2026-11-16] REMOVED the family-wide skip (FAMILY_PROBE_LIMIT).
  //
  // What was here until now:
  //     const FAMILY_PROBE_LIMIT = 2;
  //     const familySkipped = [failedEntry, ...siblings].filter((e) => nextSkip.has(e)).length;
  //     if (!liveSibling || familySkipped >= FAMILY_PROBE_LIMIT) for (const e of siblings) nextSkip.add(e);
  //
  // It counted SKIPPED entries, not ATTEMPTED ones, so the second failure in a family tripped the threshold and
  // pushed every remaining sibling — healthy, never tried — into the skip set. Selection then saw no reachable
  // dialect of that family and fell through to the next provider. With four GLM keys that is: two capped
  // accounts => the whole GLM profile is treated as dead => the turn lands on DeepSeek. Boss reported exactly
  // this shape repeatedly ("一條 key 唔 work 就將整個 profile 都當唔 work") and it kept returning because this
  // branch — plus the two tests that pinned it — encoded the behaviour as intended.
  //
  // Why removing it is the correct fix, not a loosening:
  //   * the reason the branch existed (a capped plan re-probed every turn, burning the SDK's 4 retries) is now
  //     solved at the right layer: markEntryTerminal() parks THAT entry for the plan's own reset window above,
  //     and filterParkedProviders() drops parked entries before selection on every later turn. The cost is paid
  //     once per dead key, not once per family per turn.
  //   * skipping an untried entry is not a budget: it is a claim that the key cannot work. We have no evidence
  //     for that, and acting on it silently downgrades quality (GLM -> DeepSeek) and cost model.
  // Only entries that genuinely failed are skipped. Siblings are always tried.
  return nextSkip;
}

/**
 * [UNUSED after W1116] Kept as a named constant so any external reader/telemetry that referenced the old
 * budget cannot silently resurrect it by importing a number that no longer gates behaviour.
 */
const FAMILY_PROBE_LIMIT = 2;

/**
 * [P0 2026-10-28] Derive a park duration from a provider-published reset time.
 * Returns TERMINAL_DEAD_TTL_MS when the message carries no usable timestamp,
 * and always clamps into [1 min, 7 days] so a clock skew / past date can never
 * create an instant-revive loop or a permanent park.
 */
function _parkTtlFromError(error) {
  const msg = String(error?.message || error || "");
  // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-10) ─────────
  // Flagged for star-height 2 in the time tail ``\d{2}:\d{2}(?::\d{2})?``.
  // MEASURED: 4 adversarial shapes (digit flood after a valid date head,
  // keyword flood near-miss, date-prefix flood, whitespace flood) at doubling
  // sizes 1k->8k units (up to 40KB), best-of-3 -- worst doubling ratio x1.96,
  // worst absolute 0.004ms = LINEAR. Every quantifier is FIXED-WIDTH
  // (``\d{2}``, ``\d{4}``) or an alternation of literals, and the optional
  // group is one ``:`` plus two digits, so there is never a second way to
  // split the same input. Input is a provider error message (short, single
  // line), not attacker-streamed content.
  // RE-MEASURE before removing.
  /* eslint-disable-next-line security/detect-unsafe-regex */
  const m = msg.match(/(?:after|at|on|until)\s+(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/i);
  if (!m) return TERMINAL_DEAD_TTL_MS;
  const stamp = `${m[1]}T${m[2].length === 5 ? m[2] + ":00" : m[2]}`;
  // [P0 2026-10-28] The naive Date.parse(stamp) treats the stamp as LOCAL time.
  // Z.AI publishes its reset in UTC ("... after 2026-10-28 21:50:00" while the
  // box is Sydney UTC+11), so on this fleet that stamp parsed as 10:50Z — in the
  // past — and the clamp floored the park to 1 minute. Every turn then re-picked
  // the capped provider and re-burned 4 SDK retries: David measured 35-43 s per
  // turn against 5-7 s of real model time, parked provider and all.
  // Fix: try the stamp as UTC and as local, keep the SMALLEST POSITIVE interval
  // (never park longer than the provider actually asked for, never park for a
  // negative window), and only fall back to the flat TTL when both are past.
  const asUtc = Date.parse(`${stamp}Z`);
  const asLocal = Date.parse(stamp);
  const now = Date.now();
  const candidates = [asUtc, asLocal].filter((t) => Number.isFinite(t) && t > now);
  if (candidates.length === 0) return TERMINAL_DEAD_TTL_MS; // stale/unparseable → flat 15 min
  const ttl = Math.min(...candidates) - now;
  return Math.min(Math.max(ttl, 60 * 1000), 7 * 24 * 60 * 60 * 1000);
}

module.exports = {
  // Lane B silent-catch test seams (additive, zero logic impact)
  __laneBFailoverClassifierCounters: () => ({
    failures: _failoverClassifierFailures,
    warned: _failoverClassifierWarned,
  }),
  __laneBResetFailoverClassifierCounters: () => {
    _failoverClassifierFailures = 0;
    _failoverClassifierWarned = false;
  },

  _extractLessonEssence,
  // internal to this module (consumed by _mirrorLearningToHub)
  _mirrorLearningToHub,
  ActionLedger,
  _friendlyError,
  isRetryableProviderError,
  buildCascadeSkipSet,
  getProviderAffinity,
  noteProviderSuccess,
  clearProviderAffinity,
  clearAllProviderAffinity,
  _providerAffinity, // test hook — direct map access for TTL/expiry assertions
  markProviderTerminal,
  markEntryTerminal,
  isEntryTerminalDead,
  isEntryProbeDue,
  getParkedProbeTargets,
  clearEntryTerminal,
  clearAllEntryTerminal,
  getDeadEntryFingerprints,
  getDeadProviders,
  isProviderTerminalDead,
  clearProviderTerminal,
  applyCircuitBreaker,
  maybeResetProviderAffinity,
};
