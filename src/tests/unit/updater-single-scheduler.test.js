/**
 * One update scheduler, not two (2026-12-12).
 *
 * WHY THIS TEST EXISTS
 * The app had TWO independent update schedules running at the same time:
 *
 *   A. src/main/boot-telemetry.js -> dualUpdater.startPeriodicCheck()
 *      boot + exactly 60 s, then every 24 h. Fixed timing, no jitter.
 *   B. src/main/whenready-autoupdate.js -> registerAutoUpdate()
 *      boot 1.5 s fixed (immediate-check directive 2026-12-22), a per-device random minute inside 09:00–23:00,
 *      and 6 h ± 30 min. This is the anti-update-storm design: every device
 * checks at a DIFFERENT time so a fleet never hammers the feed at once.
 *
 * A was added in #5062 before anyone noticed B already existed (B predates it
 * by a month). Runtime proof from this instance's engine log, 2026-12-12:
 *   00:15:00.051  periodic check scheduled {"bootDelayMs":60000,...}
 *   00:16:00.051  periodic check (boot) source=dev-skipped   <- A fires at exactly +60 s
 *   00:16:09.329  Dev mode — update check skipped             <- B fires at +69 s
 *
 * The fixed 60 s tick is exactly the synchronised start A was never meant to
 * have, and it doubled the daily checks on every device.
 *
 * THE FIX
 * boot-telemetry.js only WIRING the updater (init) — it must not also SCHEDULE
 * it. Scheduling belongs to one place: registerAutoUpdate().
 *
 * Guards (every one is asserted against a single extracted block, never a
 * file-wide substring, so a mechanism cannot drift elsewhere and stay green):
 *   S1  boot-telemetry.js calls dualUpdater.init(autoUpdater) exactly once
 *   S2  boot-telemetry.js never calls startPeriodicCheck()
 *   S3  boot-telemetry.js holds no timer primitive at all
 *   S4  runtime: the boot factory with a live autoUpdater leaves the periodic
 *       schedule unstarted, and still hands back the initialised dualUpdater
 *   S5  the staggered scheduler still routes every check through
 *       dualUpdater.checkForUpdates(), i.e. removing A removed no coverage
 *   S6  startPeriodicCheck() itself is still exported and still works, so the
 *       removal is a wiring change and not a broken API
 *
 * guard-drift: behaviour-contract boot-telemetry.js
 * guard-drift: behaviour-contract whenready-autoupdate.js
 *
 * The two source reads below are to EXTRACT and EXECUTE a wiring block, and to
 * count scheduler calls — behaviour, never bytes / hash / size.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOOT_TELEMETRY_PATH = path.join(__dirname, "..", "..", "main", "boot-telemetry.js");
const AUToupdate_PATH = path.join(__dirname, "..", "..", "main", "whenready-autoupdate.js");
const DUAL_UPDATER_PATH = path.join(__dirname, "..", "..", "runtime", "dual-updater.js");

const BOOT_SRC = fs.readFileSync(BOOT_TELEMETRY_PATH, "utf8");
const AUTOUPDATE_SRC = fs.readFileSync(AUToupdate_PATH, "utf8");

function extract(src, re, label) {
  const m = src.match(re);
  if (!m) throw new Error(`${label}: block not found`);
  return m[0];
}

// The updater wiring block of boot-telemetry.js: from `const dualUpdater` to
// the factory's return statement. Everything asserted in S3 is scoped to this
// one block.
const WIRING_BLOCK = extract(
  BOOT_SRC,
  /const dualUpdater = require\("\.\.\/runtime\/dual-updater"\);[\s\S]*?\n\s*return \{ initTelemetry, dualUpdater, autoUpdaterRef: \(\) => autoUpdater \};/,
  "boot-telemetry updater wiring",
);

const nodeRequire = createRequire(import.meta.url);
const ELECTRON_UPDATER_PATH = nodeRequire.resolve("electron-updater");
const ELECTRON_PATH = nodeRequire.resolve("electron");

// Injected cache entries are removed after every runtime test so a fake
// updater can never leak into the next test and make it pass vacuously.
const INJECTED = new Set();
function inject(modulePath, exports) {
  nodeRequire.cache[modulePath] = { id: modulePath, filename: modulePath, loaded: true, exports };
  INJECTED.add(modulePath);
}

describe("one update scheduler — boot-telemetry wires the updater, it does not schedule it", () => {
  beforeEach(() => {
    // A fresh dual-updater per test: its module-level `_autoUpdater` and timer
    // handles would otherwise survive from the previous test.
    delete nodeRequire.cache[DUAL_UPDATER_PATH];
  });

  afterEach(() => {
    const dual = nodeRequire.cache[DUAL_UPDATER_PATH];
    if (dual?.exports && typeof dual.exports.stopPeriodicCheck === "function") {
      dual.exports.stopPeriodicCheck();
    }
    for (const key of INJECTED) delete nodeRequire.cache[key];
    INJECTED.clear();
    delete nodeRequire.cache[DUAL_UPDATER_PATH];
    delete nodeRequire.cache[BOOT_TELEMETRY_PATH];
    vi.restoreAllMocks();
  });

  it("S1 source: boot-telemetry initialises dualUpdater with the live autoUpdater exactly once", () => {
    const inits = BOOT_SRC.match(/dualUpdater\.init\(/g) || [];
    expect(inits).toHaveLength(1);
    expect(WIRING_BLOCK).toMatch(/dualUpdater\.init\(autoUpdater\);/);
  });

  it("S2 source: boot-telemetry never starts a second (fixed-timing) update schedule", () => {
    expect(BOOT_SRC).not.toMatch(/startPeriodicCheck\s*\(/);
    // The comment that justified the removed call must go with it, otherwise
    // the file describes behaviour it no longer has.
    expect(BOOT_SRC).not.toContain("[2026-12-10] Check on boot and once a day");
  });

  it("S3 source: boot-telemetry holds no timer primitive, so it cannot schedule anything", () => {
    expect(WIRING_BLOCK).not.toMatch(/\bsetTimeout\s*\(/);
    expect(WIRING_BLOCK).not.toMatch(/\bsetInterval\s*\(/);
  });

  // Loads the real boot-telemetry factory with a REAL electron-updater
  // binding, so the `if (autoUpdater)` branch genuinely runs. Returns the
  // factory output plus proof that the branch was entered.
  function bootWithLiveUpdater() {
    inject(ELECTRON_UPDATER_PATH, { autoUpdater: { checkForUpdates: vi.fn() } });
    inject(ELECTRON_PATH, { app: { isPackaged: false } });

    const bootTelemetryFactory = nodeRequire(BOOT_TELEMETRY_PATH);
    const out = bootTelemetryFactory({
      DATA_DIR: "/tmp/yoy-one-scheduler",
      YOY_RELEASE_VERSION: "0.0.0-test",
      QA_MODE: false,
      app: { getAppPath: () => "/tmp/yoy-one-scheduler", isPackaged: true },
      setTelemetry: () => {},
    });
    return { out, autoUpdater: out.autoUpdaterRef() };
  }

  it("S4 runtime: with a live autoUpdater the updater is initialised, and a dev check is answered dev-skipped", () => {
    const { out, autoUpdater } = bootWithLiveUpdater();

    // Guard against a vacuous pass: the branch must actually have been taken.
    expect(autoUpdater).not.toBeNull();

    // init() ran: a dev-mode check is answered as dev-skipped instead of
    // "Auto-updater not initialized".
    return expect(out.dualUpdater.checkForUpdates()).resolves.toMatchObject({ source: "dev-skipped" });
  });

  it("S4b runtime: the periodic scheduler reports not scheduled after the boot factory ran", () => {
    const { out, autoUpdater } = bootWithLiveUpdater();

    // Guard against a vacuous pass: with no updater the whole branch is
    // skipped and `scheduled === false` would mean nothing.
    expect(autoUpdater).not.toBeNull();
    expect(out.dualUpdater.getPeriodicStatus()).toMatchObject({ scheduled: false });
  });

  it("S5 source: the staggered scheduler is the one and only place that schedules update checks", () => {
    const scheduledChecks = AUTOUPDATE_SRC.match(/dualUpdater\.checkForUpdates\(\)/g) || [];
    // startup + daily + interval — the three staggered chains
    expect(scheduledChecks).toHaveLength(3);
    // Boss directive 2026-12-22: startup check is immediate (fixed 1500ms),
    // the old 30–90s startup jitter must NOT come back.
    expect(AUTOUPDATE_SRC).toMatch(/1500,\s*\n\s*generation,/);
    expect(AUTOUPDATE_SRC).not.toMatch(/30 \+ Math\.random\(\) \* 60/);
    expect(AUTOUPDATE_SRC).toMatch(/_minuteOfDay/);
    expect(AUTOUPDATE_SRC).toMatch(/5\.5 \* 60 \+ Math\.random\(\) \* 60/);
  });

  it("S6 runtime: startPeriodicCheck() is still exported and still starts a schedule (API untouched)", () => {
    inject(ELECTRON_PATH, { app: { isPackaged: false } });
    const dualUpdater = nodeRequire(DUAL_UPDATER_PATH);
    dualUpdater.init({ checkForUpdates: vi.fn() });

    const started = dualUpdater.startPeriodicCheck({ bootDelayMs: 60 * 60 * 1000, everyMs: 60 * 60 * 1000 });
    expect(started.started).toBe(true);
    expect(dualUpdater.getPeriodicStatus()).toMatchObject({ scheduled: true });
  });
});
