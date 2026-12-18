/**
 * security-defaults-boot-idempotence.test.js
 *
 * THE DEFECT (Brian falsified 2026-11-24 20:05, measured): setupPaths()'s
 * security-defaults loop treated an EXPLICIT `false` as "needs default":
 *   old line (4ca63c577:src/setup-paths.js:53):
 *     if (_secCfg.security[k] === false || === undefined || === null)
 * Because `camera`'s default IS false, the branch matched on EVERY boot and
 * called saveConfig() every launch — config.json rewritten forever even when
 * nothing changed (churn + stale-snapshot clobber risk), and a user-disabled
 * microphone/browserControl/openUrls/inputControl/imageGeneration would have
 * been silently re-enabled at next launch (privacy). camera=true never rewrote,
 * which is what made it falsifiable single-variable.
 *
 * THE FIX (91d678602, #4626+#4628): absent-only backfill —
 *   new line (91d678602:src/setup-paths.js:72):
 *     if (_curSec === undefined || _curSec === null)
 * An explicit `false` is the user's decision and is left untouched.
 *
 * CONTRACT (pinned here, real chain, no hand-called migration):
 *   One boot = the REAL whenreadyBootConfig() -> setupPaths() ->
 *   runBootConfigMigrations() trio, exactly as main.js runs it.
 *   1. Boots 2 and 3 are byte-identical to boot 1 (sha256 equal).
 *   2. mtime NOT rewritten on boots 2-4 for a config that needs no migration
 *      (plus saves===0 — no saveConfig call at all).
 *   3. security.camera stays false after every boot (no re-enable).
 *   4. Boot 1 drops the legacy bare approval and sets approvalScopeNotice.
 * Boss's live config is never touched: the chain runs against a temp data root.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const SRC = path.resolve(__dirname, "../..");

function sha256(file) {
  return execFileSync("shasum", ["-a", "256", file], { encoding: "utf8" })
    .trim()
    .split(/\s+/)[0];
}

function configFileOf(root) {
  return path.join(root, "system", "config.json");
}

function shotOf(root) {
  const f = configFileOf(root);
  return { bytes: fs.readFileSync(f).length, sha: sha256(f), mtime: fs.statSync(f).mtimeMs };
}

/**
 * One REAL boot against a temp data root. Loads the shipped modules fresh and
 * invokes the shipped whenreadyBootConfig — the same call chain as main.js.
 * Only the ctx boundary (electron app.getPath + workspace/cleanup side jobs)
 * is stubbed; all config reading/writing hits real files on disk.
 */
function realBoot(dataRoot) {
  for (const rel of ["main/whenready-boot-config.js", "main/boot-migrations.js", "setup-paths.js"]) {
    delete require.cache[require.resolve(path.join(SRC, rel))];
  }
  const store = { dataDir: dataRoot, saves: 0 };
  const loadConfig = () => JSON.parse(fs.readFileSync(configFileOf(dataRoot), "utf8"));
  const saveConfig = (next) => {
    store.saves++;
    fs.mkdirSync(path.dirname(configFileOf(dataRoot)), { recursive: true });
    fs.writeFileSync(configFileOf(dataRoot), JSON.stringify(next, null, 2));
    return { success: true };
  };
  const ctx = {
    get DATA_DIR() {
      return store.dataDir;
    },
    set DATA_DIR(v) {
      store.dataDir = v;
    },
    configCtx: { DATA_DIR: null, CONFIG_FILE: null },
    loadConfig,
    saveConfig,
    migrateAppDataIfNeeded: () => {},
    initWorkspace: () => {},
    cleanupOldMedia: () => {},
    HQ_CONFIG: null,
    fs,
    path,
    app: { getPath: () => dataRoot, getAppPath: () => SRC },
  };
  const { setupPaths } = require(path.join(SRC, "setup-paths.js"))(ctx);
  const whenreadyBootConfig = require(path.join(SRC, "main/whenready-boot-config.js"));
  whenreadyBootConfig({
    setupPaths,
    initTelemetry: () => {},
    loadConfig,
    saveConfig,
  });
  store.shot = shotOf(dataRoot);
  return store;
}

describe("security-defaults migration is idempotent across real boots (camera=false)", () => {
  let dataRoot;
  let boot1;
  let boot2;
  let boot3;

  beforeAll(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-boot-idem-"));
    fs.mkdirSync(path.join(dataRoot, "system"), { recursive: true });
    // Legacy profile: camera explicitly off + one bare approval from an old build.
    fs.writeFileSync(
      configFileOf(dataRoot),
      JSON.stringify({ security: { camera: false }, approvedTools: ["shell_exec"] }, null, 2),
    );
    boot1 = realBoot(dataRoot);
    boot2 = realBoot(dataRoot);
    boot3 = realBoot(dataRoot);
  });

  afterAll(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it("boot 1: legacy bare approval dropped, notice set, absent defaults backfilled, camera stays false", () => {
    const cfg = JSON.parse(fs.readFileSync(configFileOf(dataRoot), "utf8"));
    assert.ok(!cfg.approvedTools.includes("shell_exec"), "bare shell_exec approval must be dropped at boot 1");
    assert.equal(cfg.approvalScopeNotice, 1, "the drop must be disclosed via approvalScopeNotice");
    assert.equal(cfg.security.camera, false, "camera must remain false after boot 1");
    assert.equal(cfg.security.microphone, true, "absent keys are backfilled once at boot 1");
    assert.ok(boot1.saves >= 1, "boot 1 must persist the migrated config");
  });

  it("boots 2 and 3 are byte-identical to boot 1 (sha256 equal)", () => {
    assert.equal(boot2.shot.sha, boot1.shot.sha, "boot 2 rewrote config.json — migration is not idempotent");
    assert.equal(boot3.shot.sha, boot1.shot.sha, "boot 3 rewrote config.json — migration is not idempotent");
    assert.equal(boot2.shot.bytes, boot1.shot.bytes);
    assert.equal(boot3.shot.bytes, boot1.shot.bytes);
  });

  it("mtime and save-count untouched on boots 2-3 (no migration => zero writes)", () => {
    assert.equal(boot2.saves, 0, "boot 2 called saveConfig with nothing to migrate");
    assert.equal(boot3.saves, 0, "boot 3 called saveConfig with nothing to migrate");
    assert.equal(boot2.shot.mtime, boot1.shot.mtime, "boot 2 rewrote config.json mtime");
    assert.equal(boot3.shot.mtime, boot1.shot.mtime, "boot 3 rewrote config.json mtime");
  });

  it("boot 4: still zero saves, mtime untouched, camera still false (churn is gone for good)", () => {
    const boot4 = realBoot(dataRoot);
    assert.equal(boot4.saves, 0, "boot 4 called saveConfig — churn persists");
    assert.equal(boot4.shot.mtime, boot3.shot.mtime, "boot 4 rewrote config.json mtime");
    const cfg = JSON.parse(fs.readFileSync(configFileOf(dataRoot), "utf8"));
    assert.equal(cfg.security.camera, false, "explicit camera=false must never be flipped back");
  });
});
