// setup-entitlement-parts.js — [f2152] AME u301 split harness parity.
// entitlement-meter.js resolves BOTH split globals at module-load:
//   host:67  global.YOY_ENTITLEMENT_METER_NORMALISE.install({...})
//   host:89  global.YOY_ENTITLEMENT_METER_VIEW.install({...})
// The Electron renderer loads the parts in index.html L17544-17546 order
// (normalise -> view -> host), but the vitest harness required the host
// standalone => "Cannot read properties of undefined (reading 'install')"
// in 9 entitlement suites. Restore production order for every test file.
require("../../renderer/js/entitlement-meter-normalise.js");
require("../../renderer/js/entitlement-meter-view.js");

// ── HQ env isolation for unit tests [2026-11-05, bossfix] ──────────────────
// This fleet machine exports YOY_BUILD_CONFIG in its shell; W162's
// hq_env_keep_pro guard treats that as "always Pro" and short-circuits every
// entitlement downgrade/upgrade decision — faking ~38 reds in w83/w89/w115/
// w141/w145 and friends. Unit tests must see a consumer env unless a test
// explicitly sets the var (w161/w162 manage their own save/restore, and run
// AFTER this global beforeEach, so they only ever see their own values).
const __HQ_ENV_KEYS = ["YOY_BUILD_CONFIG"];
const __HQ_ENVSaved = Object.fromEntries(__HQ_ENV_KEYS.map((k) => [k, process.env[k]]));
beforeEach(() => {
  for (const k of __HQ_ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const [k, v] of Object.entries(__HQ_ENVSaved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// [2026-11-07 BOSS-MISSION / AME C747] Tests must NEVER write the machine-global
// deliverable manifests (C692 root cause: d35/cjk suites recorded probe outputs
// into the real manifest dir, polluting it; g2 must still exercise dedup + reuse,
// so we isolate the STORAGE, not the logic).
// AME C747: isolate deliverable-manifest writes to a per-run temp dir —
// dedup logic stays fully exercised (incl. reuse), real manifests never polluted.
const fs = require("fs");
const path = require("path");
const os = require("os");
process.env.YOY_DELIVERABLE_MANIFEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-test-manifests-"));
