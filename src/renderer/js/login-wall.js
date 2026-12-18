"use strict";

/**
 * YOY — 14-DAY LOGIN WALL, renderer trigger (Boss 2026-12-06 / relay 2026-12-07).
 *
 * THE RULE: early access is free and unlimited. Once a user has genuinely
 * USED YOY for 14 days (first Deep Task, never app-open) we ASK them to sign
 * in. They keep using it for free afterwards.
 *
 * Why a separate file and not a line inside signup-offer.js:
 *   signup-offer.js is pinned by W147 as a pure DISPLAY surface with no
 *   decision logic of its own — a structural guard asserts it holds no modal /
 *   overlay construct. This file is the one place that DECIDES to ask; it
 *   borrows the already-tested card instead of building a second one.
 *
 * Invariants, without exception:
 *   1. NEVER A WALL. If main ever answers blocking:true we refuse to show the
 *      card at all rather than render something that could stop work.
 *   2. ASK ONCE PER SESSION. Main already latches (reason "already-asked");
 *      this layer additionally latches per page load so a re-run of the boot
 *      hook can never double-ask even if the IPC layer changes.
 *   3. FAIL-SOFT. No path throws, no path blocks boot, no path touches a
 *      Deep Task. A missing bridge simply means nothing happens.
 *   4. DISPLAY ONLY. The sentence shown is main's own `copy`, verbatim.
 */

(function () {
  var askedThisPage = false;

  // The two swallowed sites below log DIRECTLY (console.debug), which is the
  // handler form scripts/audit-silent-catch.cjs recognises. Do not route them
  // through a helper: that audit does not follow callees, so a helper sink
  // scores the call site SILENT forever.

  function win() {
    return typeof window !== "undefined" ? window : null;
  }

  function bridge() {
    var w = win();
    return w && w.YOY ? w.YOY : null;
  }

  function offer() {
    var w = win();
    return w && w.YOYSignupOffer ? w.YOYSignupOffer : null;
  }

  /**
   * Ask main whether a sign-in nudge is due; if it is, show the existing
   * offer card carrying main's own sentence.
   *
   * @param {object} [deps] injectable for tests
   * @returns {Promise<{asked: boolean, rendered: boolean, reason: string}>}
   */
  function check(deps) {
    var d = deps || {};
    var b = d.bridge || bridge();
    var off = d.offer || offer();

    if (askedThisPage) {
      return Promise.resolve({ asked: false, rendered: false, reason: "already-asked" });
    }
    if (!b || typeof b.evaluateLoginWall !== "function") {
      return Promise.resolve({ asked: false, rendered: false, reason: "bridge-missing" });
    }

    var verdict;
    try {
      verdict = b.evaluateLoginWall();
    } catch (e) {
      return Promise.resolve({
        asked: false,
        rendered: false,
        reason: "bridge-threw: " + (e && e.message ? e.message : String(e)),
      });
    }
    if (!verdict || typeof verdict.then !== "function") {
      verdict = Promise.resolve(verdict);
    }

    return verdict
      .then(function (res) {
        // Fail-soft: an unavailable or "do not ask" verdict is a quiet no-op.
        if (!res || res.success !== true || res.ask !== true) {
          return { asked: false, rendered: false, reason: (res && res.reason) || "no-verdict" };
        }
        // NEVER A WALL (§3): refuse to relay a blocking verdict.
        if (res.blocking === true) {
          return { asked: false, rendered: false, reason: "refused-blocking" };
        }
        askedThisPage = true;

        if (!off || typeof off.showLoginNudge !== "function") {
          // No card surface reachable: open the account sign-in so the ask is
          // never a dead end.
          var w = win();
          if (w && typeof w.accShowSignIn === "function") {
            try {
              w.accShowSignIn();
            } catch (e2) {
              console.debug(
                "[YOYLoginWall] accShowSignIn fallback failed: " + (e2 && e2.message ? e2.message : String(e2)),
              );
            }
          }
          return { asked: true, rendered: false, reason: "card-surface-missing" };
        }

        var shown;
        try {
          shown = off.showLoginNudge(res.copy);
        } catch (e3) {
          return {
            asked: true,
            rendered: false,
            reason: "render-threw: " + (e3 && e3.message ? e3.message : String(e3)),
          };
        }
        var p = shown && typeof shown.then === "function" ? shown : Promise.resolve(shown);
        return p.then(function (r) {
          return {
            asked: true,
            rendered: Boolean(r && r.rendered === true),
            reason: (r && r.reason) || "shown",
          };
        });
      })
      .catch(function (e) {
        return {
          asked: false,
          rendered: false,
          reason: "bridge-rejected: " + (e && e.message ? e.message : String(e)),
        };
      });
  }

  /** Test seam: forget the per-page latch. */
  function _reset() {
    askedThisPage = false;
  }

  var API = { check: check, _reset: _reset };

  var w = win();
  if (w) w.YOYLoginWall = API;

  // Boot hook — same seam entitlement-meter.js uses. Deferred scripts run
  // before DOMContentLoaded fires, so YOYSignupOffer is already parsed here.
  // A new page load is a new session: ask main once, then never again.
  if (typeof document !== "undefined" && typeof w !== "undefined" && w) {
    var boot = function () {
      try {
        var r = check();
        if (r && typeof r.catch === "function") {
          r.catch(function (bootErr) {
            console.debug(
              "[YOYLoginWall] boot check rejected: " + (bootErr && bootErr.message ? bootErr.message : String(bootErr)),
            );
          });
        }
      } catch (e) {
        console.debug("[YOYLoginWall] boot check threw: " + (e && e.message ? e.message : String(e)));
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }

  if (typeof module !== "undefined" && module.exports) module.exports = API;
})();
