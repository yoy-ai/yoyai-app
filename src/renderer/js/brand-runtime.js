/**
 * Brand Runtime — dual-brand substitution for the renderer
 * =====================================================
 * YOY (global: yoy.ai) / 您的AI (China: nindeai.cn)
 *
 * Loaded AFTER i18n.js. Once brand is resolved (via IPC get-brand),
 * replaces brand strings in:
 *   - TRANSLATIONS object (all 20 languages, "YOY" occurrences)
 *   - document.title
 *   - Static DOM (logo wordmark, aria-labels, placeholder)
 *
 * In China region (zh-CN locale / YOY_REGION=china), every "YOY" UI
 * string becomes "您的AI" — one substitution pass, no per-key edits.
 */

(function () {
  "use strict";

  // Fallback if IPC unavailable (e.g. plain browser preview)
  var FALLBACK = {
    region: "global",
    id: "yoy",
    name: "YOY",
    fullName: "YOY AI",
    product: "YOY AI",
    domain: "yoy.ai",
  };

  // ── Single swallow owner ──────────────────────────────────────
  // Every cosmetic path below used to end in a comment-only catch: the prose
  // claimed "best-effort / safe to ignore", but nothing was ever recorded, so a
  // broken brand pass or a stale label died unobserved. One owner, one bounded
  // 200-char trail, never throws.
  var TRAIL_CAP = 200;

  function noteBrandTrail(site, err) {
    var msg = (err && err.message) || String(err);
    if (msg.length > TRAIL_CAP) msg = msg.slice(0, TRAIL_CAP) + "…";
    console.warn("[brand-runtime] swallowed " + site + ": " + msg);
  }

  function substituteAll(brand) {
    if (brand.region !== "china") return; // global = strings already use the canonical YOY AI brand

    var chinaName = brand.name || "您的AI";

    // 1. TRANSLATIONS — replace YOY in every language pack
    if (typeof TRANSLATIONS !== "undefined" && TRANSLATIONS) {
      Object.keys(TRANSLATIONS).forEach(function (lang) {
        var pack = TRANSLATIONS[lang];
        Object.keys(pack).forEach(function (key) {
          var v = pack[key];
          if (typeof v === "string" && v.indexOf("YOY") !== -1) {
            pack[key] = v
              .replace(/YOY AI AGENT/g, chinaName)
              .replace(/YOY AI/g, chinaName)
              .replace(/YOY/g, chinaName);
          }
        });
      });
    }

    // 2. Document title
    document.title = chinaName + " - " + (brand.productEn || "AI Agent");

    // 3. Static DOM — logo wordmark + aria-labels
    try {
      var wm = document.querySelector(".logo-wordmark-yoy");
      if (wm) wm.textContent = chinaName;
      var sub = document.querySelector(".logo-wordmark-sub");
      if (sub)
        sub.textContent = brand.productEn ? brand.productEn.toUpperCase().replace("NINDEAI", "NINDEAI") : "AI AGENT";
      var icon = document.querySelector('.logo-icon[aria-label="YOY AI"]');
      if (icon) icon.setAttribute("aria-label", chinaName);
    } catch (e) {
      /* best-effort static-DOM probe: DOM not ready is non-fatal — i18n re-apply will catch it; safe to ignore */
      noteBrandTrail("substituteAll.staticDom", e);
    }

    // 4. Hook future language switches: patch the global substitution
    //    into any later re-apply by re-running on DOMContentLoaded-ish events
    document.addEventListener("DOMContentLoaded", function () {
      substituteDom(brand);
    });
  }

  function substituteDom(brand) {
    if (brand.region !== "china") return;
    var chinaName = brand.name || "您的AI";
    try {
      var wm = document.querySelector(".logo-wordmark-yoy");
      if (wm) wm.textContent = chinaName;
      var icon = document.querySelector('.logo-icon[aria-label="YOY AI"]');
      if (icon) icon.setAttribute("aria-label", chinaName);
    } catch (e) {
      /* best-effort DOM re-apply probe: cosmetic substitution is optional and non-fatal; safe to ignore */
      noteBrandTrail("substituteDom.reapply", e);
    }
  }

  // ── Agent Personal Label ──────────────────────────────────────
  // Renders the agent's personal name in the header-right area as a
  // blue lamp tag (position + format kept — Boss approved the look).
  // Name chain: config.personality.aiName (Settings → Personality,
  // user-editable) → IDENTITY.md fallback, delivered via get-build-config.
  // Renaming the agent in Personality changes the tag on next boot;
  // no build displayName ever leaks into it; no name → no tag.
  // ── Instance Title (A6 harness-fleet-instance-name, 2026-12-10) ──────────
  // Every instance in the fleet used to show the SAME window title "YOY AI":
  // index.html ships a hardcoded <title>YOY AI</title>, main.js no longer passes
  // a title to BrowserWindow, and substituteAll() returns early outside China.
  // The instance name already reaches the renderer through get-build-config
  // (appName = build displayName, falling back to "YOY AI"); apply it to the tab.
  // Rules: never in the China region (the China brand owns the title there);
  // never for the fallback value (standard product keeps "YOY AI" byte-identical);
  // idempotent, so a live refresh does not fight the brand pass.
  function applyInstanceTitle(cfg) {
    try {
      let brand = window.__YOY_BRAND__;
      if (brand && brand.region === "china") return;
      let name = cfg && typeof cfg.appName === "string" ? cfg.appName : "";
      if (!name || name === "YOY AI") return;
      if (document.title !== name) document.title = name;
    } catch (e) {
      /* best-effort instance title: a cosmetic label must never block the agent tag — non-fatal, safe to ignore */
      noteBrandTrail("applyInstanceTitle", e);
    }
  }

  function applyAgentLabel() {
    try {
      var bridge = (typeof window !== "undefined" && window.YOY) || null;
      if (!bridge || typeof bridge.getBuildConfig !== "function") return;
      bridge
        .getBuildConfig()
        .then(function (cfg) {
          applyInstanceTitle(cfg);
          var name = cfg && cfg.agentName;
          // purge legacy agent-name labels from previous placements
          try {
            ["agent-name-label", "hq-instance-label"].forEach(function (lid) {
              var old = document.getElementById(lid);
              if (old && old.parentNode) old.parentNode.removeChild(old);
            });
          } catch (e2) {
            /* optional legacy-label purge: cosmetic cleanup is best-effort and non-fatal; safe to ignore */
            noteBrandTrail("applyAgentLabel.legacyPurge", e2);
          }
          if (!name || name === "YOY" || name === "YOYAI" || name === "YOY AI" || name === "YOY AI AGENT") {
            // no personal name → no tag. Also purge a previously rendered tag,
            // otherwise renaming the agent back to "YOY" leaves the OLD name
            // stuck in the header (same stale-label class as the boot-only bug).
            try {
              var stale = document.getElementById("agent-name-lamp");
              if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
            } catch (e3) {
              /* optional stale-label purge: cosmetic cleanup is best-effort and non-fatal; safe to ignore */
              noteBrandTrail("applyAgentLabel.stalePurge", e3);
            }
            return;
          }
          var host = document.querySelector(".header-right");
          if (!host) return;
          var tag = document.getElementById("agent-name-lamp");
          if (!tag) {
            tag = document.createElement("span");
            tag.id = "agent-name-lamp";
            host.insertBefore(tag, host.firstChild); // first slot in right block
          }
          tag.textContent = name;
          tag.title = name + " — your personal AI agent";
          tag.style.cssText =
            "font-size:13px;font-weight:800;letter-spacing:.4px;" +
            "color:var(--primary);background:var(--primary-light);" +
            "padding:6px 14px;border-radius:999px;white-space:nowrap;" +
            "overflow:hidden;text-overflow:ellipsis;max-width:240px;" +
            "line-height:1.3;cursor:default;align-self:center;margin-right:8px;display:inline-block;";
        })
        .catch(function (e) {
          /* cosmetic — ignore */
          noteBrandTrail("applyAgentLabel.getBuildConfig", e);
        });
    } catch (e) {
      /* best-effort cosmetic label: getBuildConfig unavailability is expected on plain browser preview — non-fatal, safe to ignore */
      noteBrandTrail("applyAgentLabel.bridge", e);
    }
  }

  // ── Live refresh on settings write ────────────────────────────
  // applyAgentLabel() used to run only at boot, so renaming the agent in
  // Settings left the header tag stale until the next restart. Confirmed live
  // 2026-11-23 on instance :9260 — saveConfig returned {success:true},
  // getConfig() and disk both carried the new aiName, and the header still
  // showed the OLD name at +1200ms.
  //
  // [!] The first fix wrapped window.YOY.savePersonality/saveConfig. That cannot
  // work: window.YOY is delivered by contextBridge and is FROZEN (verified live
  // on :9260 — Object.isFrozen===true, writable:false, defineProperty throws
  // "not extensible"). The assignment failed silently, so the "fix" was a no-op
  // in the app while a jsdom fixture (plain mutable object) made its unit test
  // green. PRIME LANE is now the main→renderer `config-saved` broadcast, consumed
  // in index-inline-stream-watchdog.js, which calls window.YOYBrand.refreshAgentLabel().
  // The wrapper below is kept ONLY as a fallback for hosts where the bridge is
  // mutable (tests / plain-browser preview) — it must never be assumed to exist.
  function installSaveRefreshHook() {
    try {
      var bridge = (typeof window !== "undefined" && window.YOY) || null;
      if (!bridge) return;
      if (typeof Object.isFrozen === "function" && Object.isFrozen(bridge)) return;
      ["savePersonality", "saveConfig"].forEach(function (fn) {
        var orig = bridge[fn];
        if (typeof orig !== "function" || orig.__agentLabelWrapped) return;
        var wrapped = function () {
          var out = orig.apply(bridge, arguments);
          if (out && typeof out.then === "function") {
            return out.then(function (res) {
              // only re-render when the write actually landed
              if (!res || res.success !== false) applyAgentLabel();
              return res;
            });
          }
          applyAgentLabel();
          return out;
        };
        wrapped.__agentLabelWrapped = true;
        try {
          bridge[fn] = wrapped;
          if (bridge[fn] !== wrapped) return; // frozen bridge: broadcast lane owns refresh
        } catch (e4) {
          return; // frozen bridge: broadcast lane owns refresh
        }
      });
    } catch (e) {
      /* best-effort label refresh hook: a frozen/absent bridge must never block boot — non-fatal, safe to ignore */
      noteBrandTrail("installSaveRefreshHook", e);
    }
  }

  // ── Boot ──────────────────────────────────────────────────────
  function boot() {
    installSaveRefreshHook();
    var bridge = (typeof window !== "undefined" && window.YOY) || null;
    if (bridge && typeof bridge.getBrand === "function") {
      bridge
        .getBrand()
        .then(function (res) {
          var brand = (res && res.brand) || FALLBACK;
          window.__YOY_BRAND__ = brand;
          substituteAll(brand);
          applyAgentLabel();
        })
        .catch(function () {
          window.__YOY_BRAND__ = FALLBACK;
          applyAgentLabel();
        });
    } else {
      window.__YOY_BRAND__ = FALLBACK;
      applyAgentLabel();
    }
  }

  // Expose for other renderer modules
  window.YOYBrand = {
    boot: boot,
    substituteAll: substituteAll,
    // explicit handle so a settings lane can force a re-render without a save
    refreshAgentLabel: applyAgentLabel,
    FALLBACK: FALLBACK,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
