import { describe, it, expect } from "vitest";
const { applyConfigMethods } = require("../../chatroom/relay-config-methods");

/**
 * [FIX 2026-11-18] Regression pin: _sanitizeResponse must never throw on
 * NON-STRING response content. Tool-heavy turns return content as an array
 * of parts (or object / number); `!text` passes for those and the old
 * `cleaned.replace` chain threw "TypeError: cleaned.replace is not a
 * function", which the generic catch surfaced to users as
 * "Sorry, something went wrong. Technical details: cleaned.replace is not a
 * function" (reported fleet-wide on both platforms).
 */

function makeRelay() {
  const proto = {};
  applyConfigMethods(proto);
  return proto;
}

describe("w1118-sanitize-nonstring", () => {
  it("extracts text from an array of content parts and runs the full pipeline", () => {
    const r = makeRelay();
    const out = r._sanitizeResponse([
      { type: "text", text: "hello <think>secret</think>" },
      { type: "tool_use", id: "x" },
      "world",
    ]);
    expect(out).toBe("hello world");
  });

  it("unwraps { text } objects", () => {
    const r = makeRelay();
    expect(r._sanitizeResponse({ text: "plain" })).toBe("plain");
  });

  it("stringifies numbers and booleans", () => {
    const r = makeRelay();
    expect(r._sanitizeResponse(42)).toBe("42");
    expect(r._sanitizeResponse(true)).toBe("true");
  });

  it("returns empty string for falsy and unrecognised shapes instead of throwing", () => {
    const r = makeRelay();
    expect(r._sanitizeResponse(null)).toBe("");
    expect(r._sanitizeResponse(undefined)).toBe("");
    expect(r._sanitizeResponse({ unexpected: true })).toBe("");
    expect(r._sanitizeResponse([{ type: "tool_use" }])).toBe("");
  });

  it("string pipeline unchanged: think blocks and fences still stripped", () => {
    const r = makeRelay();
    expect(r._sanitizeResponse("a<think>x</think>b")).toBe("ab");
    expect(r._sanitizeResponse("```\ncode\n```")).toBe("code");
  });
});
