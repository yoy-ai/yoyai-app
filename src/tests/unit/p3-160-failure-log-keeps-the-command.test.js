/**
 * [P3-160 2026-11-01] The failure log kept 200 chars of every command — 92% of
 * the only evidence a shell failure has — and the cut looked like content.
 *
 * Measured on the fleet failure logs (327 dedup rows, 2026-10-31T18:30Z..
 * 2026-11-01T05:30Z, five machines):
 *
 *   the two biggest failure classes are shell ones — 66 script-error, 32 timeout,
 *   26 SHELL SYNTAX GUARD — and for all three the `command` string IS the evidence
 *   args were stored as  `command.slice(0, 200) + "…"` + `_origLen`
 *   worst observed       2,596-byte command → 201 chars kept, 2,396 dropped
 *
 * Two consequences, both observed in this optimization loop itself:
 *   1. The stored text ends MID-TOKEN (`.../tmp/pm_bsm.xml…`), so a reader (or a
 *      script) sees a command that stops there, not one that was cut. P3-159's
 *      "next item" note and the scan-coverage count both reasoned off those
 *      prefixes and drew the wrong conclusion about what the agent sent.
 *   2. The dropped tail is where the diagnosis lives: the failing grep pattern,
 *      the `| head` stage, the heredoc body.
 *
 * The fix keeps the 500-char packet budget, but lets the diagnosis-carrying keys
 * (`command`, `path`, …) use the row's budget, and makes any remaining cut say so
 * in-band. Callers that pass no budget behave exactly as before.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { _safeStringify } = require(path.join(ROOT, "src/tools/failure-patterns.js"));

// ── Real row, reconstructed to the recorded SHAPE (5 stages, diagnosis in tail) ──
// GraceRoy 2026-10-31T20:29:09.211Z, `SHELL SYNTAX GUARD`, stored args
// `_origLen: 2596` with the command cut at 201 chars:
//   {"command":"echo \"=== 1. FULL BLOG SITEMAP LOCS ===\"\ncurl -s -A \"Mozilla/5.0\" …
//    …grep -o '<loc>[^<]*</loc>' /tmp/pm_bsm.xml…
//   ,"reason":"Fix GraphQL query syntax, …","timeout":120,"_truncated":true,"_origLen":2596}
const GRACE_COMMAND = [
  'echo "=== 1. FULL BLOG SITEMAP LOCS ==="',
  'curl -s -A "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" "https://puremarble.com.au/sitemap_blogs_1.xml" -o /tmp/pm_bsm.xml -w "HTTP %{http_code}\\n"',
  "grep -o '<loc>[^<]*</loc>' /tmp/pm_bsm.xml | head -40",
  "echo",
  'echo "=== 2. KO ARTICLE VIA ADMIN API ==="',
  'curl -s -H "X-Shopify-Access-Token: $TOK" "https://pure-marble-store.myshopify.com/admin/api/2024-10/graphql.json" -d \'{"query":"{ article(id: \\"gid://shopify/Article/634902216960\\") { title handle body } }"}\' -o /tmp/pm_ko_api.json',
  "python3 - <<'EOF'",
  "import json",
  "d = json.load(open('/tmp/pm_ko_api.json'))",
  "art = d.get('data', {}).get('article') or {}",
  "print('TITLE:', art.get('title'))",
  "print('HANDLE:', art.get('handle'))",
  "print('BODY HEAD:', (art.get('body') or '')[:120].replace(chr(10), ' '))",
  "EOF",
  "echo",
  'echo "=== 3. LIVE KO ARTICLE ==="',
  "curl -s -o /tmp/pm_ko_live.html -w \"HTTP %{http_code}\\n\" \"https://puremarble.com.au/blogs/news/\"$(python3 -c \"import json;print(json.load(open('/tmp/pm_ko_api.json'))['data']['article']['handle'])\")",
  "grep -o '<title>[^<]*</title>' /tmp/pm_ko_live.html | head -2",
  "echo",
  'echo "=== 4. TRANSLATED VARIANT (ko) ==="',
  'curl -s -A "Mozilla/5.0" "https://puremarble.com.au/ko/blogs/news" -o /tmp/pm_ko_index.html -w "HTTP %{http_code}\\n"',
  'grep -o \'href="/ko/blogs/news/[^"]*"\' /tmp/pm_ko_index.html | sort -u | head -12',
  "echo",
  'echo "=== 5. SITEMAP TAG SANITY (why the query failed) ==="',
  "grep -c '<loc>' /tmp/pm_bsm.xml || true",
  "head -c 200 /tmp/pm_bsm.xml",
  "echo done",
].join("\n");
const GRACE_ARGS = {
  command: GRACE_COMMAND,
  reason:
    "Fix GraphQL query syntax, prove ko title is registered via API, then check live ko article page with real handle",
  timeout: 120,
};

function roundTrip(args, maxLen) {
  const s = maxLen === undefined ? _safeStringify(args) : _safeStringify(args, maxLen);
  let parsed;
  expect(() => {
    parsed = JSON.parse(s);
  }).not.toThrow();
  return { s, parsed };
}

describe("P3-160 the real 2,596-byte row survives intact in the log", () => {
  it("fixture is well past the 200-char cut that used to apply", () => {
    // Reconstructed, not byte-identical: the recorded row was 2,596 bytes of the
    // same five-stage probe. What matters for the regression is that the command
    // is an order of magnitude past the old 200-char tier, with its diagnosis in
    // the tail (not the head).
    expect(GRACE_COMMAND.length).toBeGreaterThan(1200);
  });

  it("row budget keeps every byte of the command", () => {
    const { s, parsed } = roundTrip(GRACE_ARGS, 6000);
    expect(s.length).toBeLessThanOrEqual(6000);
    expect(parsed.command).toBe(GRACE_COMMAND); // byte-for-byte, not "starts with"
    expect(parsed._truncated).toBeUndefined();
    expect(parsed._origLen).toBeUndefined();
    expect(parsed.reason).toBe(GRACE_ARGS.reason);
    expect(parsed.timeout).toBe(120);
  });

  it("the diagnosis in the dropped tail is now readable (pattern + last stage)", () => {
    const { parsed } = roundTrip(GRACE_ARGS, 6000);
    expect(parsed.command).toContain("grep -o '<loc>[^<]*</loc>'");
    expect(parsed.command).toContain("graphql.json");
    expect(parsed.command.trimEnd().endsWith("echo done")).toBe(true);
  });

  it("old behaviour is unchanged for callers that pass no budget (pattern store)", () => {
    const { s, parsed } = roundTrip(GRACE_ARGS);
    expect(s.length).toBeLessThanOrEqual(500);
    expect(parsed._truncated).toBe(true);
    expect(parsed.command.length).toBeLessThan(GRACE_COMMAND.length);
    expect(parsed.command).toMatch(/cut by failure-logger⟫$/);
  });
});

describe("P3-160 a cut that cannot be avoided still says so in-band", () => {
  it("40KB command: valid JSON, budget respected, keys intact, marker names the loss", () => {
    const huge = "x".repeat(40000);
    const origLen = JSON.stringify({ command: huge, reason: "r", timeout: 600 }).length;
    const { s, parsed } = roundTrip({ command: huge, reason: "r", timeout: 600 }, 6000);
    expect(s.length).toBeLessThanOrEqual(6000);
    expect(parsed._truncated).toBe(true);
    expect(parsed._origLen).toBe(origLen);
    expect(parsed.command.startsWith("xxx")).toBe(true);
    // The marker is not a bare "…": it states how many bytes went missing.
    expect(parsed.command).toMatch(/⟪\+\d+B cut by failure-logger⟫$/);
    expect(parsed.reason).toBe("r");
    expect(parsed.timeout).toBe(600);
  });

  it("priority keys shrink in steps instead of dropping out entirely", () => {
    // 5,900-byte command + a long reason: the first attempt overflows the row
    // budget, so the loop must give up bytes — never the whole command.
    const cmd = "y".repeat(5900);
    const { parsed } = roundTrip({ command: cmd, reason: "z".repeat(900) }, 6000);
    expect(parsed.command.length).toBeGreaterThan(2000); // not the keys-only floor
    expect(parsed.command.startsWith("yyy")).toBe(true);
  });

  it("non-priority strings are still cut at the small tier", () => {
    const { parsed } = roundTrip({ command: "ls", reason: "q".repeat(9000) }, 6000);
    expect(parsed.command).toBe("ls");
    expect(parsed.reason.length).toBeLessThan(400);
  });
});

describe("P3-160 the row written to failure-log.jsonl carries the whole command", () => {
  it("captureFailurePacket stores the command verbatim and flags nothing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3160-"));
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dir;
    try {
      delete require.cache[require.resolve(path.join(ROOT, "src/tool-telemetry.js"))];
      const fresh = require(path.join(ROOT, "src/tool-telemetry.js"));
      fresh.captureFailurePacket(
        "shell_exec",
        GRACE_ARGS,
        { success: false, error: "SHELL SYNTAX GUARD: NOTHING RAN — test fixture" },
        211,
      );
      const log = path.join(dir, "system", "failure-log.jsonl");
      const rawLine = fs.readFileSync(log, "utf8").trim();
      expect(rawLine.split("\n").length).toBe(1); // one row, one line
      const row = JSON.parse(rawLine);
      const args = JSON.parse(row.args);
      expect(args.command).toBe(GRACE_COMMAND); // the post-mortem is readable
      expect(row.argsTruncated).toBeUndefined(); // and nothing pretends it was cut
      expect(row.args.length).toBeLessThanOrEqual(6000);
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an over-budget command is flagged argsTruncated:true so audits need no regex", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3160b-"));
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dir;
    try {
      delete require.cache[require.resolve(path.join(ROOT, "src/tool-telemetry.js"))];
      const fresh = require(path.join(ROOT, "src/tool-telemetry.js"));
      fresh.captureFailurePacket("shell_exec", { command: "w".repeat(30000) }, { success: false, error: "boom" }, 5);
      const row = JSON.parse(fs.readFileSync(path.join(dir, "system", "failure-log.jsonl"), "utf8").trim());
      expect(row.argsTruncated).toBe(true);
      const args = JSON.parse(row.args);
      expect(args._truncated).toBe(true);
      expect(args.command).toMatch(/cut by failure-logger⟫$/);
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the pattern store still gets the small form (search_failures is not re-sized)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3160c-"));
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dir;
    try {
      // Fresh module graph so the pattern store binds this data dir.
      for (const m of ["src/tool-telemetry.js", "src/tools/failure-patterns.js"]) {
        delete require.cache[require.resolve(path.join(ROOT, m))];
      }
      const fp = require(path.join(ROOT, "src/tools/failure-patterns.js"));
      const fresh = require(path.join(ROOT, "src/tool-telemetry.js"));
      fresh.captureFailurePacket("shell_exec", GRACE_ARGS, { success: false, error: "boom-3160c" }, 5);
      const found = fp.search("boom-3160c");
      expect(found.matchCount).toBeGreaterThan(0);
      expect(found.patterns[0].args.length).toBeLessThanOrEqual(600);
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
