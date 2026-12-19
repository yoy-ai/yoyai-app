/**
 * w1130-stream-done-text-boundary.test.js
 *
 * ROOT-CAUSE regression for the #4281 doctrine reject (2026-11-21 04:55, item 2).
 *
 * History of this failure class:
 *   J14 (2026-11-20)  live evidence: "cleanText.replace is not a function" — a
 *                     non-string stream-done fullText reached the renderer's media
 *                     extraction helpers and threw mid-bubble.
 *   #4278             fixed at the SINK: both helpers coerce non-strings.
 *   #4281             made the coercion's own failure path a once-per-key
 *                     console.warn — catch-and-log (doctrine clause c): symptom
 *                     hidden, census count moved with it. REJECTED by Boss.
 *   THIS PR           moves validation to the boundary that PRODUCES fullText:
 *                     one total serialiser (src/chatroom/stream-done-text.js)
 *                     wired into all four main-process stream-done send sites.
 *                     The renderer keeps its belt-and-braces coercion, now
 *                     labelled exactly: "mitigation; root cause is row 1".
 *
 * This test FAILS on the pre-fix tree in three independent ways:
 *   1. the owner module does not exist (require throws),
 *   2. none of the four producer files mention the owner,
 *   3. the sinks do not carry the doctrine label.
 * Verified on fe5a7ca3a (origin/main at fix time) via TARGET_REPO.
 */
// [2026-11-21 un-red] was node:test — invisible to the vitest unit suite
// ("No test suite found" = a suite-level red). Converted to vitest so the
// boundary contract is actually enforced by `npm test`/full-suite.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, test, expect } from "vitest";

const nodeRequire = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const REPO = process.env.TARGET_REPO || path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

// ── owner module: total serialiser contract ───────────────────────────────
const { toStreamDoneText } = nodeRequire(path.join(REPO, "src/chatroom/stream-done-text.js"));

test("owner: strings pass through byte-identical", () => {
  expect(toStreamDoneText("hello")).toBe("hello");
  expect(toStreamDoneText("")).toBe("");
  expect(toStreamDoneText("![x](https://a/b.png) body")).toBe("![x](https://a/b.png) body");
});

test("owner: null/undefined -> null (C157b no-bubble rescue contract preserved)", () => {
  expect(toStreamDoneText(null)).toBe(null);
  expect(toStreamDoneText(undefined)).toBe(null);
});

test("owner: content-part arrays join their text parts (the real J14 payload shape)", () => {
  expect(
    toStreamDoneText([
      { type: "text", text: "hi" },
      { type: "text", text: "yo" },
    ]),
  ).toBe("hi\nyo");
  expect(toStreamDoneText([{ type: "text", text: "only" }])).toBe("only");
  // mixed array: non-text parts dropped, text parts kept
  expect(
    toStreamDoneText([
      { type: "image_url", image_url: "x" },
      { type: "text", text: "kept" },
    ]),
  ).toBe("kept");
});

test("owner: arrays of strings join; other arrays stringify", () => {
  expect(toStreamDoneText(["a", "b"])).toBe("a\nb");
  expect(toStreamDoneText([{ error: "boom" }])).toBe('[{"error":"boom"}]');
  expect(toStreamDoneText([])).toBe("");
});

test("owner: single content-part object yields its text", () => {
  expect(toStreamDoneText({ text: "part body" })).toBe("part body");
});

test("owner: any other value yields a replaceable string — total, never throws, never logs", () => {
  const circular = {};
  circular.self = circular;
  for (const v of [0, false, 42n, Symbol("s"), { error: "boom" }, circular, () => "fn"]) {
    const out = toStreamDoneText(v);
    expect(typeof out).toBe("string"); // total: string for every input shape
    expect(() => out.replace(/x/g, "y")).not.toThrow();
  }
  expect(toStreamDoneText({ error: "boom" })).toBe('{"error":"boom"}');
  expect(toStreamDoneText(circular)).toBe("[object Object]");
  expect(toStreamDoneText(42)).toBe("42");
});

// ── producer wiring: the boundary is the FIX, pin all four send sites ─────
const PRODUCERS = [
  [
    "src/chatroom/relay-pm-steps/ai-pipeline-bands.js",
    "fullText: toStreamDoneText(aiResponse)",
    'require("../stream-done-text")',
  ],
  [
    "src/chatroom/relay-pm-zone-steps/shared.js",
    "toStreamDoneText(payload.fullText)",
    'require("../stream-done-text")',
  ],
  [
    "src/chatroom/relay-pm-fallback-steps/yar-fallback-run.js",
    "fullText: toStreamDoneText(fbResult?.content || null)",
    'require("../stream-done-text")',
  ],
  // [pro-strip 2026-12-19, Brian] relay-autoloop-methods.js send site removed with the
  // stripped Pro live-activity feed (lint no-undef dead-code cleanup) — no stream-done
  // producer remains in that file, so it is no longer pinned here.
];

for (const [rel, callSite, requireLine] of PRODUCERS) {
  test(`boundary: ${rel} normalises fullText through the owner`, () => {
    const src = read(rel);
    expect(src, `${rel} does not require the owner module`).toContain(requireLine);
    expect(src, `${rel} does not normalise fullText at the boundary`).toContain(callSite);
  });
}

test("boundary: no stream-done send site still passes a raw fullText", () => {
  for (const [rel] of PRODUCERS) {
    const src = read(rel);
    for (const m of src.matchAll(/fullText: (?!\{)/g)) {
      const line = src.slice(m.index, m.index + 80).split("\n")[0];
      expect(line, `${rel}: raw fullText send survived`).toMatch(/toStreamDoneText|payload\.fullText/);
    }
  }
});

// ── doctrine compliance: the sink shape stays, honestly labelled ──────────
test("doctrine: both renderer sinks carry the exact mitigation label", () => {
  for (const rel of ["src/renderer/js/index-inline-stream-done.js", "src/renderer/js/index-tail-message.js"]) {
    expect(read(rel), `${rel} lacks the exact doctrine label`).toContain("mitigation; root cause is row 1");
  }
});
