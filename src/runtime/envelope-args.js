/**
 * envelope-args.js — [P3-181 2026-11-02 fleet audit] the model wrapped the
 * whole call inside itself: `{ tool: "shell_exec", args: { command: "…" } }`.
 *
 * Fleet evidence (1,200 failure rows, 6 agents, 10-27 → 11-01):
 *   3 rows arrived with the arguments nested one level down and the tool name
 *   repeated in the payload:
 *     GraceRoy 2026-11-01T15:07:56.448Z {"args":{"command":"cd /tmp; UA=…curl…"},"tool":"shell_exec"}
 *     GraceRoy 2026-11-01T15:07:57.963Z {"args":{"command":"…sitemap dump…"},"tool":"shell_exec"}
 *     Fay      2026-11-01T18:25:53.824Z {"args":{"command":"cd …/site && grep -rhoE …"},"tool":"shell_exec"}
 *   Every one of them had a COMPLETE, runnable command — the wrapper was the
 *   only problem. The executor read `args.command` (absent), answered "command
 *   field is empty", and the model spent the next turn re-deriving a command it
 *   had already written correctly. Nothing ran.
 *
 * Why this is recovery and not guessing: the payload NAMES the tool it belongs
 * to. When that name equals the tool being dispatched, the inner object is the
 * argument object, byte for byte — there is no inference about intent, and no
 * value is fabricated. Anything ambiguous is refused and keeps the legacy
 * behaviour (and the legacy message), so a wrong shape can never cause a
 * different tool to run with arguments it never declared.
 *
 * Refused on purpose:
 *   - inner value not a plain object (a string inside `args` is not a call)
 *   - inner object empty (nothing to recover — empty-args.js owns that story)
 *   - ANY outer key outside the envelope vocabulary (a real argument would be
 *     dropped silently, so the call is not recognised as an envelope at all)
 *   - no declared tool name, or a declared name for a DIFFERENT tool (the model
 *     may be pasting a call it composed for another tool — never redirected)
 *
 * Pure: no fs, no network, never throws.
 */

// Keys that only ever mean "the tool this call is for".
const TOOL_KEYS = ["tool", "toolName", "tool_name", "name", "function", "functionName"];

// Keys that only ever mean "the argument object".
const ARGS_KEYS = ["args", "arguments", "params", "parameters", "input"];

const ALLOWED_OUTER = new Set(TOOL_KEYS.concat(ARGS_KEYS));

// Aliases the dispatch boundary accepts for the same tool (see executor-execute-family:
// "Unknown tool: shell_command" legacy). A wrapper naming the alias is still this tool.
const TOOL_ALIASES = { shell_command: "shell_exec" };

function _isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function _canon(name) {
  const n = String(name || "").trim();
  if (!n) return "";
  return TOOL_ALIASES[n] || n;
}

/**
 * Detect and unwrap the `{ tool, args }` envelope.
 *
 * @param {string} toolName the tool actually being dispatched
 * @param {*} args raw args as received at the dispatch boundary
 * @returns {{args:object, innerKeys:string[], outerKeys:string[], declaredTool:string}|null}
 *   null when the payload is not a recognisable envelope for this tool
 */
function unwrapEnvelope(toolName, args) {
  if (!_isPlainObject(args)) return null;
  const outerKeys = Object.keys(args);
  if (outerKeys.length === 0 || outerKeys.length > 3) return null;
  if (!outerKeys.every((k) => ALLOWED_OUTER.has(k))) return null;

  const argsKey = outerKeys.find((k) => ARGS_KEYS.indexOf(k) !== -1);
  if (!argsKey) return null;

  const inner = args[argsKey];
  if (!_isPlainObject(inner)) return null;
  const innerKeys = Object.keys(inner);
  if (innerKeys.length === 0) return null; // empty-args.js owns the "{}" story

  const toolKey = outerKeys.find((k) => TOOL_KEYS.indexOf(k) !== -1);
  if (!toolKey) return null; // no declared target → cannot prove intent
  const declared = typeof args[toolKey] === "string" ? args[toolKey].trim() : "";
  if (!declared) return null;
  if (_canon(declared) !== _canon(toolName)) return null; // never redirect to another tool

  return { args: inner, innerKeys, outerKeys, declaredTool: declared };
}

// ── [P3-203 2026-11-02 fleet audit] the wrapper WITHOUT a tool name ────────
// P3-181 recovers `{ tool: "shell_exec", args: {…} }` because the payload
// names the tool. It refuses the same body with the name missing, and the
// refusal is right — but the message it leaves behind is not:
//
//   DavidParker 2026-11-02T08:44:20.482Z  {"args":{"command":"echo '=== SEARCH LOGS …","reason":…}}
//   HugoDay     2026-11-02T08:25:43.653Z  {"args":{"command":"cd …/source && …"},"purpose":…}
//   GraceRoy    2026-11-01T15:07:56.448Z  {"args":{"command":"cd /tmp; UA=… curl …"}}
//   GraceRoy    2026-11-01T15:07:57.963Z  {"args":{"command":"cd /tmp; UA=… sitemap …"}}
// (5 rows / 4 agents in the 10-28 → 11-02 window; two of them today.)
// All of them were answered "command field is empty" — a command that was
// written correctly, sitting one level down. The model then re-derived it.
//
// The tool name is not needed when the BODY proves itself: the object one
// level down is accepted only if every one of its keys is a parameter this
// tool really declares, and at least one of them is a field the top level is
// missing and the tool requires. Nothing is inferred about intent beyond
// "this is an argument object for the tool being dispatched", no value is
// fabricated, and a body written for a different tool (a `path` sent to
// shell_exec) is still refused.
let _schemas = null;

function _schemaFor(toolName) {
  if (_schemas === null) {
    try {
      const defs = require("../tool-handlers/tool-definitions").getToolDefinitions() || [];
      _schemas = new Map();
      for (const d of defs) {
        const fn = d?.function;
        if (!fn?.name) continue;
        const p = fn.parameters || {};
        _schemas.set(fn.name, {
          props: Object.keys(p.properties || {}),
          required: Array.isArray(p.required) ? p.required : [],
        });
      }
    } catch (_) {
      _schemas = false; // catalogue unreadable → keep legacy behaviour, never guess
      return null; // handled: no schema means no recovery — never guess
    }
  }
  if (!_schemas) return null;
  return _schemas.get(_canon(toolName)) || null;
}

function _isBlank(v) {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

/**
 * Recover the envelope whose tool name is absent (or whose wrapper carries a
 * descriptive sibling key). Proven against the tool's own schema.
 *
 * @param {string} toolName the tool actually being dispatched
 * @param {*} args raw args as received at the dispatch boundary
 * @returns {{args:object, innerKeys:string[], outerKeys:string[], holderKey:string,
 *            droppedKeys:string[], declaredTool:string}|null}
 */
function unwrapNested(toolName, args) {
  if (!_isPlainObject(args)) return null;
  const outerKeys = Object.keys(args);
  if (outerKeys.length === 0 || outerKeys.length > 3) return null;

  // A DECLARED name for a different tool stays P3-181's refusal: never redirect.
  const toolKey = outerKeys.find((k) => TOOL_KEYS.indexOf(k) !== -1);
  if (toolKey) {
    const declared = typeof args[toolKey] === "string" ? args[toolKey].trim() : "";
    if (!declared || _canon(declared) !== _canon(toolName)) return null;
  }

  const schema = _schemaFor(toolName);
  if (!schema || schema.props.length === 0) return null;

  // The tool must actually be missing its PRIMARY parameter (the first field it
  // declares required — `command` for shell_exec, `path` for read_file). That is
  // the field whose absence produced the failure the model is staring at, and it
  // is the one the inner object must supply. (Secondary required fields are
  // advisory in practice: fleet shell_exec rows run with `command` alone.)
  const primary = schema.required[0];
  if (!primary) return null;
  if (!_isBlank(args[primary])) return null; // the call was readable as-is
  const missingTop = schema.required.filter((f) => _isBlank(args[f]));

  // Exactly ONE argument-object candidate at the top level.
  const holderKeys = outerKeys.filter((k) => _isPlainObject(args[k]));
  if (holderKeys.length !== 1) return null;
  const holderKey = holderKeys[0];
  if (ARGS_KEYS.indexOf(holderKey) === -1) return null; // the args-wrapping key

  const inner = args[holderKey];
  const innerKeys = Object.keys(inner);
  if (innerKeys.length === 0) return null; // empty-args.js owns the "{}" story

  // Every inner key must be a parameter THIS tool declares — a body written
  // for another tool (`path` sent to shell_exec) can never pass this.
  if (!innerKeys.every((k) => schema.props.indexOf(k) !== -1)) return null;

  // …and it must supply the primary parameter the top level is missing.
  if (_isBlank(inner[primary])) return null;
  if (!innerKeys.some((k) => missingTop.indexOf(k) !== -1)) return null;

  // A top-level field this tool WOULD have used must not be dropped silently.
  if (outerKeys.some((k) => k !== holderKey && schema.props.indexOf(k) !== -1 && !_isBlank(args[k]))) return null;

  return {
    args: inner,
    innerKeys,
    outerKeys,
    holderKey,
    droppedKeys: outerKeys.filter((k) => k !== holderKey),
    declaredTool: "",
  };
}

/**
 * The truth for a nested payload that could NOT be recovered.
 * "command field is empty" describes a missing value; this row is a misplaced
 * one, and saying so is the difference between re-typing the command and
 * simply lifting it one level up.
 *
 * @returns {string|null} null when the payload is not nested
 */
function nestedNote(toolName, args) {
  if (!_isPlainObject(args)) return null;
  const outerKeys = Object.keys(args);
  // P3-181 owns the payload that NAMES a different tool: its refusal is pinned
  // by tests, and "lift it up one level" is not that row's story.
  const toolKey = outerKeys.find((k) => TOOL_KEYS.indexOf(k) !== -1);
  if (toolKey) {
    const declared = typeof args[toolKey] === "string" ? args[toolKey].trim() : "";
    if (!declared || _canon(declared) !== _canon(toolName)) return null;
  }
  const holderKey = outerKeys.find((k) => ARGS_KEYS.indexOf(k) !== -1 && _isPlainObject(args[k]));
  if (!holderKey) return null;
  const inner = args[holderKey];
  const innerKeys = Object.keys(inner);
  if (innerKeys.length === 0) return null; // {} — empty-args.js owns that story
  const schema = _schemaFor(toolName);
  const props = schema ? schema.props : [];
  const usable = innerKeys.filter((k) => props.indexOf(k) !== -1);
  const foreign = innerKeys.filter((k) => props.indexOf(k) === -1);
  const detail = usable.length
    ? `the inner object has ${usable.map((k) => `"${k}"`).join(", ")} — the fields ${toolName} reads`
    : `the inner object has ${innerKeys.map((k) => `"${k}"`).join(", ")}, none of which ${toolName} declares`;
  return (
    `CALL SHAPE: your arguments arrived NESTED one level down — the whole object ` +
    `\`{ ${holderKey}: { … } }\` was passed as the arguments (top-level keys: ` +
    `${outerKeys.map((k) => `"${k}"`).join(", ")}). ${toolName} reads its fields at the TOP level, ` +
    `so it saw none of them and NOTHING RAN. Nothing is lost: ${detail}.` +
    (foreign.length ? ` (${foreign.map((k) => `"${k}"`).join(", ")} is not a ${toolName} parameter.)` : "") +
    ` Re-send the SAME call one level up — ${toolName} { … } with no outer "${holderKey}" wrapper. ` +
    `Do not re-derive the values; they were already correct.`
  );
}

/**
 * Attach the nested-shape diagnosis to a FAILED result (never to a success or
 * a policy block). Returns the same object when there is nothing to say.
 */
function decorateNested(result, args, toolName) {
  if (!result || typeof result !== "object") return result;
  if (result.success === true || result.blocked) return result;
  if (result.argsSuspect) return result; // idempotent — already diagnosed
  const note = nestedNote(toolName, args);
  if (!note) return result;
  const base = typeof result.error === "string" && result.error.trim() ? result.error : "";
  const error = base ? `${base}\n\n\u26a0\ufe0f ${note}` : `\u26a0\ufe0f ${note}`;
  return Object.assign({}, result, { error, argsSuspect: "nested" });
}

/**
 * One-line note for the model: the call ran, but the shape was wrong.
 * Kept short — it rides on a real result, not an error.
 */
function envelopeNote(toolName, outerKeys) {
  return (
    `CALL SHAPE: your arguments arrived nested inside a wrapper ` +
    `({ ${outerKeys.join(", ")} }) instead of at the top level. YOY unwrapped it and ran the call. ` +
    `Next time send the fields directly at the top level — ${toolName} { … } — ` +
    `with no outer "tool"/"args" layer.`
  );
}

module.exports = {
  unwrapEnvelope,
  unwrapNested,
  nestedNote,
  decorateNested,
  envelopeNote,
  _canon,
  TOOL_ALIASES,
};
