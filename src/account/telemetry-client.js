const os = require("os");
const fs = require("fs");
const crypto = require("crypto");
const logger = require("../runtime/logger.js");
const { getPath } = require("../runtime/paths");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write"); // single owner: temp name + rename + self-cleanup

/**
 * YOY Anonymous Install Telemetry
 * ─────────────────────────────────────────────────────────────────────────
 * PURPOSE  : Market intelligence for the free-launch phase — count installs,
 *            know OS/hardware/country spread, daily active users, version
 *            adoption — for users WITH or WITHOUT an account.
 * DESIGN   :
 *   • install_id  : UUID generated once per device, persisted in dataDir
 *   • privacy     : no raw IP, no hostname, no user content, no chat, no keys
 *                   — device/OS traits ONLY (Mac/Win/Linux, RAM, CPU, screen,
 *                   locale, timezone, app version)
 *   • RLS-safe    : INSERT-only policies; duplicates ignored via
 *                   Prefer: resolution=ignore-duplicates (never UPDATE)
 *   • opt-out     : set telemetry.optIn=false in config → sends nothing
 *   • dev block   : channel="dev" (unpackaged builds) sends NOTHING unless
 *                   config.telemetry.devOptIn === true — keeps launch data
 *                   clean of our own dev/test machines
 *   • non-blocking: every network call is fire-and-forget with catch()
 */

const SUPABASE_URL = "https://yinasmcktrvvwlehbhzv.supabase.co";
const ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlpbmFzbWNrdHJ2dndsZWhiaHp2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI4MTg3MzMsImV4cCI6MjA4ODM5NDczM30.V796Jaio14UvVch6ACoMsyhJL6nE7Gv8tKRhL9rOfRg";

// Rough timezone → country (good enough for adoption mapping; never exact)
const TZ_COUNTRY = {
  "Australia/": "AU",
  "Asia/Hong_Kong": "HK",
  "Asia/Taipei": "TW",
  "Asia/Shanghai": "CN",
  "Asia/Macau": "MO",
  "Asia/Singapore": "SG",
  "Asia/Tokyo": "JP",
  "Asia/Seoul": "KR",
  "Asia/Kuala_Lumpur": "MY",
  "Asia/Bangkok": "TH",
  "Asia/Jakarta": "ID",
  "Asia/Manila": "PH",
  "Europe/London": "GB",
  "Europe/": "EU",
  "America/New_York": "US",
  "America/Chicago": "US",
  "America/Denver": "US",
  "America/Los_Angeles": "US",
  "America/Toronto": "CA",
  "America/Vancouver": "CA",
  "America/Sao_Paulo": "BR",
  "Pacific/Auckland": "NZ",
  "Asia/Kolkata": "IN",
  "Asia/Dubai": "AE",
};

function guessCountry() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    for (const [prefix, cc] of Object.entries(TZ_COUNTRY)) {
      if (tz.startsWith(prefix)) return cc;
    }
  } catch (e) {
    logger.warn?.("[telemetry] tz country guess failed:", e.message);
  }
  return null;
}

function getMacModel() {
  try {
    const sp = require("child_process")
      .execSync("sysctl -n hw.model 2>/dev/null", { encoding: "utf8", timeout: 2000 })
      .trim();
    return sp || null;
  } catch (e) {
    logger.warn?.("[telemetry] mac model probe failed:", e.message);
    return null;
  }
}

function getWinModel() {
  // PowerShell CIM — e.g. "Dell Inc. XPS 15 9530" | "HP Victus 16" | "LENOVO 82JW"
  try {
    const out = require("child_process")
      .execSync('powershell -NoProfile -Command "(Get-CimInstance Win32_ComputerSystem).Model"', {
        encoding: "utf8",
        timeout: 4000,
        windowsHide: true,
      })
      .trim();
    return out && out.length <= 64 ? out : out ? out.slice(0, 64) : null;
  } catch (e) {
    logger.warn?.("[telemetry] win model probe failed:", e.message);
    return null;
  }
}

function getCpuModel() {
  const cpus = os.cpus();
  return cpus?.length ? cpus[0].model : null;
}

function getRamGb() {
  return Math.round(os.totalmem() / 1024 / 1024 / 1024) || null;
}

function getLocale() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || null;
  } catch (_) {
    return os.locale ? os.locale() : null;
  }
}

function collectSystemInfo(appVersion, { channel = "stable", screen = null } = {}) {
  return {
    platform: process.platform, // win32 | darwin | linux
    platform_version: os.release(), // kernel release
    platform_build: null, // deliberately not collected (privacy)
    arch: os.arch(), // x64 | arm64
    device_model: process.platform === "darwin" ? getMacModel() : process.platform === "win32" ? getWinModel() : null,
    cpu_model: getCpuModel(),
    ram_gb: getRamGb(), // total RAM — informs default tier design
    locale: getLocale(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    app_version: appVersion || null,
    channel, // stable | beta | dev
    install_source: "github",
    screen, // "3456x2234" — UI layout decisions
    country: guessCountry(),
    telemetry_opt_in: true,
  };
}

// ── Persistent install_id ───────────────────────────────────────────────────
// ── atomic JSON persistence (AME batch-port 2026-10-31, from ame/v3-drain) ──
// A bare writeFileSync onto the live path leaves a TORN file if the process
// dies mid-write. The next boot then fails to parse it and the catch path
// handed out an ephemeral UUID, which meant a NEW anonymous_installs row on
// EVERY boot - silent install-count inflation that also destroyed the device
// identity. Write via unique temp file + rename so readers see all-or-nothing.
function writeJsonAtomic(filePath, obj) {
  // Temp name, mkdir, rename and temp self-cleanup are owned by atomic-write; this
  // wrapper supplies only the JSON body. Re-deriving them here is what let the two
  // copies drift apart (debt beat 2026-11-16 19:15).
  writeFileAtomicSync(filePath, JSON.stringify(obj, null, 2));
}

// Best-effort salvage of the original install_id out of a torn file, so one
// crash does not rotate the device identity (and inflate install counts).
function salvageInstallId(raw) {
  const m = /"install_id"\s*:\s*"([^"\\]{8,})"/.exec(raw);
  return m ? m[1] : null;
}

function loadOrCreateInstallId(dataDir) {
  try {
    const idPath = getPath("installId", dataDir);
    let raw = null;
    if (fs.existsSync(idPath)) {
      raw = fs.readFileSync(idPath, "utf8");
      try {
        const { install_id } = JSON.parse(raw);
        if (install_id) return install_id;
      } catch (_) {
        logger.warn?.("[telemetry] install_id.json unreadable - attempting salvage");
      }
    }
    // Recover the previous identity when possible; only mint if truly absent.
    const salvaged = raw ? salvageInstallId(raw) : null;
    const install_id = salvaged || crypto.randomUUID();
    writeJsonAtomic(idPath, { install_id, created: Date.now() });
    if (salvaged) logger.info?.("[telemetry] install_id salvaged + file healed");
    return install_id;
  } catch (e) {
    logger.warn?.("[telemetry] install_id persistence failed:", e.message);
    return crypto.randomUUID(); // ephemeral one-boot id — better than nothing
  }
}

// ── REST helpers (INSERT-only, duplicates ignored) ──────────────────────────
// NOTE: do NOT send `Prefer: resolution=ignore-duplicates` — PostgREST turns it
// into ON CONFLICT DO NOTHING + RETURNING, which requires a SELECT policy.
// With our privacy design (anon = INSERT-only, zero read), that header makes
// EVERY insert fail with 42501 (live-verified 10 Sep 2026). Plain INSERT +
// tolerating 409 duplicates achieves the same idempotency safely.
async function restInsert(table, rows) {
  const headers = {
    apikey: ANON_KEY,
    Authorization: `Bearer ${ANON_KEY}`,
    "Content-Type": "application/json",
    Prefer: "return=minimal",
  };
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST",
    headers,
    body: JSON.stringify(rows),
    signal: AbortSignal.timeout(10000),
  });
  // 201 created | 409 duplicate (re-boot same install/day — fine)
  // 42501 RLS edge on re-insert — treated as "already registered" (defense)
  if (!r.ok && r.status !== 409) {
    const body = await r.text().catch(() => "");
    if (r.status === 42501 && /row-level security/i.test(body)) {
      logger.info?.(`[telemetry] ${table}: already registered (RLS dedup)`);
      return 42501;
    }
    throw new Error(`${table} ${r.status}: ${body.slice(0, 200)}`);
  }
  return r.status;
}

// ── Session counter (local, flushed into daily heartbeat) ───────────────────
function bumpLocalSession(dataDir) {
  try {
    const p = getPath("installId", dataDir);
    let j;
    try {
      j = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (_) {
      // Torn/locked file: heal it through the salvage path, then re-read so the
      // session tick is not silently dropped.
      loadOrCreateInstallId(dataDir);
      j = JSON.parse(fs.readFileSync(p, "utf8"));
    }
    const day = new Date().toISOString().slice(0, 10);
    if (j.day !== day) {
      j.day = day;
      j.sessions_today = 0;
      j.minutes_today = 0;
    }
    j.sessions_today = (j.sessions_today || 0) + 1;
    j.last_boot = Date.now();
    writeJsonAtomic(p, j);
    return j;
  } catch (_) {
    return null;
  }
}

/**
 * Main entry — call once at app startup (fire-and-forget safe).
 * @param {object} opts
 *   dataDir     : YOY data directory (install_id persistence)
 *   appVersion  : e.g. "1.7.0"
 *   channel     : "stable" | "beta" | "dev" — dev sends NOTHING unless
 *                 config.telemetry.devOptIn === true (keeps data clean)
 *   screen      : "WxH" primary display size (from Electron, optional)
 *   optIn       : false → do nothing (user opted out)
 */
async function initInstallTelemetry({
  dataDir,
  appVersion,
  channel = "stable",
  screen = null,
  optIn = true,
  devOptIn = false,
} = {}) {
  if (optIn === false) {
    logger.info?.("[telemetry] opt-out — skipping");
    return { skipped: true, reason: "opt-out" };
  }
  if (channel === "dev" && devOptIn !== true) {
    logger.info?.("[telemetry] dev build — skipping (keeps production data clean)");
    return { skipped: true, reason: "dev-channel" };
  }
  try {
    const installId = loadOrCreateInstallId(dataDir);
    const sys = collectSystemInfo(appVersion, { channel, screen });
    const local = bumpLocalSession(dataDir);

    // 1️⃣ Register install — independent try/catch so failure never blocks 2️⃣
    //    (first boot: 201; later boots: 409/42501 → treated as "already registered")
    let installOk = false;
    try {
      await restInsert("anonymous_installs", [{ install_id: installId, ...sys }]);
      installOk = true;
    } catch (e) {
      logger.warn?.("[telemetry] install insert failed (non-fatal, heartbeat continues):", e.message);
    }

    // 2️⃣ Daily heartbeat — one row per install per day (loyalty/usage signal)
    //    MUST run even if 1️⃣ failed — this is the retention data
    await restInsert("install_heartbeats", [
      {
        install_id: installId,
        day: new Date().toISOString().slice(0, 10),
        app_version: sys.app_version,
        platform: sys.platform,
        country: sys.country,
        sessions: local?.sessions_today || 1,
        minutes_active: local?.minutes_today || 0, // flushed from local counter
        crashes: 0,
      },
    ]);

    logger.info?.(`[telemetry] install=${installId.slice(0, 8)}… heartbeats ok (${channel})`);
    return { installId, ok: true };
  } catch (e) {
    // NEVER break startup because of telemetry
    logger.warn?.("[telemetry] failed (non-fatal):", e.message);
    return { ok: false, error: e.message };
  }
}

module.exports = { initInstallTelemetry };
