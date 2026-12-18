import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

// W1110 pin: mcp-manager silent-catch sentinels (4 EMPTY catches -> coded intent)
// Lane: fix/mcp-manager-silent-catch-w1110 (AME heartbeat 06:57)
const REPO = resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const FILE = resolve(REPO, "src/mcp/mcp-manager.js");
const SRC = readFileSync(FILE, "utf8");

describe("W1110 mcp-manager silent-catch sentinels", () => {
  it("B1: zsh PATH probe catch declares optional/best-effort intent (L63)", () => {
    // [2026-12-05] the intent note moved from the catch header onto its own line and now records itself through
    // noteSwallowed(), which counts the swallow instead of leaving an anonymous comment. Same guarantee, stronger:
    // the comment must accompany an actual accounting call.
    expect(SRC).toMatch(/catch \{[^]*?\/\* optional[^]*?zsh PATH probe[^]*?best-effort[^]*?noteSwallowed\(/s);
  });

  it("B2: legacy config one-time migration catch declares optional intent (L126)", () => {
    expect(SRC).toMatch(/catch \(_\) \{[^]*?\/\* optional[^]*?legacy config[^]*?best-effort[^]*?noteSwallowed\(/s);
  });

  it("B3: SIGKILL-on-dead-process catch declares cleanup intent (L364)", () => {
    expect(SRC).toMatch(/catch \{[^]*?\/\* cleanup[^]*?already-dead process[^]*?noteSwallowed\(/s);
  });

  it("B4: SSE candidate JSON probe catch declares expected intent (L518)", () => {
    expect(SRC).toMatch(/catch \(_\) \{[^]*?\/\* expected[^]*?not JSON[^]*?noteSwallowed\(/s);
  });

  it("A1: real auditor subprocess reports zero mcp-manager findings", () => {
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
    const hits = out.split("\n").filter((l) => l.includes("src/mcp/mcp-manager.js"));
    expect(hits).toEqual([]);
  }, 150000);
});
