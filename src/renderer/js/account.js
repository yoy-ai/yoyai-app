// Account Tab — extracted from index.html Phase 5f
// ── HTML escape for IPC/device data rendered via innerHTML (RENDER-07 XSS sweep) ──
// debt 2026-11-19: local copy deleted — single owner is js/esc-html.js
// (loaded before this file in index.html). Same five-entity chain, verbatim.

// Functions: loadAccountTab, loadAccount, _renderAccountSignedIn, accShowHero/SignIn/SignUp, etc.

      // Main entry: check auth state and render appropriate view
      async function loadAccountTab() {
        try {
          const authView = document.getElementById("acc-auth-view");
          const loggedInView = document.getElementById("acc-loggedin-view");
          if (!authView || !loggedInView) return;

          _renderAccountVersionLabel().catch((e) => console.warn("[renderer:account:version-label]", e)); // 2026-12-07: guests see the pill too
          if (
            window.YOY?.account?.getStatus
          ) {
            const status = await window.YOY.account.getStatus();
            if (status?.loggedIn) {
              // Check activation gate — block non-active accounts
              const actStatus = status.activationStatus || "active";
              if (actStatus !== "active") {
                // Fetch full activation info (reason, displayName)
                const activation = await window.YOY.account
                  .checkActivation()
                  .catch(() => null);
                const allowed = await checkAndHandleActivation(
                  activation || { status: actStatus },
                );
                if (!allowed) return; // Gate shown — do not render main UI
              } else {
                hideActivationScreen();
              }
              // Show signed-in view
              authView.style.display = "none";
              loggedInView.style.display = "block";
              _renderAccountSignedIn(status);
            } else {
              // Show auth view — default to beta signup form (new users should sign up first)
              hideActivationScreen();
              loggedInView.style.display = "none";
              authView.style.display = "block";
              showAccountAuthForm("signup");
            }
          } else {
            // No account API — show beta signup form
            hideActivationScreen();
            loggedInView.style.display = "none";
            authView.style.display = "block";
            showAccountAuthForm("signup");
          }
        } catch (e) {
          console.log("loadAccountTab error:", e.message);
          hideActivationScreen();
          const authView = document.getElementById("acc-auth-view");
          if (authView) {
            authView.style.display = "block";
            showAccountAuthForm("signup");
          }
        }
      }

      // Alias for legacy DOMContentLoaded call
      async function loadAccount() {
        return loadAccountTab();
      }

      // Render the signed-in view with user data
      async function _renderAccountSignedIn(status) {
        try {
          // Profile section — single owner (was 7 inline if-branches)
          _renderAccountProfile(status);

          // Plan section — Beta period: all users get Pro, always show badge
          const betaBadge = document.getElementById("acc-beta-badge");
          if (betaBadge) betaBadge.style.display = "inline-flex";

          // API Keys summary
          _renderApiKeysSummary();

          // Connected services summary
          _renderConnectSummary();

          // API nudge — show if no API keys detected
          _checkApiNudge();

          // W126 — sign-in methods + sign-out must stay reachable while signed in.
          // Before this the four provider buttons lived only in #acc-auth-view,
          // which loadAccountTab() hides on every signed-in load, and no UI ever
          // called accountManager.signOut(). Fail-soft: a display problem here
          // must never break the profile render above.
          try {
            if (window.YOYSignedInMethods && typeof window.YOYSignedInMethods.mount === "function") {
              window.YOYSignedInMethods.mount(status);
            }
          } catch (e) { console.warn("[renderer:account:signin-methods]", e); }

          // W148 — the email one-time link the signup offer has always promised.
          // Same fail-soft rule: a display problem here never breaks the profile.
          try {
            if (window.YOYAccountEmailLink && typeof window.YOYAccountEmailLink.mount === "function") {
              window.YOYAccountEmailLink.mount(status);
            }
          } catch (e) { console.warn("[renderer:account:email-link]", e); }

          // Load localStorage for phone + language prefs — single owner
          _restoreAccountSavedPrefs();

          // Restore app behaviour toggles — single owner
          _restoreAccountToggles();

          // Version label — single owner
          await _renderAccountVersionLabel();
          // S4 timezone selector init
          try {
            accPopulateTimezones();
          } catch (e) { console.warn("[renderer:account:154]", e); }
        } catch (e) {
          console.log("_renderAccountSignedIn error:", e.message);
        }
      }

      // Signed-in block owners — carved out of _renderAccountSignedIn so its
      // cognitive complexity stays inside the 30 budget. Behaviour unchanged.
      function _renderAccountProfile(status) {
        const name = status.displayName || status.email?.split("@")[0] || "User";
        const email = status.email || "";
        const set = (id, value, prop) => {
          const el = document.getElementById(id);
          if (el) el[prop] = value;
        };
        set("acc-avatar-circle", name[0].toUpperCase(), "textContent");
        set("acc-si-displayname", name, "textContent");
        set("acc-si-email", email, "textContent");
        set("acc-si-email-display", email, "textContent");
        set("acc-name", name, "value");
        set("acc-email", email, "value");
      }

      function _restoreAccountSavedPrefs() {
        const saved = localStorage.getItem("YOY-account");
        if (!saved) return;
        try {
          const a = JSON.parse(saved);
          const phoneEl = document.getElementById("acc-phone");
          const langEl = document.getElementById("ui-language");
          if (a.phone && phoneEl) phoneEl.value = a.phone;
          if (a.uiLanguage && langEl) langEl.value = a.uiLanguage;
        } catch (e) { console.warn("[renderer:account:saved-prefs]", e); }
      }

      const _TOGGLE_KEYS = [
        ["startup", "startWithWindows"],
        ["minimised", "startMinimised"],
        ["tray", "minimiseToTray"],
        ["notify", "notifications"],
      ];
      function _restoreAccountToggles() {
        try {
          const beh = JSON.parse(localStorage.getItem("YOY-app-behaviour") || "{}");
          _TOGGLE_KEYS.forEach(([domKey, storeKey]) => {
            const el = document.getElementById("toggle-" + domKey);
            if (el) el.checked = !!beh[storeKey];
          });
        } catch (e) { console.warn("[renderer:account:toggles]", e); }
      }

      async function _renderAccountVersionLabel() {
        try {
          const v = window.YOY?.getVersionInfo
            ? await window.YOY.getVersionInfo().catch(() => null)
            : null;
          // Both version cards ship a pill: the guest one (not signed in) and the
          // signed-in one. Fill every pill that is on the page.
          const text = v?.version
            ? "v" + v.version
            : typeof v === "string"
              ? "v" + v
              : "—";
          for (const id of ["acc-guest-version-label", "acc-version-label"]) {
            const el = document.getElementById(id);
            if (el) el.textContent = text;
          }
        } catch (e) { console.warn("[renderer:account:version-label]", e); }
      }

      // Check if any API keys are configured and show nudge if not
      function _checkApiNudge() {
        try {
          const nudge = document.getElementById("acc-api-nudge");
          if (!nudge) return;
          // apiKeys is an array [{key, provider, model, ...}] — not the old flat object
          if (typeof apiKeys !== "undefined" && Array.isArray(apiKeys)) {
            const hasKey = apiKeys.some(
              (k) => k?.key && String(k.key).trim().length >= 20,
            );
            nudge.style.display = hasKey ? "none" : "block";
          } else {
            nudge.style.display = "none"; // Can't determine — hide nudge
          }
        } catch (e) { console.warn("[renderer:account:178]", e); }
      }

      // Render API keys summary for account section
      function _renderApiKeysSummary() {
        const el = document.getElementById("acc-api-keys-summary");
        if (!el) return;
        try {
          // apiKeys is an array [{key, provider, model, ...}] — not the old flat object
          if (typeof apiKeys === "undefined" || !Array.isArray(apiKeys)) {
            el.textContent = "No API keys configured.";
            return;
          }
          const validKeys = apiKeys.filter(
            (k) => k?.key && String(k.key).trim().length >= 8,
          );
          if (validKeys.length === 0) {
            el.innerHTML =
              '<span style="color:#ef4444;">No API keys configured</span> &mdash; <a href="#" onclick="showTab(\'api\');return false;" style="color:var(--primary);">Add one now</a>';
          } else {
            // Show unique providers with check marks
            const providerEmoji = {
              openai: "🟢",
              anthropic: "🔶",
              google: "🔵",
              groq: "⚡",
              "x-ai": "🟣",
              xai: "🟣",
              minimax: "🌟",
              deepseek: "💎",
              openrouter: "🌐",
              mistral: "🇫🇷",
              cerebras: "🧠",
              ollama: "🦙",
              lmstudio: "🖥️",
              custom: "⚙️",
            };
            const seen = new Set();
            const labels = [];
            validKeys.forEach((k) => {
              const p = (k.provider || "unknown").toLowerCase();
              if (!seen.has(p)) {
                seen.add(p);
                const emoji = providerEmoji[p] || "🤖";
                const name = p.charAt(0).toUpperCase() + p.slice(1);
                labels.push(
                  '<span style="color:#16a34a;">&#10003; ' +
                    emoji +
                    " " +
                    _escHtml(name) +
                    "</span>",
                );
              }
            });
            el.innerHTML =
              labels.join(" &nbsp; ") +
              (validKeys.length > 1
                ? ' <span style="color:var(--text-muted);font-size:11px;">(' +
                  validKeys.length +
                  " keys)</span>"
                : "");
          }
        } catch (e) {
          el.textContent = "Could not load API key status.";
        }
      }

      // Render connected services summary
      function _renderConnectSummary() {
        const el = document.getElementById("acc-connect-summary");
        if (!el) return;
        try {
          const connectState = JSON.parse(
            localStorage.getItem("YOY-connect-state") || "{}",
          );
          const connected = Object.entries(connectState)
            .filter(([, v]) => v?.connected)
            .map(([k]) => k);
          if (connected.length === 0) {
            el.innerHTML =
              'No services connected &mdash; <a href="#" onclick="showTab(\'integrations\');return false;" style="color:var(--primary);">Connect now</a>';
          } else {
            el.textContent =
              connected.slice(0, 5).join(", ") +
              (connected.length > 5
                ? " and " + (connected.length - 5) + " more"
                : "");
          }
        } catch (e) {
          el.textContent = "Could not load service status.";
        }
      }

      // Show signin or signup form
      // ── Account tab state navigation ─────────────────────────────────────
      function _accHideAllStates() {
        [
          "acc-auth-view",
          "acc-signup-view",
          "acc-verify-view",
          "acc-loggedin-view",
          "acc-edit-profile-view",
        ].forEach((id) => {
          var el = document.getElementById(id);
          if (el) el.style.display = "none";
        });
      }
      function accShowHero() {
        _accHideAllStates();
        var v = document.getElementById("acc-auth-view");
        if (v) v.style.display = "block";
        var hero = document.getElementById("acc-hero-sub");
        var si = document.getElementById("acc-signin-sub");
        if (hero) hero.style.display = "block";
        if (si) si.style.display = "none";
      }
      function accShowSignIn() {
        _accHideAllStates();
        var v = document.getElementById("acc-auth-view");
        if (v) v.style.display = "block";
        var hero = document.getElementById("acc-hero-sub");
        var si = document.getElementById("acc-signin-sub");
        if (hero) hero.style.display = "none";
        if (si) si.style.display = "block";
      }
      function accShowSignUp() {
        _accHideAllStates();
        var v = document.getElementById("acc-signup-view");
        if (v) v.style.display = "block";
      }
      function accShowVerify(email) {
        _accHideAllStates();
        var v = document.getElementById("acc-verify-view");
        if (v) v.style.display = "block";
        var txt = document.getElementById("acc-verify-email-text");
        if (txt && email) txt.textContent = email;
      }
      // Legacy compat — called by loadAccountTab()
      function showAccountAuthForm(mode) {
        if (mode === "signin") {
          accShowSignIn();
        } else {
          accShowHero();
        }
      }

      // Password strength indicator
      function updatePasswordStrength(val) {
        const label = document.getElementById("acc-beta-pw-label");
        let score = 0;
        if (val.length >= 8) score++;
        if (val.length >= 12) score++;
        if (/[A-Z]/.test(val)) score++;
        if (/[0-9]/.test(val)) score++;
        if (/[^A-Za-z0-9]/.test(val)) score++;
        // Drive 4-segment bar (0-4 filled)
        const segColors = ["#ef4444", "#f59e0b", "#eab308", "#22c55e"];
        const filled = Math.min(4, score);
        const activeColor = segColors[Math.max(0, filled - 1)];
        for (var i = 1; i <= 4; i++) {
          var seg = document.getElementById("acc-pw-s" + i);
          if (seg) seg.style.background = i <= filled ? activeColor : "#e5e7eb";
        }
        const texts = ["", "Weak", "Fair", "Good", "Strong", "Very strong"];
        const colors = [
          "",
          "#ef4444",
          "#f59e0b",
          "#eab308",
          "#22c55e",
          "#16a34a",
        ];
        if (label) {
          // `??`, not `||`: texts[0] is "" on purpose (score 0 has no grade word).
          // The old `|| "Very strong"` treated that "" as missing, so typing one
          // character showed "Very strong" over an empty bar.
          label.textContent = val ? texts[score] ?? "" : "";
          label.style.color = colors[score] ?? "#16a34a";
        }
      }

// ── Window exports for HTML onclick access ──
window.accCheckVerified = accCheckVerified;
window.accCloseEditProfile = accCloseEditProfile;
  // Social sign-in window exports live in social-signin.js (loads after this file).
window.accResendVerification = accResendVerification;
window.accSaveProfile = accSaveProfile;
window.accShowHero = accShowHero;
window.accShowSignUp = accShowSignUp;
window.accTogglePw = accTogglePw;
window.accToggleRef = accToggleRef;
window.loadAccountTab = loadAccountTab;

// ── Auto-export to window (for cross-file scope sharing) ──
window._accHideAllStates = _accHideAllStates;
window._checkApiNudge = _checkApiNudge;
window._endUsageTracking = _endUsageTracking;
window._renderAccountSignedIn = _renderAccountSignedIn;
window._renderApiKeysSummary = _renderApiKeysSummary;
window._renderConnectSummary = _renderConnectSummary;
window._startUsageTracking = _startUsageTracking;
window._trackTabView = _trackTabView;
window.accCheckPwMatch = accCheckPwMatch;
window.accEpOnCountryChange = accEpOnCountryChange;
window.accEpSyncDisplay = accEpSyncDisplay;
window.accOtherRef = accOtherRef;
window.accPopulateEditProfile = accPopulateEditProfile;
window.accShowEditProfile = accShowEditProfile;
window.accEpMarkDirty = accEpMarkDirty;
window.accEpClearDirty = accEpClearDirty;
window.accShowSignIn = accShowSignIn;
window.accShowVerify = accShowVerify;
window.checkAndHandleActivation = checkAndHandleActivation;
window.hideActivationScreen = hideActivationScreen;
window.loadAccount = loadAccount;
window.onBetaCountryChange = onBetaCountryChange;
window.showAccountAuthForm = showAccountAuthForm;
window.showActivationScreen = showActivationScreen;
window.toggleSignupMode = toggleSignupMode;
window.updatePasswordStrength = updatePasswordStrength;

      // Sign in
      async function doSignIn() {
        const email = document.getElementById("acc-si-email")?.value?.trim();
        const password = document.getElementById("acc-si-password")?.value;
        if (!email) {
          showToast("Please enter your email", "error");
          return;
        }
        if (!password) {
          showToast("Please enter your password", "error");
          return;
        }
        showToast("Signing in...", "info");
        try {
          const result = await window.YOY.account.signIn(email, password);
          if (result && result.success !== false) {
            showToast("Welcome back!", "success");
            // Check activation gate before showing main UI
            const isActive = await checkAndHandleActivation(result.activation);
            if (isActive) {
              await _startUsageTracking();
              await loadAccountTab();
              setTimeout(() => {
                const persContent = document.getElementById(
                  "content-personality",
                );
                if (persContent?.classList.contains("active")) {
                  if (typeof loadPersonalitySettings === "function")
                    loadPersonalitySettings();
                }
              }, 1500);
            }
          } else {
            showToast(
              result?.error || "Sign in failed. Check your email and password.",
              "error",
            );
          }
        } catch (e) {
          showToast("Sign in error: " + e.message, "error");
        }
      }
