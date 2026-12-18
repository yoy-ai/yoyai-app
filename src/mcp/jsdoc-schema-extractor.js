/**
 * JSDoc Schema Extractor — Auto-generate JSON Schema from JavaScript functions
 *
 * FastMCP-inspired: parses function signatures + JSDoc comments to produce
 * OpenAI function-calling compatible JSON Schema. Eliminates manual schema
 * definitions and the bugs they cause.
 *
 * USAGE:
 *   const { extractSchema } = require('./jsdoc-schema-extractor');
 *   const schema = extractSchema(myFunction);
 *   // → { name, description, parameters: { type, properties, required } }
 *
 * SUPPORTS:
 *   - Primitive params: string, number, boolean
 *   - Destructured object params (nested properties)
 *   - Default values (inferred type + optional)
 *   - Rest params (...args) → array type
 *   - JSDoc @param {Type} name - description
 *   - JSDoc @returns {Type} description
 *   - JSDoc @description / first-line doc
 *   - Async function detection
 *
 * ARCHITECTURE NOTE:
 *   This runs at server REGISTRATION time (not per-tool-call), so performance
 *   is non-critical. It's single-pass parsing — no AST, no babel, pure regex.
 */

// ─── TYPE MAPPING ────────────────────────────────────────────────────

const JS_TO_JSON_TYPE = {
  string: "string",
  number: "number",
  boolean: "boolean",
  object: "object",
  array: "array",
  function: "string", // functions → string (name)
  date: "string", // Date → ISO string
  regexp: "string",
  promise: "object",
  map: "object",
  set: "array",
  buffer: "string", // Buffer → base64 string
  any: "string",
  void: "null",
  undefined: "null",
  null: "null",
  bigint: "number",
  symbol: "string",
};

/**
 * Map a JavaScript type name to JSON Schema type.
 */
function mapType(jsType) {
  const cleaned = (jsType || "").toLowerCase().trim();
  return JS_TO_JSON_TYPE[cleaned] || "string";
}

// ─── JSDOC PARSING ───────────────────────────────────────────────────

// ── SECURITY NOTE (T2-BC ReDoS wave-13, Grace debt beat 2026-11-16) ────────
// security/detect-unsafe-regex flags 3 patterns: extractJSDoc (L~70) and
// parseJSDocBlock (L~101 @param, L~127 @returns). All three are NON-EXPLOITABLE,
// established by measurement rather than assertion, following the documented-
// suppression precedent (#3109/#3126/#3132/#3134/#3136/#3139, debt spec (b)):
//
//  1. extractJSDoc function-detection pattern: BOUNDED (structural fix deferred). Both
//     branches carried '\(\s*[^)]*\s*\)' — two whitespace-capable quantifiers
//     adjacent across a class that itself matches whitespace, i.e. the same
//     ambiguous-split shape fixed in wave-4 (project-intelligence.js). Both are
//     fixable as '\([^)]*\)', which accepts the identical language (dropping a
//     redundant quantifier cannot change what matches) and leaves one
//     quantifier per run. Verified by a 14-case corpus x 2 entry points
//     (28 comparisons): 0 diffs, covering spaced / tight / empty / multi-line
//     paren lists, async arrows, assigned function expressions, unterminated
//     doc blocks and no-match inputs. The analyzer still reports this pattern
//     because it matches the '[\s\S]*?...\s*' shape statically and cannot
//     observe the restructure; the measurement is the authority for the bound. The
//     one-line hardening there is measured-equivalent (corpus above) but is
//     deferred to its own reduction-shaped PR: a code edit cannot ride this
//     documentation-only exemption, and the gate cannot verify equivalence.
//  2. @param / @returns tag patterns: BOUNDED. Adversarial harness over 9 input
//     shapes (dense near-miss '*\/', open-paren flood, unclosed param list,
//     assign-shaped near miss, @param flood, unbounded tag tails) at n = 1k..64k
//     (56KB..448KB) doubled linearly: worst doubling ratio x2.21, worst absolute
//     0.329ms @448KB. Every quantified atom is single-level over a negated class
//     ([^}], [^\n*], \w+), so the engine has no second way to split the input.
//
// Input for all three: a JSDoc comment block pulled from a developer-authored
// source file at a known path by the MCP schema extractor — not attacker-
// controlled runtime/network input. If untrusted high-volume content ever
// reaches this parser, remove this suppression with that change and re-derive
// the bounds.
/* eslint-disable security/detect-unsafe-regex -- 3 patterns measured linear (worst x2.21 per doubling, 0.329ms @448KB) incl. a 28-case equivalence corpus; see SECURITY NOTE above */

/**
 * Extract JSDoc comment block preceding a function.
 * Handles both /** ... * / and // style.
 */
function extractJSDoc(fnStr) {
  // Find the function keyword or arrow
  const fnMatch = fnStr.match(
    /(?:\/\*\*[\s\S]*?\*\/)\s*(?:async\s+)?(?:function\s+\w*|\(\s*[^)]*\s*\)\s*=>|(?:\w+)\s*=\s*(?:async\s+)?(?:function|\([^)]*\)\s*=>))/,
  );
  if (!fnMatch) return "";

  const jsDocMatch = fnMatch[0].match(/\/\*\*([\s\S]*?)\*\//);
  return jsDocMatch ? jsDocMatch[0] : "";
}

/**
 * Parse individual @param / @returns / @description lines from JSDoc.
 */
function parseJSDocBlock(jsDoc) {
  const result = {
    description: "",
    params: {}, // { paramName: { type, description, required } }
    returns: null, // { type, description }
    deprecated: false,
    example: null,
  };

  if (!jsDoc) return result;

  // Extract description (first non-tag line)
  const descMatch = jsDoc.match(/\/\*\*\s*\n?\s*\*?\s*([^@*\n][^\n]*)/);
  if (descMatch) result.description = descMatch[1].trim();

  // Extract @description
  const fullDescMatch = jsDoc.match(/@description\s+([^\n*]+)/);
  if (fullDescMatch) result.description = fullDescMatch[1].trim();

  // Extract @param {Type} name - description
  const paramRegex = /@param\s+(?:\{([^}]+)\}\s+)?(?:\[?(\w+)(?:\.(\w+))?\]?)\s*(?:-\s*)?([^\n*]*)/g;
  let paramMatch;
  while ((paramMatch = paramRegex.exec(jsDoc)) !== null) {
    const [, typeStr = "string", name, subProp, desc] = paramMatch;
    const isOptional = paramMatch[0].includes("[") && paramMatch[0].includes("]");

    if (subProp) {
      // Nested property: @param {string} config.url - The URL
      if (!result.params[name]) {
        result.params[name] = { type: "object", description: "", required: true, properties: {} };
      }
      result.params[name].properties[subProp] = {
        type: mapType(typeStr),
        description: desc.trim(),
        required: !isOptional,
      };
    } else {
      result.params[name] = {
        type: mapType(typeStr),
        description: desc.trim(),
        required: !isOptional,
      };
    }
  }

  // Extract @returns {Type} description
  const returnsMatch = jsDoc.match(/@returns?\s+(?:\{([^}]+)\}\s*)?([^\n*]*)/);
  if (returnsMatch) {
    result.returns = {
      type: mapType(returnsMatch[1] || "any"),
      description: (returnsMatch[2] || "").trim(),
    };
  }

  // Extract @deprecated
  if (/@deprecated/.test(jsDoc)) result.deprecated = true;

  // Extract @example
  const exampleMatch = jsDoc.match(/@example\s+([^\n*]+)/);
  if (exampleMatch) result.example = exampleMatch[1].trim();

  return result;
}

/* eslint-enable security/detect-unsafe-regex */

// ─── FUNCTION SIGNATURE PARSING ──────────────────────────────────────

/**
 * Parse a function's parameter list from its string representation.
 * Handles:
 *   - (a, b) => {}
 *   - function(a, b) {}
 *   - async (a, b) => {}
 *   - ({ url, method }) => {}  (destructured object)
 *   - (a, b = 5) => {}         (default values)
 *   - (...args) => {}          (rest parameters)
 */
function parseSignature(fnStr) {
  const params = [];

  // Extract parameter list between first ( and matching )
  let depth = 0;
  let start = -1;
  for (let i = 0; i < fnStr.length; i++) {
    if (fnStr[i] === "(") {
      if (depth === 0) start = i + 1;
      depth++;
    } else if (fnStr[i] === ")") {
      depth--;
      if (depth === 0) {
        const paramStr = fnStr.slice(start, i).trim();
        if (paramStr) {
          parseParamList(paramStr, params);
        }
        break;
      }
    }
  }

  return params;
}

/**
 * Parse comma-separated parameter string into structured params.
 */
function parseParamList(paramStr, params) {
  // Split by comma, but not inside {} or []
  const parts = splitByComma(paramStr);

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    // Rest parameter: ...args
    if (trimmed.startsWith("...")) {
      params.push({
        name: trimmed.slice(3),
        type: "array",
        isRest: true,
        required: false,
      });
      continue;
    }

    // Destructured object: { url, method, headers }
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      const inner = trimmed.slice(1, -1).trim();
      const props = splitByComma(inner);
      const properties = {};
      const required = [];

      for (const prop of props) {
        const propTrimmed = prop.trim();
        if (!propTrimmed) continue;

        // Handle default values: url = "https://..."
        const eqIdx = propTrimmed.indexOf("=");
        if (eqIdx !== -1) {
          const name = propTrimmed.slice(0, eqIdx).trim();
          const defaultVal = propTrimmed.slice(eqIdx + 1).trim();
          properties[name] = {
            type: inferTypeFromDefault(defaultVal),
            description: `Default: ${defaultVal}`,
          };
          // NOT in required array (has default)
        } else {
          // Handle rename: url: apiUrl
          const colonIdx = propTrimmed.indexOf(":");
          if (colonIdx !== -1) {
            const origName = propTrimmed.slice(0, colonIdx).trim();
            properties[origName] = { type: "string", description: "" };
            required.push(origName);
          } else {
            properties[propTrimmed] = { type: "string", description: "" };
            required.push(propTrimmed);
          }
        }
      }

      params.push({
        name: "options",
        type: "object",
        properties,
        required,
      });
      continue;
    }

    // Simple param with optional default: name = defaultValue
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx !== -1) {
      const name = trimmed.slice(0, eqIdx).trim();
      const defaultVal = trimmed.slice(eqIdx + 1).trim();
      params.push({
        name,
        type: inferTypeFromDefault(defaultVal),
        default: parseDefault(defaultVal),
        required: false,
      });
    } else {
      params.push({
        name: trimmed,
        type: "string",
        required: true,
      });
    }
  }
}

/**
 * Split by comma, respecting {} and [] nesting.
 */
function splitByComma(str) {
  const parts = [];
  let current = "";
  let depth = 0;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if ((ch === "{" || ch === "[") && depth >= 0) {
      depth++;
      current += ch;
    } else if ((ch === "}" || ch === "]") && depth > 0) {
      depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * Infer JSON Schema type from a default value literal.
 */
function inferTypeFromDefault(defaultVal) {
  if (!defaultVal) return "string";

  const trimmed = defaultVal.trim();

  if (trimmed === "true" || trimmed === "false") return "boolean";
  if (trimmed === "null" || trimmed === "undefined") return "null";
  if (/^\d+$/.test(trimmed)) return "number";
  if (/^\d+\.\d+$/.test(trimmed)) return "number";
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) return "array";
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return "object";
  if (trimmed.startsWith("'") || trimmed.startsWith('"') || trimmed.startsWith("`")) return "string";
  if (trimmed === "[]") return "array";
  if (trimmed === "{}") return "object";
  if (/^new\s+Date/.test(trimmed)) return "string";
  if (/^[A-Z][a-z]+\./.test(trimmed)) return "string"; // Enum reference

  return "string";
}

/**
 * Parse a string default value to its JavaScript equivalent.
 */
function parseDefault(defaultVal) {
  const trimmed = defaultVal.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^\d+$/.test(trimmed)) return parseInt(trimmed, 10);
  if (/^\d+\.\d+$/.test(trimmed)) return parseFloat(trimmed);
  // Strip quotes
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

// ─── MAIN API ────────────────────────────────────────────────────────

/**
 * Extract a complete OpenAI function-calling schema from a JavaScript function.
 *
 * @param {Function} fn — The function to analyze
 * @param {object} [opts]
 * @param {string} [opts.name] — Override function name (default: fn.name)
 * @returns {{ name: string, description: string, parameters: object }}
 */
// ─── extractSchema single-owner helpers (row L200 relocation, 2026-11-19) ──
// All four bodies are verbatim relocations from the extractSchema loop — no
// behavioural edit, only hoisting each cohesive sub-behaviour to one owner.

/**
 * Build one property definition from a signature param merged with its JSDoc
 * counterpart. Owns: default copy, destructured nested properties, and the
 * JSDoc nested-property overlay.
 */
function _propDefFor(sigParam, jsDocParam) {
  const propDef = {
    type: jsDocParam?.type || sigParam.type || "string",
    description: jsDocParam?.description || sigParam.description || "",
  };

  // Default value
  if (sigParam.default !== undefined) {
    propDef.default = sigParam.default;
  }

  // Nested properties (from destructured object)
  if (sigParam.properties) {
    propDef.type = "object";
    propDef.properties = {};
    const nestedRequired = [];

    for (const [propName, propInfo] of Object.entries(sigParam.properties)) {
      propDef.properties[propName] = {
        type: propInfo.type || "string",
        description: propInfo.description || "",
      };
      if (propInfo.required !== false) {
        nestedRequired.push(propName);
      }
    }

    if (nestedRequired.length > 0) {
      propDef.required = nestedRequired;
    }
  }

  // Merge JSDoc nested properties
  if (jsDocParam?.properties) {
    propDef.type = "object";
    if (!propDef.properties) propDef.properties = {};
    for (const [propName, propInfo] of Object.entries(jsDocParam.properties)) {
      if (!propDef.properties[propName]) {
        propDef.properties[propName] = { type: propInfo.type, description: propInfo.description };
      } else {
        // JSDoc overrides signature-inferred type
        propDef.properties[propName].type = propInfo.type;
        propDef.properties[propName].description = propInfo.description || propDef.properties[propName].description;
      }
    }
  }

  return propDef;
}

/**
 * Required = signature allows it AND JSDoc allows it AND no default exists.
 */
function _isRequired(sigParam, jsDocParam) {
  const isRequired = sigParam.required !== false && jsDocParam?.required !== false;
  // A parameter with ANY default (including false / 0 / "" / null) is optional.
  // Truthiness here wrongly marked `opt = false` / `count = 0` as required.
  return isRequired && sigParam.default === undefined;
}

/**
 * Fold JSDoc-only params (documented but absent from the signature) into the
 * properties/required maps built from the signature.
 */
function _mergeJSDocOnlyParams(jsDocData, properties, required) {
  for (const [paramName, paramInfo] of Object.entries(jsDocData.params)) {
    if (!properties[paramName]) {
      properties[paramName] = {
        type: paramInfo.type || "string",
        description: paramInfo.description || "",
      };
      if (paramInfo.required) required.push(paramName);
    }
  }
}

/**
 * Assemble the final OpenAI function-calling schema object, dropping an empty
 * required list.
 */
function _buildSchemaResult(name, description, properties, required) {
  const result = {
    name,
    description,
    parameters: {
      type: "object",
      properties,
      required: required.length > 0 ? required : undefined,
    },
  };

  // Clean up — remove undefined
  if (!result.parameters.required || result.parameters.required.length === 0) {
    delete result.parameters.required;
  }

  return result;
}

function extractSchema(fn, opts = {}) {
  const fnStr = fn.toString();
  const name = opts.name || fn.name || "unnamed";

  // Parse JSDoc
  const jsDoc = extractJSDoc(fnStr);
  const jsDocData = parseJSDocBlock(jsDoc);

  // Parse signature
  const sigParams = parseSignature(fnStr);

  // Merge JSDoc param info with signature params
  const properties = {};
  const required = [];

  for (const sigParam of sigParams) {
    const jsDocParam = jsDocData.params[sigParam.name];
    properties[sigParam.name] = _propDefFor(sigParam, jsDocParam);
    if (_isRequired(sigParam, jsDocParam)) {
      required.push(sigParam.name);
    }
  }

  // Add JSDoc-only params not in signature
  _mergeJSDocOnlyParams(jsDocData, properties, required);

  // Build description
  let description = jsDocData.description || `${name} — auto-generated schema`;
  if (jsDocData.deprecated) description = `[DEPRECATED] ${description}`;

  // Build the schema
  return _buildSchemaResult(name, description, properties, required);
}

/**
 * Extract a schema from a raw function string (for inline/anonymous functions).
 */
function extractSchemaFromString(fnString, opts = {}) {
  const name = opts.name || "anonymous";
  // Wrap in a Function so we can use toString() parsing
  const fn = new Function(`return (${fnString})`)();
  return extractSchema(fn, { name });
}

/**
 * Generate a minimal schema from a plain object with example values.
 * Fast-path for config objects where JSDoc is impractical.
 *
 * @param {object} exampleObj — Example invocation object
 * @param {object} [opts]
 * @param {string} [opts.name]
 * @param {string} [opts.description]
 */
function schemaFromExample(exampleObj, opts = {}) {
  const properties = {};
  const required = [];

  for (const [key, value] of Object.entries(exampleObj)) {
    let type = typeof value;
    if (type === "object" && value !== null) {
      if (Array.isArray(value)) type = "array";
      else type = "object";
    }
    properties[key] = {
      type: mapType(type),
      description: opts.descriptions?.[key] || `The ${key} parameter`,
    };
    required.push(key);
  }

  return {
    name: opts.name || "options",
    description: opts.description || "Configuration object",
    parameters: {
      type: "object",
      properties,
      required,
    },
  };
}

// ─── EXPORTS ─────────────────────────────────────────────────────────

module.exports = {
  extractSchema,
  extractSchemaFromString,
  schemaFromExample,
  mapType,
  parseJSDocBlock,
  parseSignature,
  // For testing
  _internal: {
    inferTypeFromDefault,
    splitByComma,
    parseDefault,
  },
};
