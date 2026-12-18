/**
 * w1122 - scaffolding-echo guard. Boss saw Mark Gor reply with
 * "## QUERY-AWARE CONTEXT (per-message) CUR..." - our own system prompt parroted
 * back by a 3B local model. That must never reach the user as an "answer".
 */
import { describe, it, expect } from "vitest";
import { isScaffoldingEcho, stripScaffoldingEcho } from "../../ai/reply-sanitizer";

describe("w1122 scaffolding echo guard", () => {
  it("flags a reply that opens with our query-aware context block", () => {
    expect(isScaffoldingEcho("## QUERY-AWARE CONTEXT (per-message)\nCURRENT TIME: 10:31")).toBe(true);
  });

  it("flags the dynamic-context and ACTIVE MODEL openers too", () => {
    expect(isScaffoldingEcho("## DYNAMIC CONTEXT (changes per turn)\n- memory: x")).toBe(true);
    expect(isScaffoldingEcho("ACTIVE MODEL: ollama/markgor-abl:3b")).toBe(true);
  });

  it("does not flag a real answer that merely mentions a heading later", () => {
    const answer =
      "Here is the table you asked for:\n\n| fruit | colour |\n| --- | --- |\n\n(see ## QUERY-AWARE CONTEXT for details)";
    expect(isScaffoldingEcho(answer)).toBe(false);
  });

  it("does not flag ordinary prose or leading whitespace-only replies", () => {
    expect(isScaffoldingEcho("OK")).toBe(false);
    expect(isScaffoldingEcho("   \n\n")).toBe(false);
    expect(isScaffoldingEcho("")).toBe(false);
  });

  it("keeps a genuine answer that trails the dumped prompt", () => {
    const leaked = "## QUERY-AWARE CONTEXT (per-message)\nCURRENT TIME: 10:31\nACTIVE MODEL: markgor-abl:3b\nOK";
    const out = stripScaffoldingEcho(leaked);
    expect(out).toBe("OK");
  });

  it("discards a pure prompt dump instead of showing it", () => {
    const leaked = "## QUERY-AWARE CONTEXT (per-message)\nCURRENT TIME: 10:31\n## TOOLS\n- shell\n- memory";
    expect(stripScaffoldingEcho(leaked)).toBe("");
  });
});
