// ═══ AME Cycle 44 — src/tools/cdp-chrome-finder.js ═════════════════════════
// Lineage: byte-verbatim extraction from src/tools/cdp-browser.js @ pin 73c8090f.
// Zone: "Chrome/Edge binary detection" banner + function findChromeBinary() —
//   W2-wired multi-browser discovery (registry-first: Chrome/Edge/Brave/Vivaldi/
//   Opera/Arc/Chromium) + platform candidate scan + R15-B9 Playwright headless-shell
//   fallback. Purity: zero cdp-browser module-state refs (no CDP/_client/_cdp*/
//   _chrome* — verified by r49 G5), deps are fs/path/process.platform only;
//   ./browser-registry + os.homedir are LAZY requires inside the function body
//   (r49 G8) so no load-time cycle with browser-registry (which requires
//   cdp-browser itself). Consumers: cdp-browser.js launchChromeWithDebug +
//   isAvailable. Round-trip: head reassembly byte-equal verified at surgery.

// [2026-10-28 P0] fs/path were used but never required in this file: the
// registry branch evaluates fs.existsSync() INSIDE a try/catch, so the
// ReferenceError was swallowed and discovery silently fell back to the legacy
// hard-coded scan on every run — the whole multi-browser registry was dead code.
const fs = require("fs");
const path = require("path");

// [Lane B 2026-11-10 b31] registry-lookup degradation must be observable.
// The 2026-10-28 P0 (file header above) was exactly this failure shape: a
// swallowed error kept the whole multi-browser registry dead while every run
// silently used the hard-coded Chrome/Edge/Chromium scan. Counter + warn-once
// make the downgrade visible; the legacy-scan fail-open semantics are unchanged.
const registryDiscoveryIssues = { registryLookupFailed: 0 };
let _registryLookupWarned = false;
function _warnRegistryLookupOnce(err) {
  if (_registryLookupWarned) return;
  _registryLookupWarned = true;
  try {
    console.warn(
      "[cdp-chrome-finder] browser registry unavailable — falling back to hard-coded Chrome/Edge/Chromium scan (" +
        (err && err.message ? err.message : String(err)) +
        ")",
    );
  } catch (_) {
    return; // logging must never throw
  }
}

// [2026-11-16 debt row] Two discovery-probe catches in findChromeBinary were bare
// comments: a stat failure per candidate, or a failing Playwright scan, vanished
// with zero trace — the same invisible-degradation shape as the 2026-10-28 P0
// above (a whole discovery branch dead, every run silent). One bounded trail now
// owns "a probe failed": counter + last site + 200-char error + one warn. Probe
// semantics unchanged (still skip / fall through to null).
const _probeTrail = { count: 0, lastSite: null, lastErr: null };
function _noteProbeFailed(site, err) {
  _probeTrail.count += 1;
  _probeTrail.lastSite = site;
  _probeTrail.lastErr = String((err && err.message) || err).slice(0, 200);
  // Warn once: _probeTrail.count is the single owner of "we have failed before".
  if (_probeTrail.count > 1) return;
  try {
    console.warn(`[cdp-chrome-finder] probe failed — ${site} skipped (${_probeTrail.lastErr})`);
  } catch (_) {
    return; // logging must never throw
  }
}

/* eslint-disable sonarjs/cognitive-complexity -- findChromeBinary's body is byte-verbatim pinned by r49-chrome-finder-split G2 (lineage 73c8090f); complexity 47 is inherent to the 3-platform candidate matrix + dual-layout Playwright fallback scan (pure fs reads), and refactoring below 30 would break the pin contract */
// ── Chrome/Edge binary detection ──────────────────────────────────────────────

function findChromeBinary() {
  // [W2-WIRED 2026-10-17] Generalized multi-browser discovery via browser-registry.
  // Legacy code hard-coded ONLY Chrome/Edge/Chromium (P2 gap). Now the WHOLE
  // Chromium family (Chrome, Edge, Brave, Vivaldi, Opera, Arc, Chromium) is
  // discovered in preference order, so alternative browsers are never silently
  // ignored. Registry is READ-ONLY. Falls back to the legacy scan below if the
  // registry is unavailable for any reason.
  try {
    const registry = require("./browser-registry");
    const preferred = ["Chrome", "Edge", "Brave", "Vivaldi", "Opera", "Arc", "Chromium"];
    for (const name of preferred) {
      const r = registry.resolveBrowser(name);
      if (r && r.ok && r.cdpCapable && r.executable && fs.existsSync(r.executable)) return r.executable;
    }
  } catch (e) {
    // [Lane B b31] visible degradation, legacy-scan fail-open unchanged
    registryDiscoveryIssues.registryLookupFailed += 1;
    _warnRegistryLookupOnce(e);
  }
  const platform = process.platform;
  const candidates = [];

  if (platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    );
    // [R15-B9] Playwright-managed Chromium fallback (headless-shell first — no dock icon,
    // no window spam). Scans BOTH ms-playwright and modern cache roots, newest build first.
    try {
      const homedir = require("os").homedir();
      const roots = [path.join(homedir, "Library/Caches/ms-playwright"), path.join(homedir, ".cache/ms-playwright")];
      for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        const shells = fs
          .readdirSync(root)
          .filter((d) => /^chromium_headless_shell-/.test(d))
          .sort()
          .reverse();
        for (const shell of shells) {
          const base = path.join(root, shell);
          // layout A: chrome-headless-shell-mac-arm64/chrome-headless-shell
          for (const sub of fs.existsSync(base) ? fs.readdirSync(base) : []) {
            const bin = path.join(base, sub, "chrome-headless-shell");
            if (fs.existsSync(bin)) candidates.push(bin);
          }
          // layout B: chrome-mac/chrome-headless-shell.app/Contents/MacOS/chrome-headless-shell
          const nested = path.join(
            base,
            "chrome-mac",
            "chrome-headless-shell.app",
            "Contents",
            "MacOS",
            "chrome-headless-shell",
          );
          if (fs.existsSync(nested)) candidates.push(nested);
        }
        const full = fs
          .readdirSync(root)
          .filter((d) => /^chromium-\d+$/.test(d))
          .sort()
          .reverse();
        for (const c of full) {
          const bin = path.join(root, c, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium");
          if (fs.existsSync(bin)) candidates.push(bin);
        }
      }
    } catch (e) {
      _noteProbeFailed("playwright-scan", e);
    }
  } else if (platform === "win32") {
    candidates.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    );
  } else {
    // Linux
    candidates.push("google-chrome", "google-chrome-stable", "chromium", "microsoft-edge");
  }

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (e) {
      _noteProbeFailed("candidate:" + c, e);
    }
  }
  return null;
}
module.exports = {
  findChromeBinary,
  __laneBCounters: () => registryDiscoveryIssues,
  __laneBResetForTests: () => {
    registryDiscoveryIssues.registryLookupFailed = 0;
    _registryLookupWarned = false;
  },
  __laneBRegistryWarnOnceForTest: _warnRegistryLookupOnce,
};
