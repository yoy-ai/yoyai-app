// [re-anchor 2026-12-21 — Charles, Rosetta guard] src/main/whenready-orchestrator.js touched (one delayed require('./rosetta-guard') call after createWindow); no assertion moved — suite re-run green.
/**
 * [win-sync w1146] Three extractions shipped factories whose returned init was never invoked, so the bodies
 * have been dead since 2026-10-22: the system tray, the build-identity/auto-restart watcher, and the whole
 * lifecycle module (local-AI pins, event-loop lag watch, tier1 silent installer — the reason a fresh machine
 * never auto-installed its venv/Playwright).
 *
 * These pins are deliberately two-sided: the source must invoke each factory, and each module must actually
 * BE a factory (proving that the missing call was a real defect, not a stylistic nit).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ORCH = readFileSync(path.join(ROOT, "src/main/whenready-orchestrator.js"), "utf8");
const require_ = createRequire(import.meta.url);

describe("whenready factories are invoked, not merely constructed", () => {
  it("boot-diag is called with its ctx AND invoked", () => {
    expect(ORCH).toMatch(/require\("\.\/whenready-boot-diag"\)\(\{[^}]*\}\)\(\);/);
  });

  it("tray is called with its ctx AND invoked", () => {
    expect(ORCH).toMatch(/require\("\.\/whenready-tray"\)\(\{[\s\S]*?\}\)\(\);/);
  });

  it("lifecycle is called with its ctx AND invoked", () => {
    expect(ORCH).toMatch(/require\("\.\/whenready-lifecycle"\)\(\{ loadConfig, saveConfig \}\)\(\);/);
  });

  for (const mod of ["whenready-boot-diag", "whenready-tray", "whenready-lifecycle"]) {
    it(`${mod} really returns an init function (the call was load-bearing)`, () => {
      const factory = require_(path.join(ROOT, "src/main", `${mod}.js`));
      expect(typeof factory).toBe("function");
      const init = factory({
        YOY_RELEASE_VERSION: "test",
        loadConfig: () => ({}),
        get mainWindow() {
          return null;
        },
        get HQ_CONFIG() {
          return {};
        },
        appRoot: ROOT,
      });
      expect(typeof init, `${mod} must return an init function`).toBe("function");
    });
  }
});
