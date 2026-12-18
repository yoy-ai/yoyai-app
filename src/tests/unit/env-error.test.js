/**
 * env-error classifier tests — YOY SDK agent error-loop exemption (2026-09-25)
 *
 * Regression lock for the "agent stopped mid-task / stopped responding" bug:
 * the old inline _envOnly list covered only 7 signatures, so ENOSPC / EPIPE /
 * permission / ECONNREFUSED / DNS / SSH / Windows-shell failures counted as
 * model errors and tripped ERROR_LOOP_THRESHOLD mid-task.
 *
 * Style: Node assert + vitest globals (describe/it) — matches existing unit tests.
 */
const assert = require("assert");
const {
  isEnvironmentalError,
  errorSignature,
  resolveErrorLoopThreshold,
  DEFAULT_ERROR_LOOP_THRESHOLD,
  ENV_PATTERNS,
} = require("../../runtime/sdk/env-error");

describe("isEnvironmentalError", () => {
  describe("infrastructure failures ARE environmental (must be exempt)", () => {
    const cases = [
      ["disk full (ENOSPC)", "Error: ENOSPC: no space left on device"],
      ["no space left", "write failed: no space left on device"],
      ["broken pipe (EPIPE)", "Error: write EPIPE"],
      ["broken pipe phrase", "broken pipe"],
      ["permission denied", "bash: ./run.sh: Permission denied"],
      ["access is denied (win)", "Access is denied."],
      ["EACCES", "Error: EACCES: permission denied, open '/x'"],
      ["EPERM", "EPERM: operation not permitted"],
      ["ECONNREFUSED", "Error: connect ECONNREFUSED 127.0.0.1:443"],
      ["ECONNRESET", "read ECONNRESET"],
      ["ETIMEDOUT", "Error: connect ETIMEDOUT"],
      ["DNS ENOTFOUND", "getaddrinfo ENOTFOUND api.example.com"],
      ["EAI_AGAIN", "Error: getaddrinfo EAI_AGAIN"],
      ["network unreachable", "Error: ENETUNREACH"],
      ["socket hang up", "Error: socket hang up"],
      ["timed out", "Command timed out after 30000ms"],
      ["SSH kex", "kex_exchange_identification: read: Connection reset by peer"],
      ["SSH publickey", "Permission denied (publickey)."],
      ["host key verification", "host key verification failed."],
      ["win cmdlet not found", "'ffmpeg' is not recognized as the name of a cmdlet"],
      ["win cmd not found", "'pnpm' is not recognized as an internal or external command"],
      ["win path missing", "The system cannot find the path specified."],
      ["read-only fs", "Error: EROFS: read-only file system"],
      ["resource busy", "Error: EBUSY: resource busy or locked"],
      ["guard block", "[SOURCE PROTECTION] write blocked"],
      ["protected zone", "Path is in a PROTECTED ZONE"],
      ["too many open files", "Error: EMFILE: too many open files"],
    ];

    for (const [name, str] of cases) {
      it(`classifies "${name}" as environmental`, () => {
        assert.strictEqual(isEnvironmentalError(str), true, name);
      });
    }

    it("accepts a tool-result object ({ error })", () => {
      assert.strictEqual(isEnvironmentalError({ error: "Error: write EPIPE" }), true);
    });

    it("accepts a tool-result object ({ content })", () => {
      assert.strictEqual(isEnvironmentalError({ content: "no space left on device" }), true);
    });
  });

  describe("model faults are NOT environmental (must still count)", () => {
    const cases = [
      ["unknown tool", "Unknown tool: florp"],
      ["validation error", 'Validation failed: missing required field "path"'],
      ["bad args", "Invalid argument: expected string, got number"],
      ["generic not found", "not found"],
      ["empty", ""],
    ];
    for (const [name, str] of cases) {
      it(`does NOT exempt "${name}"`, () => {
        assert.strictEqual(isEnvironmentalError(str), false, name);
      });
    }

    it("returns false for null / undefined", () => {
      assert.strictEqual(isEnvironmentalError(null), false);
      assert.strictEqual(isEnvironmentalError(undefined), false);
    });
  });

  it("pattern list is non-empty and lowercase", () => {
    assert.ok(ENV_PATTERNS.length > 20, "expected >20 patterns");
    for (const p of ENV_PATTERNS) assert.strictEqual(p, p.toLowerCase());
  });
});

describe("errorSignature (signature-aware loop guard — 2026-09-25)", () => {
  const res = (o) => ({ result: o });
  const call = (n) => ({ toolName: n });

  it("empty / no tool results -> empty string", () => {
    assert.strictEqual(errorSignature([], []), "");
    assert.strictEqual(errorSignature(null, []), "");
  });

  it("SAME tool + SAME error with different paths/digits collapse to ONE signature", () => {
    const a = errorSignature(
      [res({ success: false, error: "ENOENT: no such file '/a/one.txt'" })],
      [call("read_file")],
    );
    const b = errorSignature(
      [res({ success: false, error: "ENOENT: no such file '/b/two.txt'" })],
      [call("read_file")],
    );
    assert.strictEqual(a, b, "cosmetically-different same-kind failures must match");
  });

  it("DIFFERENT tool -> different signature (exploration, not a stuck loop)", () => {
    const a = errorSignature([res({ success: false, error: "ENOENT: boom" })], [call("read_file")]);
    const b = errorSignature([res({ success: false, error: "ENOENT: boom" })], [call("write_file")]);
    assert.notStrictEqual(a, b);
  });

  it("DIFFERENT error text -> different signature", () => {
    const a = errorSignature([res({ success: false, error: "ENOENT: no such file" })], [call("read_file")]);
    const b = errorSignature([res({ success: false, error: "Unknown tool: frobnicate" })], [call("read_file")]);
    assert.notStrictEqual(a, b);
  });

  it("order-independent (multi-tool steps sorted)", () => {
    const a = errorSignature(
      [res({ success: false, error: "ENOENT: x" }), res({ success: false, error: "boom" })],
      [call("read_file"), call("shell_exec")],
    );
    const b = errorSignature(
      [res({ success: false, error: "boom" }), res({ success: false, error: "ENOENT: x" })],
      [call("shell_exec"), call("read_file")],
    );
    assert.strictEqual(a, b);
  });

  it("digits in error text are normalised (retry #1..#9 = same signature)", () => {
    const a = errorSignature(
      [res({ success: false, error: "Command failed with exit code 1 (attempt 1)" })],
      [call("shell_exec")],
    );
    const b = errorSignature(
      [res({ success: false, error: "Command failed with exit code 7 (attempt 9)" })],
      [call("shell_exec")],
    );
    assert.strictEqual(a, b);
  });

  it("falls back to r.toolName when toolCalls is absent", () => {
    const a = errorSignature([{ toolName: "shell_exec", result: { success: false, error: "boom" } }], []);
    assert.ok(a.includes("shell_exec"));
  });
});

describe("resolveErrorLoopThreshold", () => {
  it("defaults to 8 when nothing configured", () => {
    assert.strictEqual(resolveErrorLoopThreshold(undefined, {}), DEFAULT_ERROR_LOOP_THRESHOLD);
    assert.strictEqual(resolveErrorLoopThreshold({}, {}), 8);
  });

  it("honours the environment variable first", () => {
    assert.strictEqual(resolveErrorLoopThreshold({ errorLoopThreshold: 20 }, { YOY_ERROR_LOOP_THRESHOLD: "12" }), 12);
  });

  it("falls back to config.advanced.automation.errorLoopThreshold", () => {
    const cfg = { advanced: { automation: { errorLoopThreshold: 15 } } };
    assert.strictEqual(resolveErrorLoopThreshold(cfg, {}), 15);
  });

  it("falls back to flat config.errorLoopThreshold", () => {
    assert.strictEqual(resolveErrorLoopThreshold({ errorLoopThreshold: 10 }, {}), 10);
  });

  it("respects precedence: env over nested over flat", () => {
    const cfg = { advanced: { automation: { errorLoopThreshold: 15 } }, errorLoopThreshold: 10 };
    assert.strictEqual(resolveErrorLoopThreshold(cfg, { YOY_ERROR_LOOP_THRESHOLD: "20" }), 20);
    assert.strictEqual(resolveErrorLoopThreshold(cfg, {}), 15);
  });

  it("clamps below minimum (3)", () => {
    assert.strictEqual(resolveErrorLoopThreshold({ errorLoopThreshold: 1 }, {}), 3);
    assert.strictEqual(resolveErrorLoopThreshold({ errorLoopThreshold: -5 }, {}), 3);
  });

  it("clamps above maximum (100)", () => {
    assert.strictEqual(resolveErrorLoopThreshold({ errorLoopThreshold: 9999 }, {}), 100);
  });

  it("ignores invalid values and never throws", () => {
    assert.strictEqual(resolveErrorLoopThreshold({ errorLoopThreshold: "abc" }, {}), 8);
    assert.strictEqual(resolveErrorLoopThreshold({ errorLoopThreshold: {} }, {}), 8);
    assert.strictEqual(resolveErrorLoopThreshold(null, null), 8);
  });

  it("accepts string numbers from env", () => {
    assert.strictEqual(resolveErrorLoopThreshold(undefined, { YOY_ERROR_LOOP_THRESHOLD: " 9 " }), 9);
  });
});
