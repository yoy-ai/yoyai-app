/**
 * [P3-33 2026-10-27] failure-log `args` was cut mid-string → 31.5% of rows are
 * unparseable, and those are exactly the long commands you need for a post-mortem.
 *
 * Measured before the fix (1200 rows, 2026-10-24..27, all six agents, both
 * minis + local ~/YOY/*\/system/failure-log.jsonl):
 *
 *   rows                    1200
 *   args that fail JSON.parse 378  (31.5%)
 *   args length p50/p90/p99   308 / 501 / 501   ← nothing legitimately ends at 501
 *
 * Every 501-char row is `JSON.stringify(args).slice(0,500) + "…"`, i.e. an
 * unterminated string literal. `ingestPacket` stores the same string as
 * `lastArgs`, so failure-pattern keyword search was blind on that third too.
 *
 * The fix keeps the 500-char budget but re-serializes with the SHAPE intact:
 * keys survive, long strings are cut at a tier that fits, and the packet says
 * `_truncated: true` + `_origLen` so the loss is visible, not silent.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { _safeStringify } = require(path.join(ROOT, "src/tools/failure-patterns.js"));

// ── Real recorded rows (command text byte-for-byte from the fleet logs) ─────
// Eric 2026-10-24T08:02:39.440Z — heredoc script row, args stored as 501 chars
// (unterminated). The command below is that logged text with the "…" cut removed.
const ERIC_ARGS = {
  command:
    'cat > /tmp/hb_score.py << \'EOF\'\nimport os, json\nfor base in ["/root/OSWorld/results_v2_0","/root/OSWorld/results_v2_1","/root/OSWorld/results_v3_0","/root/OSWorld/results_v3_1"]:\n    n=0; s=0.0; dom={}\n    if not os.path.isdir(base):\n        print(base,"MISSING"); continue\n    for root,dirs,files in os.walk(base):\n        if "result.txt" in files:\n            try:\n                v=float(open(os.path.join(root,"result.txt")).read().strip())\n            except:',
  reason: "寫 hb_score.py 落遠端計分（4 個 results 目錄掃 result.txt）",
};

// David 2026-10-27T05:45:57.654Z — the `git add deploy/...` row that lost its
// command to truncation; the error it produced was "The following paths are
// ignored by one of your .gitignore files".
const DAVID_ARGS = {
  command:
    'cd /Users/andyliteco.com.au/YOY/source && export PATH=/opt/homebrew/bin:$PATH && git add deploy/chat-web/chat.js deploy/chat-web/index.html deploy/chat-web/sw.js deploy/chat-web/buildid.txt scripts/chat-link-rig/p9-live-invite-probe.js src/tests/unit/w219-blocked-storage-boot.test.js && git commit -q -m "fix(chat-link): [W219/P9] un-guarded module-level localStorage.setItem killed the whole chat.js boot on iOS blocked storage\n\nLive-measured with real Chrome + iPhone UA (scripts/ch',
  reason: "Stage only W219 files; deploy/ is gitignored",
};

function roundTrip(args) {
  const s = _safeStringify(args);
  expect(typeof s).toBe("string");
  // The whole point: a parser must accept it.
  let parsed;
  expect(() => {
    parsed = JSON.parse(s);
  }).not.toThrow();
  return { s, parsed };
}

describe("P3-33 oversize args stay parseable", () => {
  it("the real Eric row (was 501 chars, unterminated) now parses", () => {
    const raw = JSON.stringify(ERIC_ARGS);
    expect(raw.length).toBeGreaterThan(500); // guard: fixture is really oversize

    const { s, parsed } = roundTrip(ERIC_ARGS);
    expect(s.length).toBeLessThanOrEqual(500);
    // the argument NAMES survive — that is what classifies the failure
    expect(Object.keys(parsed)).toEqual(expect.arrayContaining(["command", "reason"]));
    // and enough of the command to identify it, not one mangled character
    expect(parsed.command.startsWith("cat > /tmp/hb_score.py << 'EOF'")).toBe(true);
    expect(parsed.command).toContain("import os, json");
    expect(parsed.command.length).toBeGreaterThan(60);
    // loss is explicit
    expect(parsed._truncated).toBe(true);
    expect(parsed._origLen).toBe(raw.length);
  });

  it("the real David row parses too, and is not degraded to a single string", () => {
    const raw = JSON.stringify(DAVID_ARGS);
    expect(raw.length).toBeGreaterThan(500);
    const { parsed } = roundTrip(DAVID_ARGS);
    expect(parsed.command.startsWith("cd /Users/andyliteco.com.au/YOY/source && export PATH=")).toBe(true);
    expect(parsed.command).toContain("deploy/chat-web/chat.js");
    expect(parsed.reason).toBeTruthy();
  });

  it("multi-byte (CJK) reasons do not blow the budget or the encoding", () => {
    const { s, parsed } = roundTrip(ERIC_ARGS);
    expect(s.length).toBeLessThanOrEqual(500);
    expect(parsed.reason).toContain("hb_score.py");
  });

  it("truncation is progressive: a 4000-char command still keeps a usable head", () => {
    const huge = { command: "echo " + "A".repeat(4000), reason: "long" };
    const { s, parsed } = roundTrip(huge);
    expect(s.length).toBeLessThanOrEqual(500);
    expect(parsed.command.startsWith("echo AAAA")).toBe(true);
    expect(parsed._truncated).toBe(true);
  });

  it("arrays keep their length signal instead of vanishing", () => {
    const args = { files: Array.from({ length: 200 }, (_, i) => `src/file-${i}.js`) };
    const { parsed } = roundTrip(args);
    expect(Array.isArray(parsed.files)).toBe(true);
    expect(parsed.files[0]).toBe("src/file-0.js");
    // last element tells you how much was dropped
    expect(String(parsed.files[parsed.files.length - 1])).toMatch(/more/);
  });
});

describe("P3-33 no behaviour change for the cases that already worked", () => {
  it("a small args object is byte-identical to plain JSON.stringify", () => {
    const args = { command: "ls -la", reason: "peek" };
    const s = _safeStringify(args);
    expect(s).toBe(JSON.stringify(args));
    expect(JSON.parse(s)._truncated).toBeUndefined();
  });

  it("exactly at the cap: no marker, no cut", () => {
    const args = { command: "x".repeat(500 - JSON.stringify({ command: "" }).length) };
    const raw = JSON.stringify(args);
    expect(raw.length).toBe(500);
    expect(_safeStringify(args)).toBe(raw);
  });

  it("one char over the cap: valid, marked, keys kept", () => {
    const args = { command: "x".repeat(500 - JSON.stringify({ command: "" }).length + 1) };
    expect(JSON.stringify(args).length).toBe(501);
    const parsed = JSON.parse(_safeStringify(args));
    expect(parsed.command).toBeTruthy();
    expect(parsed._truncated).toBe(true);
  });

  it("null / primitives are untouched", () => {
    expect(_safeStringify(null)).toBe("null");
    expect(_safeStringify("hi")).toBe('"hi"');
    expect(_safeStringify(0)).toBe("0");
  });
});

describe("P3-33 unserializable args are JSON, not an inspect dump", () => {
  it("circular reference", () => {
    const a = { command: "ls" };
    a.self = a;
    const s = _safeStringify(a);
    const parsed = JSON.parse(s); // used to be "<ref *1> { command: 'ls', self: [Circular] }"
    expect(parsed._unserializable).toBe(true);
    expect(parsed.preview).toContain("command");
    expect(s.length).toBeLessThanOrEqual(500);
  });

  it("BigInt", () => {
    const parsed = JSON.parse(_safeStringify({ pid: 12n }));
    // JSON.stringify throws on BigInt; the fallback keeps evidence + stays parseable
    expect(parsed._unserializable).toBe(true);
    expect(parsed.preview).toContain("12n");
  });
});

describe("P3-33 wiring — the row written to failure-log.jsonl parses", () => {
  it("captureFailurePacket writes an oversize args field that JSON.parse accepts", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p333-"));
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dir;
    try {
      delete require.cache[require.resolve(path.join(ROOT, "src/tool-telemetry.js"))];
      const fresh = require(path.join(ROOT, "src/tool-telemetry.js"));
      fresh.captureFailurePacket(
        "shell_exec",
        ERIC_ARGS,
        { success: false, error: "Command timed out after 120 seconds." },
        120011,
      );
      const log = path.join(dir, "system", "failure-log.jsonl");
      const row = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n").pop());
      expect(typeof row.args).toBe("string");
      // this is the assertion the fleet needed: the audit can read the command back
      const args = JSON.parse(row.args);
      expect(args.command.startsWith("cat > /tmp/hb_score.py")).toBe(true);
      // [P3-160 2026-11-01] This row used to be cut at 200 chars + "…" (the P3-33
      // fix made that cut VALID JSON). The row budget is now 6KB, so this 600-byte
      // command lands whole — which is the stronger form of the same guarantee:
      // the audit reads the command back verbatim.
      expect(args.command).toBe(ERIC_ARGS.command);
      expect(args._truncated).toBeUndefined();
      expect(row.error).toContain("timed out");
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
