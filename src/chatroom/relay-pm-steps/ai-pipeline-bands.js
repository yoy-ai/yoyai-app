/**
 * relay-pm-steps/ai-pipeline-bands.js
 * ROW 5.5 band split: relay-pm-pipeline.js _pmAiPipeline cognitive complexity
 * 161 -> target 30 (sonarjs/cognitive-complexity).
 *
 * Every band below is a BYTE-VERBATIM move of the pre-cut block (dedent-only),
 * with exactly one mechanical transform: `this.` -> `relay.` (the band now
 * takes the relay instance as its first argument instead of closing over it).
 * Guard order, log strings, comments and return shapes are unchanged.
 *
 *   recordEngineUsage      <- pre-cut L201-248  ACO real-token feedback + Wave-4A budget
 *   injectToolMedia        <- pre-cut L250-329  image/video injection + save_file phone push
 *   applyOqePolish         <- pre-cut L334-354  Presentation Scorer + Polisher
 *   sendStreamDone         <- pre-cut L356-375  stream-done (C122 turn identity)
 *   persistTurnAttachments <- pre-cut L449-495  ledger persist + P4 history enrichment
 */

const chatroomFs = require("../chatroom-fs");
const { toStreamDoneText } = require("../stream-done-text");
const logger = require("../../runtime/logger");
const path = require("path");
const { BrowserWindow } = require("electron");
const { saveLedger } = require("../attachment-ledger");
const { buildAssetHandleSnapshot } = require("../relay-helpers");

// [2026-11-14 debt] ONE bounded swallow-log owner for this pipeline's silent
// sinks. Debug-gated, 200-char clamp, records the site; control flow untouched.
// No retry, no rethrow, no new probe — a trail only (see the two call sites).
function _swallowWarn(site, e) {
  logger.debug(`[pm-pipeline] swallowed ${site}: ${String((e && e.message) || e).slice(0, 200)}`);
}

/** ACO real-token feedback + Wave-4A engine-path token budget recording. */
function recordEngineUsage(relay, engineResult) {
  const _engineUsage = engineResult.usage || engineResult.result?.usage || null;
  const _engineInput = _engineUsage?.input || _engineUsage?.prompt_tokens || 0;
  applyRealTokenFeedback(relay, engineResult, _engineUsage, _engineInput);
  recordEngineBudget(relay, engineResult, _engineUsage, _engineInput);
  detectEngineTurnCost(relay, engineResult, _engineUsage, _engineInput);
}

/**
 * [GapClose OMB-sentinel 2026-12-01] per-turn cost observation (OpenMausBot
 * sentinel cost detector pattern). Observability ONLY — never gates. Called
 * once per engine turn right after budget recording; a null return (cheap
 * turn / unpriced model / detector failure) leaves the pipeline untouched.
 */
function detectEngineTurnCost(relay, engineResult, _engineUsage, _engineInput) {
  try {
    const { detectTurnCost } = require("../../billing/turn-cost-detector");
    const _engineOut = _engineUsage?.output || _engineUsage?.completion_tokens || 0;
    const observation = detectTurnCost({
      model: engineResult.model || "unknown",
      inputTokens: _engineInput,
      outputTokens: _engineOut,
      turnKey: relay._yarResponseId || relay._requestTopicId || null,
    });
    if (observation) {
      relay._lastTurnCostObservation = observation; // trail on the relay for UI/ledger pickup
      if (global.YOY_DEBUG) console.debug("[Budget] turn-cost observation recorded:", observation.estCostUsd);
    }
  } catch (e) {
    _swallowWarn("turn-cost-detect", e); // detection is non-fatal (W50 ratchet)
  }
}

/** ACO: write the REAL context% so ACO/graduated summarizer stop using stale estimates. */
function applyRealTokenFeedback(relay, engineResult, _engineUsage, _engineInput) {
  if (_engineInput > 0) {
    const _cw = relay._getContextWindowForModel(engineResult.provider, engineResult.model);
    if (_cw > 0) {
      const _realPct = Math.min(0.99, _engineInput / _cw);
      if (_realPct > 0) {
        logger.debug(
          `[ACO] 📊 Real token utilization (main path): ${_engineInput}/${_cw} = ${Math.round(_realPct * 100)}% (was estimated ${Math.round((relay._lastContextPct || 0) * 100)}%)`,
        );
        relay._lastContextPct = _realPct;
        // [C86 post-review 2026-10-22] removed dead `_yarContextPct = _realPct`
        // write: variable was a LOCAL in relay.js's _processMessage pre-split;
        // post-extraction this line wrote an implicit global (strict: would
        // throw and skip the Wave-4A budget recording below). Real UI value
        // flows via the return object (relay.js L1556 reads _runCtx.out).
      }
    }
  }
}

/** v1.5.214 Wave 4A: the engine path is the PRIMARY AI call path — record it. */
function recordEngineBudget(relay, engineResult, _engineUsage, _engineInput) {
  try {
    const _engTotal =
      _engineUsage?.total_tokens ||
      _engineUsage?.total ||
      _engineInput + (_engineUsage?.output || _engineUsage?.completion_tokens || 0);
    if (relay.tokenBudgetManager && _engTotal > 0) {
      // [C771 刀1] Same meta wiring on the PRIMARY engine path — this is
      // where most of the 75.7M monthly tokens originate, and it was the
      // least attributed. requestType "engine" separates it from the
      // legacy callAI fallback ("direct") so byRequestType is meaningful.
      const _engOut = _engineUsage?.output || _engineUsage?.completion_tokens || 0;
      relay.tokenBudgetManager
        .recordUsage(_engTotal, engineResult.model || "unknown", "engine", {
          threadId: relay._requestTopicId || "home",
          inputTokens: Math.max(0, _engineInput || _engTotal - _engOut),
          outputTokens: _engOut,
        })
        .catch((e) => {
          logger.warn(`[Budget] engine recordUsage failed (non-fatal): ${e && e.message ? e.message : String(e)}`);
        });
    }
  } catch (_) {
    /* budget recording is non-fatal */
    logger.warn("[Budget] recordUsage skipped (non-fatal): " + ((_ && _.message) || String(_)).slice(0, 200));
  }
}

/** Image/video injection safeguards + save_file phone delivery. Returns aiResponse. */
function injectToolMedia(relay, engineResult, aiResponse) {
  if (engineResult.toolCalls && engineResult.toolCalls.length > 0) {
    for (const tc of engineResult.toolCalls) {
      aiResponse = injectMissingMediaLinks(relay, tc, aiResponse);
      pushSavedFileToPhone(relay, tc);
    }
  }
  return aiResponse;
}

/** v1.5.86/202: append image URL + video path the model omitted; track video CDN URLs. */
function injectMissingMediaLinks(relay, tc, aiResponse) {
  // v1.5.86: Image URL injection safeguard - if a tool returned an image but the AI
  // didn't include the URL in its response, append it so it shows in the chatroom
  if (tc.result?.imageUrl && !aiResponse.includes(tc.result.imageUrl)) {
    const imgUrl = tc.result.imageUrl;
    logger.debug(`[Engine] 🖼️ Injecting image URL that AI omitted: ${imgUrl.substring(0, 60)}...`);
    aiResponse += `\n\n![Generated Image](${imgUrl})`;
  }
  // v1.5.202: Video injection safeguard + CDN URL tracking for phone delivery
  if (tc.result?.videoPath) {
    if (!aiResponse.includes("🎬") && !aiResponse.includes(tc.result.videoPath.slice(-20))) {
      logger.debug(`[Engine] 🎬 Injecting video path that AI omitted`);
      aiResponse += `\n\n[🎬 Generated Video](${tc.result.videoPath})`;
    }
    if (!relay._lastToolVideos) relay._lastToolVideos = [];
    relay._lastToolVideos.push({ localPath: tc.result.videoPath, remoteUrl: tc.result.videoUrl || null });
  }
  return aiResponse;
}

const MIME_BY_EXT = {
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".txt": "text/plain",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".csv": "text/csv",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

/** v1.5.203: detect a save_file result and push the file to Chat Link (phone). */
function pushSavedFileToPhone(relay, tc) {
  if (!((tc.name === "save_file" || tc.tool === "save_file") && typeof tc.result === "string")) return;
  const fileMatch = tc.result.match(/File saved:\s*((?:[A-Za-z]:\\|\/)[\w\s.\-/]+)/);
  if (!fileMatch || !relay.yoyLinkRef) return;
  const savedFilePath = fileMatch[1].trim();
  const fileName = path.basename(savedFilePath);
  const ext = (path.extname(savedFilePath) || "").toLowerCase();
  const mime = MIME_BY_EXT[ext] || "application/octet-stream";
  // Deliver any text-based file â‰¤ 300KB to phone as base64 data URI
  try {
    const stat = chatroomFs.statSync(savedFilePath);
    if (stat.size > 5242880) {
      // 5MB limit (for DOCX/XLSX/PPTX)
      logger.debug(`[Relay] File too large for phone delivery: ${fileName} (${Math.round(stat.size / 1024)}KB)`);
      return;
    }
    const content = chatroomFs.readFileSync(savedFilePath);
    const b64 = content.toString("base64");
    const dataUri = `data:${mime};base64,${b64}`;
    logger.debug(`[Relay] 📁 Pushing saved file to phone: ${fileName} (${Math.round(stat.size / 1024)}KB)`);
    setTimeout(async () => {
      try {
        await relay.yoyLinkRef.send(`🔔 File ready: ${fileName}`, {
          type: "file",
          url: dataUri,
          name: fileName,
          mime,
          size: stat.size,
        });
      } catch (e2) {
        logger.debug("[Relay] File push to phone error:", e2.message);
      }
    }, 600);
  } catch (e) {
    logger.debug("[Relay] File delivery read error:", e.message);
  }
}

/** OQE Phase 2: assess + polish. Returns aiResponse. */
function applyOqePolish(relay, aiResponse, _cleanedUserText, engineResult) {
  // OQE Phase 2: Assess + Polish (Presentation Scorer + Polisher)
  try {
    if (relay.memorySystem?.outputQualityEngine) {
      const _oqeP2Legacy = relay.memorySystem.outputQualityEngine.assessAndPolish(aiResponse, {
        query: _cleanedUserText,
        channel: "desktop",
        toolsUsed: engineResult.toolsUsed || [],
      });
      if (_oqeP2Legacy.changes.length > 0) {
        aiResponse = _oqeP2Legacy.text;
        logger.debug(
          "[OQE-P2] Legacy polish applied:",
          _oqeP2Legacy.changes.join(", "),
          "| Score:",
          _oqeP2Legacy.score,
        );
      }
    }
  } catch (_oqeP2LegacyErr) {
    console.warn("[OQE-P2] Legacy polish error:", _oqeP2LegacyErr.message);
  }
  return aiResponse;
}

/** Send stream-done to the Desktop UI so it finalizes the message. */
function sendStreamDone(relay, opts) {
  const streamId = opts.streamId;
  const ctx = opts.ctx;
  const aiResponse = opts.aiResponse;
  const engineResult = opts.engineResult;
  const _requestTopicId = opts.requestTopicId;
  // Send stream-done to UI so it finalizes the message
  try {
    const windows = BrowserWindow.getAllWindows?.() || [];
    if (windows.length > 0) {
      windows[0].webContents.send("stream-done", {
        streamId,
        responseId: ctx._yarResponseId || null, // C122: turn identity — renderer dedup keys on this
        fullText: toStreamDoneText(aiResponse), // Already sanitized + boundary-normalised (#4281 rework, owner: src/chatroom/stream-done-text.js)
        provider: engineResult.providerName || engineResult.provider,
        model: engineResult.model,
        latencyMs: engineResult.latencyMs,
        usage: engineResult.usage || (engineResult.result && engineResult.result.usage) || null, // real usage so token badge renders on main engine path (was async-fallback only)
        topicId: _requestTopicId,
      });
    }
  } catch (e) {
    // If stream-done never lands the UI never finalizes the message, and
    // the cause was invisible. Log only; the send is not retried.
    _swallowWarn("stream-done-send", e);
  }
}

/** Persist this turn's attachment ledger + enrich last USER history entry (P4). */
function persistTurnAttachments(relay, opts) {
  const messageData = opts.messageData;
  const normalizedAttachments = opts.normalizedAttachments;
  const routePlan = opts.routePlan;
  const _ledgerDir = opts.ledgerDir;
  const _topicLedgerBase = opts.topicLedgerBase;
  const _requestHistoryRef = opts.requestHistoryRef;
  if (!(Array.isArray(messageData.attachments) && messageData.attachments.length > 0)) return;
  const newAssetHandles = buildAssetHandleSnapshot(normalizedAttachments, routePlan);
  if (newAssetHandles.length === 0) return;
  recordRecentAssetHandles(relay, newAssetHandles);
  // P0 (2026-09-25): persist the ledger to the topic dir so attachment memory
  // survives restarts (previously RAM-only → wiped on every restart).
  // ⚠️ SCOPING FIX: write THIS topic's ledger (its own base + this turn's new
  // handles), NOT the global recentAssetHandles array — otherwise topic A's
  // attachments pollute topic B's ledger and get re-injected into the wrong chat.
  if (_ledgerDir) persistTopicLedger(_ledgerDir, _topicLedgerBase, newAssetHandles);
  enrichLastUserHistoryEntry(_requestHistoryRef, newAssetHandles);
}

/** P3: 12 → 200 (matches AttachmentRegistry retention; design §5.4). */
function recordRecentAssetHandles(relay, newAssetHandles) {
  relay.recentAssetHandles = [
    ...newAssetHandles,
    ...(Array.isArray(relay.recentAssetHandles) ? relay.recentAssetHandles : []),
  ].slice(0, 200);
}

/** Write THIS topic's ledger (its own base + this turn's handles), capped at 200. */
function persistTopicLedger(_ledgerDir, _topicLedgerBase, newAssetHandles) {
  const _base = new Map(_topicLedgerBase.map((h) => [h.assetId || h.attachmentId, h]));
  for (const h of newAssetHandles) _base.set(h.assetId || h.attachmentId, h);
  saveLedger(_ledgerDir, Array.from(_base.values()).slice(0, 200));
}

/**
 * ── P4 (2026-09-25): enrich the last USER history entry with attId + localPath so
 * the LLM can answer "where is it / what was it" purely from history (survives
 * ledger loss, gives read_attachment a stable handle).
 */
function enrichLastUserHistoryEntry(_requestHistoryRef, newAssetHandles) {
  try {
    for (let i = _requestHistoryRef.length - 1; i >= 0; i--) {
      const _e = _requestHistoryRef[i];
      if (_e && _e.role === "user") {
        const _ids = newAssetHandles
          .map((h) => {
            const _id = h.assetId || h.attachmentId;
            const _p = h.transport && h.transport.localPath ? ` @ ${h.transport.localPath}` : "";
            return _id ? `${_id} (${h.name || h.assetType || "file"}${_p})` : null;
          })
          .filter(Boolean)
          .join("; ");
        if (_ids) {
          const _tag = `\n[Attachment IDs: ${_ids}]`;
          if (typeof _e.text === "string" && !_e.text.includes("[Attachment IDs:")) {
            _e.text = _e.text + _tag;
          }
        }
        break;
      }
    }
  } catch (_histErr) {
    logger.debug("[P4] history attachment-id enrichment skipped: " + (_histErr && _histErr.message));
  }
}

module.exports = {
  _swallowWarn,
  recordEngineUsage,
  injectToolMedia,
  applyOqePolish,
  sendStreamDone,
  persistTurnAttachments,
};
