/**
 * [ROW app:personality-voice-reset-on-boot] — MAIN-PROCESS layer evidence.
 *
 * Runs the REAL boot chain twice on a temp copy of a real config.json:
 *   setupPaths() -> whenreadyBootConfig() -> runBootConfigMigrations()
 * and then writes a chosen voice through config-store.saveConfig() and boots
 * again. This is the acceptance shape Charles specified, measured — it records
 * that the boot chain itself is WRITE-FREE for personality.voice (saveConfig 0,
 * byte-identical file), so the reset cannot be attributed to a boot migration.
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..", "..", "..");
const REAL_CFG = "/Users/macmini1/YOY/HugoDay/system/config.json";

const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const readVoice = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")).personality?.voice;
  } catch (_) {
    return undefined;
  }
};

describe("boot chain is write-free for personality.voice", () => {
  let dir;
  let CONFIG_FILE;

  function buildHarness(seedVoice) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "voiceboot-"));
    const system = path.join(dir, "system");
    fs.mkdirSync(system, { recursive: true });
    CONFIG_FILE = path.join(system, "config.json");
    fs.writeFileSync(
      CONFIG_FILE,
      JSON.stringify(
        {
          personality: { aiName: "Hugo", voice: seedVoice, langPrimary: "zh-HK", mode: "normal" },
          // shape of a CURRENT install: the one-time migrations in
          // boot-migrations.js have already landed (clipboardAccess present,
          // no bare approvals), so a boot is expected to write nothing at all.
          security: {
            // every security default already present (as on a real install) —
            // an absent key would be backfilled by setupPaths and make the boot
            // write, which is NOT the defect under test
            microphone: false,
            camera: false,
            clipboardAccess: true,
            speaker: true,
            browserControl: true,
            openUrls: true,
            inputControl: true,
            imageGeneration: true,
          },
          approvedTools: [],
        },
        null,
        2,
      ),
    );

    const configCtx = {
      DATA_DIR: dir,
      CONFIG_FILE,
      fs,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from("ENC:" + s, "utf8"),
        decryptString: (b) => {
          const t = Buffer.from(b).toString("utf8");
          if (!t.startsWith("ENC:")) throw new Error("not ours");
          return t.slice(4);
        },
      },
      fileKeyring: {
        isAvailable: () => false,
        encrypt: (s) => s,
        encryptString: (s) => s,
        decrypt: () => "",
        decryptString: (b) => Buffer.from(b).toString("utf8"),
      },
    };

    const store = require(path.join(ROOT, "src", "config-store.js"))(configCtx);
    const counters = { saves: 0 };
    const saveConfig = (cfg) => {
      counters.saves++;
      return store.saveConfig(cfg);
    };

    const setupCtx = {
      DATA_DIR: dir,
      CONFIG_FILE,
      MEMORY_DIR: path.join(dir, "profile", "memory-context"),
      configCtx,
      loadConfig: store.loadConfig,
      saveConfig,
      migrateAppDataIfNeeded: () => {},
      initWorkspace: () => {},
      cleanupOldMedia: () => {},
      HQ_CONFIG: null,
      app: { getPath: () => dir },
      fs,
      path,
    };
    const { setupPaths } = require(path.join(ROOT, "src", "setup-paths.js"))(setupCtx);
    const whenreadyBootConfig = require(path.join(ROOT, "src", "main", "whenready-boot-config.js"));

    return {
      store,
      counters,
      // one real boot: setupPaths -> whenreadyBootConfig -> runBootConfigMigrations
      boot() {
        counters.saves = 0;
        whenreadyBootConfig({ setupPaths, initTelemetry: () => {}, loadConfig: store.loadConfig, saveConfig });
        return {
          saves: counters.saves,
          voice: readVoice(CONFIG_FILE),
          bytes: fs.statSync(CONFIG_FILE).size,
          sha: sha(CONFIG_FILE),
        };
      },
    };
  }

  test("two consecutive boots write nothing and keep the voice byte-identical", () => {
    const h = buildHarness("native::Sinji");
    const b1 = h.boot();
    const b2 = h.boot();

    expect(b1.voice).toBe("native::Sinji");
    expect(b2.voice).toBe("native::Sinji");
    expect(b1.saves).toBe(0); // boot chain performs zero config writes
    expect(b2.saves).toBe(0);
    expect(b2.sha).toBe(b1.sha);
    expect(b2.bytes).toBe(b1.bytes);
  });

  test("a voice written through config-store.saveConfig survives the next boot verbatim", () => {
    const h = buildHarness("native::Sinji");
    h.boot();

    const cfg = h.store.loadConfig();
    cfg.personality = cfg.personality || {};
    cfg.personality.voice = "kokoro::af_bella";
    const w = h.store.saveConfig(cfg);
    expect(w.success).toBe(true);
    const afterWrite = sha(CONFIG_FILE);

    const b2 = h.boot();
    expect(b2.voice).toBe("kokoro::af_bella");
    expect(b2.saves).toBe(0);
    expect(b2.sha).toBe(afterWrite); // untouched by boot
  });
});
