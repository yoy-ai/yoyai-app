// W33 — passive self-heal: app hang detection + safe heal policy
import { describe, it, expect } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { pingApp, psState, checkApps, healApp } = require("../../tools/app-health.js");
const fs = require("fs");

describe("W33 behavior — real-machine", () => {
  it.skipIf(process.platform !== "darwin")(
    "W33a: pingApp(Finder) → ok (Finder always responds)",
    async () => {
      const r = await pingApp("Finder");
      expect(r.state).toBe("ok");
    },
    8000,
  );

  it("W33b: pingApp(nonexistent) → NEVER throws (macOS may auto-resolve; contract is safe-return)", async () => {
    const r = await pingApp("NoSuchApp-ZZZ-123");
    expect(["ok", "error", "hung"]).toContain(r.state); // key contract: always resolves, never throws
    expect(r).toHaveProperty("detail");
  }, 8000);

  it.skipIf(process.platform !== "darwin")("W33c: psState(pid 1) → non-null state string", async () => {
    const s = await psState(1);
    expect(s).toBeTruthy();
  });

  it.skipIf(process.platform !== "darwin")(
    "W33d: healApp(Finder) → ok + relaunch-only policy (never kills)",
    async () => {
      const r = await healApp("Finder");
      expect(r.ok).toBe(true);
      expect(r.policy).toContain("never kills");
    },
    8000,
  );
});

describe("W33 contracts — source + integration", () => {
  const healthSrc = fs.readFileSync("src/tools/app-health.js", "utf8");
  const sdkSrc =
    fs.readFileSync("src/runtime/sdk/tools.js", "utf8") +
    // [silent-catch sweep re-anchor 2026-11-09] tools.js +21/-1 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    ["tool-composition", "tool-groups", "tool-tables-agents", "tool-tables-tier"]
      .map((n) => fs.readFileSync("src/runtime/sdk/tools/" + n + ".js", "utf8"))
      .join("");

  it("W33e: ping timeout guard exists (3s beach-ball detector)", () => {
    expect(healthSrc).toContain("PING_TIMEOUT_MS = 3000");
    expect(healthSrc).toContain("hung");
  });

  it("W33f: stuck-kernel detection via ps state U", () => {
    expect(healthSrc).toContain("stuck-kernel");
    expect(healthSrc).toMatch(/pst === ['"]U['"]/);
  });

  it("W33g: checkApps feeds hung events into sense ring (W32 linkage)", () => {
    expect(healthSrc).toContain("ingestExternal");
    expect(healthSrc).toContain("app_hung");
  });

  it("W33h: heal NEVER kills — open -a only + user-approval policy string", () => {
    expect(healthSrc).toContain("execFile('open', ['-a'");
    expect(healthSrc).toContain("NEVER kills");
    expect(healthSrc).not.toMatch(/kill\s+-9|pkill|killall/);
  });

  it("W33i: app_health tool registered in dispatch layer (TOOLS_CORE + tiers)", () => {
    expect(sdkSrc.match(/app_health: appHealth/g).length).toBeGreaterThanOrEqual(3);
  });
});
