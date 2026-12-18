// copy-logs-redaction.test.js — "Copy logs" must never hand the user their own keys.
//
// WHY (code review 2026-11-23 10:50): copy-logs writes the last 100 lines of main.log straight to the clipboard and returns
// them in `content`, unredacted. main.log contains provider errors that echo request details, including keys. The real user
// flow is: support asks for logs -> user clicks Copy -> user pastes into Telegram -> keys are now in a chat log. The app
// looked helpful; the damage happened outside it.
//
// RED on parent: src/runtime/support-log-redact.js does not exist, and workspace-handlers had no redaction call at all.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { redactSecrets, containsSecretShape } = require("../../runtime/support-log-redact.js");

describe("log redaction", () => {
  it("masks a provider key but keeps the rest of the line diagnosable", () => {
    const line = "[2026-11-23T00:00:00Z] [error] provider openai failed for key sk-proj-abcdef1234567890 (401)";
    const out = redactSecrets(line);
    expect(out).not.toContain("sk-proj-abcdef1234567890");
    expect(out).toContain("provider openai failed for key");
    expect(out).toContain("(401)");
  });

  it("masks Google keys", () => {
    const out = redactSecrets("key AIzaSyFAKE0000000000000000000000000000FAKE loaded");
    expect(out).not.toContain("AIzaSyFAKE0000000000000000000000000000FAKE");
  });

  it("masks z.ai style 32-hex.secret keys", () => {
    const k = "0f1e2d3c4b5a69788796a5b4c3d2e1f0.FakeSecretForTests0";
    const out = redactSecrets(`auth using ${k} ok`);
    expect(out).not.toContain(k);
  });

  it("masks bearer tokens and authorization headers in any casing", () => {
    expect(redactSecrets("Authorization: Bearer abcdefghijklmnop1234")).not.toContain("abcdefghijklmnop1234");
    expect(redactSecrets("x-api-key=SUPERSECRETVALUE123")).not.toContain("SUPERSECRETVALUE123");
  });

  it("masks JWTs", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    expect(redactSecrets(`token ${jwt} used`)).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  });

  it("leaves ordinary lines untouched", () => {
    const line = "[12:00:01] [info] [Webhook] Port 3900 (source: config)";
    expect(redactSecrets(line)).toBe(line);
  });

  it("is safe on empty / non-string input", () => {
    expect(redactSecrets("")).toBe("");
    expect(redactSecrets(null)).toBe(null);
  });

  it("containsSecretShape agrees with the redactor (no silent pass)", () => {
    expect(containsSecretShape("key sk-proj-abcdef1234567890")).toBe(true);
    expect(containsSecretShape("nothing here")).toBe(false);
  });

  it("copy-logs actually calls the redactor", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/ipc/workspace-handlers.js"), "utf8");
    // anchor on the HANDLER, not the first comment that mentions the name (a comment fooled this scan once already)
    const at = src.indexOf('ipcMain.handle("copy-logs"');
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 2500);
    expect(block).toContain("redactSecrets");
  });
});
