/**
 * speech-watch-family.js — AME C654 extraction from speech-tools.js
 *
 * [W79 2026-10-20] watch_video band moved from speech-tools.js into
 * applySpeechWatchFamily -> ToolExecutor.prototype.watchVideo/_watchVideo.
 * Byte-pin retired 2026-11-13: "sha256 3d09697d.." was a truncated hash of a
 * speech-tools.js band that no longer exists here, so it froze nothing.
 * Self-contained: lazily requires ../runtime/video-understander (same dir,
 * identical resolution) and reads this.config at call time. Nothing captured.
 */
function applySpeechWatchFamily(ToolExecutor) {
  const _p = ToolExecutor.prototype;
  const TAG = "[tool:watch_video]";

  // Single owner for this tool's failure shape: every early exit routes here
  // instead of hand-building { success: false, error } five separate times.
  const fail = (msg) => ({ success: false, error: msg });

  // [W79 2026-10-20] watch_video - let YOY actually WATCH a video (transcript
  // + keyframes) instead of guessing from a title. Live evidence: GAIA
  // a1e91b78 asked for the most bird species on camera; the agent could not look.
  /**
   * Decide whether this host can analyse this video: remote URLs need yt-dlp + ffmpeg, local files need ffmpeg +
   * whisper. Returns `{ ok: true }` or `{ ok: false, error }` with the missing binaries named (and the optional ones
   * listed so a support call does not start from zero).
   */
  function _videoCapabilityCheck(vu, target) {
    const caps = vu.capabilities();
    const optionalMissing = Object.entries(caps)
      .filter(([, v]) => !v)
      .map(([k]) => k);
    const isRemote = /^https?:\/\//i.test(String(target)) || /^[A-Za-z0-9_-]{11}$/.test(String(target));
    const needed = isRemote ? ["ytDlp", "ffmpeg"] : ["ffmpeg", "whisper"];
    const missingNeeded = needed.filter((n) => !caps[n]);
    if (!missingNeeded.length) return { ok: true };
    return {
      ok: false,
      error: `missing required binary: ${missingNeeded.join(", ")} (optional missing: ${optionalMissing.join(", ") || "none"})`,
    };
  }

  /**
   * Wait (bounded) for a detached whisper job so most calls return a finished transcript instead of a run_id.
   * Mutates `r` exactly as the inline loop did: transcript text + chunk count on done, error + log on failed, and a
   * next_step hint when the job is still running at the deadline.
   */
  async function awaitWhisperTranscript(vu, r, args) {
    const maxWaitMs = Math.min(300, Number(args.max_wait_sec) || 45) * 1000;
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      await new Promise((res) => setTimeout(res, 3000));
      const st = vu.poll(r.runId);
      if (st.state === "done") {
        r.transcript = st.text;
        r.transcriptChunks = vu.chunkTranscript(st.text).length;
        r.channels.transcript = { source: "whisper", model: st.model, chars: st.chars };
        return;
      }
      if (st.state === "failed") {
        r.channels.transcript = { source: "whisper", error: st.error, log: st.log };
        return;
      }
    }
    if (r.channels.transcript.state === "running") {
      r.next_step = `Transcription still running. Call watch_video with run_id="${r.runId}" to fetch it.`;
    }
  }

  _p.watchVideo = _p._watchVideo = async function _watchVideo(args) {
    let vu;
    try {
      vu = require("../runtime/video-understander");
    } catch (e) {
      return fail(`video-understander unavailable: ${e.message}`);
    }

    // Poll mode
    if (args && args.run_id) {
      try {
        return vu.poll(args.run_id);
      } catch (e) {
        return fail(e.message);
      }
    }

    const target = args && (args.url || args.video || args.path || args.input_path);
    if (!target) return fail("url is required for watch_video");

    const _cap = _videoCapabilityCheck(vu, target);
    if (!_cap.ok) return fail(_cap.error);

    // [W80] this.config.apiKeys is already decrypted here — pass it through or
    // frame analysis silently degrades to "no key". One owner for config reads.
    const cfg = (this && this.config) || null;
    const apiKeys = (cfg && cfg.apiKeys) || null;
    const currentProvider = (cfg && (cfg.currentProvider || cfg.activeProvider)) || null;

    let r;
    try {
      r = await vu.understand(target, {
        // [STT-r8 2026-11-07] default the whisper language from personality
        // when the caller didn't pin one — auto-detect turns Cantonese video
        // into Mandarin-style text (same root cause as the attachment path).
        language: args.language || (cfg ? cfg.personality?.langPrimary || cfg.security?.voiceLanguage || null : null),
        languages: args.sub_langs || undefined,
        wantFrames: args.want_frames !== false,
        detached: true, // whisper never blocks; we poll below with a bounded wait
        question: args.question || null,
        apiKeys,
        currentProvider,
        maxFrames: args.max_frames,
      });
    } catch (e) {
      return fail(`watch_video failed: ${e.message}`);
    }

    // Bounded wait for the Whisper job so most calls return a finished transcript.
    const tc = r.channels && r.channels.transcript;
    const _detachedRunning = !!(r.success && tc && tc.source === "whisper" && tc.state === "running" && r.runId);
    if (_detachedRunning) await awaitWhisperTranscript(vu, r, args);

    // [W80] Pre-chewed text-only evidence pack so a non-vision model can still
    // answer about what is ON SCREEN. One warn per call, never one per frame.
    try {
      if (r.frameAnalysis) {
        r.frameObservations = vu.digestObservations(r.frameAnalysis);
        if (args.question) {
          r.transcriptFocus = vu.focusTranscript(r.transcript || "", args.question);
          r.question = args.question;
        }
        // Trim per-frame error bloat but keep the signal
        if (Array.isArray(r.frameAnalysis.analyses)) {
          r.frameAnalysis.analyses = r.frameAnalysis.analyses.map((a) => ({
            approxSec: a.approxSec,
            ok: a.ok,
            observation: a.observation,
          }));
        }
      }
    } catch (e) {
      console.warn(`${TAG} evidence shaping skipped:`, e.message);
    }

    // Compact the payload: full frame paths only, no per-byte stats bloat
    if (r.channels && r.channels.frames && Array.isArray(r.channels.frames.frames)) {
      r.framePaths = r.channels.frames.frames.map((f) => f.path);
      r.channels.frames.frames = r.channels.frames.frames.map((f) => ({
        path: f.path,
        approxSec: f.approxSec,
      }));
    }
    return r;
  };
}

module.exports = { applySpeechWatchFamily };
