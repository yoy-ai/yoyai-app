/**
 * Tool Result Offloader — Unit / E2E tests
 *
 * Covers the P0 bounded-artifact work (OpenHuman deep-dive, Part E):
 *   - per-result preview ceiling
 *   - per-turn aggregate preview budget with a hard floor
 *   - read-back envelope that can never be clipped away
 *   - scrub-before-persist (no credential reaches the file or the preview)
 *   - bounded paged read-back
 *
 * These tests previously did not exist: the P0 change was committed and
 * described as verified, but nothing in the suite exercised it.
 */

const { describe, it, expect, beforeEach, afterAll } = global;
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const offloader = require("../../runtime/sdk/tool-result-offloader");
const { scrubSecrets, scrub, containsSecret } = require("../../runtime/sdk/secret-scrubber");

const {
  offload,
  retrieve,
  retrievePaged,
  resetTurnBudget,
  cleanup,
  getStats,
  estimateTokens,
  getThreshold,
  OFFLOAD_DIR,
  PREVIEW_MAX,
  PREVIEW_BUDGET,
  PREVIEW_FLOOR,
} = offloader;

// ── Fixtures ──────────────────────────────────────────────────────────────────

const OPENAI_KEY = "sk-" + "a1B2c3D4e5F6g7H8i9J0k1L2"; // 24 chars after sk-
const AWS_KEY = "AKIAIOSFODNN7EXAMPLE"; // AKIA + 16
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const BEARER = "Bearer " + "t0ken_".repeat(6);
const GITHUB_TOKEN = "ghp_" + "z".repeat(30);
const GOOGLE_KEY = "AIza" + "x".repeat(35);
const SLACK_TOKEN = "xoxb-123456789012-abcdefghijklmn";
const PASSWORD_LINE = "password = hunter2secret";

const rawSecretBlob = [
  "=== tool output ===",
  "openai_key: " + OPENAI_KEY,
  "aws: " + AWS_KEY,
  "jwt: " + JWT,
  "auth: " + BEARER,
  "github: " + GITHUB_TOKEN,
  "google: " + GOOGLE_KEY,
  "slack: " + SLACK_TOKEN,
  PASSWORD_LINE,
  "=== end ===",
].join("\n");

const trackIds = [];

function bigText(chars) {
  // Deterministic filler: no accidental secret-shaped substrings.
  return "lorem-ipsum ".repeat(Math.ceil(chars / 12)).slice(0, chars);
}

function readOffloadFile(id) {
  return fs.readFileSync(path.join(OFFLOAD_DIR, "offload_" + id + ".json"), "utf-8");
}

afterAll(() => {
  // Remove every artefact this suite created so tmp does not accumulate.
  for (const id of trackIds) {
    try {
      fs.unlinkSync(path.join(OFFLOAD_DIR, "offload_" + id + ".json"));
    } catch (err) {
      // [debt 2026-11-14] was silent — a failed artefact cleanup left an
      // orphan offload_*.json in tmp with no trace. One bounded line, no retry.
      console.error(
        "[tool-result-offloader] tmp cleanup failed for " +
          id +
          ": " +
          String((err && err.message) || err).slice(0, 200),
      );
    }
  }
});

beforeEach(() => {
  resetTurnBudget();
});

// ── Threshold / no-op path ────────────────────────────────────────────────────

describe("offloader — pass-through", () => {
  it("does not offload a result below the threshold", () => {
    const small = "just a small result";
    const out = offload("shell_exec", small, 1000);
    expect(out.offloaded).toBe(false);
    expect(out.result).toBe(small);
  });

  it("offloads a result at or above the threshold", () => {
    const out = offload("shell_exec", bigText(4000), 500);
    expect(out.offloaded).toBe(true);
    trackIds.push(out.offloadId);
    expect(typeof out.offloadId).toBe("string");
    expect(out.result).toContain("[PACKED OFFLOADED");
    expect(out.result).toContain('offloadId="' + out.offloadId + '"');
  });

  it("serialises non-string results instead of throwing", () => {
    const arr = new Array(600).fill({ step: "ok", note: "some longer detail here" });
    const out = offload("some_tool", arr, 500);
    expect(out.offloaded).toBe(true);
    trackIds.push(out.offloadId);
    const file = readOffloadFile(out.offloadId);
    expect(file.startsWith("[")).toBe(true); // JSON array persisted
  });
});

// ── Per-result preview ceiling ────────────────────────────────────────────────

describe("offloader — per-result preview ceiling", () => {
  it("caps a single preview at PREVIEW_MAX", () => {
    const out = offload("shell_exec", bigText(20000), 500);
    trackIds.push(out.offloadId);
    expect(out.result).toContain("Preview (first " + PREVIEW_MAX + " chars):");
  });

  it("still stores the FULL content on disk (zero information loss)", () => {
    const body = bigText(20000);
    const out = offload("shell_exec", body, 500);
    trackIds.push(out.offloadId);
    expect(readOffloadFile(out.offloadId)).toHaveLength(body.length);
  });
});

// ── Per-turn aggregate budget ─────────────────────────────────────────────────

describe("offloader — per-turn aggregate preview budget", () => {
  it("spends the budget at full size, then collapses to the floor", () => {
    const fullCeiling = Math.floor(PREVIEW_BUDGET / PREVIEW_MAX); // 20
    const seen = [];

    for (let i = 0; i < fullCeiling; i++) {
      const out = offload("t" + i, bigText(3000), 200);
      trackIds.push(out.offloadId);
      seen.push(out.result);
    }
    // Budget is now exactly spent.
    for (let i = 0; i < 5; i++) {
      const out = offload("t_after_" + i, bigText(3000), 200);
      trackIds.push(out.offloadId);
      seen.push(out.result);
    }

    for (let i = 0; i < fullCeiling; i++) {
      expect(seen[i]).toContain("Preview (first " + PREVIEW_MAX + " chars):");
    }
    for (let i = fullCeiling; i < seen.length; i++) {
      expect(seen[i]).toContain("Preview (first " + PREVIEW_FLOOR + " chars):");
    }
  });

  it("never starves a result below the floor, however many results arrive", () => {
    for (let i = 0; i < 60; i++) {
      const out = offload("t" + i, bigText(3000), 200);
      trackIds.push(out.offloadId);
      // Whatever the budget maths say, every result keeps a usable preview.
      expect(out.result).toContain("Preview (first ");
      const afterHeader = out.result.split("chars):\n")[1] || "";
      expect(afterHeader.length).toBeGreaterThanOrEqual(PREVIEW_FLOOR);
    }
  });

  it("the read-back envelope survives an exhausted budget", () => {
    for (let i = 0; i < 40; i++) {
      const out = offload("t" + i, bigText(3000), 200);
      trackIds.push(out.offloadId);
      // The pointer is the only route back to the artefact — it must never go.
      expect(out.result).toContain("[PACKED OFFLOADED");
      expect(out.result).toContain("read_offloaded_result");
      expect(out.result).toContain('offloadId="' + out.offloadId + '"');
      expect(out.result.indexOf("read_offloaded_result")).toBeGreaterThan(0);
    }
  });

  it("resetTurnBudget() restores the full ceiling on the next turn", () => {
    for (let i = 0; i < 40; i++) offload("t" + i, bigText(3000), 200);

    resetTurnBudget();

    const out = offload("fresh_turn", bigText(3000), 200);
    trackIds.push(out.offloadId);
    expect(out.result).toContain("Preview (first " + PREVIEW_MAX + " chars):");
  });
});

// ── Scrub before persist ──────────────────────────────────────────────────────

describe("offloader — I/O failures remain fail-open but are observable", () => {
  it("returns the original result and logs when the offload write fails", () => {
    const originalWrite = fs.writeFileSync;
    const originalWarn = console.warn;
    const warnings = [];
    fs.writeFileSync = () => {
      throw new Error("EIO test write failure");
    };
    const logger = require("../../runtime/logger.js");
    const originalLoggerWarn = logger.warn;
    logger.warn = (...args) => warnings.push(args.join(" "));
    try {
      const original = bigText(3000);
      const out = offload("shell_exec", original, 100);
      expect(out).toEqual({ offloaded: false, result: original });
      expect(warnings.some((line) => line.includes("offload write failed"))).toBe(true);
    } finally {
      fs.writeFileSync = originalWrite;
      logger.warn = originalLoggerWarn;
      console.warn = originalWarn;
    }
  });

  it("returns a read error and logs when the offloaded file disappears", () => {
    const original = bigText(3000);
    const out = offload("shell_exec", original, 100);
    trackIds.push(out.offloadId);
    const filePath = path.join(OFFLOAD_DIR, "offload_" + out.offloadId + ".json");
    fs.unlinkSync(filePath);
    // The registry still owns the missing entry; cleanup must not try to unlink it again.
    trackIds.pop();
    const originalWarn = console.warn;
    const warnings = [];
    const logger = require("../../runtime/logger.js");
    const originalLoggerWarn = logger.warn;
    logger.warn = (...args) => warnings.push(args.join(" "));
    try {
      const result = retrieve(out.offloadId);
      expect(result.error).toContain("Could not read offloaded file");
      expect(warnings.some((line) => line.includes("read failed"))).toBe(true);
    } finally {
      logger.warn = originalLoggerWarn;
      console.warn = originalWarn;
    }
  });
});

describe("offloader — scrub before persist", () => {
  it("no recognised credential reaches the file on disk", () => {
    const out = offload("shell_exec", rawSecretBlob + "\n" + bigText(3000), 100);
    trackIds.push(out.offloadId);

    const file = readOffloadFile(out.offloadId);
    for (const secret of [OPENAI_KEY, AWS_KEY, JWT, GITHUB_TOKEN, GOOGLE_KEY, SLACK_TOKEN, "hunter2secret"]) {
      expect(file).not.toContain(secret);
    }
    expect(file).toContain("[REDACTED:");
  });

  it("no recognised credential reaches the preview that re-enters the prompt", () => {
    const out = offload("shell_exec", rawSecretBlob + "\n" + bigText(3000), 100);
    trackIds.push(out.offloadId);

    for (const secret of [OPENAI_KEY, AWS_KEY, "hunter2secret"]) {
      expect(out.result).not.toContain(secret);
    }
  });

  it("reports how many secrets were removed, in the pointer and the return value", () => {
    const out = offload("shell_exec", rawSecretBlob + "\n" + bigText(3000), 100);
    trackIds.push(out.offloadId);

    expect(out.redactions).toBeGreaterThanOrEqual(7);
    expect(out.result).toContain("[REDACTED: " + out.redactions + " secret(s) removed before persist]");
  });

  it("leaves clean output byte-for-byte untouched", () => {
    const clean = "function add(a, b) {\n  return a + b;\n}\n" + bigText(3000);
    const out = offload("shell_exec", clean, 100);
    trackIds.push(out.offloadId);

    expect(out.redactions).toBe(0);
    expect(out.result).not.toContain("[REDACTED:");
    expect(readOffloadFile(out.offloadId)).toBe(clean);
  });

  it("counts redactions in getStats()", () => {
    const before = getStats().redactedSecrets;
    const out = offload("shell_exec", rawSecretBlob + "\n" + bigText(3000), 100);
    trackIds.push(out.offloadId);
    expect(getStats().redactedSecrets).toBe(before + out.redactions);
  });
});

// ── Read-back ─────────────────────────────────────────────────────────────────

describe("offloader — bounded read-back", () => {
  it("retrievePaged returns a bounded slice and a next offset", () => {
    const out = offload("shell_exec", bigText(30000), 200);
    trackIds.push(out.offloadId);

    const page = retrievePaged(out.offloadId, 0, 1000);
    expect(page.charsReturned).toBe(1000);
    expect(page.totalChars).toBe(30000);
    expect(page.hasMore).toBe(true);
    expect(page.nextOffset).toBe(1000);
    expect(page.content).toHaveLength(1000);
  });

  it("caps maxChars at 24000 no matter what the caller asks for", () => {
    const out = offload("shell_exec", bigText(40000), 200);
    trackIds.push(out.offloadId);
    const page = retrievePaged(out.offloadId, 0, 999999);
    expect(page.charsReturned).toBeLessThanOrEqual(24000);
  });

  it("walks the whole artefact without gaps or repeats", () => {
    const body = bigText(25000);
    const out = offload("shell_exec", body, 200);
    trackIds.push(out.offloadId);

    let offset = 0;
    let rebuilt = "";
    for (let guard = 0; guard < 10; guard++) {
      const page = retrievePaged(out.offloadId, offset, 10000);
      rebuilt += page.content;
      if (!page.hasMore) break;
      offset = page.nextOffset;
    }
    expect(rebuilt).toBe(body);
  });

  it("retrieve returns the full artefact", () => {
    const out = offload("shell_exec", bigText(12000), 200);
    trackIds.push(out.offloadId);
    const full = retrieve(out.offloadId);
    expect(full.content).toHaveLength(12000);
    expect(full.toolName).toBe("shell_exec");
  });

  it("reports a clear error for an unknown offload id", () => {
    expect(retrieve("deadbeefdeadbeef").error).toMatch(/not found/);
    expect(retrievePaged("deadbeefdeadbeef").error).toMatch(/not found/);
  });
});

// ── Maintenance helpers ───────────────────────────────────────────────────────

describe("offloader — maintenance", () => {
  it("cleanup(maxAge=0) removes tracked artefacts", async () => {
    const out = offload("shell_exec", bigText(4000), 200);
    const filePath = path.join(OFFLOAD_DIR, "offload_" + out.offloadId + ".json");
    expect(fs.existsSync(filePath)).toBe(true);

    // Age is measured in whole ms; give the artefact an age to be purged.
    await new Promise((r) => setTimeout(r, 5));
    cleanup(0);

    expect(fs.existsSync(filePath)).toBe(false);
    expect(retrieve(out.offloadId).error).toMatch(/not found/);
  });

  it("cleanup() treats an ABSENT max age as the 1-hour default", () => {
    const out = offload("shell_exec", bigText(4000), 200);
    const filePath = path.join(OFFLOAD_DIR, "offload_" + out.offloadId + ".json");
    trackIds.push(out.offloadId);

    cleanup(); // no argument — must NOT purge a fresh artefact

    expect(fs.existsSync(filePath)).toBe(true);
  });

  it("estimateTokens approximates 5 chars per token [R09-live calibrated]", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcde")).toBe(1);
    expect(estimateTokens("a".repeat(400))).toBe(80); // ceil(400/5), GLM-measured
  });

  it("getThreshold maps context pressure to a budget", () => {
    expect(getThreshold("red")).toBe(250);
    expect(getThreshold("orange")).toBe(500);
    expect(getThreshold("yellow")).toBe(1000);
    expect(getThreshold("green", 4000)).toBe(4000);
    expect(getThreshold("green")).toBe(1500);
  });
});

// ── The scrubber itself ───────────────────────────────────────────────────────

describe("secret-scrubber", () => {
  const cases = [
    ["openai/deepseek style key", OPENAI_KEY, "api-key"],
    ["anthropic key", "sk-ant-" + "b".repeat(40), "anthropic-key"],
    ["aws access key id", AWS_KEY, "aws-key-id"],
    ["google api key", GOOGLE_KEY, "google-key"],
    ["github token", GITHUB_TOKEN, "github-token"],
    ["slack token", SLACK_TOKEN, "slack-token"],
    ["stripe secret", "sk_live_" + "c".repeat(24), "stripe-key"],
    ["jwt", JWT, "jwt"],
    ["sendgrid", "SG." + "d".repeat(22) + "." + "e".repeat(22), "sendgrid-key"],
  ];

  for (const [label, sample, kind] of cases) {
    it("redacts " + label, () => {
      const r = scrubSecrets("prefix " + sample + " suffix");
      expect(r.text).not.toContain(sample);
      expect(r.text).toContain("[REDACTED:" + kind + "]");
      expect(r.redactions).toBe(1);
    });
  }

  it("redacts a Bearer header", () => {
    expect(scrub("Authorization: " + BEARER)).toContain("Bearer [REDACTED:bearer]");
    expect(containsSecret(BEARER)).toBe(true);
  });

  it("redacts credentials embedded in a URL", () => {
    const out = scrub("clone https://alice:s3cr3t@github.com/org/repo.git");
    expect(out).not.toContain("s3cr3t");
    expect(out).toContain("https://[REDACTED:credentials]@github.com");
  });

  it("redacts a PEM private key body", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nmore\n-----END RSA PRIVATE KEY-----";
    const out = scrub("key follows\n" + pem + "\ndone");
    expect(out).not.toContain("MIIEowIBAAKCAQEA");
    expect(out).toContain("[REDACTED:private-key]");
  });

  it("redacts named key/value assignments", () => {
    const out = scrub(PASSWORD_LINE);
    expect(out).not.toContain("hunter2secret");
    expect(out).toContain("password = [REDACTED:password]");
  });

  it("redacts a quoted assignment and keeps the quote style", () => {
    expect(scrub('apiKey: "3f9a1c7e2b"')).toContain('apiKey: "[REDACTED:apikey]"');
    expect(scrub("secret: '3f9a1c7e2b'")).toContain("secret: '[REDACTED:secret]'");
  });

  it("is idempotent — scrubbing twice changes nothing", () => {
    const once = scrub(rawSecretBlob);
    expect(scrub(once)).toBe(once);
  });

  it("does not mangle ordinary code and prose", () => {
    const clean = [
      "const token = getToken();",
      "if (password.length === 0) return;",
      "The token expired, please sign in again.",
      "api_key: $API_KEY_FROM_ENV",
      "See https://example.com/docs for details.",
      "secret = placeholder",
    ].join("\n");
    const r = scrubSecrets(clean);
    expect(r.redactions).toBe(0);
    expect(r.text).toBe(clean);
  });

  it("handles non-string input without throwing", () => {
    expect(scrubSecrets(null).redactions).toBe(0);
    expect(scrubSecrets(undefined).redactions).toBe(0);
    expect(scrubSecrets(12345).redactions).toBe(0);
    expect(scrubSecrets({}).redactions).toBe(0);
  });

  it("reports the kind breakdown", () => {
    const r = scrubSecrets(OPENAI_KEY + "\n" + AWS_KEY);
    expect(r.kinds["api-key"]).toBe(1);
    expect(r.kinds["aws-key-id"]).toBe(1);
    expect(r.redactions).toBe(2);
  });
});
