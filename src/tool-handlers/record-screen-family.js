/**
 * record-screen-family.js — record_screen tool wiring (2026-11-11)
 *
 * Thin adapter only: all capture logic lives in ../runtime/screen-recorder.
 * Kept separate from speech-watch-family so the recorder can be tested and
 * reasoned about without the vision/Whisper stack.
 */
function applyRecordScreenFamily(ToolExecutor) {
  const _p = ToolExecutor.prototype;

  _p.recordScreen = _p._recordScreen = async function _recordScreen(args = {}) {
    let sr;
    try {
      sr = require("../runtime/screen-recorder");
    } catch (e) {
      return { success: false, error: `screen-recorder unavailable: ${e.message}` };
    }

    const action = String(args.action || "status").toLowerCase();

    // Cheap modes first — no approval needed to describe or query.
    if (action === "capabilities") return sr.capabilities();
    if (action === "status") return sr.status(args);
    if (action === "stop") return sr.stop(args);

    if (action !== "start") {
      return {
        success: false,
        error: `unknown action "${action}" — use start | stop | status | capabilities`,
      };
    }

    // Starting a recording is a privacy-sensitive action: one approval for the
    // whole recording, not one per frame.
    const maxSeconds = Math.min(1800, Math.max(1, Number(args.max_seconds) || 300));
    if (this.approvalCallback) {
      const approved = await this.approvalCallback("record_screen", {
        description: `Record your screen to MP4 for up to ${maxSeconds}s${
          args.audio ? " (with microphone audio)" : ""
        }`,
        sensitive: true,
        privacy:
          "Everything visible on screen — including private messages, passwords and notifications — will be written to a video file on disk.",
      });
      if (!approved) {
        return { success: false, error: "record_screen cancelled — not approved by user." };
      }
    }

    return sr.start(args);
  };
}

module.exports = { applyRecordScreenFamily };
