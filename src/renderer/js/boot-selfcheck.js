// ═══════════════════════════════════════════════════════
// BOOT SELF-CHECK — makes silent UI failures VISIBLE
// ═══════════════════════════════════════════════════════
// Root cause this guards against: a single out-of-scope
// `window.X = X` export line throws a ReferenceError at
// parse/boot time, aborting the rest of that script — every
// later function in the SAME file silently never registers.
// Nothing logs, nothing breaks visibly; features just die.
//
// This runs after DOMContentLoaded and reports:
//   1. Duplicate element IDs
//   2. Inline handler fns (onclick/onchange/oninput...) that
//      are referenced but not defined on window
//   3. Tab buttons whose matching content panel is missing
//   4. AME-W25: data-i18n / -placeholder / -title keys that
//      are referenced in the DOM but MISSING from the EN
//      dictionary (user would see the raw key string).
// Results go to console (warn/error) + window.__YOY_BOOT_REPORT__.
// Zero side effects in normal operation.
(function () {
  "use strict";

  function collectInlineHandlers() {
    var handlers = {};
    var attrs = ["onclick", "onchange", "oninput", "onsubmit", "onkeydown"];
    var nodes = document.querySelectorAll("*");
    for (var i = 0; i < nodes.length; i++) {
      for (var a = 0; a < attrs.length; a++) {
        var raw = nodes[i].getAttribute && nodes[i].getAttribute(attrs[a]);
        if (!raw) continue;
        // Grab every identifier that looks like a function call: fn(
        var re = /(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g; // AME-W7: skip method calls a.fn()
        var m;
        while ((m = re.exec(raw)) !== null) {
          var name = m[1];
          // skip JS keywords/commonly built-in-ish in inline code
          if (
            [
              "if",
              "return",
              "typeof",
              "function",
              "for",
              "while",
              "switch",
              "catch",
              "new",
              "delete",
              "void",
              "in",
              "of",
              "do",
              "else",
              "case",
              "throw",
              "instanceof",
              "yield",
              "await",
            ].indexOf(name) !== -1
          )
            continue;
          handlers[name] = (handlers[name] || 0) + 1;
        }
      }
    }
    return handlers;
  }

  function findDuplicateIds() {
    var seen = {};
    var dupes = {};
    var all = document.querySelectorAll("[id]");
    for (var i = 0; i < all.length; i++) {
      var id = all[i].id;
      if (!id) continue;
      if (seen[id]) {
        dupes[id] = (dupes[id] || 1) + 1;
      } else {
        seen[id] = true;
      }
    }
    return dupes;
  }

  function checkTabs() {
    var missing = [];
    var btns = document.querySelectorAll(".tab[data-tab]");
    for (var i = 0; i < btns.length; i++) {
      var name = btns[i].getAttribute("data-tab");
      if (!name) continue;
      if (!document.getElementById("content-" + name)) {
        missing.push(name);
      }
    }
    return missing;
  }

  // AME-W25 — i18n key integrity. Flags keys present in the DOM but
  // absent from the EN dictionary (= user sees a raw key string).
  function checkI18n() {
    var missing = {};
    try {
      if (typeof TRANSLATIONS === "undefined" || !TRANSLATIONS || !TRANSLATIONS.en) return missing;
      var en = TRANSLATIONS.en;
      var attrs = ["data-i18n", "data-i18n-placeholder", "data-i18n-title"];
      var nodes = document.querySelectorAll("[data-i18n],[data-i18n-placeholder],[data-i18n-title]");
      for (var i = 0; i < nodes.length; i++) {
        for (var a = 0; a < attrs.length; a++) {
          var key = nodes[i].getAttribute && nodes[i].getAttribute(attrs[a]);
          if (key && en[key] === undefined) {
            missing[key] = (missing[key] || 0) + 1;
          }
        }
      }
    } catch (e) {
      /* never let the checker throw */
    }
    return missing;
  }

  function run() {
    var problems = [];

    // 1. duplicate ids
    var dupes = findDuplicateIds();
    Object.keys(dupes).forEach(function (id) {
      if (dupes[id] > 1) {
        problems.push("Duplicate ID: #" + id + " (" + dupes[id] + "×)");
      }
    });

    // 2. missing inline handler fns
    var handlers = collectInlineHandlers();
    var missingFns = [];
    Object.keys(handlers).forEach(function (name) {
      if (typeof window[name] !== "function") {
        missingFns.push(name);
      }
    });

    // 3. tabs without panels
    var missingTabs = checkTabs();

    // 4. i18n keys missing from the EN dictionary
    var missingI18n = Object.keys(checkI18n());

    var report = {
      duplicates: Object.keys(dupes).filter(function (k) {
        return dupes[k] > 1;
      }),
      missingHandlers: missingFns,
      missingTabPanels: missingTabs,
      missingI18n: missingI18n,
      timestamp: new Date().toISOString(),
    };
    window.__YOY_BOOT_REPORT__ = report;

    var total = problems.length + missingFns.length + missingTabs.length + missingI18n.length;
    if (total === 0) {
      console.log("%c[YOY boot-check] ✅ clean — 0 issues", "color:#22c55e;font-weight:600");
      return report;
    }

    console.warn("%c[YOY boot-check] ⚠️ " + total + " issue(s) detected", "color:#f59e0b;font-weight:700");
    problems.forEach(function (p) {
      console.warn("  • " + p);
    });
    missingFns.forEach(function (fn) {
      console.error(
        "  • Inline handler calls UNKNOWN fn: " + fn + "() — likely a boot-aborted export (check file scope).",
      );
    });
    missingTabs.forEach(function (t) {
      console.warn("  • Tab button '" + t + "' has no #content-" + t + " panel.");
    });
    if (missingI18n.length) {
      console.warn(
        "  • " +
          missingI18n.length +
          " data-i18n key(s) missing from EN dict (user sees raw key): " +
          missingI18n.slice(0, 20).join(", ") +
          (missingI18n.length > 20 ? " …" : ""),
      );
    }

    return report;
  }

  // Run after DOM ready, defer a tick so all defer scripts executed.
  if (document.readyState === "complete" || document.readyState === "interactive") {
    setTimeout(run, 0);
  } else {
    document.addEventListener("DOMContentLoaded", function () {
      setTimeout(run, 0);
    });
  }

  // ── Approval-scope notice (2026-11-24) ─────────────────────────────────
  // The boot migration drops bare "Always Allow" grants for argument-scoped
  // tools (one click on `ls -la` must not authorise every later command). It
  // recorded the count in `approvalScopeNotice` — and NOTHING displayed it, so
  // the user lost permanent grants with no explanation. That is the same
  // silent-failure class this file exists to surface, so it is announced here:
  // once, on the first boot after a migration, then cleared on the main side so
  // it can never nag.
  function announceApprovalScope() {
    try {
      var api = window.YOY || (window.yoy && window.yoy.api);
      if (!api || typeof api.takeApprovalScopeNotice !== "function") return;
      Promise.resolve(api.takeApprovalScopeNotice())
        .then(function (res) {
          var n = res && res.count ? Number(res.count) : 0;
          if (!n) return;
          var msg =
            "🔐 For your security, " +
            n +
            ' old "Always allow" rule(s) now apply only to the exact action you approved — you may be asked again.';
          if (typeof window.showToast === "function") window.showToast(msg, "error");
          else console.warn("[approval-scope] " + msg);
        })
        .catch(function (e) {
          console.warn("[approval-scope] notice failed:", e && e.message ? e.message : e);
        });
    } catch (e) {
      console.warn("[approval-scope] announce failed:", e && e.message ? e.message : e);
    }
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    setTimeout(announceApprovalScope, 400);
  } else {
    document.addEventListener("DOMContentLoaded", function () {
      setTimeout(announceApprovalScope, 400);
    });
  }
})();
