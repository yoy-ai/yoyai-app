/**
 * [P3-143 2026-11-01] Tool-input streaming is LIVE traffic — not silence.
 *
 * The `for await (const chunk of result.fullStream)` loop in agent.js beats the
 * no-progress watchdog and re-arms the stream-idle timer on `reasoning-start`,
 * `reasoning-delta`, `text-delta`, `tool-call` and `tool-result`. AI SDK v6
 * (6.0.141, the locked version) emits a THIRD kind of model output that had no
 * case at all — the switch has no `default:` branch:
 *
 *   tool-input-start → tool-input-delta (×N) → tool-input-end → tool-call
 *
 * The model streams a tool call's ARGUMENTS through `tool-input-delta` while it
 * is still generating them. A big `save_file` payload, a long heredoc, a large
 * JSON body or a multi-KB shell command therefore produces ZERO beats for the
 * whole duration of that generation.
 *
 * Why that is a bug and not a nit: `tool-call` — the only chunk that increments
 * `_toolRunning` and thus switches the watchdog to its 600 s "busy" tier — only
 * arrives AFTER the arguments are complete. So a healthy turn that is busy
 * writing a big tool argument is indistinguishable from a wedged provider, and
 * it gets killed by the 240 s idle tier (`no_progress_watchdog`) or the 300 s
 * stream-idle timer. `reasoning-delta` already gets exactly this treatment for
 * the identical reason ("thinking models can stream reasoning for minutes —
 * don't kill them"); tool-input generation has the same shape.
 *
 * Functionally identical to `reasoning-delta` handling: reset both timers.
 * Pure helper, zero deps, so the invariant is testable without booting agent.js.
 */

// Ordered for readability only — membership is what matters.
const TOOL_INPUT_CHUNK_TYPES = Object.freeze(["tool-input-start", "tool-input-delta", "tool-input-end"]);

const TOOL_INPUT_CHUNK_SET = new Set(TOOL_INPUT_CHUNK_TYPES);

/**
 * True when `type` is an AI SDK v6 tool-argument streaming chunk — i.e. the
 * provider is provably still sending bytes, so every stall timer must reset.
 *
 * @param {*} type chunk.type from result.fullStream
 * @returns {boolean}
 */
function isToolInputChunk(type) {
  return typeof type === "string" && TOOL_INPUT_CHUNK_SET.has(type);
}

module.exports = {
  isToolInputChunk,
  TOOL_INPUT_CHUNK_TYPES,
};
