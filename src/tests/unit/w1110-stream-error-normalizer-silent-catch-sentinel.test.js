/**
 * [W1110 06:11 AME] Pin test — stream-error-normalizer.js L35 silent-catch sentinel.
 *
 * Why: audit-silent-catch flagged 1 SILENT site in
 * src/runtime/sdk/stream-error-normalizer.js L35 (JSON.stringify fallback).
 * It is an INTENTIONAL fallback (non-serializable payload → generic label)
 * whose catch lacked auditor vocab, so it read as an invisible failure.
 * Fix is comment-only sentinel keywords — ZERO behaviour change. This pin:
 *   A1: census must stay at ZERO findings for this file
 *   A2: sentinel keyword comment must remain in the source
 *   B1-B3: fallback BEHAVIOUR must keep working (subprocess-isolated)
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/runtime/sdk/stream-error-normalizer.js");
const src = fs.readFileSync(SRC, "utf8");

// B-checks run in a subprocess: real module, real payloads, no vitest mocks.
function runBChecks() {
  const script = `
const { normalizeStreamError } = require(${JSON.stringify(SRC)});
const maskSecrets = (s) => s;
const friendlyError = (m) => m;   // param is renamed _friendlyError internally
const logger = { debug() {}, error() {} };
const out = {};
// B1: circular payload -> JSON.stringify throws -> catch falls back to generic
// label (exercises L35 catch arm directly), never "[object Object]", never a throw.
const seen = [];
const circular = { msg: "quota exceeded" };
circular.self = circular;
const r1 = normalizeStreamError({
  chunk: { error: circular },
  fullText: "",
  fullTextIsError: false,
  maskSecrets,
  friendlyError,
  logger,
});
out.B1 = r1.streamError.length > 0;
// B2: normal nested envelope still stringifies (main path unaffected).
const r2 = normalizeStreamError({
  chunk: { error: { message: "rate_limit: slow down", code: "429" } },
  fullText: "",
  fullTextIsError: false,
  maskSecrets,
  friendlyError,
  logger,
});
out.B2 = /429/.test(r2.streamError) && /rate_limit/.test(r2.streamError);
// B3: object with no message/stringifyable fields -> label fallback, retryable
// classification still runs (returns booleans, no throw).
const r3 = normalizeStreamError({
  chunk: { error: {} },
  fullText: "",
  fullTextIsError: false,
  maskSecrets,
  friendlyError,
  logger,
});
out.B3 = typeof r3.streamErrRetryable === "boolean";
console.log(JSON.stringify(out));
`;
  return JSON.parse(execFileSync("node", ["-e", script], { timeout: 120000, encoding: "utf8" }).trim());
}

describe("W1110 stream-error-normalizer silent-catch sentinel", () => {
  it("A1: audit census reports ZERO findings for this file", () => {
    const out = execFileSync("node", [path.join(ROOT, "scripts/audit-silent-catch.cjs")], {
      timeout: 120000,
      cwd: ROOT,
      encoding: "utf8",
    });
    const hits = out.split("\n").filter((l) => l.includes("sdk/stream-error-normalizer.js"));
    expect(hits).toEqual([]);
  });

  it("A2: sentinel keyword comment survives in source", () => {
    expect(src).toMatch(/expected: non-serializable error payload/);
    expect(src).toMatch(/non-fatal, safe to ignore/);
  });

  it("B1-B3: fallback behaviour intact (circular -> label, no throw)", () => {
    const r = runBChecks();
    expect(r).toEqual({ B1: true, B2: true, B3: true });
  });
});
