/**
 * AME Cycle 126 (2026-10-21): connect-oauth.js — extracted from connect-tab.js.
 * Debt 2026-11-13: saveGoogleOAuthCredentials / saveMicrosoftOAuthCredentials
 * twins collapsed into one saveOAuthCredentials(provider) owner + OAUTH_SAVES
 * spec rows; 2 silent hint catches -> one bounded console.warn. ZoneB
 * L1156-1258; flat classic script after connect-render.js; consumers call-time
 * (index.html onclick + connect-tail.js riders; closeGoogle/Microsoft… and
 * startGoogle/Microsoft… via connect-tab.js / connect-oauth-test.js scope).
 * Guard: r125-connect-oauth-saves-split.
 */
      async function saveGoogleOAuthCredentials() {
        await saveOAuthCredentials("google");
      }

      async function saveMicrosoftOAuthCredentials() {
        await saveOAuthCredentials("microsoft");
      }

      // Single owner of the twins' provider variance (debt 2026-11-13).
      const OAUTH_SAVES = {
        google: {
          idInput: "google-client-id-input",
          secretInput: "google-client-secret-input",
          hintKey: "yoy-google-client-id-hint",
          saveBtnId: "google-oauth-save-btn",
          label: "Google",
          defaultSvc: "gmail",
          close: () => closeGoogleOAuthConfigModal(),
          start: (svc) => startGoogleOAuthFlow(svc),
        },
        microsoft: {
          idInput: "ms-client-id-input",
          secretInput: "ms-client-secret-input",
          hintKey: "yoy-ms-client-id-hint",
          saveBtnId: "ms-oauth-save-btn",
          label: "Microsoft",
          defaultSvc: "outlook",
          close: () => closeMicrosoftOAuthConfigModal(),
          start: (svc) => startMicrosoftOAuthFlow(svc),
        },
      };

      async function saveOAuthCredentials(provider) {
        const cfg = OAUTH_SAVES[provider];
        const clientId = (
          document.getElementById(cfg.idInput)?.value || ""
        ).trim();
        const clientSecret = (
          document.getElementById(cfg.secretInput)?.value || ""
        ).trim();
        if (!clientId) {
          showToast(cfg.label + " Client ID is required.", "error");
          if (provider === "google")
            document.getElementById(cfg.idInput)?.focus();
          return;
        }
        const btn = document.getElementById(cfg.saveBtnId);
        if (btn) {
          btn.textContent = "Saving...";
          btn.disabled = true;
        }
        try {
          const result = await window.YOY.oauth.saveCredentials(
            provider,
            clientId,
            clientSecret,
          );
          if (result?.success) {
            // Save hint for pre-fill next time (not secret — just clientId)
            try {
              localStorage.setItem(cfg.hintKey, clientId);
            } catch (e) {
              console.warn("[renderer:connect-oauth:hint]", e);
            }
            cfg.close();
            showToast(
              "✅ " + cfg.label + " credentials saved. Starting sign-in...",
              "success",
            );
            // Resume the OAuth flow for the pending service
            const svc = window.__pendingOAuthService || cfg.defaultSvc;
            window.__pendingOAuthService = null;
            await cfg.start(svc);
          } else {
            showToast(
              "Failed to save credentials: " +
                (result?.error || "unknown error"),
              "error",
            );
          }
        } catch (e) {
          showToast("Error saving credentials: " + e.message, "error");
        } finally {
          if (btn) {
            btn.textContent = "Save & Connect " + cfg.label;
            btn.disabled = false;
          }
        }
      }
