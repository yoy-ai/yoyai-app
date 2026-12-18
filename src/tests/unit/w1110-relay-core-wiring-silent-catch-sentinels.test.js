// W1110 pin — relay-core-wiring silent-catch sentinels (5 sites -> 0 census)
// Lane: fix/relay-core-wiring-silent-catch-w1110 · base 6632d94b4
// A1: real auditor census zero for this file (subprocess, not re-implemented)
// B1-B5: unique sentinel phrases present
// C0 retired 2026-11-13 (Charles 11:05 pin-hardening) → r90 G5 sha256 snapshot
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const rel = "src/chatroom/relay-core-wiring.js";
const code = readFileSync(join(root, rel), "utf8");

describe("W1110 relay-core-wiring silent-catch sentinels", () => {
  it("A1: real auditor census — zero findings for relay-core-wiring.js", () => {
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: root,
      encoding: "utf8",
    });
    const hits = out.split("\n").filter((l) => l.includes("relay-core-wiring.js"));
    expect(hits, `auditor still flags: ${hits.join(" | ")}`).toEqual([]);
  });

  it("B1: failover primary-provider probe — single owner in relay-config-helpers (best-effort documented there)", () => {
    expect(code).toContain('const { _resolvePrimaryProvider } = require("./relay-config-helpers");');
    expect(code).toContain("const _engPrimary = _resolvePrimaryProvider(this);");
  });
  it("B2: failover transparency emit documented optional", () => {
    expect(code).toMatch(/best-effort optional transparency emit — desktop toast already notified; safe to ignore/);
  });
  it("B3: failover-hint transparency emit documented optional", () => {
    expect(code).toMatch(
      /best-effort optional transparency hint emit — desktop toast already notified; safe to ignore/,
    );
  });
  it("B4: clean-exit unlink documented cleanup", () => {
    expect(code).toMatch(/cleanup — flag may not exist on first run; safe to ignore/);
  });
  it("B5: history restore per-line skip documented best-effort", () => {
    expect(code).toMatch(/best-effort optional restore — skip malformed corpus line; safe to ignore/);
  });

  // C0 (git-show byte-verbatim hunk classifier vs 6632d94b4) retired here:
  // whole-part drift duty is now r90 G5's sha256 snapshot — single owner.
  // Kept unconditional: A1 real-auditor census + B1-B5 sentinel anchors above.
});
