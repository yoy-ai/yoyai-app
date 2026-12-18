/**
 * boot-migrations-run-after-setuppaths.test.js
 *
 * THE DEFECT (2026-11-24, measured): `runBootConfigMigrations()` was called at
 * src/main.js module scope — BEFORE setupPaths() had assigned CONFIG_FILE, which
 * only happens inside whenReady(). So loadConfig() resolved an undefined path and
 * EVERY migration no-opped silently:
 *   - the clipboardAccess default never landed,
 *   - legacy approvedTools names were never renamed,
 *   - bare approvals for argument-scoped tools were never dropped.
 * Proof it was the ordering and not the migration: running the same function
 * against a real config drops the bare entries correctly. One earlier migration
 * had already been relocated for this exact bug; the rest were left behind.
 *
 * CONTRACT (source-level, because the bug itself was ordering):
 *   1. src/main.js must NOT call runBootConfigMigrations at module scope.
 *   2. src/main/whenready-boot-config.js must call it AFTER setupPaths().
 *   3. It must be handed saveConfig (a migration that cannot persist is a no-op).
 *   4. The boot-config module must still be wired into the orchestrator.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("boot config migrations run after setupPaths, not at module scope", () => {
  it("main.js no longer runs migrations at module scope", () => {
    const mainSrc = read("main.js");
    // A live call (not a comment) would look like: require("./main/boot-migrations").run...
    const liveCall = /^\s*require\(["']\.\/main\/boot-migrations["']\)\s*\.runBootConfigMigrations/m;
    assert.doesNotMatch(mainSrc, liveCall, "module-scope call is the bug: CONFIG_FILE is undefined there");
  });

  it("whenready-boot-config calls migrations after setupPaths() and passes saveConfig", () => {
    const bootCfg = read("main/whenready-boot-config.js");
    const setupIdx = bootCfg.indexOf("setupPaths()");
    const migIdx = bootCfg.indexOf("runBootConfigMigrations");
    assert.ok(setupIdx >= 0, "setupPaths() must be called in whenready-boot-config");
    assert.ok(migIdx > setupIdx, "migrations must run AFTER setupPaths() assigns CONFIG_FILE");
    assert.match(
      bootCfg,
      /runBootConfigMigrations\(\{\s*loadConfig,\s*saveConfig\s*\}\)/,
      "migrations need saveConfig or they cannot persist anything",
    );
  });

  it("the orchestrator forwards saveConfig to the boot-config step", () => {
    const orch = read("main/whenready-orchestrator.js");
    assert.match(
      orch,
      /require\("\.\/whenready-boot-config"\)\(\{[^}]*saveConfig/,
      "orchestrator must pass saveConfig through",
    );
    assert.match(orch, /loadConfig,\s*saveConfig/, "orchestrator destructures saveConfig from ctx");
  });
});
