/**
 * p3-104-timeout-scan-advice.test.js — [2026-10-30 fleet audit]
 *
 * 72h: 154/931 failures are `timeout` (largest class). 96 keep their command;
 * 40 of those are filesystem scans, and FIFTEEN had already been given the 600s
 * maximum before they came back timed out. `-not -path` with the node_modules
 * glob — the filter in 16 of 16 filtered scan rows — does NOT stop find from
 * descending, so
 * those walks cost the same as unfiltered ones. The old message answered all of
 * it with "(a) re-call with timeout: 300 (max 600)".
 *
 * These tests pin the replacement: the anti-advice for scans, the `-prune` fact,
 * a bounded pruned probe that can return the real path (or prove NOT-FOUND), and
 * the literal `sleep N` arithmetic that the 120s default kept tripping over.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { parseScanSpec, probeScan, scanTimeoutAdvice } = require("../../runtime/shell-scan-probe");
const { suggestTimeoutSeconds } = require("../../runtime/shell-timeout");
const { _buildShellTimeoutMessage } = require("../../tool-handlers/file-ops-tools");

/** A throwaway home tree: HOME=<tmp> so `~` resolves inside the fixture. */
function withHome(tree, fn) {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "p3104-home-"));
  for (const rel of tree.dirs || []) fs.mkdirSync(path.join(tmpHome, rel), { recursive: true });
  for (const rel of tree.files || []) {
    fs.mkdirSync(path.dirname(path.join(tmpHome, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, rel), "x");
  }
  const realHome = process.env.HOME;
  process.env.HOME = tmpHome;
  try {
    return fn(tmpHome);
  } finally {
    process.env.HOME = realHome;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
}

// unix-only fixtures: `|`, `2>/dev/null`, `~` and `$( )` have no cmd.exe equivalent — the win32 skip below is structural, not a pending port.
describe.skipIf(process.platform === "win32")("P3-104 parseScanSpec: what counts as a broad scan", () => {
  test("the real fleet row parses (600s, -not -path, no -prune)", () => {
    const spec = parseScanSpec(
      "find /Users/macmini1 -maxdepth 4 -name 'tool-executor.js' -not -path '*/node_modules/*' 2>/dev/null | head -5; echo ---; ls",
    );
    expect(spec).not.toBeNull();
    expect(spec.kind).toBe("find");
    expect(spec.roots).toEqual(["/Users/macmini1"]);
    expect(spec.patterns).toEqual(["tool-executor.js"]);
    expect(spec.maxDepth).toBe(4);
    expect(spec.broad).toBe(true);
    expect(spec.notPathNoPrune).toBe(true);
  });

  test("-prune makes the same filter a pruning walk", () => {
    const spec = parseScanSpec(
      "find /Users -maxdepth 4 -path '*/node_modules' -prune -o -name 'tool-executor.js' -print",
    );
    expect(spec.notPathNoPrune).toBe(false);
    expect(spec.prune).toBe(true);
  });

  test("a scoped project search is NOT a scan problem (silence, not noise)", () => {
    expect(parseScanSpec("find /Users/me/YOY/source -name 'tool-executor.js'")).toBeNull();
    expect(parseScanSpec("find ~/YOY/source/src -maxdepth 2 -name 'x.js'")).toBeNull();
    expect(parseScanSpec("ls -la /tmp")).toBeNull();
    expect(parseScanSpec("npx vitest run src/tests/unit")).toBeNull();
  });

  test("recursive grep / du over a broad root are recognised too", () => {
    const g = parseScanSpec('grep -rl "B8-REG-001" ~/YOY 2>/dev/null | head -10');
    expect(g).not.toBeNull();
    expect(g.kind).toBe("recursive-read");
    expect(g.broad).toBe(true);
    const d = parseScanSpec("du -sh /Users/macmini1");
    expect(d).not.toBeNull();
    expect(d.broad).toBe(true);
  });

  test("-exec / -delete are never mirrored", () => {
    const spec = parseScanSpec("find /Users -name 'x.js' -exec rm {} \\;");
    expect(spec.patterns).toEqual(["x.js"]);
  });
});

describe("P3-104 probeScan: bounded, pruned, honest about what it saw", () => {
  test("finds a needle and never descends into node_modules", () => {
    withHome(
      {
        files: ["projects/app/src/needle.js", "projects/app/node_modules/pkg/needle.js"],
        dirs: ["Library/Caches"],
      },
      (home) => {
        const r = probeScan([home], ["needle.js"], { maxDepth: 5 });
        expect(r.found).toHaveLength(1);
        expect(r.found[0]).toBe(path.join(home, "projects/app/src/needle.js"));
        expect(r.truncated).toBe(false);
      },
    );
  });

  test("reports truncation instead of pretending NOT-FOUND", () => {
    withHome({ files: ["a/b/c/d/e/far-away.js"] }, (home) => {
      const r = probeScan([home], ["far-away.js"], { maxDepth: 2 });
      expect(r.found).toEqual([]);
      expect(r.truncated).toBe(false); // complete walk of depth 2: genuinely not there

      const capped = probeScan([home], ["far-away.js"], { maxDepth: 8, maxEntries: 1 });
      expect(capped.truncated).toBe(true);
    });
  });

  test("-type d is honoured (find -type d -name X must not report a file)", () => {
    withHome({ files: ["plain/target"], dirs: ["other/target"] }, (home) => {
      const r = probeScan([home], ["target"], { type: "d", maxDepth: 4 });
      expect(r.found).toEqual([path.join(home, "other/target")]);
    });
  });
});

describe("P3-104 scanTimeoutAdvice: measured, and it contradicts the old clause (a)", () => {
  test("found: hands over the real path", () => {
    withHome({ files: ["YOY/source/src/tool-executor.js"] }, (home) => {
      const note = scanTimeoutAdvice("find ~ -maxdepth 4 -name 'tool-executor.js'", { seconds: 600, homedir: home });
      expect(note).toContain("MEASURED");
      expect(note).toContain(path.join(home, "YOY/source/src/tool-executor.js"));
      expect(note).toContain("stop scanning");
      expect(note).toContain("600s maximum");
    });
  });

  test("not found: NOT-FOUND is stated as the answer, with the count that proves it", () => {
    withHome({ files: ["YOY/source/package.json"] }, (home) => {
      const note = scanTimeoutAdvice("find ~ -maxdepth 6 -name 'yoy_playbook.py' -not -path '*/node_modules/*'", {
        seconds: 120,
        homedir: home,
      });
      expect(note).toContain('nothing named "yoy_playbook.py"');
      expect(note).toContain("NOT-FOUND is the answer");
      expect(note).toMatch(/entries walked/);
      // and the filter myth is corrected in the same breath
      expect(note).toContain("-prune");
      expect(note).toContain("does NOT skip");
    });
  });

  test("budget hit: says UNKNOWN instead of guessing, and points at mdfind", () => {
    const note = scanTimeoutAdvice("find ~ -maxdepth 5 -name 'yoy_playbook.py'", {
      seconds: 120,
      homedir: "/tmp",
      probe: () => ({ found: [], scanned: 84514, truncated: true, depthCap: 5, ms: 511 }),
    });
    expect(note).toContain("UNKNOWN");
    expect(note).toContain("mdfind -name");
    expect(note).not.toContain("NOT-FOUND is the answer");
  });

  test("a wildcard-only name gets no fake measurement, just the scope fact", () => {
    const note = scanTimeoutAdvice('find / -path "*/yoy*" -name "*.json"', { seconds: 120, homedir: "/Users" });
    expect(note).toContain("depth limit");
    expect(note).toContain("mdfind");
    expect(note).not.toContain("MEASURED");
  });

  test.skipIf(process.platform === "win32")(
    "recursive grep over the whole tree names the real constraint (scope)",
    () => {
      const note = scanTimeoutAdvice('grep -rl "B8-REG-001" ~/YOY 2>/dev/null | head -10', {
        seconds: 120,
        homedir: "/Users/me",
      });
      expect(note).toContain("recursive read");
      expect(note).toContain("--include");
    },
  );

  test("non-scan commands produce no note at all", () => {
    expect(scanTimeoutAdvice("npx vitest run", { seconds: 120 })).toBe("");
    expect(scanTimeoutAdvice("npm install", { seconds: 300 })).toBe("");
    expect(scanTimeoutAdvice("curl -s --max-time 20 https://x", { seconds: 120 })).toBe("");
  });
});

describe("P3-104 the timeout message stops selling time for scans", () => {
  test.skipIf(process.platform === "win32")(
    "scan: clause (a) is the anti-advice, and the measured note is present",
    () => {
      withHome({ files: ["proj/needle.js"] }, (home) => {
        const msg = _buildShellTimeoutMessage(
          "find ~ -maxdepth 6 -name 'needle.js' -not -path '*/node_modules/*'",
          1,
          600,
        );
        expect(msg).toContain("do NOT re-call this with a bigger timeout");
        expect(msg).not.toContain("re-call with timeout: 300 (max 600)");
        expect(msg).toContain("MEASURED");
        expect(msg).toContain("stop scanning");
      });
    },
  );

  test("long op: the original advice is untouched", () => {
    const msg = _buildShellTimeoutMessage("npx vitest run", 1, 120);
    expect(msg).toContain("(a) for long ops");
    expect(msg).toContain("timeout: 300 (max 600)");
    expect(msg).not.toContain("MEASURED");
  });

  // Repeat-escalation wrapping ("timed out N times" / "DO NOT retry it unchanged") is owned by
  // shell-timeout-retry-guard.test.js, which drives the real _noteShellTimeout counter instead
  // of a literal 3 — this file pins scan advice, not the counter.
});

describe("P3-104 sleep arithmetic: a 240s sleep cannot finish in a 120s window", () => {
  test("sleep past the window promotes the timeout", () => {
    expect(suggestTimeoutSeconds("sleep 240 && tail -6 /tmp/c434-gate.log")).toBe(300);
    expect(suggestTimeoutSeconds("sleep 90; echo done")).toBe(150);
  });

  test("short sleeps and plain commands keep the default", () => {
    expect(suggestTimeoutSeconds("sleep 2 && curl -s localhost:3000")).toBeNull();
    expect(suggestTimeoutSeconds("ls -la /tmp")).toBeNull();
  });

  test("never exceeds the 600s executor clamp", () => {
    expect(suggestTimeoutSeconds("sleep 900 && echo x")).toBe(600);
    expect(suggestTimeoutSeconds("npx vitest run && sleep 240")).toBe(300);
  });
});
