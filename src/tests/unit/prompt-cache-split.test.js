/**
 * prompt-cache-split — Unit tests
 *
 * The property that matters for provider prompt caching: two turns that differ
 * only in their per-turn tail MUST produce a byte-identical cached prefix.
 * The previous implementation split at ACTIVE CONTEXT / MEMORY RECALL, which sit
 * after the per-message recall and the query-filtered knowledge sections, so the
 * prefix changed every turn and the cache never hit.
 */

const { describe, it, expect } = global;
const { computePromptCacheSplit, DYNAMIC_HEADINGS, MIN_CACHEABLE_PREFIX } = require("../../ai/prompt-cache-split");

// A realistic system prompt in the order context.js actually assembles it:
// static instructions, then the per-turn tail.
const STATIC_HEAD =
  "## IDENTITY\nYou are Grace Roy.\n\n## CAPABILITIES\nA long static capability list.\n" + "x".repeat(400) + "\n";

function buildPrompt(topic, lesson, knowledge) {
  return (
    STATIC_HEAD +
    "\n## QUERY-AWARE CONTEXT (per-message)\n" +
    "## RECENT LESSONS\n- lesson " +
    lesson +
    "\n" +
    "[PAST LESSONS]\nsome lesson text\n" +
    "## LONG-TERM KNOWLEDGE (filtered by relevance)\n" +
    knowledge +
    "\n" +
    "## ACTIVE CONTEXT\nCurrent topic: " +
    topic +
    "\n" +
    "## TOPIC MAP (memory of all topics)\n- " +
    topic +
    "\n" +
    "## MEMORY RECALL — ANSWER FROM THESE FACTS FIRST\nrecall for this query\n" +
    "## DYNAMIC CONTEXT (changes per turn)\nCURRENT DATE/TIME: now\n" +
    "## RELATIONSHIP STATE\nDay 56\n" +
    "## EMOTIONAL STATE\nsteady\n" +
    "## DAILY LOG (2026-09-15)\nentries\n" +
    "## PROJECT STATE\nsnapshot\n"
  );
}

describe("computePromptCacheSplit — earliest per-turn heading wins", () => {
  it("splits at the FIRST dynamic heading, not a convenient one", () => {
    const prompt = buildPrompt("HOME", "111", "kb-a");
    const split = computePromptCacheSplit(prompt);

    const queryAware = prompt.indexOf("## QUERY-AWARE CONTEXT");
    const activeContext = prompt.indexOf("## ACTIVE CONTEXT");

    expect(queryAware).toBeGreaterThan(-1);
    expect(split.splitAt).toBe(queryAware);
    // The old bug: splitting at ACTIVE CONTEXT leaves the per-message recall and
    // the query-filtered knowledge inside the "cached" block.
    expect(split.splitAt).toBeLessThan(activeContext);
  });

  it("the cached prefix contains NO per-turn section", () => {
    const split = computePromptCacheSplit(buildPrompt("HOME", "111", "kb-a"));
    for (const heading of [
      "## QUERY-AWARE CONTEXT",
      "## RECENT LESSONS",
      "## LONG-TERM KNOWLEDGE",
      "## ACTIVE CONTEXT",
      "## TOPIC MAP",
      "## MEMORY RECALL",
      "## DYNAMIC CONTEXT",
      "## RELATIONSHIP STATE",
      "## EMOTIONAL STATE",
      "## DAILY LOG",
      "## PROJECT STATE",
    ]) {
      expect(split.prefix).not.toContain(heading);
    }
  });

  it("PROPERTY: turns differing only in the tail share a byte-identical prefix", () => {
    // This is the property that makes provider prompt caching hit at all.
    const a = computePromptCacheSplit(buildPrompt("HOME", "111", "kb-a"));
    const b = computePromptCacheSplit(buildPrompt("TOPIC-B", "999", "kb-zzz"));

    expect(b.prefix).toBe(a.prefix);
    expect(b.tail).not.toBe(a.tail); // the tail is genuinely different
  });

  it("no information is lost — prefix + tail reconstructs the input", () => {
    const prompt = buildPrompt("HOME", "111", "kb-a");
    const split = computePromptCacheSplit(prompt);
    expect(split.prefix + split.tail).toBe(prompt);
  });

  it("the static block is worth caching", () => {
    const split = computePromptCacheSplit(buildPrompt("HOME", "111", "kb-a"));
    expect(split.cacheable).toBe(true);
    expect(split.prefix.length).toBeGreaterThan(MIN_CACHEABLE_PREFIX);
  });
});

describe("computePromptCacheSplit — degenerate inputs", () => {
  it("returns splitAt -1 for a fully static prompt", () => {
    const prompt = STATIC_HEAD + "more static text".repeat(20);
    const split = computePromptCacheSplit(prompt);
    expect(split.splitAt).toBe(-1);
    expect(split.prefix).toBe(prompt);
    expect(split.tail).toBe("");
    expect(split.cacheable).toBe(true);
  });

  it("does not mark a tiny prefix as cacheable", () => {
    const prompt = "## ACTIVE CONTEXT\ntopic\n".repeat(3);
    const split = computePromptCacheSplit(prompt);
    expect(split.splitAt).toBe(0);
    expect(split.cacheable).toBe(false);
  });

  it("leaves a short fully-static prompt uncached", () => {
    const split = computePromptCacheSplit("short prompt");
    expect(split.splitAt).toBe(-1);
    expect(split.cacheable).toBe(false);
  });

  it("ignores a bare mention of a section name in prose", () => {
    const prompt = STATIC_HEAD + "the ## ACTIVE CONTEXT section is described here" + "y".repeat(300);
    const split = computePromptCacheSplit(prompt);
    // "## ACTIVE CONTEXT" with a leading "## " IS a heading match, so this is a
    // real (if unusual) heading; the point is that a bare name does not match.
    const bare = STATIC_HEAD + "the ACTIVE CONTEXT section is described here" + "y".repeat(300);
    expect(computePromptCacheSplit(bare).splitAt).toBe(-1);
    expect(split.splitAt).toBeGreaterThan(-1);
  });

  it("handles empty and non-string input without throwing", () => {
    expect(computePromptCacheSplit("").splitAt).toBe(-1);
    expect(computePromptCacheSplit("").cacheable).toBe(false);
    expect(computePromptCacheSplit(null).splitAt).toBe(-1);
    expect(computePromptCacheSplit(undefined).splitAt).toBe(-1);
    expect(computePromptCacheSplit(12345).splitAt).toBe(-1);
  });

  it("accepts a custom minimum prefix length", () => {
    const prompt = "## ACTIVE CONTEXT\ntopic\n" + "z".repeat(500);
    expect(computePromptCacheSplit(prompt, 10).cacheable).toBe(false); // prefix is empty
    const longPrefix = STATIC_HEAD + "## ACTIVE CONTEXT\ntopic";
    expect(computePromptCacheSplit(longPrefix, 10).cacheable).toBe(true);
  });
});

describe("computePromptCacheSplit — heading coverage", () => {
  it("every declared heading is actually detected", () => {
    for (const heading of DYNAMIC_HEADINGS) {
      const prompt = STATIC_HEAD + "## " + heading + "\nbody\n";
      const split = computePromptCacheSplit(prompt);
      expect(split.splitAt).toBeGreaterThan(-1);
      expect(split.tail).toContain("## " + heading);
    }
  });

  it("covers the wrappers that context.js appends per turn", () => {
    // These two are the assembly wrappers — if either is missed, the whole
    // per-turn payload it introduces lands in the cached block.
    expect(DYNAMIC_HEADINGS).toContain("QUERY-AWARE CONTEXT");
    expect(DYNAMIC_HEADINGS).toContain("DYNAMIC CONTEXT");
  });
});
