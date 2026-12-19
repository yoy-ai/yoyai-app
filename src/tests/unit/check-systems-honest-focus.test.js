// check-systems-honest-focus — check_systems must never report a false ✅ HEALTHY
// for an area it did not actually check, and must not advertise ollama.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const mod = require("../../runtime/sdk/tool-defs-platform.js");
const { checkSystems } = mod;

describe("check_systems — honest focus reporting", () => {
  it("H1 description no longer advertises ollama", () => {
    expect(checkSystems.description).not.toMatch(/ollama/i);
    expect(checkSystems.description).toMatch(/disk/i);
    expect(checkSystems.description).toMatch(/memory/i);
  });

  it("H2 unmonitored focus answers NOT MONITORED, never HEALTHY", async () => {
    for (const focus of ["api_keys", "relay", "yoy_process", "agent_traces", "ollama"]) {
      const out = await checkSystems.execute({ focus });
      expect(out, `focus=${focus}`).toMatch(/NOT MONITORED/);
      expect(out, `focus=${focus}`).not.toMatch(/HEALTHY/);
    }
  });

  it("H3 disk + memory still answer with a health rating + coverage line", async () => {
    const out = await checkSystems.execute({ focus: "memory" });
    expect(out).toMatch(/System Health/);
    expect(out).toMatch(/memory/i);
  });

  it("H4 'all' states it only covered disk + memory", async () => {
    const out = await checkSystems.execute({ focus: "all" });
    expect(out).toMatch(/checked: disk, memory only/i);
  });
});
