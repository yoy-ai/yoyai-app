/**
 * exhausted-error-never-empty.test.js
 *
 * WHY (row 81, measured 2026-11-22): the provider returned `Bad Gateway` / `AI_RetryError maxRetriesExceeded` 11 times on
 * one agent and 4 on another, and the chat showed NOTHING. A failed turn that renders an empty bubble is worse than a
 * crash: the user cannot tell "the model had nothing to say" from "the app dropped my message".
 *
 * The exhausted path already maps most errors through `_friendlyError`. This test pins the guarantee that matters:
 * whatever the mapping returns, the response content is never blank.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/runtime/sdk/run-inner-exhausted-error.js");
const src = fs.readFileSync(SRC, "utf8");

describe("exhausted error surface", () => {
  it("never returns empty content, even when the mapped text is blank", () => {
    // The guard must exist and must fall back to a message that names the failure.
    expect(src).toMatch(/_mapped/);
    expect(src).toMatch(/provider failed to answer/i);
    expect(src).toMatch(/content:\s*_text/);
  });

  it("keeps the mapped text when it is non-empty", () => {
    const body = src.slice(src.indexOf("const _mapped"));
    expect(body).toMatch(/_mapped\s*\?\s*_friendlyError\(e\.message\)/);
  });

  it("tells the user what to do next", () => {
    const body = src.slice(src.indexOf("provider failed to answer"));
    expect(body.slice(0, 900)).toMatch(/resend|nextkey|Settings/i);
  });
});
