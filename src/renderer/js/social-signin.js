/**
 * social-signin.js — Google / Apple / Microsoft / Facebook one-click sign-in.
 * Loaded AFTER account.js, so these window.* handlers replace its pre-W123 dead
 * copies (r31 pins account.js verbatim; it cannot be edited). The W123 contract
 * — read the result, always speak, never lie, literal bridge calls — lives in
 * ONE owner: the w123-social-signin.test.js header. Read it before editing.
 */
(function () {
  "use strict";

  var LABELS = {
    google: "Google",
    apple: "Apple",
    microsoft: "Microsoft",
    facebook: "Facebook",
  };

  function say(kind, msg) {
    try {
      if (typeof window !== "undefined" && typeof window.showToast === "function") {
        window.showToast(msg, kind);
        return true;
      }
      if (typeof console !== "undefined") console.warn("[social-signin] " + msg);
    } catch (e) {
      // Bounded trail: the messenger must never break the sign-in path.
      if (typeof console !== "undefined") console.warn("[social-signin] toast failed:", e && e.message);
    }
    return false;
  }

  /** Return the bridge method NAME if it is callable, else null. Read-only probe. */
  function bridgeMethod(provider) {
    if (typeof window === "undefined") return null;
    var acc = window.YOY && window.YOY.account;
    if (!acc) return null;
    var name = "signInWith" + provider.charAt(0).toUpperCase() + provider.slice(1);
    return typeof acc[name] === "function" ? name : null;
  }

  /**
   * Run one social sign-in and report the truth.
   * @returns {Promise<{ok:boolean, error?:string}>}
   */
  async function runSocialSignIn(provider) {
    var label = LABELS[provider];
    if (!label) {
      say("error", "Sign-in is not available for this provider — please use email.");
      return { ok: false, error: "unknown-provider" };
    }

    if (!bridgeMethod(provider)) {
      say("info", label + " sign-in is unavailable in this build — please use email instead.");
      return { ok: false, error: "bridge-missing" };
    }

    try {
      // The browser hand-off can take seconds and the whole flow up to 3 minutes.
      // Without this the button looks dead and the user clicks it again.
      say("info", "Opening your browser to finish " + label + " sign-in\u2026");

      var res;
      if (provider === "google") res = await window.YOY.account.signInWithGoogle();
      else if (provider === "apple") res = await window.YOY.account.signInWithApple();
      else if (provider === "microsoft") res = await window.YOY.account.signInWithMicrosoft();
      else res = await window.YOY.account.signInWithFacebook();

      // The IPC layer resolves with { success:false } on failure — it never throws.
      // Missing this check is exactly what made failed sign-ins silent.
      if (res && res.success === false) {
        var reason = res.error || "the sign-in service did not say why";
        say("error", label + " sign-in failed: " + reason);
        return { ok: false, error: reason };
      }

      say("success", label + " sign-in successful.");
      if (typeof window.loadAccountTab === "function") await window.loadAccountTab();
      return { ok: true };
    } catch (e) {
      var msg = e && e.message ? e.message : String(e);
      say("error", label + " sign-in failed: " + msg);
      return { ok: false, error: msg };
    }
  }

  function accGoogleSignIn() {
    return runSocialSignIn("google");
  }
  function accAppleSignIn() {
    return runSocialSignIn("apple");
  }
  function accMicrosoftSignIn() {
    return runSocialSignIn("microsoft");
  }
  function accFacebookSignIn() {
    return runSocialSignIn("facebook");
  }

  if (typeof window !== "undefined") {
    // Loaded after account.js, so these replace its older silent versions.
    window.accGoogleSignIn = accGoogleSignIn;
    window.accAppleSignIn = accAppleSignIn;
    window.accMicrosoftSignIn = accMicrosoftSignIn;
    window.accFacebookSignIn = accFacebookSignIn;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      runSocialSignIn: runSocialSignIn,
      PROVIDER_LABELS: LABELS,
      accGoogleSignIn: accGoogleSignIn,
      accAppleSignIn: accAppleSignIn,
      accMicrosoftSignIn: accMicrosoftSignIn,
      accFacebookSignIn: accFacebookSignIn,
    };
  }
})();
