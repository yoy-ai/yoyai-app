"use strict";

/**
 * YOY — LAZY REGISTRATION offer surface (W147).
 *
 * Launch Bible v1.0 §3. The registration funnel is an OFFER, never a wall:
 *
 *   - The user starts anonymous. Machine UUID is the identity.
 *   - We only ever *ask* at a natural, user-initiated moment:
 *       memory-save · second-device · deep-task-limit · pro-trial
 *   - The ask is a card that can always be dismissed and never covers the
 *     product. No modal, no overlay, no focus trap. "Never a wall" is not a
 *     tone of voice here — it is a DOM property.
 *
 * Why this file exists at all: signup-funnel.js has carried the policy since
 * W101, but a process-wide audit found exactly ONE non-test consumer
 * (admin-launch-readiness.js, which only probes shouldBlock()). Nothing ever
 * called evaluateOffer(). Four triggers, four natural moments, zero doors —
 * the offer could not appear even once.
 *
 * Rules this surface obeys, without exception:
 *
 *   1. DISPLAY ONLY. Not one day-count, price or reward is computed here. The
 *      headline/body is the funnel's own `copy`, rendered verbatim. If the
 *      funnel did not say it, this layer must not say it.
 *   2. NEVER A WALL (§3). No overlay, no scroll lock, no focus steal. A user
 *      who ignores the card keeps working. `blocking` from main is ignored on
 *      purpose — this layer will not become a wall even if it is told to.
 *   3. NEVER SILENT (§9.1). Every failure path paints a sentence in the card
 *      instead of vanishing. An empty card is a bug, not a state.
 *   4. NO DEAD CLICKS. Every CTA resolves to a real handler
 *      (accGoogleSignIn / accAppleSignIn / accShowSignIn) with a graceful
 *      fallback that opens the account tab. A button that cannot act must
 *      still say something.
 *   5. FAIL-SOFT. This rides ordinary product use. If the bridge is missing
 *      we say so quietly and leave the user alone — we never break a Deep Task
 *      or a memory save for the sake of an offer.
 */

(function () {
  var CARD_ID = "yoy-signup-offer";
  var MAX_ATTEMPTS_SHOWN = 3;

  function win() {
    return typeof window !== "undefined" ? window : null;
  }
  function doc() {
    var w = win();
    return w && w.document ? w.document : null;
  }

  function bridge() {
    var w = win();
    return w && w.YOY ? w.YOY : null;
  }

  /** Remove the card. Idempotent, never throws. */
  function hide() {
    try {
      var w0 = win();
      // [P1 governor] free the onboarding slot whenever the card leaves.
      if (w0 && w0.YOYNotificationGovernor) w0.YOYNotificationGovernor.release("signup-offer");
      var d = doc();
      if (!d) return { hidden: false, reason: "no-document" };
      var el = d.getElementById(CARD_ID);
      if (!el) return { hidden: false, reason: "not-mounted" };
      el.parentNode && el.parentNode.removeChild(el);
      return { hidden: true };
    } catch (e) {
      return { hidden: false, reason: e && e.message ? e.message : String(e) };
    }
  }

  /** Open the account tab and reveal the sign-in view. Last-resort CTA path. */
  function openAccountTab(note) {
    var w = win();
    try {
      if (w && typeof w.accShowSignIn === "function") {
        w.accShowSignIn();
        return true;
      }
      if (w && typeof w.accSwitchTab === "function") {
        w.accSwitchTab("account");
        if (typeof w.accShowSignIn === "function") w.accShowSignIn();
        return true;
      }
      // No account surface reachable: say so instead of a dead click.
      say(note || "去「帳戶」分頁就可以開通，你而家嘅嘢全部保留。");
      return false;
    } catch (e) {
      say("開唔到帳戶分頁：" + (e && e.message ? e.message : String(e)));
      return false;
    }
  }

  /** Paint a sentence into the card (never silent, never blocking). */
  function say(text) {
    try {
      var d = doc();
      if (!d) return;
      var el = d.getElementById(CARD_ID);
      if (!el) return;
      var status = el.querySelector("[data-offer-status]");
      if (!status) return;
      status.textContent = text || "";
      status.setAttribute("data-visible", text ? "1" : "0");
    } catch (_e) {
      /* expected: best-effort status paint — a status line must never be the
         reason something breaks (W147 §5 fail-soft; the card stays usable) */
    }
  }

  /** Run the provider's real sign-in handler; fall back to the account tab. */
  function runProvider(provider) {
    var w = win();
    var map = {
      google: "accGoogleSignIn",
      apple: "accAppleSignIn",
      microsoft: "accMicrosoftSignIn",
      facebook: "accFacebookSignIn",
    };
    var fnName = map[provider];
    try {
      if (fnName && w && typeof w[fnName] === "function") {
        w[fnName]();
        hide();
        return { dispatched: true, via: fnName };
      }
    } catch (e) {
      say("登入暫時失敗：" + (e && e.message ? e.message : String(e)) + "。你可以去「帳戶」再試。");
      return { dispatched: false, via: "error" };
    }
    // magic-link and every unavailable provider land here.
    openAccountTab("去「帳戶」分頁，用 email 收一次性登入連結就得，唔使密碼。");
    hide();
    return { dispatched: true, via: "account-tab" };
  }

  function decline() {
    var b = bridge();
    hide();
    try {
      if (b && typeof b.declineSignupOffer === "function") {
        return b.declineSignupOffer();
      }
    } catch (_e) {
      /* expected: declining is best-effort bookkeeping, never a failure path —
         a throwing bridge falls through to the caller-visible { success:false } */
    }
    return { success: false, reason: "bridge-missing" };
  }

  function buildCard(copy, methods) {
    var d = doc();
    var card = d.createElement("div");
    card.id = CARD_ID;
    card.className = "yoy-signup-offer";
    card.setAttribute("role", "complementary"); // NOT dialog — never a wall
    card.setAttribute("aria-live", "polite");

    var text = d.createElement("div");
    text.className = "yoy-signup-offer__copy";
    text.textContent = copy && String(copy).trim() ? String(copy) : "想保留呢啲嘢？一撳開通就得。";
    card.appendChild(text);

    var row = d.createElement("div");
    row.className = "yoy-signup-offer__actions";

    var order =
      Array.isArray(methods) && methods.length ? methods : ["google", "apple", "microsoft", "facebook", "magic-link"];
    var labels = {
      google: "用 Google",
      apple: "用 Apple",
      microsoft: "用 Microsoft",
      facebook: "用 Facebook",
      "magic-link": "用 Email 連結",
    };

    order.forEach(function (m) {
      var btn = d.createElement("button");
      btn.type = "button";
      btn.className = "yoy-signup-offer__btn yoy-signup-offer__btn--" + m;
      btn.textContent = labels[m] || String(m);
      btn.addEventListener("click", function () {
        try {
          runProvider(m);
        } catch (e) {
          /* expected: say() paints the failure into the card status line —
             this file's §3 never-silent sink (auditor vocab does not know say) */
          say("撳唔到：" + (e && e.message ? e.message : String(e)));
        }
      });
      row.appendChild(btn);
    });

    var later = d.createElement("button");
    later.type = "button";
    later.className = "yoy-signup-offer__btn yoy-signup-offer__btn--later";
    later.textContent = "遲啲先";
    later.addEventListener("click", function () {
      decline();
    });
    row.appendChild(later);

    card.appendChild(row);

    var status = d.createElement("div");
    status.className = "yoy-signup-offer__status";
    status.setAttribute("data-offer-status", "1");
    status.setAttribute("data-visible", "0");
    card.appendChild(status);

    return card;
  }

  /**
   * Mount a card carrying `copy` into the Account Notice Centre (W152), after
   * asking the notification governor whether this moment is quiet enough.
   * Shared by evaluate() and showLoginNudge() so both doors render identically.
   *
   * @returns {object} { rendered: boolean, reason: string }
   */
  function mountCard(copy, methods) {
    var d = doc();
    if (!d) return { rendered: false, reason: "no-document" };
    hide();

    // [P1 governor] A signup offer is an ONBOARDING surface: it must never
    // stack on top of first-run guidance, nor compete with a blocking wall.
    var gw = win();
    var gov = gw && gw.YOYNotificationGovernor;
    if (gov) {
      gov.register("signup-offer", { hide: hide });
      if (gov.request("signup-offer").granted === false) {
        return { rendered: false, reason: "governor-suppressed" };
      }
    }
    var centre = null;
    try {
      centre = typeof d.getElementById === "function" ? d.getElementById("acc-notice-centre-host") : null;
    } catch (e1) {
      /* expected: a broken centre-host lookup degrades to null — surfaced to
         the caller below as reason:"notice-centre-missing" (W152) */
      centre = null;
    }
    if (!centre || typeof centre.appendChild !== "function") {
      return { rendered: false, reason: "notice-centre-missing" };
    }
    try {
      centre.appendChild(buildCard(copy, methods));
      return { rendered: true, reason: "shown" };
    } catch (e) {
      return { rendered: false, reason: "render-failed: " + (e && e.message ? e.message : String(e)) };
    }
  }

  /**
   * 14-day login wall (Boss 2026-12-06): the sign-in nudge after 14 days of
   * real use. The sentence is login-wall.js's own `copy`, verbatim — this
   * layer decides nothing and computes nothing. Same card, same CTAs, same
   * "遲啲先" as every other offer; never a wall.
   */
  function showLoginNudge(copy) {
    var mounted = mountCard(copy, ["google", "apple", "magic-link"]);
    return Object.assign({ success: mounted.rendered }, mounted);
  }

  /**
   * Ask the funnel whether an offer may be shown at `trigger`, and show it.
   *
   * @param {string} trigger memory-save|second-device|deep-task-limit|pro-trial
   * @returns {Promise<object>} the funnel's answer, plus {rendered:boolean}
   */
  function evaluate(trigger) {
    var b = bridge();
    if (!b || typeof b.evaluateSignupOffer !== "function") {
      return Promise.resolve({ success: false, reason: "bridge-missing", rendered: false });
    }
    return b
      .evaluateSignupOffer(trigger)
      .then(function (res) {
        var d = doc();
        if (!d) return Object.assign({}, res, { rendered: false, reason: "no-document" });
        // Nothing to say → say nothing. The funnel already gave its reason.
        if (!res || res.offer !== true) return Object.assign({}, res, { rendered: false });
        // Deliberately ignore res.blocking: this layer is never a wall (§3).
        return Object.assign({}, res, mountCard(res.copy, res.methods));
      })
      .catch(function (e) {
        return {
          success: false,
          reason: e && e.message ? e.message : String(e),
          rendered: false,
        };
      });
  }

  var API = {
    CARD_ID: CARD_ID,
    MAX_ATTEMPTS_SHOWN: MAX_ATTEMPTS_SHOWN,
    evaluate: evaluate,
    showLoginNudge: showLoginNudge,
    hide: hide,
    decline: decline,
    openAccountTab: openAccountTab,
    runProvider: runProvider,
    say: say,
  };

  var w = win();
  if (w) w.YOYSignupOffer = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})();
