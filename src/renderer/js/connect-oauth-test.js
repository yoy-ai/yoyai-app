// === connect-oauth-test.js — extracted from connect-tab.js (AME Cycle 90, 2026-10-20) ===
// Verbatim onboarding-modal + Google/Microsoft OAuth + connection-test family
// (5 fns: showOnboardingModal, startGoogleOAuthFlow, startMicrosoftOAuthFlow,
// testAndSaveConnection, testCapabilityConnection). Flat classic script: bare-name
// refs (connectState, _ctEscape, updateConnectSummary, showToast,
// renderResolvedIntegrationRegistry) resolve via global
// lexical scope — MUST load AFTER connect-tab.js and BEFORE connect-email-wizard.js
// (head owns those symbols; connect-tail.js auto-export block binds this family).
      function showOnboardingModal() {
        // [2026-11-23 11:55 code review] FINAL guard before the wizard covers the app. The first-run gate decides whether to
        // call this, but it judged "configured" from k.key — and since #4364 a sealed key has no plaintext on disk. Rather
        // than edit the pinned gate, the decision lives in src/shared/onboarding-gate.js and is re-checked here: a
        // configured install (sealed keys included) never gets the modal, whatever the caller believes.
        var _gate = (typeof window !== "undefined" && window.YOYOnboardingGate) || null;
        var _open = function () {
          // Onboarding Wizard v3 owns this modal; delegate to it when present.
          if (typeof window.obwOpenWizard === "function") { window.obwOpenWizard(); return; }
          const modal = document.getElementById("onboarding-modal");
          if (!modal) return;
          modal.classList.add("obw-show");
        };
        if (_gate && window.YOY && typeof window.YOY.loadApiKeys === "function") {
          Promise.resolve(window.YOY.loadApiKeys())
            .then(function (keys) {
              if (_gate.shouldShowOnboarding(keys)) _open();
            })
            .catch(function () {
              _open(); // a failed probe must not trap the user without setup
            });
          return;
        }
        _open();
      }

      // Single owner of the OAuth connect round-trip: the Google/Microsoft
      // twins ran the same shape (connect -> persist state + config
      // best-effort -> NEEDS_CREDENTIALS falls back to the provider's config
      // modal -> toast), so they collapsed here; both public fns delegate.
      const _OAUTH_SPEC = {
        google: {
          label: "Google",
          services: ["gmail", "google-drive", "google-calendar", "google-tasks"],
          stateProvider: "gmail-oauth",
          connectorsProvider: "gmail-oauth",
          connectedLabel: "Google account",
          wizardLabel: "Google (OAuth)",
          configModal: "google-oauth-config-modal",
          clientIdInput: "google-client-id-input",
          needsCreds: (err) =>
            err.includes("NEEDS_CREDENTIALS") || err.includes("No OAuth credentials"),
          failToast: (err) => `Could not start Google sign-in: ${err}`,
        },
        microsoft: {
          label: "Microsoft",
          stateProvider: "microsoft",
          connectorsProvider: "microsoft-oauth",
          connectedLabel: "Microsoft account",
          wizardLabel: "Outlook (OAuth)",
          configModal: "microsoft-oauth-config-modal",
          clientIdInput: "ms-client-id-input",
          needsCreds: (err) => err.startsWith("NEEDS_CREDENTIALS:"),
          failToast: (err) => `Could not start Microsoft sign-in: ${err}`,
        },
      };

      async function _runOAuthFlow(kind, service) {
        const spec = _OAUTH_SPEC[kind];
        const svc = kind === "microsoft" ? "microsoft" : service;
        try {
          const oauthResult = await window.YOY.oauth.connect(svc);
          if (oauthResult?.success) {
            // Save connection state for Connect tab
            const oEmail = oauthResult.email || oauthResult.account || "";
            const isEmail =
              kind === "microsoft" ||
              (spec.services.includes(service) && service !== "google-drive");
            if (isEmail) {
              connectState.email = { provider: spec.stateProvider, email: oEmail, connected: true };
            }
            if (kind === "google") {
              connectState[service] = { provider: service, email: oEmail, connected: true };
            }
            // Persist to config
            try {
              const cfg = (await window.YOY.getConfig()) || {};
              if (!cfg.connectors) cfg.connectors = {};
              if (isEmail) {
                cfg.connectors.email = { provider: spec.connectorsProvider, email: oEmail, connected: true };
              }
              if (kind === "google") {
                cfg.connectors[service] = { connected: true, email: oEmail };
              }
              await window.YOY.saveConfig(cfg);
            } catch (e) {
              // Config persist is best-effort: OAuth already succeeded; connection
              // state stays in-memory for this session even if saveConfig fails.
              console.warn(
                "[ConnectOAuth] saveConfig failed after successful OAuth — keeping in-memory connected state (best-effort, non-fatal):",
                e?.message || e,
              );
            }
            updateConnectSummary();
            // Show connected screen if wizard is open
            if (document.getElementById("connect-wizard-overlay")?.style.display === "flex") {
              if (isEmail) renderEmailConnected(oEmail || spec.connectedLabel, spec.wizardLabel);
            }
            showToast(`✅ ${spec.label} account connected!`, "success");
          } else if (oauthResult?.error && spec.needsCreds(String(oauthResult.error))) {
            // Credentials not configured — show this provider's config modal
            window.__pendingOAuthService = service;
            const modal = document.getElementById(spec.configModal);
            if (modal) {
              modal.style.display = "flex";
              setTimeout(() => {
                const el = document.getElementById(spec.clientIdInput);
                if (el) el.focus();
              }, 100);
            }
          } else {
            showToast(spec.failToast(oauthResult?.error || "unknown error"), "error");
          }
        } catch (e) {
          showToast("OAuth error: " + e.message, "error");
        }
      }

      async function startGoogleOAuthFlow(service) {
        await _runOAuthFlow("google", service);
      }

      async function startMicrosoftOAuthFlow(service) {
        await _runOAuthFlow("microsoft", service);
      }

      async function testAndSaveConnection(appId, provider) {
        const body = document.getElementById("wizard-body");
        // Collect all wizard form fields
        const credentials = { provider };
        const emailEl = document.getElementById("wiz-email");
        const passEl = document.getElementById("wiz-pass");
        const serverEl = document.getElementById("wiz-server");
        const imapEl = document.getElementById("wiz-imap");
        const smtpEl = document.getElementById("wiz-smtp");
        if (emailEl) credentials.email = emailEl.value.trim();
        if (passEl) credentials.password = passEl.value.trim();
        if (serverEl) credentials.server = serverEl.value.trim();
        if (imapEl) credentials.imapServer = imapEl.value.trim();
        if (smtpEl) credentials.smtpServer = smtpEl.value.trim();
        // Collect dynamic connector fields
        document
          .querySelectorAll('#wizard-body [id^="wiz-field-"]')
          .forEach((el) => {
            const key = el.getAttribute("data-field");
            if (key) credentials[key] = el.value.trim();
          });
        // Basic validation
        const hasValue = Object.values(credentials).some(
          (v) => v && v !== provider,
        );
        if (!hasValue) {
          showToast("Please fill in the required fields", "error");
          return;
        }
        const prevHtml = body.innerHTML;
        connectWizardPrevHtml = prevHtml; // module scope, so inline onclick handlers can read it
        body.innerHTML =
          '<div style="text-align:center;padding:30px 20px;">' +
          '<div style="font-size:32px;margin-bottom:12px;">&#128260;</div>' +
          '<div style="font-weight:600;font-size:15px;">Testing connection...</div>' +
          '<div style="font-size:12px;color:var(--gray);margin-top:6px;">Checking credentials &amp; connectivity</div>' +
          "</div>";
        try {
          // Fix: map email/calendar wizard appId → actual connector registry ID
          let rawId = appId.replace(/^(mac:|biz:)/, "");
          if (appId === "email") {
            const emailMap = {
              gmail: "gmail",
              outlook: "imap",
              apple: "imap",
              imap: "imap",
            };
            rawId = emailMap[provider] || "imap";
            if (provider === "gmail" && !credentials.imapServer) {
              credentials.imapServer = "imap.gmail.com";
              credentials.smtpServer = "smtp.gmail.com";
            }
            if (provider === "outlook" && !credentials.imapServer) {
              credentials.imapServer = "outlook.office365.com";
              credentials.smtpServer = "smtp.office365.com";
            }
            if (provider === "apple" && !credentials.imapServer) {
              credentials.imapServer = "imap.mail.me.com";
              credentials.smtpServer = "smtp.mail.me.com";
            }
          } else if (appId === "calendar") {
            const calMap = {
              "google-calendar": "google-calendar",
              "apple-cal": "caldav",
              "outlook-cal": "microsoft-calendar",
              caldav: "caldav",
            };
            rawId = calMap[provider] || "caldav";
            if (provider === "apple-cal" && !credentials.server) {
              credentials.server = "https://caldav.icloud.com";
            }
          }
          const result = await window.YOY.setupIntegration(rawId, credentials);
          // setupIntegration returns {success:false} on bad creds — it never throws,
          // so result.success is checked explicitly (try/catch alone misses this path).
          if (!result || result.success === false) {
            const errMsg =
              result?.error
                ? result.error
                : "Could not connect. Please check your credentials.";
            body.innerHTML =
              '<div style="text-align:center;padding:20px;">' +
              '<div style="font-size:48px;margin-bottom:12px;">&#10060;</div>' +
              '<div style="font-weight:700;font-size:17px;">Connection failed</div>' +
              '<div style="font-size:13px;color:var(--danger);margin:8px 0 20px;">' +
              errMsg +
              "</div>" +
              '<button onclick="document.getElementById(\'wizard-body\').innerHTML = connectWizardPrevHtml" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;">&#8592; Try Again</button>' +
              '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:none;background:none;cursor:pointer;font-size:12px;color:var(--gray);">Cancel</button>' +
              "</div>";
            return;
          }
          connectState[rawId] = {
            provider,
            email: credentials.email,
            connectedAt: Date.now(),
            connected: true,
          };
          updateConnectSummary();
          renderBizCategories();
          try {
            await renderResolvedIntegrationRegistry();
          } catch (e) {
            // Badge refresh is best-effort: connection itself already succeeded.
            console.warn(
              "[ConnectOAuth] registry badge refresh failed after successful connection (best-effort, non-fatal):",
              e?.message || e,
            );
          }
          body.innerHTML =
            '<div style="text-align:center;padding:20px;">' +
            '<div style="font-size:48px;margin-bottom:12px;">&#9989;</div>' +
            '<div style="font-weight:700;font-size:17px;">Connected!</div>' +
            '<div style="font-size:13px;color:var(--gray);margin:8px 0 16px;">YOY now has deeper access to ' +
            rawId +
            ".</div>" +
            '<button onclick="closeConnectWizard()" style="width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">Done</button>' +
            "</div>";
          if (appId === "email" || appId === "calendar") {
            const card = document.getElementById("ccard-" + appId);
            if (card) card.style.border = "2px solid #86EFAC";
          }
        } catch (e) {
          // Connection test threw (network/IPC exception — distinct from the
          // {success:false} ghost-ipc path above). Failure UI is rendered; keep
          // a console trace for production debugging (non-fatal to renderer).
          console.warn(
            "[ConnectOAuth] setupIntegration threw during wizard test — rendering failure UI (best-effort, non-fatal):",
            e?.message || e,
          );
          body.innerHTML =
            '<div style="text-align:center;padding:20px;">' +
            '<div style="font-size:48px;margin-bottom:12px;">&#10060;</div>' +
            '<div style="font-weight:700;font-size:17px;">Connection failed</div>' +
            '<div style="font-size:13px;color:var(--danger);margin:8px 0 20px;">' +
            (e.message || "Could not connect. Please check your credentials.") +
            "</div>" +
            '<button onclick="document.getElementById(\'wizard-body\').innerHTML = connectWizardPrevHtml" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;">&#8592; Try Again</button>' +
            '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:none;background:none;cursor:pointer;font-size:12px;color:var(--gray);">Cancel</button>' +
            "</div>";
        }
      }

      async function testCapabilityConnection(serviceId, capabilityName) {
        showToast(`Testing ${capabilityName} connection...`, "");
        try {
          const result = await window.YOY.testIntegration(serviceId);
          if (result?.success) {
            showToast(
              `✅ ${capabilityName} is connected and working`,
              "success",
            );
          } else {
            showToast(
              `⚠️ ${capabilityName}: ${result?.message || result?.error || "Connection check failed"}`,
              "error",
            );
            await renderResolvedIntegrationRegistry();
          }
        } catch (e) {
          showToast(`Test error: ${_ctEscape(e.message)}`, "error");
        }
      }

