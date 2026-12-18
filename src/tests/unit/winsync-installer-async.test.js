/**
 * [win-sync w1148] Two installer defects, both now load-bearing because #4877 revived the lifecycle module that
 * calls them: (1) the probe pass used execSync and stalled the event loop 2-3.2s per boot; (2) installerComplete
 * was READ but never WRITTEN, so the full 30+ child-process probe ran at every launch.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = readFileSync(path.join(ROOT, "src/installer/tier1.js"), "utf8");
const require_ = createRequire(import.meta.url);
const tier1 = require_(path.join(ROOT, "src/installer/tier1.js"));

describe("the probe pass cannot block the event loop (w1148 G2/G3)", () => {
  it("no execSync call remains in tier1 (only the import and explanatory comments)", () => {
    const calls = SRC.split("\n").filter((l) => /execSync\s*\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    expect(calls, `blocking probes still present:\n${calls.join("\n")}`).toHaveLength(0);
  });

  it("detectAll is async — it returns a promise, not a materialised array", () => {
    const p = tier1.detectAll();
    expect(p).toBeInstanceOf(Promise);
    return p; // let the probe pass finish so the runner doesn't leak a handle
  });

  it("pip probes are async too", () => {
    expect(tier1.pipPackageInstalled("langdetect")).toBeInstanceOf(Promise);
  });
});

describe("the once-flag actually stops the probe pass (w1148 G4/G6)", () => {
  it("installerComplete short-circuits with ZERO work and ZERO persistence", async () => {
    const onDone = vi.fn();
    const saveConfig = vi.fn();
    const config = { installerComplete: true };
    const out = await tier1.silentInstall(config, onDone, saveConfig);
    expect(out).toBeUndefined();
    expect(onDone).not.toHaveBeenCalled();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it("the flag is written after a successful run, and only through the injected saveConfig", () => {
    // Source pin: the persistence lives behind `typeof saveConfig === "function"` and is gated on detectVenv().
    expect(SRC).toMatch(/typeof saveConfig === "function"/);
    expect(SRC).toMatch(/const venvOk = detectVenv\(\);/);
    expect(SRC).toMatch(/config\.installerComplete = true;\s*\n\s*saveConfig\(config\);/);
    // and an absent venv must NOT claim completion
    expect(SRC).toMatch(/venv absent — installerComplete deliberately left unset/);
  });

  it("the lifecycle factory receives saveConfig (otherwise persistence is silently dead)", () => {
    const orch = readFileSync(path.join(ROOT, "src/main/whenready-orchestrator.js"), "utf8");
    expect(orch).toMatch(/require\("\.\/whenready-lifecycle"\)\(\{ loadConfig, saveConfig \}\)\(\);/);
    const life = readFileSync(path.join(ROOT, "src/main/whenready-lifecycle.js"), "utf8");
    expect(life).toMatch(/const \{ loadConfig, saveConfig \} = ctx;/);
    expect(life).toMatch(/silentInstall\(cfg, undefined, saveConfig\)/);
  });
});
