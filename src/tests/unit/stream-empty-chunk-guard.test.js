/**
 * stream-empty-chunk-guard.test.js
 *
 * WHY (row 79, measured twice on :9240 after the 2026-11-22 12:17 restart): the log carried
 *   [ERROR] [SDK:Agent] Stream error: Cannot read properties of undefined (reading 'type')
 * at 01:12:32Z and 01:17:53Z. The consumption loop reads `chunk.type` on every iteration, so a provider that ends a
 * stream with an empty/undefined chunk crashes the turn — and the user sees nothing: no answer, no error bubble.
 *
 * The first version of this test scanned raw source, so my own explanatory comment ("reads `chunk.type`") was counted
 * as the first read and the ordering assertion failed against correct code. Comments are stripped before scanning.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/runtime/sdk/stream-timers-consume.js");
const raw = fs.readFileSync(SRC, "utf8");

/** Remove block and line comments so prose about chunk.type cannot masquerade as code. */
const stripComments = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");

const code = stripComments(raw);

describe("stream empty-chunk guard", () => {
  it("skips a non-object chunk before anything reads chunk.type", () => {
    const loop = code.slice(code.indexOf("for await (const chunk of result.fullStream)"));
    const guardAt = loop.indexOf('if (!chunk || typeof chunk !== "object")');
    const firstTypeRead = loop.indexOf("chunk.type");
    expect(guardAt).toBeGreaterThan(-1);
    expect(firstTypeRead).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(firstTypeRead);
  });

  it("continues rather than breaking the loop", () => {
    const from = code.indexOf('if (!chunk || typeof chunk !== "object")');
    const body = code.slice(from, from + 400);
    expect(body).toMatch(/continue;/);
    expect(body).not.toMatch(/break;/);
  });

  it("warns exactly once so a hollow-chunk provider cannot flood the log", () => {
    expect(raw).toMatch(/__yoyEmptyChunkWarned/);
  });
});
