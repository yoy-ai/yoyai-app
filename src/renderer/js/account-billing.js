// _toastFail is owned by ui-utilities.js (single owner, next to showToast);
// this duplicate was dead code — load order made this copy silently win.

// ── i18n (R84b) ────────────────────────────────────────────────────────
// Same contract as the account panes: window.t(key, englishFallback) falls back
// to the English sentence, so routing through it never regresses the English UI.
function _accBTr(key, fallback) {
  try {
    var v = typeof window !== "undefined" && typeof window.t === "function" ? window.t(key, fallback) : "";
    return v || fallback;
  } catch (err) {
    return fallback;
  }
}

// Beta sign up
async function doBetaSignUp() {
  // [2026-11-23 16:05] The LIVE signup inputs had no maxlength at all, so a long paste became the stored first/last
  // name and email. Bound them at the markup AND here: maxlength stops typing, this stops everything else (paste into a
  // detached node, restored values, programmatic writes). Code-point safe so an emoji name is not cut in half.
  const _cap = (v, n) => {
    const t = typeof v === "string" ? v : "";
    return t.length > n ? Array.from(t).slice(0, n).join("") : t;
  };
  const firstName = _cap(document.getElementById("acc-beta-fname")?.value?.trim(), 40);
  const lastName = _cap(document.getElementById("acc-beta-lname")?.value?.trim(), 40);
  // [2026-11-23 23:48 row A1-class-repeat:acc-false-consent] Consent must be read from the control the user can
  // actually see and click. The hidden #acc-beta-* carriers have no user agency of their own: a stale build, a
  // Chromium form-state restore, or a hardcoded attribute can leave a carrier ticked while nothing on screen is
  // ticked — that is exactly how a gdpr_consent / age_confirmed / terms record got fabricated. Visible control
  // is authoritative whenever it exists; the carrier is only a fallback for markup that has not shipped it yet.
  const _consent = (visibleId, carrierId) => {
    const visible = document.getElementById(visibleId);
    if (visible) return visible.checked === true;
    return document.getElementById(carrierId)?.checked === true;
  };
  const ageConfirmed = _consent("acc-su-age", "acc-beta-age");
  const email = _cap(document.getElementById("acc-beta-email")?.value?.trim(), 254);
  const password = document.getElementById("acc-beta-password")?.value;
  const country = document.getElementById("acc-beta-country")?.value;
  const stateEl = document.getElementById("acc-beta-state");
  const state = document.getElementById("acc-beta-state-row")?.style.display !== "none" ? stateEl?.value?.trim() : "";
  const phoneRaw = document.getElementById("acc-beta-phone")?.value?.trim();
  const phonePrefix = document.getElementById("acc-phone-prefix")?.value || "";
  const phone = phoneRaw && phonePrefix !== "+" ? phonePrefix + phoneRaw.replace(/^0+/, "") : phoneRaw;
  const city = document.getElementById("acc-beta-city")?.value?.trim();
  const referralSource = document.getElementById("acc-beta-referral")?.value;
  const termsAccepted = _consent("acc-su-terms", "acc-beta-terms");
  // A visible #acc-su-gdpr control now exists, so this guard is live; never default it to true.
  const gdprConsent = _consent("acc-su-gdpr", "acc-beta-gdpr");
  const emailConsent = _consent("acc-su-email-consent", "acc-beta-emailconsent");

  // Validation
  const confirmPw = document.getElementById("acc-beta-confirm-pw")?.value || "";
  if (!firstName) {
    showToast("Please enter your first name", "error");
    return;
  }
  if (!lastName) {
    showToast("Please enter your last name", "error");
    return;
  }
  if (password !== confirmPw) {
    showToast("Passwords do not match", "error");
    return;
  }
  if (!email) {
    showToast("Please enter your email", "error");
    return;
  }
  if (!password || password.length < 8) {
    showToast("Password must be at least 8 characters", "error");
    return;
  }
  if (!country) {
    showToast("Please select your country", "error");
    return;
  }
  if (document.getElementById("acc-beta-state-row")?.style.display !== "none" && !state) {
    showToast("Please select your state/province", "error");
    return;
  }
  if (!ageConfirmed) {
    showToast("Please confirm you are 13 or older to continue", "error");
    return;
  }
  if (!termsAccepted) {
    showToast("Please accept the Terms & Conditions to continue", "error");
    return;
  }
  // [2026-11-23 20:06] With a REAL consent control on screen (#acc-su-gdpr), this guard is finally reachable - it used
  // to be dead code because the carrier was hidden and pre-checked, and the app recorded consent nobody gave. Consent is
  // a separate affirmative act from accepting the Terms, so it gets its own message.
  if (!gdprConsent) {
    showToast("Please give consent to data processing to continue", "error");
    return;
  }

  showToast("Joining beta...", "info");
  try {
    const profileData = {
      firstName,
      lastName,
      phone,
      city,
      state,
      country,
      referralSource,
      emailConsent,
      gdprConsent,
    };
    const result = await window.YOY.account.signUpBeta(email, password, profileData);
    if (result?.code === "EMAIL_CONFIRM_REQUIRED") {
      // [A1 gdpr-consent-nosession 2026-11-23] No session yet = the normal email-confirm flow, not a failure.
      // Route to the verify page with the right instruction instead of a generic error toast.
      showToast("Check your email to verify your account, then sign in.", "success");
      accShowVerify(email);
    } else if (result?.success) {
      showToast("Welcome to YOY Beta! Check your email to verify your account.", "success");
      await _startUsageTracking();
      // If already verified/logged in (magic link or auto-verify) → go to profile
      // Otherwise → show verify email page
      if (result.emailVerified || result.loggedIn) {
        await loadAccountTab();
        setTimeout(() => {
          const persContent = document.getElementById("content-personality");
          if (persContent?.classList.contains("active")) {
            if (typeof loadPersonalitySettings === "function") loadPersonalitySettings();
          }
        }, 1500);
      } else {
        accShowVerify(email);
      }
    } else {
      // [2026-11-23 12:34 A1 signup-duplicate-email] A duplicate address is not a failure the user can retry away —
      // give them the road that actually exists (sign in) instead of a generic "try again" that loops.
      if (result?.code === "EMAIL_TAKEN") {
        showToast(result.error || "An account already exists for this email.", "error");
        if (typeof accShowSignIn === "function") accShowSignIn();
      } else {
        showToast(result?.error || "Beta signup failed. Please try again.", "error");
      }
    }
  } catch (e) {
    _toastFail("Beta signup error: " + e.message, e);
  }
}

// Forgot password
async function doForgotPassword() {
  const email = document.getElementById("acc-si-email")?.value?.trim();
  if (!email) {
    showToast("Enter your email address first, then click Forgot password", "error");
    return;
  }
  try {
    await window.YOY.account.resetPassword(email);
    showToast("Password reset email sent to " + email, "success");
  } catch (e) {
    _toastFail("Reset failed: " + e.message, e);
  }
}

// Sign out
async function doSignOut() {
  if (
    !(await _yoyConfirm({
      icon: "👤",
      title: "Sign out?",
      body: "You can sign back in anytime.",
      okText: _accBTr("acc_sign_out", "Sign Out"),
      okColor: "#666",
    }))
  )
    return;
  try {
    if (window.YOY?.account?.signOut) {
      await window.YOY.account.signOut();
    }
    showToast("Signed out", "success");
    await loadAccountTab();
  } catch (e) {
    _toastFail("Sign out error: " + e.message, e);
  }
}

// Change password prompt
function doChangePasswordPrompt() {
  showToast("Password change: use Forgot Password on the sign-in screen, or contact support@yoyai.io", "info");
}

// Delete account
async function doDeleteAccount() {
  if (
    !(await _yoyConfirm({
      icon: "⚠️",
      title: "Delete account permanently?",
      body: "This cannot be undone. All your data will be removed.",
      okText: "Delete Account",
      okColor: "#EF4444",
    }))
  )
    return;
  // D49-F001 FIX: Electron blocks native prompt() → red toast
  // "prompt() is not supported". Self-contained inline modal instead.
  const confirmed = await new Promise(function (resolve) {
    var ov = document.createElement("div");
    ov.style.cssText =
      "position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999;";
    ov.innerHTML =
      '<div style="background:var(--card-bg,#fff);color:var(--text,#111);border-radius:12px;padding:20px;width:min(420px,90vw);box-shadow:0 20px 60px rgba(0,0,0,.3);">' +
      '<div style="font-weight:600;font-size:14px;margin-bottom:10px;">Type DELETE to confirm:</div>' +
      '<input id="_delAccInput" style="width:100%;padding:9px;border:1px solid var(--border,#ccc);border-radius:8px;box-sizing:border-box;font-size:13px;" />' +
      '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;">' +
      '<button id="_delAccCancel" style="padding:7px 14px;border:1px solid var(--border,#ccc);border-radius:8px;background:transparent;cursor:pointer;">' +
      _accBTr("acc_cancel", "Cancel") +
      "</button>" +
      '<button id="_delAccOk" style="padding:7px 14px;border:none;border-radius:8px;background:#EF4444;color:#fff;cursor:pointer;">' +
      _accBTr("rt_confirm_2", "Confirm") +
      "</button>" +
      "</div></div>";
    document.body.appendChild(ov);
    var inp = ov.querySelector("#_delAccInput");
    inp.focus();
    function done(v) {
      ov.remove();
      resolve(v);
    }
    ov.querySelector("#_delAccOk").onclick = function () {
      done(inp.value);
    };
    ov.querySelector("#_delAccCancel").onclick = function () {
      done(null);
    };
    inp.onkeydown = function (e) {
      if (e.key === "Enter") done(inp.value);
      if (e.key === "Escape") done(null);
    };
  });
  if (confirmed !== "DELETE") {
    showToast("Account deletion cancelled", "info");
    return;
  }
  // ── U-B1 (2026-11-10): real close — ban + full data retention ──
  // Boss directive: closing blocks sign-in but KEEPS all data (no deletes).
  showToast("Closing your account...", "info");
  let result = null;
  try {
    if (window.YOY?.account?.closeAccount) {
      result = await window.YOY.account.closeAccount();
    }
  } catch (e) {
    result = { success: false, error: e?.message || "network" };
  }

  if (result && result.success) {
    // Closed server-side. Now sign out THIS device (session.json cleared);
    // even if local sign-out hiccups, the account is already closed — log and continue.
    try {
      if (window.YOY?.account?.signOut) await window.YOY.account.signOut();
    } catch (e) {
      console.warn("[account-billing] post-close signOut failed:", e?.message || e);
    }
    showToast(
      "Your account has been closed. Your data is retained per our privacy policy. You have been signed out.",
      "success",
    );
    return;
  }

  // Fail-soft: honest fallback — actionable mailto instead of a dead end.
  const reason =
    result && (result.deployState === "not_deployed" || result.error === "not_deployed")
      ? "online closure is being rolled out"
      : "an error occurred (" + ((result && result.error) || "network") + ")";
  showToast(
    "Could not close your account automatically (" + reason + "). Opening email to support@yoyai.io...",
    "error",
  );
  setTimeout(() => {
    window.location.href =
      "mailto:support@yoyai.io?subject=" +
      encodeURIComponent("Close my account") +
      "&body=" +
      encodeURIComponent("Please close my YOY AI account.");
  }, 1200);
}

// Toggle edit profile panel
function toggleEditProfile() {
  const panel = document.getElementById("acc-edit-panel");
  const btn = document.getElementById("acc-edit-btn");
  if (!panel || !btn) return;
  if (panel.style.display === "none") {
    panel.style.display = "block";
    btn.textContent = _accBTr("acc_cancel", "Cancel");
  } else {
    panel.style.display = "none";
    btn.textContent = _accBTr("any_edit", "Edit");
  }
}

// Save profile
async function saveProfile() {
  const name = document.getElementById("acc-name")?.value?.trim() || "";
  const phone = document.getElementById("acc-phone")?.value?.trim() || "";
  try {
    // Update Supabase profile
    if (window.YOY?.account?.getStatus) {
      const status = await window.YOY.account.getStatus();
      if (status?.loggedIn) {
        // Will be wired fully when updateProfile IPC is added
        // For now: save locally and update display
      }
    }
    // Merge with existing saved account data (preserve uiLanguage, etc.)
    const _existing = JSON.parse(localStorage.getItem("YOY-account") || "{}");
    localStorage.setItem("YOY-account", JSON.stringify({ ..._existing, name, phone }));
    // Update display
    const nameEl = document.getElementById("acc-si-displayname");
    if (nameEl && name) nameEl.textContent = name;
    const avatarEl = document.getElementById("acc-avatar-circle");
    if (avatarEl && name) avatarEl.textContent = name[0].toUpperCase();
    toggleEditProfile();
    showToast("Profile saved!", "success");
    restoreChatInputFocus();
  } catch (e) {
    _toastFail("Save failed: " + e.message, e);
  }
}

// [2026-12-07] WHY: this used to `await window.YOY.checkForUpdates()` and drop the answer. The
// `check-for-updates` IPC already returns { available, version, reason } (reason is
// "up-to-date" | "update-found" | "dev-skipped", pinned by update-check-truth.test.js), so the app
// knew the result and never showed it — a user who pressed "Check Now" saw nothing but a
// "Checking..." toast, whether or not an update existed. Show each outcome as its own message.
// `result` may legitimately be undefined (bridge missing / IPC unavailable) — fall through to the
// failure toast rather than throwing, same as before.
async function checkForUpdates() {
  showToast(_accBTr("acc_checking_updates", "Checking for updates..."), "info");
  try {
    const r = window.YOY?.checkForUpdates ? await window.YOY.checkForUpdates() : null;
    if (!r || r.error) {
      showToast(_accBTr("acc_update_check_failed", "Update check failed"), "error");
      return;
    }
    if (r.available && r.version) {
      showToast(
        _accBTr("acc_update_available", "Update available: v{v} — restart to install").replace("{v}", r.version),
        "success",
      );
    } else if (r.skipped || r.reason === "dev-skipped") {
      showToast(_accBTr("acc_update_check_skipped", "Update check is not available in this build"), "info");
    } else {
      showToast(_accBTr("acc_up_to_date", "You're up to date — latest version installed"), "success");
    }
  } catch (e) {
    showToast(_accBTr("acc_update_check_failed", "Update check failed"), "error");
  }
}

function exportAccountData() {
  try {
    const data = {
      account: (function () {
        try {
          return JSON.parse(localStorage.getItem("YOY-account") || "{}") || {};
        } catch (_) {
          return {};
        }
      })(),
      exportDate: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "YOY-account-export.json";
    a.click();
    URL.revokeObjectURL(url);
    showToast("Account data exported!", "success");
  } catch (e) {
    _toastFail("Export failed: " + e.message, e);
  }
}

// Legacy alias (keep for backward compat)
async function signOut() {
  return doSignOut();
}
async function deleteAccount() {
  return doDeleteAccount();
}
function changePassword() {
  doChangePasswordPrompt();
}

// -- UI Language System --
// i18n: TRANSLATIONS loaded from external i18n.js (178K, 20 languages, 200+ keys each)

// Keyboard shortcut: Ctrl+F / Cmd+F opens search
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "f") {
    e.preventDefault();
    toggleSearchBar();
  }
});

// biome-ignore lint/style/useConst: _lastLoadedPersonality is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
let _lastLoadedPersonality = null;
function pickAvatar(emoji, btn) {
  selectedAvatar = emoji;
  document.getElementById("p-ai-avatar")?.setAttribute("value", emoji);
  document.querySelectorAll(".avatar-btn").forEach((b) => b.classList.remove("active"));
  const target = btn || event?.target;
  if (target) target.classList.add("active");
}

// ── Window exports for HTML onclick access ──
window.doBetaSignUp = doBetaSignUp;
window.doChangePasswordPrompt = doChangePasswordPrompt;
window.doSignOut = doSignOut;

// ── Auto-export to window (for cross-file scope sharing) ──
window.changePassword = changePassword;
window.checkForUpdates = checkForUpdates;
window.deleteAccount = deleteAccount;
window.doDeleteAccount = doDeleteAccount;
window.doForgotPassword = doForgotPassword;
window.exportAccountData = exportAccountData;
window.pickAvatar = pickAvatar;
window.saveProfile = saveProfile;
window.signOut = signOut;
window.toggleEditProfile = toggleEditProfile;

// U-A1 (2026-11-10): one-shot entitlement sync when this tab becomes visible.
// [U-A1 re-anchor] sync after returning from Stripe; fail-soft and guarded.
let _ua1SyncInFlight = false;
async function _ua1SyncOnFocus() {
  if (_ua1SyncInFlight) return;
  if (!window.YOY || !window.YOY.billing || !window.YOY.billing.sync) return;
  _ua1SyncInFlight = true;
  try {
    await window.YOY.billing.sync();
  } catch (e) {
    // fail-soft: billing backend unavailable; heartbeat reconciles later
    console.warn("[account-billing] entitlement sync skipped:", e?.message || e);
  } finally {
    _ua1SyncInFlight = false;
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") _ua1SyncOnFocus();
});
window.addEventListener("focus", _ua1SyncOnFocus);
