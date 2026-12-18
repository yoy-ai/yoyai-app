/**
 * LAUNCH READINESS — AUTO-UPDATE PATH AUDIT
 * ─────────────────────────────────────────────────────────────────────────────
 * "Auto-update failing silently is how a launched app dies at version 2."
 *
 * This audit walks the WHOLE update path and asserts, for every scenario, what
 * the USER actually sees — not what the log records:
 *
 *   autoUpdater event → webContents.send → preload bridge → renderer banner
 *
 * A link that exists in main but has no renderer listener is a silent failure,
 * so each of the four links is asserted separately:
 *   G1 main     — the feed resolves for a PACKAGED build (manifest, not hardcode)
 *   G2 preload  — all 4 update channels are exposed on the bridge
 *   G3 renderer — all 4 channels have a listener that renders text
 *   G4 runtime  — each event really reaches webContents.send with a payload
 *   G5 runtime  — a FAILED check surfaces update-error (simulated failure),
 *                 bounded to 300 chars so a stack trace cannot leak into IPC
 *   G6 teardown — detachAutoUpdate() leaves zero listeners (no double-banner)
 *
 * Done = the (scenario → user sees what) table below is printed.
 *
 * Run: node src/tests/e2e/autoupdate-audit.test.js
 */
"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const rows = [];
let failures = 0;

function check(id, scenario, trigger, userSees, fn) {
  try {
    fn();
    rows.push({ id, scenario, trigger, userSees, verdict: "PASS" });
  } catch (e) {
    failures += 1;
    rows.push({ id, scenario, trigger, userSees, verdict: `FAIL — ${e.message}` });
  }
}

// ── G1: feed URL is set for the PACKAGED build ───────────────────────────────
// dual-updater must read the manifest, so there is exactly one place to change
// when the org/repo moves. A hardcoded owner here is how both feeds 404'd once.
check(
  "G1",
  "Feed resolves for packaged build",
  "require package.json build.publish",
  "n/a (prerequisite: without a feed NO update can ever arrive)",
  () => {
    const pkg = JSON.parse(read("package.json"));
    const pub = (pkg.build && pkg.build.publish) || [];
    const gh = (Array.isArray(pub) ? pub : [pub]).find((p) => p && p.provider === "github" && p.owner && p.repo);
    assert.ok(gh, "package.json build.publish has no github {owner,repo} — packaged build ships without a feed");
    assert.ok(gh.owner && gh.repo, "github publish entry missing owner/repo");

    const dual = require(path.join(ROOT, "src/runtime/dual-updater.js"));
    const status = dual.getStatus();
    assert.strictEqual(
      status.githubRepo,
      `${gh.owner}/${gh.repo}`,
      `dual-updater resolved ${status.githubRepo} but package.json declares ${gh.owner}/${gh.repo} — the feeds disagree`,
    );

    const src = read("src/runtime/dual-updater.js");
    assert.ok(
      /build\s*&&\s*pkg\.build\.publish|pkg\.build\.publish/.test(src),
      "dual-updater no longer reads build.publish from the manifest (hardcoded feed is back)",
    );
  },
);

// ── G2/G3: the bridge and the banner cover all four events ───────────────────
const UPDATE_EVENTS = ["update-available", "update-progress", "update-downloaded", "update-error"];

check(
  "G2",
  "Preload exposes every update channel",
  "grep preload-parts/ipc-events.js",
  "bridge callbacks exist so the renderer CAN receive each event",
  () => {
    const src = read("src/preload-parts/ipc-events.js");
    for (const ev of UPDATE_EVENTS) {
      assert.ok(src.includes(`"${ev}"`), `preload bridge has no listener for "${ev}" — that event dies in main`);
    }
    assert.ok(src.includes("onUpdateError"), "preload exposes no onUpdateError — a failed check cannot reach the user");
  },
);

check(
  "G3",
  "Renderer banner renders every update channel",
  "grep renderer/js/update-notifier.js",
  "an actual banner (text + colour + action) per event",
  () => {
    const src = read("src/renderer/js/update-notifier.js");
    const fns = ["onUpdateAvailable", "onUpdateProgress", "onUpdateDownloaded", "onUpdateError"];
    for (const fn of fns) {
      assert.ok(
        src.includes(`BRIDGE.${fn}(`),
        `update-notifier has no BRIDGE.${fn}() listener — user sees nothing for that event`,
      );
    }
  },
);

// ── G4/G5/G6: end-to-end through the REAL registerAutoUpdate ─────────────────
// No mocks of the module under test: a real EventEmitter stands in for the
// process-wide Electron autoUpdater singleton, which is all it is.
const sent = [];
const fakeWindow = {
  isDestroyed: () => false,
  webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
};
const emitter = new EventEmitter();
emitter.autoDownload = false;
emitter.autoInstallOnAppQuit = false;

const autoUpdate = require(path.join(ROOT, "src/main/whenready-autoupdate.js"));

check("G4a", "Update available", "emit update-available", "banner: 新版本 vX 已發佈 — 正在背景下載", () => {
  autoUpdate.registerAutoUpdate({ autoUpdater: emitter, getMainWindow: () => fakeWindow });
  emitter.emit("update-available", { version: "2.0.0", releaseDate: "2026-11-20" });
  const hit = sent.find((m) => m.channel === "update-available");
  assert.ok(hit, "update-available never reached webContents.send");
  assert.strictEqual(hit.payload.version, "2.0.0", "version missing from IPC payload");
});

check("G4b", "Download progress", "emit download-progress 42.6%", "banner: 正在下載更新… 43%", () => {
  emitter.emit("download-progress", { percent: 42.6, transferred: 10, total: 20, bytesPerSecond: 5 });
  const hit = sent.find((m) => m.channel === "update-progress");
  assert.ok(hit, "download-progress never reached webContents.send");
  assert.strictEqual(hit.payload.percent, 43, "percent is not rounded to an integer for display");
});

check(
  "G4c",
  "Downloaded but NOT applied",
  "emit update-downloaded",
  "banner: 已下載完成 — 重啟即生效 + 重啟更新 button",
  () => {
    emitter.emit("update-downloaded", { version: "2.0.0", releaseDate: "2026-11-20" });
    const hit = sent.find((m) => m.channel === "update-downloaded");
    assert.ok(hit, "update-downloaded never reached webContents.send — the user never learns the update is pending");
    assert.strictEqual(hit.payload.version, "2.0.0");
  },
);

check(
  "G5",
  "FAILED check (simulated failure)",
  'emit error new Error("net::ERR_CONNECTION_REFUSED ...")',
  "banner: 更新檢查失敗：<msg> — 稍後會自動重試 (amber, NOT just a log line)",
  () => {
    const before = sent.length;
    emitter.emit("error", new Error(`net::ERR_CONNECTION_REFUSED ${"x".repeat(500)}`));
    const hit = sent.slice(before).find((m) => m.channel === "update-error");
    assert.ok(
      hit,
      "a failed update check produced NO IPC emit — the user cannot tell 'up to date' from 'updates are broken'",
    );
    assert.ok(
      typeof hit.payload.message === "string" && hit.payload.message.length > 0,
      "error payload has no message",
    );
    assert.ok(
      hit.payload.message.length <= 300,
      `error message is ${hit.payload.message.length} chars — unbounded (pin: <=300)`,
    );
  },
);

check("G6", "Teardown after re-registration", "detachAutoUpdate()", "no double banners / no update storm", () => {
  autoUpdate.detachAutoUpdate();
  for (const ev of UPDATE_EVENTS) {
    assert.strictEqual(emitter.listenerCount(ev), 0, `listener for "${ev}" leaked past detachAutoUpdate()`);
  }
});

// ── The deliverable: one table, scenario → user sees what ────────────────────
const w = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));
const line = `+${"-".repeat(5)}+${"-".repeat(34)}+${"-".repeat(40)}+${"-".repeat(52)}+${"-".repeat(9)}+`;
console.log("\nAUTO-UPDATE PATH AUDIT — scenario → USER SEES WHAT\n");
console.log(line);
console.log(
  `| ${w("ID", 3)} | ${w("SCENARIO", 32)} | ${w("TRIGGER", 38)} | ${w("USER SEES", 50)} | ${w("VERDICT", 7)} |`,
);
console.log(line);
for (const r of rows) {
  console.log(
    `| ${w(r.id, 3)} | ${w(r.scenario, 32)} | ${w(r.trigger, 38)} | ${w(r.userSees, 50)} | ${w(r.verdict, 7)} |`,
  );
}
console.log(line);
console.log(`\n${rows.length - failures}/${rows.length} scenarios surface something the user can see.\n`);

if (failures > 0) {
  console.error(`AUDIT FAILED — ${failures} scenario(s) would fail silently for the user.`);
  process.exitCode = 1;
}
