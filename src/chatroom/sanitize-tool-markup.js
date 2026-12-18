/**
 * sanitize-tool-markup.js — strip provider tool-call markup from user-visible text.
 *
 * WHY THIS EXISTS (2026-10-19, P0 leak):
 *   The relay boundary and both history save chokepoints stripped only two
 *   internal markers — `__YOY_THINK__` and `[[INTERNAL-MEMORY-CONTEXT]]` — and
 *   had ZERO handling for tool-call markup. When a provider streams tool-call
 *   syntax as plain `content` instead of a structured `tool_calls` field, that
 *   markup was forwarded to the renderer verbatim, persisted to history.json,
 *   and then re-sent inside EVERY subsequent prompt.
 *
 *   Observed: 6 assistant + 2 user messages in Brian/home/history.json held raw
 *   `<｜｜DSML｜｜ calls>…` blocks. The user-role copies were the client echoing
 *   the polluted text back upstream. Same class as the 2026-09-24
 *   internal-memory leak — different marker, same missing chokepoint.
 *
 * WHY A SCANNER, NOT REGEX-ONLY (2026-10-19, v2):
 *   v1 used non-greedy `<open>…<close>` regexes and failed on the REAL payload
 *   in three ways (verified: 13 pass / 7 fail):
 *     1. closing tags `</｜｜DSML｜｜ invoke>` never matched (no `/` allowed);
 *     2. nested parameter tags made the non-greedy match stop at the FIRST
 *        close, leaving orphan `</…invoke></…calls>` tails behind;
 *     3. `<|python_tag|>` was not in the detector, so hasToolMarkup() returned
 *        false and the whole strip early-returned.
 *   A depth-tracking scanner removes nested blocks correctly and keeps any
 *   legitimate text that sits between separate markup regions.
 */

// ── Dialect definitions ────────────────────────────────────────────────────
// 1) DSML (DeepSeek-style):  <｜｜DSML｜｜ calls> … </｜｜DSML｜｜ calls>
//    Uses U+FF5C FULLWIDTH VERTICAL LINE; some proxies emit ASCII `||` instead.
// 2) XML function-call:      <tool_call>…</tool_call>, <function_call>…</function_call>
// 3) Anthropic-style:        <antml:invoke name="…"> … </antml:invoke>
// 4) Special tokens:         <|python_tag|>, <|tool_calls_section|>, <|eom|>

/**
 * A tag is "bar dialect" when its name is wrapped in ｜ or || markers:
 *   <｜DSML｜ calls>   <｜｜DSML｜｜ invoke>   <|python_tag|>
 * Requires an identifier char after the bar run so prose like "< b || c >"
 * and ordinary HTML are never misclassified.
 */
const BAR_TAG_RE = /^<\/?[\uFF5C|]+\s*[A-Za-z_]/;

/** Balanced single-tag XML dialects — no nesting, regex is safe. */
const XML_BLOCKS = [
  /<tool_call>[\s\S]*?<\/tool_call>/gi,
  /<function_call>[\s\S]*?<\/function_call>/gi,
  /<tool_calls>[\s\S]*?<\/tool_calls>/gi,
  /<antml:function_calls>[\s\S]*?<\/antml:function_calls>/gi,
  /<antml:invoke\b[\s\S]*?<\/antml:invoke>/gi,
  /```(?:tool_call|tool_code|xml)[\s\S]*?```/gi,
];

const XML_TAGS = [
  /<\/?(?:tool_call|function_call|tool_calls|tool_call_chunk)\b[^>]*>/gi,
  /<antml:[a-z_]+[^>]*>/gi,
];

/** Special tokens that carry no user value. */
const SPECIAL_TOKENS = [
  /<\|(?:python_tag|tool_calls_section|tool_call|tool_calls|eom|end_of_turn|start_of_turn|end)\|>/gi,
];

/**
 * Prefixes for the relay's pre-emptive hold gate: a chunk ending mid-prefix is
 * held, not forwarded, so a marker split across chunks never paints the bubble.
 */
const TOOL_MARKUP_PREFIXES = [
  "<\uFF5C\uFF5CDSML",
  "<||DSML",
  "<\uFF5C\uFF5Ctool",
  "<||tool",
  "<tool_call",
  "<function_call",
  "<tool_calls",
  "<antml:invoke",
  "<antml:function_calls",
  "<|python_tag|>",
  "<|tool_calls_section|>",
];

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Depth-tracking removal of bar-dialect (<｜｜…｜｜>) markup.
 * Tokens outside any markup region are preserved verbatim.
 */
function stripBarDialect(text) {
  if (text.indexOf("\uFF5C") === -1 && text.indexOf("||") === -1) return text;

  let out = "";
  let depth = 0;
  let last = 0;
  const tagRe = /<[^>]*>/g;
  let m;
  while ((m = tagRe.exec(text)) !== null) {
    const tag = m[0];
    if (!BAR_TAG_RE.test(tag)) continue; // ordinary HTML/angle-bracket text
    // emit text before this tag only when outside markup
    if (depth === 0) out += text.slice(last, m.index);
    last = m.index + tag.length;
    if (/^<\//.test(tag)) depth = Math.max(0, depth - 1);
    else if (!/\/>$/.test(tag)) depth += 1;
  }
  // trailing remainder: only keep when no unclosed markup region
  if (depth === 0) {
    out += text.slice(last);
    // A truncated marker has no closing `>` so the tag scanner never saw it —
    // e.g. OUTPUT_CAP cutting mid-tag: '<｜｜DSML｜｜ invoke name="a"'. Drop it.
    const lt = out.lastIndexOf("<");
    if (
      lt !== -1 &&
      out.indexOf(">", lt) === -1 &&
      /^<\/?[\uFF5C|]+[A-Za-z_]/.test(out.slice(lt))
    ) {
      out = out.slice(0, lt);
    }
  }
  return out;
}

/** True when text contains any recognisable tool-call markup. */
function hasToolMarkup(text) {
  if (typeof text !== "string" || text === "") return false;
  // bar dialect: a real markup tag (not prose like "a < b || c")
  const tagRe = /<[^>]*>/g;
  let m;
  while ((m = tagRe.exec(text)) !== null) {
    if (BAR_TAG_RE.test(m[0])) return true;
  }
  for (const re of XML_BLOCKS) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  for (const re of XML_TAGS) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  for (const re of SPECIAL_TOKENS) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  // Truncated marker: OUTPUT_CAP / mid-stream cut leaves an opener with no
  // closing `>` — e.g. '<｜｜DSML｜｜ invoke name="a"'. The tag scanner above never
  // matches it, so callers gated on hasToolMarkup() skipped sanitising
  // entirely and the raw markup painted into the chatroom.
  const lt = text.lastIndexOf("<");
  if (
    lt !== -1 &&
    text.indexOf(">", lt) === -1 &&
    /^<\/?[\uFF5C|]+[A-Za-z_]/.test(text.slice(lt))
  ) {
    return true;
  }
  return false;
}

/**
 * Remove tool-call markup from text.
 * Balances nested bar-dialect blocks, then strips flat XML dialects, then
 * special tokens. An unterminated opener swallows the rest (a truncated tool
 * call is never user content).
 */
function stripToolMarkup(text) {
  if (typeof text !== "string" || text === "") return text;
  if (!hasToolMarkup(text)) return text;

  let out = stripBarDialect(text);
  for (const re of XML_BLOCKS) {
    re.lastIndex = 0;
    out = out.replace(re, "");
  }
  for (const re of XML_TAGS) {
    re.lastIndex = 0;
    out = out.replace(re, "");
  }
  for (const re of SPECIAL_TOKENS) {
    re.lastIndex = 0;
    out = out.replace(re, "");
  }

  // Orphan XML opener (truncated stream): everything from it onward is markup.
  const orphan = out.match(/<(?:tool_call|function_call|tool_calls|antml:invoke|antml:function_calls)\b/i);
  if (orphan && orphan.index != null) out = out.slice(0, orphan.index);

  // A strip leaves dangling blank lines where the block used to be.
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}


/**
 * Classify a complete `<...>` token.
 * @returns {"open"|"close"|"self"|"text"}
 */
function classifyTag(tag) {
  for (const re of SPECIAL_TOKENS) {
    re.lastIndex = 0;
    const m = tag.match(re);
    if (m && m[0] === tag) return "self"; // <|python_tag|> — no matching close tag
  }
  if (BAR_TAG_RE.test(tag) || isXmlMarkupTag(tag)) {
    if (/^<\//.test(tag)) return "close";
    if (/\/>$/.test(tag)) return "self";
    return "open";
  }
  return "text";
}

function isXmlMarkupTag(tag) {
  for (const re of XML_TAGS) {
    re.lastIndex = 0;
    if (re.test(tag)) return true;
  }
  for (const re of XML_BLOCKS) {
    // an opening fragment of a blocked dialect, e.g. "<tool_call>"
    const src = re.source.split("[\\s\\S]")[0];
    re.lastIndex = 0;
    try {
      if (new RegExp(src, "i").test(tag)) return true;
    } catch (_) {
      /* ignore */
    }
  }
  return false;
}

/**
 * Stateful stripper for streamed chunks.
 *
 * A provider marker is frequently split across chunks ("<｜｜DS" + "ML｜｜…"),
 * so a stateless strip cannot catch it — the partial opener looks like prose.
 * This holds an unterminated `<…` tail until the tag completes, and suppresses
 * everything inside a markup region (depth-tracked, so nested parameter tags
 * are handled). Text outside markup is emitted immediately.
 */
function createStreamStripper() {
  let buf = "";
  let depth = 0;
  return {
    push(chunk) {
      if (typeof chunk !== "string" || chunk === "") return "";
      buf += chunk;
      let out = "";
      let i = 0;
      while (i < buf.length) {
        const lt = buf.indexOf("<", i);
        if (lt === -1) {
          if (depth === 0) out += buf.slice(i);
          buf = "";
          return out;
        }
        if (depth === 0) out += buf.slice(i, lt);
        const gt = buf.indexOf(">", lt);
        if (gt === -1) {
          buf = buf.slice(lt); // hold partial tag
          return out;
        }
        const tag = buf.slice(lt, gt + 1);
        const kind = classifyTag(tag);
        if (kind === "open") depth += 1;
        else if (kind === "close") depth = Math.max(0, depth - 1);
        else if (kind === "text" && depth === 0) out += tag;
        i = gt + 1;
      }
      buf = "";
      return out;
    },
    /** Flush the tail. Any unterminated markup is dropped, never shown. */
    flush() {
      const rest = depth === 0 ? buf : "";
      buf = "";
      depth = 0;
      return rest;
    },
    get suppressed() {
      return depth > 0;
    },
  };
}


/**
 * Wrap a stream callback so tool-call markup can never reach a consumer,
 * however the transport fragments it.
 *
 * Why a stateful wrapper: provider deltas are split at arbitrary byte
 * boundaries, so the marker arrives as "<｜｜DS" + "ML｜｜ invoke…". Each
 * fragment looks like ordinary prose to a stateless filter — that is exactly
 * how raw DSML ended up painted in the bubble AND mirrored to Telegram.
 *
 * The null done-signal passes through untouched (callers close the bubble on
 * it). Deliberately never flushed: flush() would re-emit an unterminated tag,
 * so a held partial is dropped instead of shown.
 */
function createGuardedOnStream(fn) {
  if (typeof fn !== "function") return fn;
  const stripper = createStreamStripper();
  return (chunk) => {
    if (chunk === null || chunk === undefined) return fn(chunk);
    if (typeof chunk !== "string" || chunk === "") return;
    const out = stripper.push(chunk);
    if (out) fn(out);
  };
}

module.exports = {
  createGuardedOnStream,
  hasToolMarkup,
  stripToolMarkup,
  TOOL_MARKUP_PREFIXES,
  createStreamStripper,
  _patterns: { XML_BLOCKS, XML_TAGS, SPECIAL_TOKENS, BAR_TAG_RE },
  _escapeRe: escapeRe,
};
