"use strict";
/**
 * Validate tool arguments before any side effect.
 *
 * Why: this repo declares tool inputs with `jsonSchema({...})` (18 files) rather than zod. In the Vercel AI SDK,
 * `jsonSchema()` is a TYPE-ONLY passthrough — it carries the schema for the provider but performs no runtime
 * validation, so a malformed argument reaches the handler untouched and fails somewhere deep, or worse, "succeeds"
 * with undefined fields silently defaulted by destructuring.
 *
 * The reference worker implementation validates the provider schema itself before executing
 * ("Provider tool schemas guide generation; validate again before any side effect"). This is that check, scoped to
 * the JSON Schema subset the repo actually uses.
 *
 * Rollout is warn-only (`mode: "warn"`): we log what WOULD be rejected, learn the real distribution, then enforce.
 * A sudden enforcement switch on tool arguments would break flows that have quietly relied on handlers tolerating
 * malformed input.
 */

const MAX_DEPTH = 12;

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * @returns {string|null} an error path/message, or null when the value satisfies the schema.
 */
/** A union type (`type: ["string","null"]`): valid if ANY branch accepts the value; report the first branch's error. */
function _checkUnion(value, schema, path, depth) {
  const errors = schema.type.map((t) =>
    validateToolArguments(value, { ...schema, type: t }, path, depth + 1),
  );
  if (errors.some((e) => e === null)) return null;
  return errors[0];
}

/** Object shape: required keys, per-key recursion, and `additionalProperties: false`. */
function _checkObject(value, schema, path, depth) {
  if (typeOf(value) !== "object") return `${path} must be an object`;
  const props = schema.properties || {};
  for (const key of schema.required || []) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return `${path}.${key} is required`;
  }
  for (const [key, item] of Object.entries(value)) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) {
      if (schema.additionalProperties === false) return `${path}.${key} is not allowed`;
      continue;
    }
    const err = validateToolArguments(item, props[key], `${path}.${key}`, depth + 1);
    if (err) return err;
  }
  return null;
}

/** Array shape: length bounds, then item recursion against `items`. */
function _checkArray(value, schema, path, depth) {
  if (!Array.isArray(value)) return `${path} must be an array`;
  if (typeof schema.minItems === "number" && value.length < schema.minItems) {
    return `${path} must have at least ${schema.minItems} item(s)`;
  }
  if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
    return `${path} must have at most ${schema.maxItems} item(s)`;
  }
  for (let i = 0; i < value.length; i++) {
    const err = validateToolArguments(value[i], schema.items || {}, `${path}[${i}]`, depth + 1);
    if (err) return err;
  }
  return null;
}

/** Scalar check: JSON type name, integer-ness, finite numbers, then `enum`. */
function _checkPrimitive(value, schema, path) {
  const type = schema.type;
  if (type) {
    const actual = typeOf(value);
    if (type === "integer") {
      if (actual !== "number" || !Number.isInteger(value)) return `${path} must be an integer`;
    } else if (actual !== type) {
      return `${path} must be ${type}`;
    }
    if (type === "number" && !Number.isFinite(value)) return `${path} must be a finite number`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `${path} must be one of ${schema.enum.join(", ")}`;
  }
  return null;
}

/**
 * @returns {string|null} an error path/message, or null when the value satisfies the schema.
 *
 * Dispatch order is the contract: depth guard, union, object, array, then scalars. Object and array return early, so
 * `enum` applies only to scalar/untyped schemas — exactly as before this split.
 */
function validateToolArguments(value, schema, path = "arguments", depth = 0) {
  if (!schema || typeof schema !== "object") return null; // nothing to check against
  if (depth > MAX_DEPTH) return `${path} exceeds validation depth`;

  const type = schema.type;
  if (Array.isArray(type)) return _checkUnion(value, schema, path, depth);
  if (type === "object" || (!type && schema.properties)) return _checkObject(value, schema, path, depth);
  if (type === "array") return _checkArray(value, schema, path, depth);
  return _checkPrimitive(value, schema, path);
}

/** Pull the raw JSON Schema out of whatever a tool declares as its input schema. */
function schemaOf(tool) {
  const s = tool && tool.inputSchema;
  if (!s) return null;
  if (s.jsonSchema) return s.jsonSchema; // AI SDK jsonSchema() wrapper
  if (typeof s.safeParse === "function") return { __zod: s }; // zod — handled separately
  if (s.type || s.properties) return s;
  return null;
}

function validateCall(name, tool, input) {
  const schema = schemaOf(tool);
  if (!schema) return null;
  if (schema.__zod) {
    const r = schema.__zod.safeParse(input);
    return r.success ? null : `${name}: ${r.error.issues?.[0]?.message || "invalid"}`;
  }
  const err = validateToolArguments(input, schema);
  return err ? `${name}: ${err}` : null;
}

/**
 * Wrap every tool's execute so an argument that violates its declared schema is caught at the boundary.
 * mode "warn" (default): log and continue, so behaviour is unchanged while we measure.
 * mode "enforce": return an error to the model instead of executing (the model can correct itself).
 */
// Single bounded owner for validator-crash trails: 1 warn per tool per process
// (audit credit: *Once), then quiet. Never blocks the tool call.
const _crashSeen = new Set();
function _crashTrailOnce(tool, e) {
  if (_crashSeen.has(tool)) return;
  _crashSeen.add(tool);
  if (global.YOY_DEBUG) console.warn(`[tool-args] validator crash on ${tool}; tool runs anyway (${e && e.message})`);
}

function wrapToolsWithArgumentValidation(tools, { mode = "warn", logger = console } = {}) {
  if (!tools || typeof tools !== "object") return tools;
  const out = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool.execute !== "function") {
      out[name] = tool;
      continue;
    }
    const original = tool.execute;
    out[name] = {
      ...tool,
      execute: async (input, ctx) => {
        let err = null;
        try {
          err = validateCall(name, tool, input);
        } catch (e) {
          _crashTrailOnce(name, e); // bounded 1/tool; validation must never fail a tool run
          err = null;
        }
        if (err) {
          if (mode === "enforce") {
            return { error: `Invalid arguments — ${err}. Fix the arguments and retry.` };
          }
          try {
            logger.warn(`[tool-args] WOULD REJECT ${err}`);
          } catch (_e) {
            /* logging must not break the call */
            if (global.YOY_DEBUG) console.warn("[tool-args] warn-log itself failed; proceeding with the tool call");
          }
        }
        return original(input, ctx);
      },
    };
  }
  return out;
}

module.exports = { validateToolArguments, validateCall, schemaOf, wrapToolsWithArgumentValidation };
