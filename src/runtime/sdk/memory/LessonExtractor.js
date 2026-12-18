/**
 * LessonExtractor.js
 * Automatically extracts and saves lessons from task completion
 * Part of Phase 2: Automatic Triggers
 * Author: Brian Lee
 * Interface fix: Charles Hill — uses real file-based memory + MemoryMetadata (PR #162)
 *
 * Upgrade: Now uses GenerativeService for AI-powered lesson extraction when available,
 * with regex fallback when model is not loaded.
 */

const fs = require("fs");
const path = require("path");
// Cosine single owner — semantic-tools-pure is the only implementation
const { _cosineSim } = require("../semantic-tools-pure.js");
// [W0/W2 2026-10-22] Unified counters — proof that an RMB actually landed.
const { getCounters } = require("./memory-counters");

class LessonExtractor {
  /**
   * @param {string} dataDir          - YOY user data directory
   * @param {object} [memoryMetadata] - MemoryMetadata instance (optional, from PR #162)
   */
  constructor(dataDir, memoryMetadata = null) {
    this.dataDir = dataDir;
    this.memoryMetadata = memoryMetadata;
    this._generativeService = null;
    this._lessonCache = []; // [Optimization] similarity cache for dedup
    // [Multilingual 2026-08-23] Tags extended for Cantonese/Mandarin.
    // AI extraction path is language-neutral; this covers the regex fallback.
    this.lessonPatterns = [
      { pattern: /bug.*fix|修好.*(?:bug|蟲|虫)|修復.*bug|bug.*修/i, tag: "bug_fix" },
      { pattern: /error.*resolv|解決咗.*(?:錯誤|問題)|錯誤.*修正|解决.*错误/i, tag: "error_fix" },
      { pattern: /integrat|整合/i, tag: "integration" },
      { pattern: /optimi[sz]|優化|优化/i, tag: "optimization" },
      { pattern: /test.*pass|測試.*(?:過|通過)|测试.*通过/i, tag: "testing" },
      { pattern: /deploy|release|部署|上線|上线|發佈|发布/i, tag: "deployment" },
    ];
  }

  /**
   * Inject the GenerativeService for AI-powered lesson extraction.
   */
  setGenerativeService(service) {
    this._generativeService = service;
  }

  /**
   * [P1-b] Inject the DCI semantic index so lessons are embedded at write time.
   * Optional — when absent, lessons still write to disk (keyword recall only).
   * @param {object} semanticIndex - DCISemantic instance (memory-dci-pure/semantic.js)
   */
  setSemanticIndex(semanticIndex) {
    this._semanticIndex = semanticIndex || null;
  }

  async extractLesson(taskSummary, taskResult, taskContext = {}) {
    if (!taskSummary || !taskResult) return null;

    // [Optimization] Similarity cache — skip if a similar task was already
    // processed (row74 split: this method is orchestration only; each gate
    // below is its own single-purpose method).
    const cached = await this._dedupCacheLookup(taskSummary);
    if (cached !== undefined) return cached;

    const tags = this.generateTags(taskSummary, taskResult);
    const priority = this.calculatePriority(taskResult);

    // Try AI-powered lesson extraction, regex fallback when unavailable.
    const content =
      (await this._aiExtract(taskSummary, taskResult)) || this.formatLesson(taskSummary, taskResult, taskContext);

    // Never persist transport/UI interruption boilerplate as a lesson. These
    // markers describe an incomplete assistant response, not a durable insight.
    if (this._looksLikeInterruption(taskSummary, content, taskResult)) return null;

    // ── Quality filter (Bug 3): skip garbage content ──
    if (!this._passesQualityGate(content, taskResult)) return null;

    // ── Dedup (Bug 4): skip if identical content within last 5 seconds ──
    if (this._isDuplicateWithinWindow(content)) return null;

    const lesson = {
      timestamp: new Date().toISOString(),
      source: "task_completion",
      priority,
      content,
      tags,
      extractedBy: this._generativeService && this._generativeService.isReady ? "ai" : "regex",
    };

    if (priority !== "low") {
      const key = "lesson_" + Date.now();
      // [W2 / BLOCKER-1 FIX] Build the Reusable Method Block and hand it to
      // _writeMemory. Before this fix only `lesson.content` was passed and the
      // whole lesson object was discarded after `return lesson` — so an RMB
      // field would have been computed and then silently dropped, i.e. a patch
      // that looks applied but writes zero bytes. See _writeRmbSidecar below.
      lesson.rmb = this.buildRmb(taskSummary, taskResult, taskContext, { priority, tags });
      await this._writeMemory(key, lesson.content, { domain: "lessons", priority, tags, rmb: lesson.rmb });
    }

    // [Optimization] Store in similarity cache for future dedup
    await this._cacheStore(taskSummary, lesson);

    return lesson;
  }

  /**
   * Similarity-cache lookup: >0.92 cosine vs a cached summary → cached lesson
   * (saves 1 API call). Returns undefined when there is no cache hit — a null
   * return means "hit, but the cached entry carried no lesson".
   */
  async _dedupCacheLookup(taskSummary) {
    if (this._lessonCache && this._lessonCache.length > 0) {
      try {
        const embedder = global.localEmbedder || null;
        if (embedder && embedder._ready) {
          const currentEmbed = await embedder.embed(taskSummary.slice(0, 500));
          if (currentEmbed) {
            for (const cached of this._lessonCache) {
              const similarity = _cosineSim(currentEmbed, cached.embedding);
              if (similarity > 0.92) {
                // Similar task already processed — return cached lesson (saves 1 API call)
                return cached.lesson ? { ...cached.lesson, _cached: true } : null;
              }
            }
          }
        }
      } catch (cacheErr) {
        console.warn("[W1108] lesson similarity-cache check failed (non-fatal):", cacheErr && cacheErr.message);
      }
    }
    return undefined;
  }

  /** AI extraction attempt; null when the service is absent/unready/failed. */
  async _aiExtract(taskSummary, taskResult) {
    if (this._generativeService && this._generativeService.isReady) {
      try {
        const aiLesson = await this._generativeService.extractLesson(taskSummary, taskResult);
        if (aiLesson && aiLesson !== "none" && aiLesson.length > 10) return aiLesson;
      } catch (aiErr) {
        console.warn("[W1108] AI lesson extraction failed, regex fallback (non-fatal):", aiErr && aiErr.message);
      }
    }
    return null;
  }

  /**
   * Interruption marker check: transport/UI boilerplate must never become a
   * lesson — an incomplete assistant response teaches nothing durable.
   */
  _looksLikeInterruption(taskSummary, content, taskResult) {
    const interruptionMarker =
      /(?:the ai stream was interrupted|connection interrupted|partial response shown above|task may be complete|ask me to continue)/i;
    const interruptionSource = [taskSummary, content, taskResult.response, taskResult.error]
      .filter((value) => value != null)
      .map((value) => (typeof value === "string" ? value : JSON.stringify(value)))
      .join("\n");
    return interruptionMarker.test(interruptionSource);
  }

  /**
   * Quality gate (Bug 3 + regex-fallback gate): a real lesson needs substance
   * (>=80 chars) and, when no AI service is ready, at least a Solution or a
   * Blockers field — a bare "Task:" line teaches nothing.
   */
  _passesQualityGate(content, taskResult) {
    if (!content || content.trim().length < 80) return false;
    const _aiReady = this._generativeService && this._generativeService.isReady;
    if (!_aiReady) {
      const hasSolution = taskResult?.solution && String(taskResult.solution).trim().length > 10;
      const hasBlockers = taskResult?.blockers && String(taskResult.blockers).trim().length > 5;
      if (!hasSolution && !hasBlockers && !this._isPartialComplete(taskResult)) return false;
    }
    // [2026-12-09] A clean success has nothing to teach on the regex path.
    // `solution` here is a paragraph lifted from the agent's own reply, so the
    // file it produced was a progress log ("rebased, ran the script, opened a
    // PR") — 54% of a 364-file week, none of it a rule another session could
    // apply. Without AI extraction only two things are worth a file: something
    // that went wrong, or a partial-complete turn whose RESUME directive the
    // next session must see. (No RMB-only file either: nothing reads an orphan
    // .rmb.json, and its sidecar write is tied to the lesson write below.)
    if (!_aiReady) {
      const wentWrong =
        taskResult?.success === false ||
        !!taskResult?.error ||
        !!taskResult?.failed ||
        !!taskResult?.blockers ||
        this._hasFailedTool(taskResult);
      if (!wentWrong && !this._isPartialComplete(taskResult)) return false;
    }
    return true;
  }

  /**
   * [2026-12-09] Did any tool in this turn genuinely fail? The digest entry
   * carries an explicit `success` field (tool-error → false). An entry with no
   * field is from a pre-flag producer and is treated as unknown, not as a
   * failure — this gate must never invent a failure.
   */
  _hasFailedTool(taskResult) {
    const trs = Array.isArray(taskResult?.toolResults) ? taskResult.toolResults : [];
    return trs.some((t) => t && t.success === false);
  }

  /** Dedup window (Bug 4): identical content within 5s → duplicate. */
  _isDuplicateWithinWindow(content) {
    if (this._lastLessonContent && this._lastLessonTime) {
      const elapsed = Date.now() - this._lastLessonTime;
      if (elapsed < 5000 && content.trim() === this._lastLessonContent.trim()) {
        return true; // Duplicate within 5s window — skip
      }
    }
    this._lastLessonContent = content;
    this._lastLessonTime = Date.now();
    return false;
  }

  /** Store embedding for future dedup; bounded (max 50 entries, LRU shift). */
  async _cacheStore(taskSummary, lesson) {
    try {
      const embedder = global.localEmbedder || null;
      if (embedder && embedder._ready) {
        const embedding = await embedder.embed(taskSummary.slice(0, 500));
        if (embedding) {
          if (!this._lessonCache) this._lessonCache = [];
          this._lessonCache.push({ embedding, lesson, summary: taskSummary.slice(0, 200) });
          // Keep cache size bounded (max 50 entries — LRU eviction)
          if (this._lessonCache.length > 50) this._lessonCache.shift();
        }
      }
    } catch (cacheStoreErr) {
      console.warn(
        "[W1108] lesson cache store failed, dedup degraded (non-fatal):",
        cacheStoreErr && cacheStoreErr.message,
      );
    }
  }

  /**
   * buildRmb — Reusable Method Block (5 fields), the fix for "I remember doing
   * it but not HOW it was done".
   *
   * Schema (locked, AME R1 defintion):
   *   trigger  — the situation that should bring this block back
   *   context  — domain + tool set + tags the procedure applies to
   *   method   — ordered tool steps (the actual procedure)
   *   evidence — what proved it worked (success flag, tool output digests, sha)
   *   reuse    — the condition for reuse + priority
   *
   * Returns null when there is no reusable procedure to record (a chat turn
   * with no tools must NOT create an empty RMB — that would be noise).
   * Pure computation, never throws, never touches disk.
   */
  buildRmb(taskSummary, taskResult = {}, taskContext = {}, { priority = "normal", tags = [] } = {}) {
    try {
      const summary = String(taskSummary || "").trim();
      if (!summary) return null;
      const result = taskResult && typeof taskResult === "object" ? taskResult : {};

      // ── method: ordered tool steps ────────────────────────────────────────
      const method = [];
      this._collectRmbSteps(method, result, taskContext);

      // ── evidence: what proved it worked ───────────────────────────────────
      const evidence = [];
      this._collectRmbEvidence(evidence, result);

      // No procedure AND no evidence → nothing reusable. Do not write noise.
      if (!method.length && !evidence.length) return null;

      const rmb = {
        schema: "rmb/v1",
        trigger: summary.slice(0, 240),
        context: {
          domain: String(taskContext.domain || "general").slice(0, 40),
          tools: [...new Set(method.map((m) => m.tool))].slice(0, 12),
          tags: Array.isArray(tags) ? tags.slice(0, 8) : [],
        },
        method,
        evidence: evidence.slice(0, 8),
        reuse: {
          when: summary.slice(0, 160),
          priority: priority === "high" ? "high" : "normal",
          verified: result.success === true || this._isPartialComplete(result),
          resume: this._isPartialComplete(result) || undefined,
        },
        meta: {
          created: new Date().toISOString(),
          author: "lesson_extractor",
          host: (() => {
            try {
              return require("os").hostname();
            } catch (_) {
              return null;
            }
          })(),
        },
      };

      // Size guard — an RMB must stay a note, not a transcript.
      let serialized = JSON.stringify(rmb);
      if (serialized.length > 4096) {
        rmb.evidence = rmb.evidence.slice(0, 3).map((e) => e.slice(0, 120));
        rmb.method = rmb.method.slice(0, 15);
        rmb.trigger = rmb.trigger.slice(0, 120);
        serialized = JSON.stringify(rmb);
        if (serialized.length > 4096) return null;
      }
      return rmb;
    } catch (_) {
      return null;
    }
  }

  /** One ordered method step; shape keys are capped, sorted, functions dropped. */
  _pushRmbStep(method, tool, shape) {
    const name = typeof tool === "string" && tool.trim() ? tool.trim() : null;
    if (!name) return;
    const step = { step: method.length + 1, tool: name.slice(0, 48) };
    if (shape && typeof shape === "object") {
      const keys = Object.keys(shape)
        .filter((k) => typeof shape[k] !== "function")
        .slice(0, 6)
        .sort();
      if (keys.length) step.shape = keys;
    }
    method.push(step);
  }

  /**
   * Ordered tool steps: result.toolResults first, then the ledger (only when
   * no steps were collected from toolResults), then explicit taskContext.steps.
   */
  _collectRmbSteps(method, result, taskContext) {
    if (Array.isArray(result.toolResults)) {
      for (const tr of result.toolResults.slice(0, 25)) {
        if (tr && typeof tr === "object") this._pushRmbStep(method, tr.tool, tr.args || tr.shape || null);
      }
    }
    const ledger = result.ledger || taskContext.ledger || null;
    if (!method.length && ledger && ledger.entries && typeof ledger.entries.values === "function") {
      for (const e of [...ledger.entries.values()].slice(0, 25)) this._pushRmbStep(method, e.tool, e.args);
    }
    const extraSteps = Array.isArray(taskContext.steps) ? taskContext.steps : [];
    for (const st of extraSteps.slice(0, 25)) {
      if (typeof st === "string") this._pushRmbStep(method, st, null);
      else if (st && typeof st === "object") this._pushRmbStep(method, st.tool || st.name, st.args || null);
    }
  }

  /**
   * Evidence list: success/failure framing ([2026-11-05 G4] partial-complete
   * states its RESUME directive instead of "failure (blocked)"), tool output
   * digests, and commit/sha/testResult/verification fields.
   */
  _collectRmbEvidence(evidence, result) {
    if (result.success === true) evidence.push("task reported success");
    if (result.success === false) {
      if (this._isPartialComplete(result)) {
        const _trs = Array.isArray(result.toolResults) ? result.toolResults : [];
        const _ok = _trs.filter((t) => t && (t.success === true || (!("success" in t) && t.output != null))).length;
        evidence.push(
          `PARTIAL COMPLETE — ${_ok}/${_trs.length} tool calls succeeded and a deliverable already exists. ` +
            "RESUME this task: read/update the existing file. Do NOT regenerate it from scratch.",
        );
      } else {
        evidence.push("task reported failure (blocked)");
      }
    }
    if (Array.isArray(result.toolResults)) {
      for (const tr of result.toolResults.slice(0, 6)) {
        if (!tr || tr.output == null) continue;
        const out = (typeof tr.output === "object" ? JSON.stringify(tr.output) : String(tr.output)).trim();
        if (out) evidence.push(`[${(tr.tool || "tool").slice(0, 32)}] ${out.slice(0, 200)}`);
      }
    }
    for (const k of ["commit", "sha", "testResult", "verification"]) {
      if (result[k] != null && String(result[k]).trim()) {
        evidence.push(`${k}: ${String(result[k]).trim().slice(0, 160)}`);
      }
    }
  }

  calculatePriority(taskResult) {
    // [2026-11-05 G1] Partial-complete (deliverable already exists) → normal,
    // not high: high-priority "failure" framing pushed retry sessions into
    // full restarts (report-storm trigger).
    if (taskResult.success === false && this._isPartialComplete(taskResult)) return "normal";
    // Check for failure indicators (works with any taskResult shape)
    if (taskResult.success === false || taskResult.error || taskResult.failed) return "high";
    if (taskResult.blockers) return "high";
    // [2026-12-09] A tool that genuinely threw is a high-priority record even
    // when the top-level flag was derived from a calm reply.
    if (this._hasFailedTool(taskResult)) return "high";
    if (taskResult.workaround) return "normal";
    // If tools were used, this is meaningful work — always capture
    if (taskResult.toolsUsed || (taskResult.response && taskResult.response.length > 100)) return "normal";
    return "low";
  }

  formatLesson(taskSummary, taskResult, context) {
    const parts = [
      // [2026-11-05 G4] Lead with the resume directive so it lands in the
      // lesson's FIRST line — the only part _buildRecentLessonsBlock shows
      // the next session.
      this._isPartialComplete(taskResult)
        ? "PARTIAL COMPLETE — RESUME, do not redo: the deliverable exists, update it in place."
        : null,
      "Task: " + taskSummary,
      taskResult.solution ? "Solution: " + taskResult.solution : null,
      taskResult.blockers ? "Blockers: " + taskResult.blockers : null,
    ];
    // [2026-09-13] Tool result digests — the "how" of the fix (test output,
    // verification results, file evidence the reply text alone can't carry).
    if (Array.isArray(taskResult.toolResults)) {
      for (const tr of taskResult.toolResults.slice(0, 6)) {
        if (tr && tr.output != null) {
          // [2026-09-20] Serialize objects properly — String({}) produces "[object Object]" garbage
          let out = (typeof tr.output === "object" ? JSON.stringify(tr.output) : String(tr.output)).trim();
          // [2026-10-28] Defense-in-depth: repair/REJECT pre-garbagefied
          // evidence strings (e.g. "[object Object]") from unpatched producers.
          if (out === "[object Object]") continue;
          if (out.includes("[object Object]")) {
            out = out.replace(/\[object Object\]/g, "(unserializable)");
          }
          if (out) {
            parts.push("Evidence[" + (tr.tool || "tool") + "]: " + out.slice(0, 300));
          }
        }
      }
    }
    return parts.filter(Boolean).join("\n");
  }

  /**
   * [2026-11-05 G1] Partial-complete detector: overall task reported failure,
   * but most tool calls succeeded AND a deliverable already exists. Such tasks
   * must be resumed/verified by the next session — never redone from scratch.
   */
  _isPartialComplete(taskResult) {
    try {
      const trs = Array.isArray(taskResult.toolResults) ? taskResult.toolResults : [];
      if (trs.length < 5) return false;
      const ok = trs.filter((t) => t && (t.success === true || (!("success" in t) && t.output != null))).length;
      if (ok / trs.length < 0.7) return false;
      const delivered =
        taskResult.deliverables ||
        taskResult.filePath ||
        (taskResult.response &&
          /file saved|saved to|\.(docx|pdf|xlsx|pptx|png|html)/i.test(String(taskResult.response)));
      return Boolean(delivered);
    } catch (_) {
      return false;
    }
  }

  generateTags(taskSummary, taskResult) {
    const tags = [];
    for (const { pattern, tag } of this.lessonPatterns) {
      if (pattern.test(taskSummary)) tags.push(tag);
    }
    // [2026-11-05 G1 report-storm fix] A task whose tool calls mostly succeeded
    // and which already produced a deliverable is PARTIAL COMPLETE, not a
    // failure. Labeling it "failure" made retry sessions restart the whole task
    // from scratch — the Tokyo 24-duplicate-report storm (2026-11-05) and the
    // music-wav x4 duplicates (2026-10-15) both traced back to this mislabel.
    if (taskResult.success === false || this._hasFailedTool(taskResult)) {
      tags.push(this._isPartialComplete(taskResult) ? "partial_complete" : "failure");
    }
    if (taskResult.blockers) tags.push("blocker");
    return tags;
  }

  /**
   * _writeRmbSidecar — persists the Reusable Method Block next to its lesson.
   * Best effort: a failed RMB must never lose the lesson itself, but it MUST be
   * counted, so "0 RMB written" is visible instead of silently assumed.
   */
  _writeRmbSidecar(memDir, key, rmb) {
    let counters = null;
    try {
      counters = getCounters({ dciDir: path.dirname(memDir) });
    } catch (_) {
      /* counters are optional */
    }
    try {
      const payload = JSON.stringify(rmb, null, 2);
      const file = path.join(memDir, key + ".rmb.json");
      fs.writeFileSync(file, payload, "utf8");
      // Verify it actually landed — a write we did not confirm is a guess.
      const bytes = fs.statSync(file).size;
      if (bytes <= 0) throw new Error("empty rmb sidecar");
      if (counters && counters.inc) {
        counters.inc("rmb_written");
        counters.inc("rmb_bytes", bytes);
      }
      return true;
    } catch (_) {
      if (counters && counters.inc) counters.inc("rmb_failed");
      return false;
    }
  }

  async _writeMemory(key, value, { domain = "lessons", priority = "normal", tags = [], rmb = null } = {}) {
    // [P0 Fix 2026-08-23] Write to the DCI learning dir (dci/learning) — NOT the
    // memories root (was: 1376 mixed files, garbage hints leaked into LLM context).
    // Pollution guards:
    //   1. Jest test workers stay inside their own tmpDir — never touch shared hub.
    //   2. A missing dataDir must never resolve to the HQ shared hub
    //      (this was the source of the 58-file test-artifact pollution).
    const { getDciLearningDir, getDataDir } = require("../../paths");
    let memDir;
    if (process.env.JEST_WORKER_ID || process.env.VITEST || !this.dataDir) {
      memDir = path.join(this.dataDir || getDataDir(), "profile", "memories", "dci", "learning");
    } else {
      memDir = getDciLearningDir(this.dataDir);
    }
    // [2026-11-03 Boss directive] SOURCE-LEVEL ADMISSION GATE.
    // Audit of ~/YOY/internal-docs/learning: 16,090 files, 47.5% under 1KB
    // (conversation fragments, heartbeats, probe records, restart dialogue).
    // Rejecting HERE stops garbage before it costs disk, an embedding call,
    // and LLM context budget — which is why real lessons were being buried.
    // Conservative by design: only positive evidence of noise is rejected.
    const _admit = require("./lesson-admission-gate").admitLesson({ key, value, kind: domain });
    if (!_admit.admit) {
      try {
        const _c = getCounters({ dciDir: path.dirname(memDir) });
        if (_c && _c.inc) {
          _c.inc("lesson_rejected");
          _c.inc("lesson_rejected_" + _admit.reason);
        }
      } catch (_) {
        /* counters are optional */
      }
      return false;
    }
    fs.mkdirSync(memDir, { recursive: true });
    const mdContent =
      "# " +
      (key ? key.replace(/_/g, " ").slice(0, 60) : "Lesson Learned") +
      "\n\n" +
      (typeof value === "string" ? value : JSON.stringify(value, null, 2)) +
      "\n";
    fs.writeFileSync(path.join(memDir, key + ".md"), mdContent, "utf8");
    // [W2] RMB sidecar — SEPARATE file, so the lesson content (the embedding
    // input) is byte-for-byte unchanged and no existing lesson is rewritten.
    // Reader side (SessionMemoryLoader) is already tolerant of extra files.
    if (rmb) this._writeRmbSidecar(memDir, key, rmb);
    if (this.memoryMetadata) {
      this.memoryMetadata.recordMemory(key, { value, domain, priority, tags, source: "lesson_extractor" });
    }
    // [P1-b] Semantic index — embed the lesson so future recall is by MEANING
    // (keyword-only recall misses paraphrases; this is what makes the system
    // actually get smarter over time). Fire-and-forget: never block the writer.
    if (this._semanticIndex && typeof this._semanticIndex.embedLesson === "function") {
      try {
        const title = key ? key.replace(/_/g, " ").slice(0, 60) : "Lesson Learned";
        this._semanticIndex
          .embedLesson(key, title, typeof value === "string" ? value : JSON.stringify(value), tags)
          .catch((embedErr) =>
            console.warn("[W1108] lesson semantic-index embed failed (non-fatal):", embedErr && embedErr.message),
          );
      } catch (_) {
        /* embedding is best-effort — disk write already succeeded */
      }
    }
  }
}

module.exports = LessonExtractor;
