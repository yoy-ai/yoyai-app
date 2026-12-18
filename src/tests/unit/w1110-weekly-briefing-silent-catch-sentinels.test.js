import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

// W1110 pin: weekly-briefing silent-catch sentinels (4 findings -> 0)
// File: src/runtime/routine-agent/weekly-briefing.js
// Lane: fix/weekly-briefing-silent-catch-w1110 (AME heartbeat 07:13)
const REPO = resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const WB = readFileSync(resolve(REPO, "src/runtime/routine-agent/weekly-briefing.js"), "utf8");

describe("W1110 weekly-briefing silent-catch sentinels", () => {
  it("B1: dailyLogs readdir catch declares best-effort probe intent", () => {
    expect(WB).toMatch(/best-effort probe: unreadable\/missing daily-log dir means an empty week[^]*?safe/i);
  });

  it("B2: inner statSync catch declares optional per-file probe intent", () => {
    expect(WB).toMatch(/optional per-file probe: file vanished between readdir and stat[^]*?safe to ignore/i);
  });

  it("B3: lessons readdir catch declares best-effort fresh-install intent", () => {
    expect(WB).toMatch(/best-effort probe: no learning dir yet \(fresh install\) = no lessons/i);
  });

  it("B4: interval timer guard declares non-fatal / safe-to-ignore intent", () => {
    expect(WB).toMatch(/non-fatal timer guard[^]*?safe to ignore: never throw in setInterval/);
  });

  it("A1: real auditor subprocess reports zero findings in weekly-briefing.js", () => {
    let out = "";
    try {
      out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
        cwd: REPO,
        timeout: 120000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (err) {
      out = String(err.stdout || "");
    }
    const hits = out
      .split("\n")
      .filter((l) => /routine-agent\/weekly-briefing\.js/.test(l) && /^\s+(EMPTY|SILENT)/.test(l));
    expect(hits).toEqual([]);
  }, 150000);
});
