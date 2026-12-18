import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * [V6 P3 2026-11-09] memory telemetry + memory_status tool.
 *
 * WHY THIS TEST EXISTS
 * Boss's recurring complaint was "記憶力好似差咗" — a FEELING with no evidence
 * behind it. V6 P3 exists so that feeling can be replaced by a number. That only
 * works if the number is real, durable, and honest even when it is unflattering
 * (e.g. 45.7% actual usage when the profile promises 85%).
 *
 * So these tests assert the uncomfortable cases on purpose:
 *   - pct reflects spent/budget, not the configured profile ceiling;
 *   - telemetry never throws, even with garbage input;
 *   - no message TEXT ever reaches disk (privacy);
 *   - the growth is bounded (line cap + rotation);
 *   - the tool reports "no data yet" rather than inventing numbers.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const telemetry = require("../../runtime/sdk/memory-telemetry");
const { applyMemoryRecallOriginalMixin } = require("../../tool-handlers/memory-recall-original-tools");
const { getToolDefinitions } = require("../../tool-handlers/tool-definitions");

class FakeExecutor {}
applyMemoryRecallOriginalMixin(FakeExecutor);

const tmpDir = () => mkTmpDir("v6p3-");

function viewOf(records, spent, budget, tokens) {
  return {
    totals: { records, spent, budget },
    tokens: tokens || { verbatim: 0, condensed: 0, summary: 0, topic: 0 },
    messages: [{ _tier: "verbatim" }, { _tier: "condensed" }],
  };
}

// ---------------------------------------------------------------------------
// [2026-12-09] The Linux quarantine is lifted. Root cause found and fixed:
// `fs.mkdirSync(p, {recursive:true})` inside memory-telemetry._safeDir loops
// forever on filesystems where mkdir returns EACCES while stat returns ENOENT
// (procfs). Test 10 below writes to /proc/... — on linux/x64 Node recursed
// without end (~140% CPU, no JS frame), on macOS it throws instantly, which is
// why only CI saw it. _safeDir now uses the bounded mkdirSafe() helper, so an
// unwritable dir is just {ok:false}. Regression cover: mkdir-safe-bounded.test.js
// ---------------------------------------------------------------------------

describe("V6 P3 — memory telemetry", () => {
  it("1. pct is spent/budget — the HONEST number, not the profile ceiling", () => {
    const s = telemetry.buildStatus(viewOf(436, 377570, 826500));
    // 377570 / 826500 = 45.69...
    expect(s.pct).toBe(45.7);
  });

  it("2. pct is 0 (not NaN) when budget is 0", () => {
    const s = telemetry.buildStatus(viewOf(10, 500, 0));
    expect(s.pct).toBe(0);
    expect(Number.isFinite(s.pct)).toBe(true);
  });

  it("3. tier token counts are preserved verbatim", () => {
    const s = telemetry.buildStatus(viewOf(5, 1000, 2000, { verbatim: 400, condensed: 300, summary: 200, topic: 100 }));
    expect(s.tiers).toEqual({ verbatim: 400, condensed: 300, summary: 200, topic: 100 });
  });

  it("4. garbage input yields null, never a throw", () => {
    expect(telemetry.buildStatus(null)).toBeNull();
    expect(telemetry.buildStatus(undefined)).toBeNull();
    expect(telemetry.buildStatus({})).toBeNull();
  });

  it("5. summarize() produces a single human line with the real numbers", () => {
    const line = telemetry.summarize(viewOf(436, 377570, 826500));
    expect(line).toContain("45.7%");
    expect(line).toContain("436");
    expect(line).toContain("378K/827K");
  });

  it("6. record() writes JSONL and writeSnapshot() writes the snapshot", () => {
    const dir = tmpDir();
    const s = telemetry.buildStatus(viewOf(12, 5000, 10000));
    const r = telemetry.emit(s, dir);
    expect(r.ok).toBe(true);

    const logs = path.join(dir, "system", "logs");
    const files = fs.readdirSync(logs);
    const jsonl = files.find((f) => f.startsWith("memory-telemetry-"));
    expect(Boolean(jsonl)).toBe(true);

    const lines = fs.readFileSync(path.join(logs, jsonl), "utf8").split("\n").filter(Boolean);
    expect(lines.length).toBe(1);
    expect(JSON.parse(lines[0]).pct).toBe(50);

    const snap = telemetry.readSnapshot(dir);
    expect(snap.pct).toBe(50);
    expect(snap.summary).toContain("50%");
  });

  it("7. NOTHING on disk contains message text (privacy invariant)", () => {
    const dir = tmpDir();
    const secret = "Boss_SECRET_TOKEN_should_never_be_persisted";
    const view = viewOf(1, 100, 200);
    view.messages = [{ _tier: "verbatim", content: secret }];
    telemetry.emit(telemetry.buildStatus(view), dir);

    const logs = path.join(dir, "system", "logs");
    for (const f of fs.readdirSync(logs)) {
      const body = fs.readFileSync(path.join(logs, f), "utf8");
      expect(body.includes(secret)).toBe(false);
    }
  });

  it("8. growth is bounded — the day file rotates at the line cap", () => {
    const dir = tmpDir();
    const s = telemetry.buildStatus(viewOf(1, 1, 2));
    const cap = telemetry.MAX_LINES_PER_DAY;
    // Seed the file just past the cap, then one more emit must rotate it down.
    const logs = path.join(dir, "system", "logs");
    fs.mkdirSync(logs, { recursive: true });
    const stamp = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const name = `memory-telemetry-${stamp.getFullYear()}-${p2(stamp.getMonth() + 1)}-${p2(stamp.getDate())}.jsonl`;
    const seeded = Array.from({ length: cap + 5 }, () => JSON.stringify({ pct: 1 })).join("\n") + "\n";
    fs.writeFileSync(path.join(logs, name), seeded, "utf8");

    telemetry.record(s, dir);
    const after = fs.readFileSync(path.join(logs, name), "utf8").split("\n").filter(Boolean).length;
    expect(after).toBeLessThanOrEqual(cap);
  });

  it("9. prune() removes only files older than KEEP_DAYS", () => {
    const dir = tmpDir();
    const logs = path.join(dir, "system", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, "memory-telemetry-2020-01-01.jsonl"), "{}\n", "utf8");
    const today = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const fresh = `memory-telemetry-${today.getFullYear()}-${p2(today.getMonth() + 1)}-${p2(today.getDate())}.jsonl`;
    fs.writeFileSync(path.join(logs, fresh), "{}\n", "utf8");

    const res = telemetry.prune(dir);
    expect(res.removed).toBe(1);
    expect(fs.existsSync(path.join(logs, "memory-telemetry-2020-01-01.jsonl"))).toBe(false);
    expect(fs.existsSync(path.join(logs, fresh))).toBe(true);
  });

  it("10. telemetry never throws on an unwritable data dir", () => {
    expect(() => telemetry.emit(telemetry.buildStatus(viewOf(1, 1, 2)), "/proc/definitely/not/writable")).not.toThrow();
    const r = telemetry.emit(telemetry.buildStatus(viewOf(1, 1, 2)), "/proc/definitely/not/writable");
    expect(typeof r.ok).toBe("boolean");
  });
});

describe("V6 P3 — memory_status tool", () => {
  it("11. tool is registered for the model", () => {
    const defs = getToolDefinitions();
    const def = defs.find((d) => d.function && d.function.name === "memory_status");
    expect(Boolean(def)).toBe(true);
    expect(def.function.parameters.properties.budget_tokens).toBeTruthy();
  });

  it("12. with no telemetry yet it says so instead of inventing numbers", async () => {
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = tmpDir();
    try {
      const out = await new FakeExecutor()._caseMemoryStatus({});
      expect(out).toContain("no telemetry recorded yet");
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
    }
  });

  it("13. reports the REAL snapshot numbers when telemetry exists", async () => {
    const dir = tmpDir();
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dir;
    try {
      telemetry.emit(telemetry.buildStatus(viewOf(436, 377570, 826500)), dir);
      const out = await new FakeExecutor()._caseMemoryStatus({});
      expect(out).toContain("45.7%");
      expect(out).toContain("436");
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
    }
  });

  it("14. live recompute against a bigger window reports MORE coverage (Q5 in numbers)", async () => {
    const dir = tmpDir();
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dir;
    try {
      const topicsRoot = path.join(dir, "topics");
      const rows = Array.from({ length: 300 }, (_, i) => ({
        ts: 1_700_000_000_000 + i * 60_000,
        role: i % 2 === 0 ? "user" : "assistant",
        text: `turn ${i} ` + "x".repeat(2000),
      }));
      // Real archive layout: <topicsRoot>/<topicId>/archive.jsonl, one JSON row
      // per line ({ ts, role, text }) — same shape appendToArchive writes.
      const file = path.join(topicsRoot, "HOME", "archive.jsonl");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");

      // 2026-11-14 re-pin (fixture staleness, assertion unchanged): 50_000 was
      // not a small window for this fixture — 300 turns cost ~46K tokens, so
      // both windows projected the whole archive (dropped=0, 300/300) and
      // "MORE coverage" could not be observed at all. 5_000 drops 237 of 300,
      // which is what a small window has to do. The assertion still requires
      // strictly MORE, so a regression where a bigger budget covers less still
      // fails. Product is untouched: #2766 already fixed the toMessages throw.
      const small = await new FakeExecutor()._caseMemoryStatus({ topic_id: "HOME", budget_tokens: 5_000 });
      const big = await new FakeExecutor()._caseMemoryStatus({ topic_id: "HOME", budget_tokens: 500_000 });
      expect(small).toContain("live recompute");
      expect(big).toContain("live recompute");
      // Bigger budget must put MORE turns in the view — never fewer. This is the
      // coverage number ("view N/M"), not the archive size, which is constant.
      const covered = (s) => Number((/view (\d+)\//.exec(s) || [])[1] || 0);
      expect(covered(big)).toBeGreaterThan(covered(small));
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
    }
  });
});
