/**
 * W1110-A52 pins — a11y-tools.js silent-catch comment-only sentinel alignment
 * Lane: fix/a11y-tools-silent-catch-w1110  (base main 6632d94b4)
 * Nature: ZERO behaviour change. 4 catches were intentional degrade-and-continue
 * but lacked auditor vocabulary. Pins lock the sentinels AND the behaviours.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const SRC = path.resolve(__dirname, "../../tool-handlers/a11y-tools.js");
const src = fs.readFileSync(SRC, "utf8");
const REPO = path.resolve(__dirname, "../../..");

describe("W1110-A52 a11y-tools silent-catch pins", () => {
  test("A52-1 four sentinel comments present (anti-neutering)", () => {
    const mustContain = [
      "optional: logger module unavailable — console fallback is the expected degrade for this mixin",
      "optional: runtime/paths module unavailable — null resolver triggers per-call path fallbacks",
      "optional: unreadable/corrupt config — null key is a valid answer, callers handle absence",
      "expected: probe findElement failure means the ref is stale — surfaced via the stale-ref error return below",
    ];
    for (const s of mustContain) expect(src).toContain(s);
  });

  test("A52-2 census-zero for this file (no bare/silent catches remain)", () => {
    const out = execFileSync("node", [path.join(REPO, "scripts/audit-silent-catch.cjs")], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 120000,
    });
    expect(out).not.toMatch(/a11y-tools\.js:\d+/);
  });

  test("A52-3 _getOpenAIKey returns null on corrupt config (behaviour preserved)", () => {
    const { applyA11yMixin } = require(SRC);
    class TE {}
    applyA11yMixin(TE);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a52-"));
    fs.mkdirSync(path.join(dir, "system"), { recursive: true });
    const cfg = path.join(dir, "system", "config.json"); // getPath("config") = <dataDir>/system/config.json
    fs.writeFileSync(cfg, "{corrupt json!!", "utf8");
    const te = new TE();
    te.dataDir = dir;
    // corrupt config must NOT throw — null is the contract
    expect(te._getOpenAIKey()).toBeNull();
    // absent config also null
    fs.unlinkSync(cfg);
    expect(te._getOpenAIKey()).toBeNull();
    // valid config returns key
    fs.writeFileSync(cfg, JSON.stringify({ openaiApiKey: "sk-test-52" }), "utf8");
    expect(te._getOpenAIKey()).toBe("sk-test-52");
  });

  test("A52-4 syntax floor — file parses", () => {
    execFileSync("node", ["--check", SRC], { timeout: 120000, stdio: "pipe" });
  });
});
