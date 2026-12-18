// W1112b — api-error-dump: a rejected turn must leave a FULL payload on disk.
// Regression guard for the 2026-11-12 Fay incident, where the 8 KB log truncation
// meant every 400 had to be reverse-engineered by replaying the provider by hand.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const { dumpApiError, shouldDump } = require("../../runtime/sdk/api-error-dump.js");

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "apidump-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    // bounded trail: a failed tmp teardown must report itself, never vanish silently
    const msg = String((err && err.message) || err).slice(0, 200);
    console.error(`[W1112b] tmp cleanup failed for ${dir}: ${msg}`);
  }
});

describe("W1112b api-error-dump", () => {
  it("shouldDump is true only for 4xx", () => {
    expect(shouldDump({ statusCode: 400 })).toBe(true);
    expect(shouldDump({ statusCode: 422 })).toBe(true);
    expect(shouldDump({ message: "Bad Request" })).toBe(true);
    expect(shouldDump({ statusCode: 500 })).toBe(false);
    expect(shouldDump({ statusCode: 429 })).toBe(false);
    expect(shouldDump(null)).toBe(false);
  });

  it("writes the full request + response for a 400", () => {
    const err = {
      statusCode: 400,
      message: "Bad Request",
      responseBody: '{"error":{"message":"insufficient tool messages"}}',
      url: "https://api.deepseek.com/v1/chat/completions",
    };
    const streamArgs = {
      model: { modelId: "deepseek-flash" },
      maxTokens: 393216,
      temperature: 0.7,
      messages: [{ role: "user", content: "hello" }],
      tools: { read_file: {} },
    };
    const file = dumpApiError(err, streamArgs, dir);
    expect(file).toBeTruthy();
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved.status).toBe(400);
    expect(saved.responseBody).toContain("insufficient tool");
    expect(saved.sentMessages).toHaveLength(1);
    expect(saved.sentParams.model).toBe("deepseek-flash");
    expect(saved.sentTools).toEqual(["read_file"]);
  });

  it("does NOT write a file for a 500", () => {
    const file = dumpApiError({ statusCode: 500, message: "boom" }, { messages: [] }, dir);
    expect(file).toBe(null);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith("api-400-"))).toHaveLength(0);
  });

  it("keeps at most 5 dumps", () => {
    for (let i = 0; i < 8; i++) {
      dumpApiError({ statusCode: 400, message: "Bad Request " + i }, { messages: [] }, dir);
      const p = path.join(dir, `api-400-fake-${String(i).padStart(3, "0")}.json`);
      fs.writeFileSync(p, "{}");
    }
    dumpApiError({ statusCode: 400, message: "Bad Request final" }, { messages: [] }, dir);
    const files = fs.readdirSync(dir).filter((f) => f.startsWith("api-400-"));
    expect(files.length).toBeLessThanOrEqual(5);
  });

  it("never throws, even with a circular error object", () => {
    const err = { statusCode: 400, message: "Bad Request" };
    err.self = err;
    expect(() => dumpApiError(err, null, dir)).not.toThrow();
  });
});
