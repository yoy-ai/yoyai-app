"use strict";
/**
 * [AME u264 seam-5] Stream-idle timer + two-tier no-progress watchdog + fullStream
 * consume loop, lifted BYTE-VERBATIM from agent-run-inner.js L933-L1121.
 *
 * Zones A (idle timer + watchdog) and B (consume loop) are INSEPARABLE: zone A's
 * `isBusy` closure reads `_toolRunning`, which zone B increments on tool-call and
 * releases on tool settlement. Moving A alone silently demotes every model wait to
 * the single tier; moving B alone clearTimeout()s a stale id (f0124, reverted).
 * Both live in per-run factory scope here, so concurrent runs share no counter.
 *
 * Contract:
 *  - attachments / toolsUsed / toolResultDigest / actionLedger / stageT are mutated
 *    IN PLACE, so the caller's bindings keep identity (no write-back needed).
 *  - scalar state is returned and assigned back by the caller.
 *  - live handles are returned so the caller's normal-path cleanup and isStalled()
 *    telemetry still work; on the throw path this module clears + disarms them, so
 *    no timer leaks and the caller never clears a stale id.
 */
// [2026-11-03 alex] Per-run progress beacon for callers that live OUTSIDE this
// factory (agent-run-inner onStepFinish). The watchdog is per-run, so the beat has
// to reach the CURRENT run's instance. Without this, the host called a bare
// _touchProgress() that does not exist in its scope -> ReferenceError on every
// step boundary.
//
// [2026-11-03 u265] This was a single module-level beacon variable written by every
// run and NEVER reset to null. Two defects:
//   1. cross-run starvation - the later of two live runs overwrote the beacon, so
//      the earlier run's onStepFinish beat the LATTER run's watchdog while its own
//      went un-beaten -> false no_progress_watchdog abort of a healthy run;
//   2. retention - the last run's _touchProgress (and its _watchdog) stayed pinned
//      for the life of the process.
// Now each live run registers its own beacon and MUST release it (finally below).
// beatProgress() fans out to ALL live beacons: progress-watchdog.beat() only stamps
// lastProgressAt, so an extra beat can never cause a false abort - it can only
// delay another live run's stall detection, which is the safe direction. Per-run
// internal beats (chunk / tool / step, all inside this closure) stay authoritative.
const _liveProgressBeats = new Set();
function beatProgress() {
  for (const _beat of _liveProgressBeats) _beat();
}

// [CC 2026-11-22 eric] Extracted VERBATIM from the shadow-verdict closure: that body
// was the single largest decision block inside consumeStreamWithTimers (CC 35 with
// a 30 limit). Behaviour is identical — at most ONE debug line per run, and any
// throw is swallowed so the shadow can never affect the run.
function _logShadowDisagreement(logger, lifecycle, state) {
  try {
    const _verdict = lifecycle.evaluate();
    if (_verdict.abort && !lifecycle.isTerminal() && state.count === 0) {
      state.count += 1;
      if (logger && typeof logger.debug === "function") {
        logger.debug(
          `[RunLifecycle:shadow] would abort (${_verdict.reason}) idle=${_verdict.idleMs}ms ` +
            `noProgress=${_verdict.noProgressMs}ms wall=${_verdict.wallMs}ms phase=${lifecycle.phase}`,
        );
      }
    }
  } catch (_shadowErr) {
    /* intentional: shadow must never affect the run */
  }
}

// [CC 2026-11-22 eric] One owner for the counted leaveTool wait (was an inline `if`
// inside the consume closure). `now` is passed as the Date.now fn, not a stamp.
function _leaveShadowToolWait(lifecycle, tokens, outcome, now) {
  if (tokens.length > 0) {
    lifecycle.leaveTool(tokens.shift(), now(), outcome);
  }
}

// [CC 2026-11-22 eric] Bounded digest, same contract as tool-result (<=6 entries,
// <=300 chars each) — extracted so the tool-error handler stays flat.
function _pushToolErrorDigest(digest, te) {
  if (digest.length < 6) {
    digest.push({ tool: te.toolName, output: (`❌ ${te.message}`).slice(0, 300) });
  }
}

async function consumeStreamWithTimers(ctx) {
  const {
    logger,
    taskAbort: _taskAbort,
    stageT: _stageT,
    streamArgs,
    onStream,
    toolsUsed,
    actionLedger: _actionLedger,
    toolResultDigest: _toolResultDigest,
    attachments,
    maskSecrets,
    friendlyError: _friendlyError,
    streamText,
    appendReasoningDelta,
    logReasoningEnd,
    consumeTextDelta,
    recordToolCall,
    recordToolResultDigest,
    collectToolAttachments,
    describeToolFailure,
    isToolInputChunk,
    isToolSettlementChunk,
  } = ctx;

  let fullText = ctx.fullText;
  let thinkText = ctx.thinkText;
  let _streamError = ctx.streamError;
  let _streamErrRetryable = ctx.streamErrRetryable;
  let _fullTextIsError = ctx.fullTextIsError;
  // [2026-11-12 reduction fix] ONE lifecycle authority, in SHADOW mode for this
  // release: it observes the same events the seven old guards observe and logs
  // where it disagrees with them. No abort behaviour changes until the shadow
  // data proves the state machine is right (see run-lifecycle.js header).
  const { RunLifecycle } = require("./run-lifecycle");
  const _lifecycle = ctx.lifecycle || new RunLifecycle({ id: ctx.runId || undefined });
  if (!ctx.lifecycle) _lifecycle.start();
  let _shadowDisagreements = 0;
  const _shadowToolTokens = []; // tokens returned by enterTool, settled on tool-result/error
  let _idleTimer = null;
  let _watchdog = null;
  let _toolRunning = 0;
  let _ownProgressBeat = null; // [u265] released in finally
  // [D 2026-12-12] Provider-request heartbeat (see provider-request-lifecycle.js).
  // While THIS run has a provider request open, the request itself is the proof
  // the call is alive. No run signal (tests, other callers) => nothing is heard.
  const _reqLifecycle = require("./provider-request-lifecycle");
  const _runSignal = _reqLifecycle.signalOf({ signal: streamArgs && streamArgs.abortSignal });
  let _offProviderEvents = null; // released in finally
  let _awaitingFirstChunk = false; // headers arrived, no stream chunk yet
  // [TDZ P0 2026-11-05] hoisted ABOVE _resetIdleTimer: it calls _touchProgress() at
  // L85 while the const lived at ~L125 — run-before-decl = ReferenceError on the
  // first early timer path. Pinned by tdz-declaration-order-guard.test.js.
  const _touchProgress = () => {
    if (_watchdog) _watchdog.beat();
  };

  try {
    // [2026-12-24] 300s → 900s: a silent provider stream for 5-15 min is normal for
    // long thinking/large uploads; firing at 5 min cut productive runs (Boss: never
    // self-stop a working run). Env-overridable for tuning.
    const STREAM_IDLE_TIMEOUT_MS = Number(process.env.YOY_STREAM_IDLE_TIMEOUT_MS) || 900000; // 15 min
    // [beat2218] SINGLE OWNER for the idle-timeout abort. The identical
    // warn+abort pair used to be inlined TWICE (once arming, once re-arming), so
    // the abort reason had two copies that could drift. Now one handler owns the
    // abort and one armer owns the timer; _resetIdleTimer only re-arms.
    const _onStreamIdleTimeout = () => {
      logger.warn("[SDK:Agent] Stream idle timeout — no data for 300s, aborting to trigger cascade");
      _taskAbort.abort("stream_idle_timeout");
    };
    const _armIdleTimer = () => {
      _idleTimer = setTimeout(_onStreamIdleTimeout, STREAM_IDLE_TIMEOUT_MS);
    };
    _armIdleTimer();
    const _resetIdleTimer = () => {
      _touchProgress(); // any stream activity = task is alive
      _awaitingFirstChunk = false; // the stream has spoken: the normal limits apply again
      clearTimeout(_idleTimer);
      _armIdleTimer();
    };
    // [D 2026-12-12] A provider request of THIS run is proof the call is alive:
    //   opening  -> the HTTP layer owns the wait (undici ends a socket that never
    //               answers), so the stream-idle timer is parked and the watchdog is
    //               beaten; the watchdog also reads the run as busy (30 min tier).
    //   settling -> both timers come back, exactly as on a stream chunk.
    // One owner per run, released in the finally below. No run signal => nothing heard.
    const _onProviderEvent = (phase) => {
      if (phase === "begin") {
        clearTimeout(_idleTimer);
        _touchProgress();
      } else {
        // Headers arrived: the stream-idle timer comes back (300 s, the same ceiling
        // undici puts on a body that goes silent) and, until the first chunk, the
        // watchdog keeps reading this run as busy instead of returning to 240 s.
        _resetIdleTimer();
        _awaitingFirstChunk = true;
      }
    };
    _offProviderEvents = _reqLifecycle.onRequestEvent(_runSignal, _onProviderEvent);
    // A request of this run may already be open when we subscribe: hear it now,
    // so the fix never depends on fetch starting after this function.
    if (_reqLifecycle.hasOpenRequest(_runSignal)) _onProviderEvent("begin");

    // ── NO-PROGRESS WATCHDOG — 2026-09-16 Charles ──────────────────────────
    // The stream-idle timer is CLEARED during tool execution (FIX #3), so a hung
    // tool or a frozen event loop left NO guard at all — the "agent stuck mid-task,
    // typing forever" regression. This watchdog covers the gap: it aborts only
    // after 10 minutes with ZERO observable progress (no chunk, no tool start,
    // no tool result, no step boundary). Any activity resets it, so legit long
    // tasks (tools streaming results every few seconds) NEVER trip it.
    const {
      createProgressWatchdog,
      DEFAULT_NO_PROGRESS_MS: NO_PROGRESS_MS,
      DEFAULT_IDLE_NO_PROGRESS_MS: IDLE_NO_PROGRESS_MS,
    } = require("./progress-watchdog");
    // [P0 2026-10-28] Two-tier: 90 s of silence while waiting on the model
    // (provider call wedged — the "no response for minutes" Boss kept hitting),
    // 600 s while a tool is actually running (tools have their own caps).
    _watchdog = createProgressWatchdog({
      noProgressMs: NO_PROGRESS_MS,
      idleNoProgressMs: IDLE_NO_PROGRESS_MS,
      isBusy: () => _toolRunning > 0 || _reqLifecycle.hasOpenRequest(_runSignal) || _awaitingFirstChunk,
      logger,
      onStall: () => {
        // [P3-139 2026-10-31] The watchdog used to abort in TOTAL silence: 12
        // "no_progress_watchdog" failure rows landed in 12 h across Brian and
        // David on 2026-10-31 and main.log held ZERO lines naming the stall, so
        // no audit could tell which phase went quiet or how long it had been.
        // One WARN per trip (the watchdog fires once per run) closes that gap.
        // [#960-d 2026-12-09] Name the tier in the abort reason. With a TOOL IN FLIGHT the
        // busy tier is 30 min — a stall that long means the tool itself is dead: a retry
        // cannot finish it and must not re-run it (S3 partial delivery applies). While
        // waiting on the model, the next key continues the turn with a hand-over of the
        // work already done (see ./runtime-abort-handover.js).
        const _stallPhase = typeof _watchdog.getStallPhase === "function" ? _watchdog.getStallPhase() : "idle";
        if (_stallPhase === "busy") {
          logger.warn(
            "[SDK:Agent] ⏱ Stall phase = tool running (busy tier) — NOT cascading, delivering the completed work",
          );
          _taskAbort.abort("no_progress_watchdog_busy");
        } else {
          logger.warn(
            "[SDK:Agent] ⏱ No-progress watchdog fired — zero observable progress, aborting this attempt (reason: no_progress_watchdog)",
          );
          _taskAbort.abort("no_progress_watchdog");
        }
      },
    });
    _ownProgressBeat = _touchProgress; // [u265] owned by THIS run only
    _liveProgressBeats.add(_touchProgress); // exposed to the host via beatProgress()
    _touchProgress();
    _watchdog.arm();

    _stageT.llmCall = Date.now(); // [speed-p0] entering LLM
    const result = streamText(streamArgs);

    // ── PHASE 2: Collect attachments from tool results ──────────────────────
    // Tools return { attachments: [{ type, path, mimeType, name }] }
    // We collect them here and pass to relay.js for broadcast to all channels

    // ── PER-CHUNK-TYPE HANDLERS — exactly ONE owner per stream event ────────
    // [beat2218] These bodies were a 10-case switch inside the for-await loop, so
    // every event paid the loop's nesting penalty and the function measured CC 44.
    // Each event now owns one handler and the switch became a lookup; an unlisted
    // type is still a no-op, exactly as before (the old switch had no `default:`).
    // [shadow] settle the matching lifecycle wait (counted, not boolean) — ONE
    // owner for tool-result/tool-error, which differ only in this outcome.
    const _settleShadowTool = (outcome) =>
      _leaveShadowToolWait(_lifecycle, _shadowToolTokens, outcome, Date.now);
    const _onStepFinish = (chunk) => {
      // `finish-step` is the ai@6 name, `step-finish` the v4 alias — both were
      // cases on ONE body. A finished step is observable progress: beat the
      // watchdog so a long multi-step run is never judged on a single step.
      _touchProgress(); // step boundary = observable progress
      logger.debug(`[SDK:Agent] Step done — reason: ${chunk.finishReason}`);
    };
    // Map, not a plain object: `chunk.type` is provider-controlled, and an object
    // lookup would resolve inherited keys ("constructor") to a callable.
    const _chunkHandlers = new Map([
      // Beginning of a thinking block (Claude native / extractReasoningMiddleware)
      ["reasoning-start", () => _resetIdleTimer()],
      ["reasoning-delta", (chunk) => {
        _resetIdleTimer(); // CRITICAL: active reasoning output = alive stream
        thinkText = appendReasoningDelta(thinkText, chunk); // C369
      }],
      ["reasoning-end", () => logReasoningEnd(thinkText, logger)], // C369
      ["text-delta", (chunk) => {
        _resetIdleTimer();
        _lifecycle.progress(); // [shadow] text flowing = real progress
        consumeTextDelta(chunk, _stageT, (_d) => { fullText += _d; }, onStream); // C369
      }],
      ["tool-call", (chunk) => {
        // FIX #3: no chunks flow while a tool runs (shell/test/script can exceed
        // 300s), so the idle timer would abort MID-TOOL → "Connection interrupted".
        // Tools have their own caps; _resetIdleTimer() re-arms on settlement.
        clearTimeout(_idleTimer);
        _touchProgress(); // tool started = task alive (covers hung-tool gap)
        _toolRunning++; // a running tool may legitimately be silent for minutes
        _shadowToolTokens.push(_lifecycle.enterTool(chunk.toolName || chunk.name || "tool"));
        recordToolCall(chunk, toolsUsed, _actionLedger, logger); // seam (C368)
      }],
      ["tool-result", (chunk) => {
        _settleShadowTool("ok");
        recordToolResultDigest(chunk, _toolResultDigest, _actionLedger, logger); // seam (C367)
        collectToolAttachments(chunk, attachments, logger); // seam (C366) — PHASE 2
      }],
      ["tool-error", (chunk) => {
        // A failed tool used to be MUTE: no log, no ledger outcome, no release of
        // `_toolRunning`. Name it and settle the ledger as ❌ with the real message
        // so an audit can tell "the tool threw" from "the stream died mid-tool".
        const _te = describeToolFailure(chunk);
        _settleShadowTool("error"); // a FAILED tool still settles exactly once
        logger.warn(`[SDK:Agent] ❌ Tool FAILED (no retry is implied) — ${_te.toolName}: ${_te.message}`);
        // Bounded digest, same contract as tool-result (≤6 entries, ≤300 chars).
        _pushToolErrorDigest(_toolResultDigest, _te);
        // [win-sync w1137h] If it merely lived in an unarmed lazy group, arm it now and say so — a model told
        // only "unavailable" invents a workaround instead of retrying the tool that was always there.
        const _healed = require("./toolset-bootstrap").maybeAutoInjectForUnavailableTool(_te.toolName, _te.message);
        if (_healed && _healed.length) {
          _toolResultDigest.push({
            tool: _te.toolName,
            output: `✅ ${_te.toolName} was not loaded yet; its group is now active (${_healed.length} tools). Retry the same call.`,
          });
        }
        _actionLedger.recordResult(_te.toolName, { output: { success: false, error: _te.message } });
      }],
      ["finish-step", _onStepFinish],
      ["step-finish", _onStepFinish], // v4 alias — both names were cases on one body
      ["error", (chunk) => {
        // [AME C334] Extracted VERBATIM to ./stream-error-normalizer.js; the four
        // outer closure vars are passed in and assigned back below.
        const _se = require("./stream-error-normalizer").normalizeStreamError({
          chunk,
          fullText,
          fullTextIsError: _fullTextIsError,
          maskSecrets,
          friendlyError: _friendlyError,
          logger,
        });
        _streamErrRetryable = _se.streamErrRetryable;
        _streamError = _se.streamError;
        fullText = _se.fullText;
        _fullTextIsError = _se.fullTextIsError;
      }],
    ]);
    // [shadow 2026-11-12 reduction fix] Compare the state machine's verdict with
    // the seven legacy guards on every chunk. Logged at most once per run, so a
    // week of real traffic can justify retiring each old guard in turn.
    const _shadowState = { count: _shadowDisagreements }; // [CC] owned by the helper
    const _evaluateShadowVerdict = () => _logShadowDisagreement(logger, _lifecycle, _shadowState);

    // Consume fullStream — fires for EVERY chunk across ALL steps
    for await (const chunk of result.fullStream) {
        // [2026-11-22 12:30 row 79] A provider can end a stream by yielding an EMPTY/undefined chunk, and the next
        // line reads `chunk.type` — so the whole turn dies with `TypeError: Cannot read properties of undefined
        // (reading 'type')`, logged as "[SDK:Agent] Stream error" and surfaced to the user as nothing at all.
        // Measured twice on :9240 after the 12:17 restart (01:12:32Z and 01:17:53Z). Skipping the empty chunk keeps
        // the timers honest (a hollow chunk is not progress) and lets the stream settle as stream_end instead of
        // crashing the turn.
        if (!chunk || typeof chunk !== "object") {
          if (!global.__yoyEmptyChunkWarned) {
            global.__yoyEmptyChunkWarned = true;
            logger.warn("[stream] provider yielded a non-object chunk; skipped (turn continues)");
          }
          continue;
        }
        // [P3-143 2026-11-01] `tool-input-*` means the model is still streaming a
        // tool call's ARGUMENTS. No case in this switch matched them (there is no
        // `default:`), so a long argument generation beat NEITHER the watchdog
        // NOR the idle timer and looked byte-identical to a dead provider. The
        // chunk that arms `_toolRunning` (`tool-call`) only lands after the args
        // are complete, so the abort always hit the 240 s "waiting on model"
        // tier. Same rationale as reasoning-delta for thinking models.
        if (isToolInputChunk(chunk.type)) _resetIdleTimer();
        // [P3-145 2026-11-01] Every chunk that SETTLES a tool call must release
        // `_toolRunning` and re-arm both timers — not just `tool-result`. A tool
        // that THREW, or a call to a tool that does not exist, settles as
        // `tool-error` in SDK v6 (measured, see tool-settlement.js) and no
        // `tool-result` ever follows. Decrementing only on `tool-result` left the
        // counter permanently >0, which silently promoted every later model wait
        // to the 600 s "tool running" tier (the #960 idle tier is 240 s) and left
        // `_idleTimer` cleared by the earlier `tool-call`, so the run had no 300 s
        // stream-idle guard either. Handled here once, before the switch, so a
        // new settlement type can never re-open the leak.
        if (isToolSettlementChunk(chunk.type)) {
          _resetIdleTimer(); // re-arms the 300 s stream-idle timer AND beats the watchdog
          _toolRunning = Math.max(0, _toolRunning - 1); // back to the 240 s idle tier
        }
      _chunkHandlers.get(chunk.type)?.(chunk);
      _evaluateShadowVerdict();
    }
    if (!ctx.lifecycle) _lifecycle.settle(_streamError ? "stream_error" : "stream_end");
    return {
      result,
      idleTimer: _idleTimer,
      watchdog: _watchdog,
      toolRunning: _toolRunning,
      fullText,
      thinkText,
      streamError: _streamError,
      streamErrRetryable: _streamErrRetryable,
      fullTextIsError: _fullTextIsError,
    };
  } catch (_e) {
    throw _reportStreamFailure(_e, { logger, streamArgs, watchdog: _watchdog, idleTimer: _idleTimer });
  } finally {
    // [u265] Never leave a finished run's beacon registered: it would pin this
    // closure + watchdog and keep absorbing the host's step beats.
    if (_ownProgressBeat) {
      _liveProgressBeats.delete(_ownProgressBeat);
      _ownProgressBeat = null;
    }
    // [D 2026-12-12] A finished run must not keep provider-request records or a
    // live subscription: both are per-run and are dropped here, whatever ended the run.
    if (typeof _offProviderEvents === "function") _offProviderEvents();
    _reqLifecycle.releaseRun(_runSignal);
  }
}

// [CC 2026-11-22 eric] Extracted VERBATIM from the catch block of
// consumeStreamWithTimers (CC 35 with a 30 limit). Every inner try/catch, sentinel
// comment and log line is preserved byte-for-byte — only the SCOPE moved, so the
// "original throw wins" contract and the silent-catch ratchet are unchanged.
// Returns the error to rethrow (was `_err`).
function _reportStreamFailure(_e, { logger, streamArgs, watchdog, idleTimer }) {
  clearTimeout(idleTimer);
  if (watchdog) watchdog.disarm();
  const _err = _e || new Error("stream consume failed");
    // [launch row 27.0] bounded one-line rendering of the rejected turn — the
    // shallow interpolate printed `data: { error: [Object] }` and lost the root
    // cause. describeError never throws and caps the line at ~600 chars.
    try {
      const { describeError } = require("../describe-error.js");
      if (logger && typeof logger.warn === "function") {
        logger.warn(
          `[SDK:Agent] turn failed — ${describeError(_err, {
            provider: streamArgs && streamArgs.provider,
            model: streamArgs && streamArgs.model,
          })}`,
        );
      }
    } catch (_descFail) {
      /* intentional: diagnostics must never mask the original error — the
         original _err is still rethrown below. Bounded trail so the swallowed
         diagnostics failure is not invisible (ratchet: file ceiling 3). */
      if (global.YOY_DEBUG)
        console.warn(
          "[SDK:Agent] describeError diagnostics failed — original error still rethrown:",
          (_descFail && _descFail.message) || _descFail,
        );
    }
    // [2026-11-12 P0 Fay "bad request"] Capture the FULL rejected payload once
    // per failing turn — the logger truncates AI_APICallError at ~8 KB, so the
    // provider's actual reason and the exact message ordering were never
    // recoverable after the fact. Diagnostic only: never throws, never retries.
    try {
      const _dumpFile = require("./api-error-dump").dumpApiError(
        _err,
        streamArgs,
        logger && typeof logger.getLogsDir === "function" ? logger.getLogsDir() : undefined,
      );
      if (_dumpFile && logger && typeof logger.warn === "function") {
        logger.warn(`[SDK] provider rejected the turn — full payload saved to ${_dumpFile}`);
      }
    } catch (_dumpFail) {
      /* intentional: diagnostics must never mask the original error */
    }
    try {
      _err.streamWatchdogStalled = !!(watchdog && watchdog.isStalled()); // [CC] param, not closure
    } catch (_ignored) {
      // optional best-effort diagnostic tag — never mask the original error
      // (rethrown below), so a throwing isStalled() is safe to ignore here
      // best-effort error enrichment — optional telemetry, safe to ignore if
      // isStalled() itself throws while unwinding; the original throw wins.
    }
  return _err;
}

module.exports = { consumeStreamWithTimers, beatProgress };
