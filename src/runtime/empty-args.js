/**
 * empty-args.js — [P3-83 2026-10-29 fleet audit] a tool call that arrives with
 * ZERO arguments must not be answered as if the model had sent a bad value.
 *
 * Fleet evidence (6 failure-log.jsonl files, 828 rows, 3 days):
 *   53 rows carried `args` = "{}" — 17 × shell_exec, 20 × web_get_text,
 *   7 × search_code, 3 × read_file_chunk, plus take_screenshot / web_get_html /
 *   web_screenshot singletons. shell_exec bursts (DavidParker 00:15:44.851 /
 *   .855 / .858, 02:59:04.726/.730/.732) are 3 identical calls inside 7 ms with
 *   elapsedMs 0–4 ms — the provider emits several parallel tool calls whose
 *   argument stream carried nothing (api-request.js sets parallel_tool_calls).
 *
 * Why the existing answer is not enough: "shell_exec: command field is empty.
 * Correct shape: …" reads as "you sent the wrong parameter", so the model
 * believe its command WAS delivered and only mis-keyed — it then re-derives or
 * re-sends the same call instead of simply re-emitting it in one piece. The
 * truth is stronger and cheaper: the argument object was empty, nothing ran,
 * nothing was read, and the text the model wrote never reached the tool.
 *
 * [P3-115 2026-10-30] …but the note is a CLAIM, and it has to be true. 16 tools
 * declare `required: []` (get_windows, web_get_text, take_screenshot, perceive,
 * a11y_snapshot, clipboard_read …). For those, `{}` is the COMPLETE call: the
 * tool really ran (fleet row: get_windows {}, elapsedMs 5010) and the failure
 * was a real one (System Events did not answer in 5 s). Telling the model
 * "nothing ran, re-issue it" over that is a false story that hides the cause —
 * GraceRoy re-sent the identical call 13 s later and burned another 5 s. Those
 * rows (29 across 3 machines, 2026-10-17 → 10-30) now keep the tool's own truth.
 *
 * Rules honoured here:
 *   - never guesses or fabricates arguments (no recovery, unlike P3-16)
 *   - never touches a successful result or a policy block
 *   - never contradicts a call that was in fact complete (P3-115)
 *   - pure: no fs, no network, never throws
 */

// Values that carry no information even though the key exists.
function _isBlank(v) {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

/**
 * Classify the argument object a failed call arrived with.
 *
 * @param {*} args raw tool args as received at the dispatch boundary
 * @returns {{code:"empty"|"blank", note:string, userNote:string}|null} null when args are usable
 *   `note`     = model-facing instruction (what to do next)
 *   `userNote` = one complete plain sentence for a human reader (no jargon, never truncated)
 */
function verdict(args) {
  if (args === null || args === undefined) {
    return {
      code: "empty",
      note:
        "CALL SHAPE: this call arrived with NO argument object at all. Nothing ran. " +
        "Your argument text never reached the tool, so this is a lost/truncated call — re-send the " +
        "same call in ONE piece with its required fields instead of switching strategy.",
      userNote: "nothing ran - the tool received no arguments; re-send the same step",
    };
  }
  if (typeof args !== "object" || Array.isArray(args)) return null;
  const keys = Object.keys(args);
  if (keys.length === 0) {
    return {
      code: "empty",
      note:
        "CALL SHAPE: the arguments arrived EMPTY ({} — zero fields). Nothing ran and nothing was read, " +
        "and the text you wrote for this call never reached the tool. Treat it as a lost/truncated call, " +
        "not as a wrong value: re-send the SAME call in ONE piece with its required fields " +
        '(for shell_exec that means { command: "…" }). Do not change strategy — just re-issue it.',
      userNote: "nothing ran - the arguments were lost in transit; re-send the same step",
    };
  }
  if (keys.every((k) => _isBlank(args[k]))) {
    return {
      code: "blank",
      note:
        `CALL SHAPE: every argument arrived BLANK (keys ${keys.map((k) => `"${k}"`).join(", ")} present, ` +
        "all values empty). The tool received an empty where the real value should be — re-send the call " +
        "with the content actually filled in.",
      userNote: "nothing ran - the arguments arrived empty; re-send the same step",
    };
  }
  return null;
}

// tool name → how many REQUIRED parameters the live schema declares. Memoized,
// lazy and failure-safe: if the catalogue cannot be read, keep legacy behaviour.
let _requiredByTool = null;

function _requiredCount(toolName) {
  if (_requiredByTool === null) {
    try {
      const defs = require("../tool-handlers/tool-definitions").getToolDefinitions() || [];
      _requiredByTool = new Map();
      for (const d of defs) {
        const n = d && d.function && d.function.name;
        if (!n) continue;
        const req = d.function.parameters && d.function.parameters.required;
        _requiredByTool.set(n, Array.isArray(req) ? req.length : 0);
      }
    } catch (_) {
      // non-fatal by design: decorating a failure must never break dispatch
      _requiredByTool = false; // unknown catalogue → keep legacy behaviour, never guess
    }
  }
  if (!_requiredByTool) return null;
  const n = _requiredByTool.get(toolName);
  return typeof n === "number" ? n : null;
}

/**
 * Append the diagnosis to a FAILED result so both the model and failure-log
 * learn what actually happened. Returns the same object when there is nothing
 * to say (so untouched rows stay byte-identical).
 *
 * @param {object} result tool result
 * @param {*} args raw tool args
 * @param {string} [toolName] the tool that failed — when it declares no required
 *   parameters, an empty call is a COMPLETE call and gets no note (P3-115)
 * @returns {object} result (possibly a copy carrying the extra note)
 */
function decorateFailure(result, args, toolName) {
  if (!result || typeof result !== "object") return result;
  if (result.success === true || result.blocked) return result;
  if (result.argsSuspect) return result; // idempotent — already diagnosed
  if (toolName && _requiredCount(toolName) === 0) return result; // P3-115: {} is a whole call
  const v = verdict(args);
  if (!v) return result;
  const base = typeof result.error === "string" && result.error.trim() ? result.error : "";
  const error = base ? `${base}\n\n\u26a0\ufe0f ${v.note}` : `\u26a0\ufe0f ${v.note}`;
  return Object.assign({}, result, { error, argsSuspect: v.code, userNote: v.userNote });
}

module.exports = { verdict, decorateFailure, _isBlank, _requiredCount };
