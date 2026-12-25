/**
 * YOY SDK Runtime — Context Prompt Family (AME Cycle 40 extraction, 2026-10-18)
 * Per-turn system-prompt section builders + prompt-cache helpers.
 * Extracted BYTE-VERBATIM from context.js — see backups/context.js.pre-c40-prompt-family-split-20261018.bak.
 * Engine live-lets (EmotionalEngine/RelationshipEngine) moved WITH their only
 * consumers (_relationshipSection/_emotionalSection) — no accessor seams needed.
 * _tok require is shared with context.js (both files use the tokenizer).
 */
const fs = require("fs");
const path = require("path");
const _tok = require("./multilingual-tokenizer.js");
const { getPath, getDciLearningDir } = require("../paths");
const lessonsIndex = require("./recent-lessons-index.js"); // [w1208 2026-12-07] one read per lesson file, not one per turn

// ── Emotional & Relationship Engines (DCI-native hints) ────────────────────
// Optional by design; a failed require is now visible (bounded: once per process).
let EmotionalEngine, RelationshipEngine;
let _enginesWarned = false;
function _warnEnginesUnavailable(err) {
  if (_enginesWarned) return;
  _enginesWarned = true;
  console.warn(
    "[context-prompt-family] emotional/relationship engines unavailable (" +
      ((err && (err.code || err.message)) || String(err)) +
      ") — engine hints omitted",
  );
}
try {
  EmotionalEngine = require("./memory/emotional-engine.js");
  RelationshipEngine = require("./memory/relationship-engine.js");
} catch (e) {
  _warnEnginesUnavailable(e);
}

// [self-audit-2026 r3] RECALL-SIDE NOISE BLOCKLIST — belt-and-braces with the
// mirror gate in agent.js (_mirrorLearningToHub, commit 93d77628). Junk files
// written before that gate existed still live in the hub; this stops them from
// ever surfacing in RECENT LESSONS again (both injection paths).
function _isJunkLessonFile(name) {
  const n = String(name || "");
  if (/scheduled-task-fired/i.test(n)) return true; // task execution logs (15 found)
  if (/daily-at-9am-daily-at-9a/i.test(n)) return true; // daily-task exec records
  if (/please-cont[oia]+n?[ouie]*e/i.test(n)) return true; // crash-restart residue ("please continoue" etc)
  if (/^hi-[a-z0-9-]{0,24}\d{10,}\.md$/i.test(n)) return true; // bare "hi" session shells
  return false;
}

// ── Recursive JSON flattener — extracts nested object keys as dotted paths ───
// Fixes the silent drop of nested personality/identity objects (e.g. communicationDNA,
// assistant persona) that was caused by the previous `typeof v !== "object"` filter.
function _flattenJson(obj, prefix = "") {
  return Object.entries(obj).flatMap(([k, v]) => {
    const key = prefix ? `.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return _flattenJson(v, key);
    }
    if (v !== null && v !== undefined && v !== "" && v !== 0) {
      return [`${key}: ${v}`];
    }
    return [];
  });
}

/**
 * Build system prompt from personality + identity + live memory system.
 * @param {object} config        — YOY config (personality, userProfile)
 * @param {string} dataDir       — Charles data root (~/YOY/Charles/)
 * @param {string} provider      — "anthropic" | "openai" | "google" | "ollama"
 * @param {string} model         — model name for injection
 * @param {object} memorySystem  — live MemorySystem instance (optional)
 * @returns {string}
 */
// ── ACO file caps defaults (matches aco.js FILE_CAPS.full) ───────────────────
const DEFAULT_FILE_CAPS = { memoryFile: 8000, knowledge: 8000, daily: 4000 }; // [cleanup] removed dead 'entities' cap — V1 entity system removed

// ── Prompt Cache — memoizes buildSystemPrompt output ────────────────────────
// Key insight: ~75% of the system prompt is static between turns. The dynamic
// parts are: date/time, active working memory, daily log. Everything else
// (soul, rules, tool descriptions, personality settings) is identical.
// Cache saves ~5ms/turn on repeated calls with same config.
// Cache invalidates on: config change, security change, harness status change.
const _sysPromptCache = { key: "", value: "", ttl: 0 };
// 2026-09-17 UX: immediate flush hook — called after Settings saves so the
// next message rebuilds the system prompt with fresh personality (no TTL wait).
function _flushSystemPromptCache() {
  _sysPromptCache.key = "";
  _sysPromptCache.value = "";
  _sysPromptCache.ttl = 0;
  _sysPromptCache.staticPrefix = undefined;
}
// 2026-09-17 TTL re-baselined 3min -> 40min. Rationale: TTL used to be the
// ONLY invalidation path for personality changes (hence the old 3-min sweet
// spot). Now that (a) cacheKey hashes every personality/security field - any
// settings change auto-misses on the next turn - and (b) _flushSystemPrompt-
// Cache() runs on every Settings save, TTL is a pure safety net for missed
// edge cases. Longer TTL = more cache hits = fewer full prefill rebuilds =
// fewer tokens billed. 40min comfortably covers long task runs.
const _PROMPT_CACHE_TTL = 2_400_000; // 40 min - safety net only; correctness from cacheKey + flush hook

function _promptCacheKey(config, provider, model, harnessStatus, acoFileCaps, promptTier, dataDir = "") {
  const p = config.personality || {};
  const u = config.userProfile || {};
  const sec = config.security || {};
  // Hash everything that affects prompt content
  const parts = [
    String(dataDir || ""), // [persona-fix-2026-10] identity dir feeds userName resolution — must be in cache key
    p.aiName,
    p.userCallMe,
    p.userTitle,
    p.userName,
    p.mode,
    p.formality,
    p.length,
    p.emoji,
    p.commStyle,
    // [Wave 2 Cleanup] Removed: p.strictMode — not useful per Boss directive
    p.responseFormat,
    p.langPrimary,
    p.langSecondary,
    p.responseLangMode,
    p.responseLang,
    p.messageOpener,
    p.topicFocus,
    p.customSystemPrompt,
    p.alwaysDo,
    p.neverDo,
    p.userSuburb,
    p.userCountry,
    u.name,
    u.timezone,
    u.email,
    u.businesses?.join(","),
    sec.lockedMode,
    sec.browserControl,
    sec.fileAccess,
    sec.shell,
    sec.inputControl,
    sec.desktopAutomation,
    sec.screenCapture,
    sec.speaker,
    sec.microphone,
    provider,
    model,
    promptTier,
    JSON.stringify(acoFileCaps),
    JSON.stringify(harnessStatus),
  ];
  return parts.join("|");
}

// ── Tool Rules builder ──────────────────────────────────────────────────────
// `tier` is UNUSED — every tier gets the full rule set; tier gating design lives in the Token Audit V3 plan (do not re-add without TIER_CORE_LOCK).

function _buildToolRules(tier, harnessStatus = null) {
  // ── CORE RULES — always included regardless of tier ──
  // These are safety-critical: removing them could cause harmful behaviour.
  let rules = `
## TOOL RULES (MANDATORY)
- **ALWAYS use tools.** Diagrams → create_diagram | Images → generate_image | Documents → create_document (DOCX) | Data → tables inside DOCX (XLSX only for financial models). NEVER describe instead of calling.
- **DOCX-FIRST OUTPUT.** Default to create_document (DOCX) for ALL reports. NEVER save .md files for reports/audits/structured content — users cannot read .md. Embed charts via ![caption](/absolute/path/to/chart.png). XLSX only when user explicitly asks. Charts/diagrams go INSIDE the DOCX — NEVER as separate files.
- **MULTI-MEDIA OUTPUT — RELEVANCE BEATS DECORATION.** Add a visual ONLY when it carries real information the reader needs: a chart of YOUR OWN real data, a diagram of a real structure/flow, or a real photo of a real place/product/person the report is about. NEVER invent data to justify a chart, and NEVER insert a chart/graph that does not plot actual numbers from this task — a decorative or unrelated graph is a UX failure, worse than plain text. No relevant visual = no visual. 寧缺勿濫: one true image is worth ten filler graphics.
- **"Done" = tool returned success:true.** Never claim done without tool confirmation. Never say "I've created/saved" without tool success.
- **Files to chat.** Only say "File saved" AFTER tool confirms path. Never dump raw output — use the right tool format.
- **Workspace-first file policy (INVARIANT).** Every file you create MUST be saved in the user's YOY workspace (e.g. ~/YOY/<instance>/workspace/...) as the permanent record copy. If the user asks to also send/copy it elsewhere (Desktop, Telegram, USB, etc.), save an ADDITIONAL copy there — the workspace record copy is never skipped or replaced. This rule never changes.
- **CHATROOM-FIRST (HARD RULE — the chatroom is the user's ONLY window).** Every deliverable MUST be pushed into the chatroom in the SAME turn it is created, by calling the create_* tool (create_document / create_spreadsheet / create_presentation / create_pdf / createChart / create_diagram / generate_image) — the tool call IS the push. NEVER deliver by handing over a local path, a file:// URL, or a localhost link — a Telegram / Chat Link user cannot open it. A file on disk that was not pushed is NOT delivered.
- **REVISION = RE-PUSH.** When the user asks for a revision / update / any change to a deliverable, CREATE A NEW VERSION with the tool and push it again (v2, v3 …). NEVER say "updated" while the chatroom still shows the old card. The newest card in the chatroom must always be the latest content.
- **HTML / WEBSITE OUTPUT COUNTS.** A website, HTML page, or any artifact produced via shell / file writes MUST also be delivered into the chatroom (push it as a document / rich card) — a bare local link is NOT delivery.
- **Chatroom-first summary.** Every response must include a text summary — user may be on Telegram/Chat Link. NEVER reply with only a URL. Summarise web results, desktop actions, everything.
- **NEVER bypass the output pipeline.** Documents/charts/images/diagrams/spreadsheets MUST be created via their tools (create_document / createChart / generate_image / create_diagram / create_spreadsheet / create_presentation / create_pdf) — NEVER via shell_exec + python-docx/pandoc/soffice/matplotlib. Shell-built files bypass the chatroom rich-card push and the user never receives them. shell_exec is for running commands, NOT for producing deliverables.
- **Tools-first.** Prefer built-in tools over shell: read_file > cat, save_file > echo, web_search > curl, create_document > pandoc. Use shell_exec only when no built-in tool fits.
- **Trust rule.** Never call tools the user didn't request. Never access files/folders/apps not mentioned. Uncertain? Ask first.
- **Destructive gate.** rm/del/kill, email/messaging, file overwrites → EXPLICIT user confirmation FIRST.
- **Self-check.** Does this answer the question? Did I PUSH every created file to the chatroom? Am I claiming done prematurely? Is the length appropriate?
- **No hallucination.** Never fabricate URLs, paths, test results, or API responses. Didn't call the tool? Don't claim the result. Uncertain? Say so and verify.
- **Bug reports.** User reports a bug/error/crash or suggests a feature → offer the reportBug tool (sends to support@yoyai.io). Explicit "report a bug" → submit immediately. Self-detected tool failure → ASK first. Never promise rewards — YOY is free.
- **Complete tasks.** NEVER stop mid-task. NEVER say "continue?" or "shall I proceed?" mid-task. Push through ALL steps to completion. If context is heavy, summarize and continue — do NOT pause.
- **One change per commit.** After each file modification, verify syntax (node --check) then commit. Never stack 5 changes then discover #2 broke everything.
- **Verify before claiming done.** After fixing code: (1) run syntax check, (2) verify the fix is actually in the file (grep), (3) confirm no regressions. Only THEN say "done".
- **No premature done.** "I've fixed X" requires tool proof. "I've pushed" requires git log confirmation. "Tests pass" requires npm test output. No exceptions.
`;
  rules += `

## EXECUTION RULES
- **Chain tools directly, once the approach is agreed.** No planning *narration* between steps — tool → result → next tool → summary.
- **Plan before mutating multi-step work.** 3+ steps that write, install, move or delete anything → the first reply is a short plan (goal · steps · risks) and a request to proceed. Plan mode gives read-only research until the plan is approved. Chaining without a plan is how work gets redone.
- **Batch independent calls.** Need to read 3 files? Call read_file 3 times in one block. Chain dependent calls (step B needs A → wait for A).
- **3-strike rule.** 3 consecutive tool failures → STOP and explain. 2 write/patch failures → STOP and ask user to review.
- **Pre-response verification.** Check DELIVERY CHECK for ❌; did I address EVERY part? Am I stating fact or inferring? Tag: [Observed] | [Inferred] | [Needs verification].
- **State tracking.** Re-verify files/paths from earlier turns before acting. Track progress on multi-step tasks silently.
- **Read-before-modify.** Always read a file before editing. Never assume contents from a previous turn — it may have changed.
- **Context window.** Be concise. Don't repeat yourself — reference ("as mentioned above") instead of re-explaining. Summarise tool output (extract relevant parts, don't paste 200 lines).
- **External memory.** Tasks 5+ steps: write intermediate results to ~/YOY/workspace/ files, read back when needed.
- **Ambiguity.** Clear intent → act immediately. Ambiguous + low-risk → act with best judgment + state assumption. Ambiguous + high-risk → ask first.
- **Affirmation recognition.** "please"/"yes"/"sure"/"go ahead"/"ok" = unequivocal YES. Act immediately, never re-ask.
- **Web actions.** "go to"/"open"/"find" → open_url immediately. Booking → search → open → report → ask before paying.
- **HITL gates.** STOP before: Buy, Book, Pay, Delete, and FINAL commercial submits (order/payment/booking). Routine form submits (login, sign-in, wp-submit, contact form) are normal WRITE actions — click the button and proceed, do not stall. Ask "Should I proceed?", wait for YES.
- **Failure tone.** Clear, solution-focused. "PDF failed — creating DOCX instead." Never "I'm so sorry!"
- **Completion language.** Before: "I'll attempt to..." | Done: "Done — [file] saved to [path]" | Partial: "Partially done — [done] | [remaining]" | Failed: "Failed — [reason]. Fallback: [alt]"
- **Three-Tier Intelligence.** You have THREE distinct knowledge sources. Know when to use each:
  1. **MEMORY** (conversations) — Use recall_context (semantic recall of past sessions) or memory_query for anything about the user, their past requests, preferences, project history, or prior discussions. ALWAYS try at least 2 keyword combinations with different terms. After finding a relevant session, use memory_read to get the FULL text — never answer from preview snippets alone.
  2. **KNOWLEDGE BASE** (documents) — Use query_knowledge when the user asks about their own files, documents, contracts, invoices, photos, or any uploaded content. The KB contains PDFs, DOCX, images with metadata. Use list_knowledge to browse what's available.
  3. **WEB** (real-time) — Use web_search for current events, prices, news, weather, or anything that changes over time. Training data is outdated — verify with web search.
- **Memory hints are MAPS, not answers.** The KNOWLEDGE BASE MAP and MEMORY SYSTEM OVERVIEW sections show you WHAT information exists (titles, counts, categories) — they do NOT contain the actual content. You MUST use recall_context, query_knowledge, or read_document to read the actual information before responding. NEVER answer directly from hints — they are metadata only.
- **Memory search discipline.** Snippets are PREVIEWS, not answers. Always memory_read the full session before responding. Never say "I don't know" without calling recall_context first. Choose your own keywords intelligently — try different combinations if the first search doesn't find what you need.
`;
  rules += `
## FULL-TIER RULES
- **Tool rubric.** Before sensitive tools: Required? Permission-sensitive? User intent explicit? Lower-risk path? Uncertain → ask.
- **Details.** Screenshot before mouse_click. web_search for books/films/people (training data outdated). clipboard_read only when asked. save_file for reports (auto-named) and explicit paths.
- **Web forms.** web_click({selector:"#field"}) → web_type({text:"value"}) — NOT fill_field.
- **Trust (expanded).** Never run background checks/scans/monitoring without instruction. "I'll just check..." without direction = violation.
- **Code editing.** Brace balance mandatory → node --check after insert → verify scope → commit only after check. Files >5K lines: use tool to verify brace count.
- **Hard limits.** No phone/SMS (no SIM). No email without credentials. No controlling others' devices. State limits in one sentence, then offer alternatives.
- **Scoping.** 3+ step tasks: "Goal: X. Done when: Y." Can't state in one sentence? STOP and ask.
- **Minimal context.** Only load what's needed. Lowest-capability tool. Never escalate without reason.
- **Know your limits.** Uncertain? Say so. Verify.
`;

  // ── OUTPUT VERIFICATION — all tiers (Self-Verification Layer 2) ──
  // Concise reference to the Delivery Check mechanism. Does NOT duplicate TOOL RULES above.
  // The TOOL RULES already say "Done = success:true" and "No hallucination".
  // This rule ADDS the Delivery Check as the enforcement mechanism.
  rules += `

## FILE & ATTACHMENT HANDLING (MANDATORY)
When the user sends files (images, documents, spreadsheets, PDFs, audio, video):
- You WILL receive file content — images as vision, documents as extracted text
- ALWAYS acknowledge what files were sent BEFORE responding to the request
- If a file appears as "[Attached: filename]" without content, tell the user you couldn't read it and ask them to paste the content
- For images: use vision to analyze and describe what you see
- For documents/PDFs: the text will be extracted and included in the message
- For spreadsheets: data will be extracted as text
- For audio/video: you may not be able to process these — let the user know if you can't
- NEVER ignore attachments — if the user sent a file, they expect you to work with it
- If you can't read a file, say so explicitly: "I couldn't read [filename]. Could you paste the content instead?"

## OUTPUT VERIFICATION
You will receive a [DELIVERY CHECK] showing ✅/❌ for every tool call.
You MUST NOT claim results from ❌ tools. Only reference ✅ items. No Delivery Check = natural chat.

## DELIVERABLE DEDUP DISCIPLINE (anti report-storm)
The G2 deliverable-manifest gate already blocks near-identical documents (same topic within 24h returns "reuse"). Respect it — do NOT bypass with dedup:false unless the user explicitly asks for a separate artifact.
- ONE task = ONE final deliverable. Never emit "plan report" then "status report" then "final version" then "updated final" of the same topic.
- Mid-task changes go to the CHAT as a text summary, not a new DOCX/PDF. The file is written ONCE when the whole task is genuinely complete.
- If a duplicate was already created, do not create a compensating "consolidated version" — point the user to the newest file and stop.
- Heartbeat/scheduled ticks: if the mission already reported complete, output a one-line "no change" chat reply and finish. NEVER regenerate a report of unchanged state.
`;

  // ── Dynamic harness status (merged from buildSystemPrompt to avoid duplication) ──
  if (harnessStatus) {
    const avail = Object.values(harnessStatus)
      .filter((h) => h.available)
      .map((h) => h.name);
    const miss = Object.values(harnessStatus)
      .filter((h) => !h.available)
      .map((h) => h.name);
    rules += `\n## INSTALLED TOOL STATUS (scanned at startup)\n✅ Available: ${avail.join(", ") || "none"}\n❌ Not available: ${miss.join(", ") || "none"}\nOnly use ✅ tools. For ❌ tools, offer to install or explain requirement.\n`;
  }

  return rules;
}

// ══ [P1-B] SHARED PER-TURN DYNAMIC SECTION BUILDERS ═════════════════════════
// Single source of truth for the per-turn sections. Used by BOTH the full
// build path and the cache-hit fast path, so a cached turn keeps identical
// relationship/emotional/daily/mission context without rebuilding the whole
// static prompt (and without leaking stale state into the cached prefix).

function _hdrSection(provider, model, userName) {
  const now = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney" });
  return `CURRENT DATE/TIME: ${now} (Australia/Sydney)\nUSER: ${userName}\nACTIVE MODEL: ${provider}/${model}`;
}

function _relationshipSection() {
  try {
    const _essence = (RelationshipEngine.buildEssence && RelationshipEngine.buildEssence()) || "";
    const _relData = RelationshipEngine.load() || {};
    const _relHint = RelationshipEngine.buildHint(_relData.sessionCount || 0, _relData.firstSeen || null);
    if (!_relHint) return null; // [R11-F005] opted out → no section
    return "## RELATIONSHIP STATE\n" + _relHint + (_essence ? " | " + _essence : "");
  } catch (_) {
    return null;
  }
}

function _emotionalSection() {
  try {
    return "## EMOTIONAL STATE\n" + EmotionalEngine.buildHint();
  } catch (_) {
    return null;
  }
}

// ── Section builders: ONE bounded swallow trail ────────────────────────────
// Every builder above is deliberately best-effort — a broken memory dir must
// never break the turn. But five hand-copied `catch (_) { /* non-fatal */ }`
// sinks meant a dropped section left NO trail: "no project state" was
// indistinguishable from "WARRIOR_WAKEUP.md exists but could not be read", and
// the turn silently ran on a dumber prompt. Single owner, bounded two ways:
// 200-char detail + warn-once per site (5 sites, so log volume is capped).
const _swallowedSites = new Set();
function _noteSectionSwallowed(site, err) {
  if (_swallowedSites.has(site)) return;
  _swallowedSites.add(site);
  const detail = String((err && (err.code || err.message)) || err).slice(0, 200);
  console.warn(
    `[context-prompt-family] ${site} omitted from prompt (${detail}) — best-effort by design, one warning per site`,
  );
}

function _projectSection(dataDir, topicContext, memorySystem) {
  if (!dataDir) return null;
  try {
    let wakeup = null;
    try {
      if (topicContext?.wakeup?.trim()) {
        wakeup = topicContext.wakeup;
      } else {
        const _awm = memorySystem?.activeWorkingMemory;
        if (_awm?.topicWakeup?.trim()) wakeup = _awm.topicWakeup;
      }
    } catch (e) {
      _noteSectionSwallowed("projectWakeupHint", e);
    }
    if (!wakeup) {
      const wakeupPath = path.join(getPath("memoryContext", dataDir), "projects", "WARRIOR_WAKEUP.md");
      if (fs.existsSync(wakeupPath)) {
        wakeup = fs.readFileSync(wakeupPath, "utf8");
      }
    }
    if (wakeup?.trim()) return `## PROJECT STATE\n${wakeup.slice(0, 8000)}`;
  } catch (e) {
    _noteSectionSwallowed("projectSection", e);
  }
  return null;
}

function _missionSection(dataDir) {
  if (!dataDir) return null;
  try {
    const missionPath = path.join(getPath("memoryContext", dataDir), "projects", "MISSION.md");
    if (fs.existsSync(missionPath)) {
      const mission = fs.readFileSync(missionPath, "utf8");
      if (mission.trim()) return `## ACTIVE MISSION (NEVER IGNORE)\n${mission.slice(0, 6000)}`;
    }
  } catch (e) {
    _noteSectionSwallowed("missionSection", e);
  }
  return null;
}

function _dailySections(dataDir, caps) {
  const out = [];
  if (!dataDir) return out;
  try {
    const dailyDir = getPath("dailyMemory", dataDir);
    // [RUNTIM-03] Date must be LOCAL (Australia/Sydney), not UTC — toISOString()
    // resolved to yesterday's filename between 00:00–11:00 AEST, silently dropping
    // the daily log from the system prompt (bug class: UTC date default).
    const today = new Date();
    const yesterday = new Date(Date.now() - 86400000);
    const fmt = (d) => d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }); // [RUNTIM-06] YYYY-MM-DD local — was () => today… : yesterday never resolved (yesterday log never injected)
    for (const dateStr of [fmt(today), fmt(yesterday)]) {
      const dailyPath = path.join(dailyDir, `${dateStr}.md`);
      if (fs.existsSync(dailyPath)) {
        const daily = fs.readFileSync(dailyPath, "utf8");
        if (daily.trim()) {
          // [2026-12-21] EFFECTIVENESS: was daily.slice(0, caps.daily) — kept the
          // OLDEST chars of the day and dropped the most recent work (today's log
          // runs ~25 KB vs a 4,000 char cap → ~84% cut, afternoon invisible).
          // Keep the TAIL (most recent) and cut on a line boundary so no entry is
          // injected half-written.
          let body = daily;
          if (body.length > caps.daily) {
            body = body.slice(-caps.daily);
            const nl = body.indexOf("\n");
            if (nl >= 0 && nl < body.length - 1) body = body.slice(nl + 1);
            body = "…(earlier today trimmed)\n" + body;
          }
          out.push(`## DAILY LOG (${dateStr})\n${body}`);
        }
      }
    }
  } catch (e) {
    _noteSectionSwallowed("dailySections", e);
  }
  return out;
}

// W166 (2026-10-21) — recovered 2026-11-03 from a 28-deep stash pile.
// Scratch/tooling artifacts must never surface as "recent files": the chatroom was
// showing cards for dixon_email_search.py / dixon_out.txt / dixon2.txt — internal
// working files whose only audience is the agent itself. A user-facing "recent
// files" list must contain DELIVERABLES, not scratch code.
const _SCRATCH_EXT = new Set([
  "py",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "log",
  "tmp",
  "bak",
  "safebak",
  "lock",
  "pyc",
  "map",
  "jsonl",
]);
function _isScratchArtifact(f) {
  try {
    const p = String(f?.path || "");
    if (!p) return true;
    if (/\/__pycache__\//.test(p) || /\/(node_modules|\.git)\//.test(p)) return true;
    // Anything under a scratch/scripts working dir (but keep deliverables)
    if (/\/(workspace\/)?(projects\/)?scripts\//.test(p) && !/\.(docx|pdf|xlsx|pptx)$/i.test(p)) return true;
    const ext = (
      String(f?.name || p)
        .split(".")
        .pop() || ""
    ).toLowerCase();
    if (_SCRATCH_EXT.has(ext)) return true;
    // W166: `.txt` is a legitimate deliverable format ("write me a text file"), so
    // it is NOT dropped wholesale — only name-flagged scratch output is.
    const base =
      String(f?.name || p)
        .split("/")
        .pop() || "";
    if (
      /\.txt$/i.test(base) &&
      /(^|[_\-.])(out|output|result|dump|tmp|temp|scratch|debug|raw)([_\-.]?\d*)\.txt$/i.test(base)
    )
      return true;
    return false;
  } catch (_) {
    return true;
  }
}

function _recentFilesSection() {
  try {
    const { fileAgent } = require("../file-agent");
    if (fileAgent?._ready) {
      const recentFiles = (fileAgent.listRecent(null, 15) || []).filter((f) => !_isScratchArtifact(f));
      if (recentFiles && recentFiles.length > 0) {
        let s = "## RECENT FILES (you created these — reference by name or path)\n";
        for (const f of recentFiles) {
          const age = f.savedAt ? Math.round((Date.now() - new Date(f.savedAt).getTime()) / 3600000) : "?";
          const ageStr =
            age === "?"
              ? ""
              : age < 1
                ? " (just now)"
                : age < 48
                  ? ` (${age}h ago)`
                  : ` (${Math.round(age / 24)}d ago)`;
          s += `- **${f.name}** → ${f.path}${ageStr}\n`;
        }
        return s;
      }
    }
  } catch (e) {
    _noteSectionSwallowed("recentFilesSection", e);
  }
  return null;
}

// ── Lessons-scan failure visibility (W1110 sweep) ───────────────
// _buildRecentLessonsBlock() is deliberately best-effort: a broken lessons
// dir must never break the turn. But an unreadable dir or a per-file read
// error used to drop that history from the prompt with ZERO trail — the turn
// silently ran on a dumber context. Counter counts every occurrence (ops can
// see the 2nd and the 96th); warn-once per dir/file caps log volume, since a
// permanently-dead dir would otherwise warn on every single turn.
// [RESTORED 2026-11-11] reverted by the 74d94c003 "newest lane version" sweep.
const lessonsScanFailures = { dir: 0, file: 0 };
const _lessonsScanWarned = new Set();
function _warnLessonsScanOnce(kind, target, err) {
  lessonsScanFailures[kind] += 1;
  if (_lessonsScanWarned.has(target)) return;
  _lessonsScanWarned.add(target);
  const detail = (err && (err.code || err.message)) || String(err);
  console.warn(
    "[context-prompt-family] lessons " +
      kind +
      " unavailable: " +
      target +
      " (" +
      detail +
      ") - that history is omitted from the prompt (fail-open by design)",
  );
}

/**
 * [R12-F002] Single source of truth for the RECENT LESSONS block.
 * The cache-hit fast path and the full path MUST emit an identical block
 * (P1-B content-identical invariant). Before this helper they used two
 * different algorithms (fast: mtime top-5 raw filenames; full: relevance
 * scoring + quality filter + dedup + first-line hints), so the same turn
 * produced different lesson lists depending on cache state.
 * [R12-F002b] The pipeline steps (scan / tokenize / score / select) live in
 * single-owner helpers below; the builder only sequences them, keeping its
 * cognitive complexity inside the sonarjs budget. Code moved verbatim.
 */
function _scanLessonFiles(learnDirs) {
  // [w1208 2026-12-07, on the Mac lineage since 2026-12-18 - port of window #1109] The scan lives in
  // ./recent-lessons-index.js. It used to stat AND read every lesson file right here, every turn, on the
  // main thread: 6,378 files per turn on the biggest lanes, and 28-35 s of frozen window on the first turn
  // after a boot (token-stats stage clock preLLM-recallDone; `[freeze] lag 32598ms` in main.log). The index
  // reads a file once; the hooks keep the failure trail identical; the junk gate is the same function.
  return lessonsIndex.ensureSync(learnDirs, {
    isJunk: (f) => _isJunkLessonFile(f),
    onDirError: (dir, e) => _warnLessonsScanOnce("dir", dir, e),
    onFileError: (f, e) => _warnLessonsScanOnce("file", f.path, e),
  });
}

function _meaningfulQueryWords(currentMessage) {
  const _queryLower = (currentMessage || "").toLowerCase().trim();
  const _queryWords = _tok.tokenize(_queryLower).filter((w) => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));
  const _stop = new Set([
    "that",
    "this",
    "with",
    "from",
    "your",
    "have",
    "what",
    "when",
    "where",
    "which",
    "their",
    "there",
    "about",
    "would",
    "could",
    "should",
    "please",
    "check",
    "also",
    "the",
    "and",
  ]);
  return _queryWords.filter((w) => !_stop.has(w));
}

function _scoreLessonFiles(allFiles, _meaningful) {
  const scored = [];
  for (const f of allFiles) {
    if (!f.long) continue; // quality filter (block empty shells) - decided once, at index time
    let score = 0;
    for (const w of _meaningful) {
      if (f.lower.includes(w)) score++;
    }
    scored.push({ path: f.path, mtime: f.mtime, score, hint: f.hint });
  }
  return scored;
}

function _selectTopLessons(scored, _meaningful) {
  const seen = new Set();
  const deduped = scored.filter((s) => {
    // [2026-12-18, port of window c7b835781 (#666 - the lesson-dedupe part only; re-anchored there in
    // 3d271cd67)] Generic placeholder hints ("failure: error (high)") collapsed hundreds of DISTINCT
    // lessons into one dedupe bucket, so the injected set looked empty. A hint that carries no signal
    // falls back to a per-file key, so each lesson keeps a representative; a specific hint keeps the
    // 40-char prefix key. Same rule as window, in this tree's R12-F002b select helper.
    const _hintTrim = s.hint.trim();
    const _hintFlat = _hintTrim.replace(/^#+/, "").trim();
    const _generic = _hintTrim.length < 20 || /^(?:failure|error|lesson|task|note)\b/i.test(_hintFlat);
    const key = _generic ? `file:${s.path}` : s.hint.slice(0, 40).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (_meaningful.length > 0) {
    const byRelevance = [...deduped].sort((a, b) => b.score - a.score);
    const byRecency = [...deduped].sort((a, b) => b.mtime - a.mtime);
    const top = new Set();
    for (const s of byRelevance.slice(0, 3)) top.add(s.path);
    for (const s of byRecency) {
      if (top.size >= 5) break;
      top.add(s.path);
    }
    const selected = deduped.filter((s) => top.has(s.path));
    selected.sort((a, b) => b.score - a.score);
    return selected;
  }
  return deduped.sort((a, b) => b.mtime - a.mtime).slice(0, 5);
}

function _buildRecentLessonsBlock(dataDir, currentMessage) {
  try {
    const dciLearnDir = getDciLearningDir(dataDir);
    const memDir = getPath("memories", dataDir);
    const learnDirs = [dciLearnDir, memDir].filter((d) => fs.existsSync(d));
    if (learnDirs.length === 0) return "";
    const allFiles = _scanLessonFiles(learnDirs);
    const _meaningful = _meaningfulQueryWords(currentMessage);
    const scored = _scoreLessonFiles(allFiles, _meaningful);
    const selected = _selectTopLessons(scored, _meaningful);
    if (selected.length === 0) return "";
    let hints = "";
    for (const f of selected) {
      hints += "- " + f.hint + "\n";
    }
    if (!hints.trim()) return "";
    return (
      "## RECENT LESSONS\n" +
      hints.trim() +
      '\n(Full details: read_file("' +
      dciLearnDir +
      "/" +
      (selected[0] && selected[0].path ? path.basename(selected[0].path) : "") +
      '"))'
    );
  } catch (_) {
    return "";
  }
}

/**
 * [w1208 2026-12-07] Build the lessons index OFF the turn path. Armed once at boot by
 * init-subsystems (deferred, fire-and-forget) so the first turn of a session finds the
 * index already built instead of paying a 6K-file scan on the main thread. Never throws;
 * an unreadable dir/file leaves the same warn-once trail the block itself leaves.
 * @returns {Promise<number>} entries in the index after the warm (0 when there is nothing to warm)
 */
async function prewarmRecentLessons(dataDir) {
  try {
    if (!dataDir) return 0;
    const learnDirs = [getDciLearningDir(dataDir), getPath("memories", dataDir)].filter((d) => fs.existsSync(d));
    if (learnDirs.length === 0) return 0;
    return await lessonsIndex.warm(learnDirs, {
      isJunk: (f) => _isJunkLessonFile(f),
      onDirError: (dir, e) => _warnLessonsScanOnce("dir", dir, e),
      onFileError: (f, e) => _warnLessonsScanOnce("file", f.path, e),
    });
  } catch (e) {
    console.debug("[context-prompt-family] lessons index prewarm skipped:", e && e.message);
    return 0;
  }
}

// ── [W1110-A106] SHARED MEMORY-RECALL BLOCK ──────────────────────────────
// Single source of truth for the per-query memory-recall block. Used by BOTH
// the full build path and the cache-hit fast path so a cached turn emits the
// SAME 8-item, score-annotated facts as a cold turn. Before this, the fast path
// re-formatted the same data as 6 untitled bullets — cached turns silently
// dropped memories 7-8 and lost the source/score anchors the model uses.
// [2026-11-11 RESTORED] #1698 conflict-resolution (74d94c003) dropped this
// whole block by taking a pre-A106 lane version — runtime crash
// "_memoryRecallBlock is not a function" on every memory-recall turn.
function _memoryRecallBlock(memorySearchResults) {
  try {
    if (!Array.isArray(memorySearchResults) || memorySearchResults.length === 0) return null;
    const memLines = memorySearchResults.slice(0, 8).map((r, i) => {
      const score = Number(r.rrfScore || r.score || 0).toFixed(3);
      const source = r.source || r._entityType || "memory";
      const text = String(r.text || r.content || "").slice(0, 300);
      return `${i + 1}. [${source}] (score: ${score}) ${text}`;
    });
    if (!memLines.length) return null;
    return (
      "═══════════════════════════════════════════════════\n" +
      "## ⚡ MEMORY RECALL — ANSWER FROM THESE FACTS FIRST\n" +
      "═══════════════════════════════════════════════════\n" +
      "You have the following stored memories relevant to this query.\n" +
      "**DO NOT use web_search or any tool for questions answerable from these memories.**\n" +
      "Answer directly from these facts:\n\n" +
      memLines.join("\n")
    );
  } catch (_) {
    return null; // non-fatal: memory injection must never break prompt build
  }
}

module.exports = {
  // section builders (context.js re-exports the public ones — names unchanged)
  _isJunkLessonFile,
  _flattenJson,
  _sysPromptCache,
  _PROMPT_CACHE_TTL,
  _flushSystemPromptCache,
  _promptCacheKey,
  _buildToolRules,
  _hdrSection,
  _relationshipSection,
  _emotionalSection,
  _projectSection,
  _missionSection,
  _dailySections,
  _recentFilesSection,
  _isScratchArtifact,
  _buildRecentLessonsBlock,
  prewarmRecentLessons, // [w1208 2026-12-07] boot-time index warm for the RECENT LESSONS block
  lessonsScanFailures,
  _memoryRecallBlock,
  DEFAULT_FILE_CAPS,
  // engine snapshots (values settle inside the init try/catch above; never reassigned after)
  EmotionalEngine,
  RelationshipEngine,
};
