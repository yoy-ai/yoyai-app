import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

// W1110 pin: connect-tail silent-catch sentinels (4 findings -> 0)
// File: src/renderer/js/connect-tail.js
// Lane: fix/connect-tail-silent-catch-w1110 (AME heartbeat 07:21)
const REPO = resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const CT = readFileSync(resolve(REPO, "src/renderer/js/connect-tail.js"), "utf8");

describe("W1110 connect-tail silent-catch sentinels", () => {
  it("B1: _renderEmailAccounts catch declares best-effort render intent", () => {
    expect(CT).toMatch(/best-effort render: a malformed account row[^]*?non-fatal; safe to ignore/i);
  });

  it("B2: _loadDigestSettingsIntoWizard catch declares best-effort probe intent", () => {
    expect(CT).toMatch(/best-effort probe: no saved digest settings yet[^]*?non-fatal; safe to ignore/i);
  });

  it("B3: marked.parse catch declares best-effort format fallback intent", () => {
    expect(CT).toMatch(/best-effort format: marked\.parse choked[^]*?non-fatal; safe to ignore/i);
  });

  it("B4: _pushDigestBubble outer catch declares best-effort UI push intent", () => {
    expect(CT).toMatch(/best-effort UI push: #messages missing mid-navigation[^]*?non-fatal; safe to ignore/i);
  });

  it("A1: real auditor subprocess reports zero findings in connect-tail.js", () => {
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
      .filter((l) => /renderer\/js\/connect-tail\.js/.test(l) && /^\s+(EMPTY|SILENT)/.test(l));
    expect(hits).toEqual([]);
  }, 150000);
});
