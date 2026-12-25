// === connect-email-wizard.js — extracted from connect-tab.js (AME Cycle 13, 2026-10-18) ===
// Verbatim email-connection family: wizard steps 1/2 + manual form + IMAP test/save
// + Gmail OAuth + manage/disconnect + settings sync. Flat classic script (same pattern
// as connect-tab.js): bare-name refs resolve via global lexical scope — MUST load AFTER
// connect-tab.js and BEFORE connect-tail.js (its auto-export block references this family).

      // Single owner for non-fatal teardown steps: the disconnect must keep going when one
      // step fails, but it must not be silent either -> bounded 200-char trail, never throws.
      function _quietTeardown(site, p) {
        return p.catch((e) => console.warn("[renderer:connect-email:teardown]", site, String((e && e.message) || e).slice(0, 200)));
      }
      // Single owner for the 6 hand-copied catch-block error toasts (prefixes kept byte-for-byte).
      function _emailErr(prefix, msg) { showToast(prefix + msg, "error"); }

      // ══════════════════════════════════════════════════════════════════
      // EMAIL CONNECTION WIZARD — Auto-detect + Progressive Disclosure
      // ══════════════════════════════════════════════════════════════════

      /**
       * Step 1: Ask for email address only — auto-detect provider
       * Progressive disclosure: show one field, detect everything else
       */
      function renderEmailWizardStep1() {
        document.getElementById("wizard-body").innerHTML =
          '<div style="font-size:13px;color:var(--gray);margin-bottom:16px;">Enter your email address — YOY will auto-detect your provider</div>' +
          '<div style="position:relative;margin-bottom:14px;">' +
            '<input type="email" id="wiz-email" placeholder="you@example.com" ' +
              'style="width:100%;padding:14px 14px;border:2px solid var(--border);border-radius:12px;font-size:15px;box-sizing:border-box;outline:none;transition:border-color .2s;" ' +
              'onfocus="this.style.borderColor=\'#0891b2\'" onblur="this.style.borderColor=\'var(--border)\'" ' +
              'onkeydown="if(event.key===\'Enter\')detectAndContinue()">' +
          '</div>' +
          '<div id="wiz-detect-result" style="display:none;margin-bottom:14px;"></div>' +
          '<button onclick="detectAndContinue()" id="wiz-detect-btn" ' +
            'style="width:100%;padding:12px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;transition:opacity .15s;" ' +
            'onmouseover="this.style.opacity=\'0.9\'" onmouseout="this.style.opacity=\'1\'">' +
            'Continue →' +
          '</button>' +
          '<div style="margin-top:16px;padding:12px 14px;background:rgba(8,145,178,0.06);border:1px solid rgba(8,145,178,0.15);border-radius:10px;display:flex;align-items:flex-start;gap:8px;">' +
            '<span style="font-size:14px;color:#0891b2;margin-top:1px;">&#128274;</span>' +
            '<span style="font-size:11px;color:#6b7280;line-height:1.5;">Your email data stays on your PC. YOY does not send your emails to any server. All tokens are encrypted locally.</span>' +
          '</div>' +
          '<div style="text-align:center;margin-top:12px;">' +
            '<button onclick="renderEmailWizardManual()" style="background:none;border:none;color:#9ca3af;font-size:12px;cursor:pointer;text-decoration:underline;">Or enter server settings manually</button>' +
          '</div>' +
          '<button onclick="closeConnectWizard()" style="margin-top:10px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">Cancel</button>';
        setTimeout(() => document.getElementById("wiz-email")?.focus(), 100);
      }

      /**
       * Auto-detect provider and show Step 2
       */
      async function detectAndContinue() {
        const email = document.getElementById("wiz-email")?.value?.trim();
        const resultDiv = document.getElementById("wiz-detect-result");
        const btn = document.getElementById("wiz-detect-btn");
        if (!email?.includes("@")) {
          resultDiv.style.display = "block";
          resultDiv.innerHTML = '<div style="padding:10px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#dc2626;font-size:12px;">Please enter a valid email address.</div>';
          return;
        }
        btn.textContent = "Detecting...";
        btn.disabled = true;
        try {
          const detected = await window.YOY.emailMemory.detectProvider(email);
          if (detected.detected) {
            renderEmailWizardStep2(email, detected);
          } else {
            // Could not auto-detect — show manual entry
            resultDiv.style.display = "block";
            resultDiv.innerHTML = '<div style="padding:12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;color:#92400e;font-size:12px;line-height:1.5;">' +
              '<strong>Could not auto-detect.</strong> Please enter your IMAP/SMTP server settings manually.' +
              '</div>';
            setTimeout(() => renderEmailWizardManual(email), 1500);
          }
        } catch (e) {
          resultDiv.style.display = "block";
          resultDiv.innerHTML = '<div style="padding:10px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#dc2626;font-size:12px;">Detection failed. Please try manual setup.</div>';
          setTimeout(() => renderEmailWizardManual(email), 1000);
        } finally {
          btn.textContent = "Continue →";
          btn.disabled = false;
        }
      }

      /**
       * Step 2: Show detected provider + auth options
       * For OAuth providers (Gmail, Outlook): Offer "Sign in with Google/Microsoft" button
       * For password providers: Show password field + detected server info
       */
      // [email-disconnect-fix r126] remember the last providerInfo so a failed attempt
      // re-renders WITH the app-password guidance (imap/smtp/note) instead of a bare field.
      let _lastEmailProviderInfo = null;
      function renderEmailWizardStep2(email, providerInfo) {
        _lastEmailProviderInfo = providerInfo || null;
        connectWizardProvider = providerInfo.provider || "imap";
        const body = document.getElementById("wizard-body");
        const pName = providerInfo.displayName || providerInfo.provider || "Email";
        const isOAuth = providerInfo.authMethod === "oauth";
        const isGmail = providerInfo.provider === "gmail";
        const isMicrosoft = providerInfo.provider === "microsoft";
        const imapInfo = providerInfo.imap;
        const smtpInfo = providerInfo.smtp;

        let html = '<div style="margin-bottom:16px;padding:16px;background:linear-gradient(135deg,#f0fdfa,#ecfeff);border:1px solid rgba(8,145,178,0.2);border-radius:12px;">' +
          '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">' +
            '<div style="width:40px;height:40px;border-radius:10px;background:linear-gradient(135deg,#0891b2,#0e7490);display:flex;align-items:center;justify-content:center;color:#fff;font-size:16px;font-weight:700;">' + pName.charAt(0) + '</div>' +
            '<div>' +
              '<div style="font-weight:700;font-size:14px;color:#134e4a;">' + pName + ' detected</div>' +
              '<div style="font-size:12px;color:#6b7280;">' + email + '</div>' +
            '</div>' +
          '</div>';

        if (imapInfo) {
          html += '<div style="font-size:11px;color:#6b7280;margin-top:4px;">' +
            '<span style="color:#0891b2;font-weight:600;">IMAP:</span> ' + imapInfo.host + ':' + imapInfo.port +
            (smtpInfo ? ' &nbsp;|&nbsp; <span style="color:#0891b2;font-weight:600;">SMTP:</span> ' + smtpInfo.host + ':' + smtpInfo.port : '') +
          '</div>';
        }
        html += '</div>';

        if (providerInfo.note) {
          html += '<div style="margin-bottom:12px;padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;color:#92400e;font-size:12px;line-height:1.5;">' + providerInfo.note + '</div>';
        }

        // OAuth is intentionally NOT offered here: the Google sign-in YOY can
        // ship only grants identity scopes (openid + userinfo) — gmail.readonly
        // is a restricted scope, so the OAuth path can never read or send mail
        // and users end up with a "connected" mailbox that stays empty.
        // The working path for every provider is IMAP + App Password.
        const oauthHtml = "";

        // App password / IMAP password fields
        const needsPassword = !isOAuth || true; // always show password option as fallback
        if (needsPassword) {
          const passwordLabel = providerInfo.requiresAppPassword ? "App Password" : "Password";
          const helpText = providerInfo.appPasswordHelp || "Your email account password";
          html += '<div style="margin-top:' + (isOAuth ? '0' : '12px') + ';">' +
            '<label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">' + passwordLabel + '</label>' +
            '<input type="password" id="wiz-password" placeholder="Enter ' + passwordLabel.toLowerCase() + '" ' +
              'style="width:100%;padding:12px;border:2px solid var(--border);border-radius:10px;font-size:13px;box-sizing:border-box;outline:none;" ' +
              'onfocus="this.style.borderColor=\'#0891b2\'" onblur="this.style.borderColor=\'var(--border)\'">' +
            '<div style="font-size:11px;color:#9ca3af;margin-top:4px;">' + helpText + '</div>' +
          '</div>';

          if (isOAuth) {
            // PRIMARY path for Google/Microsoft accounts (IMAP + App Password)
            html += '<button onclick="testAndSaveEmailPassword(\'' + email + '\',\'' + (providerInfo.provider||'imap') + '\')" ' +
              'style="margin-top:12px;width:100%;padding:11px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;">' +
              'Connect with App Password \u2192</button>';
          } else {
            html += '<button onclick="testAndSaveEmailPassword(\'' + email + '\',\'' + (providerInfo.provider||'imap') + '\')" ' +
              'style="margin-top:12px;width:100%;padding:11px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;">' +
              'Test & Connect →</button>';
          }
        }

        if (oauthHtml) html += oauthHtml;

        // Privacy trust banner
        html += '<div style="margin-top:16px;padding:10px 14px;background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.15);border-radius:8px;display:flex;align-items:center;gap:8px;">' +
          '<span style="font-size:13px;color:#059669;">&#128274;</span>' +
          '<span style="font-size:11px;color:#6b7280;line-height:1.4;">All email data stays on your PC. Nothing is sent to YOY servers.</span>' +
        '</div>';

        html += '<button onclick="renderEmailWizardStep1()" style="margin-top:10px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">← Back</button>';

        body.innerHTML = html;
      }

      /**
       * Manual IMAP/SMTP setup (fallback when auto-detect fails)
       */
      function renderEmailWizardManual(prefillEmail) {
        const email = prefillEmail || "";
        const body = document.getElementById("wizard-body");
        body.innerHTML =
          '<div style="font-size:13px;color:var(--gray);margin-bottom:16px;">Manual IMAP/SMTP Setup</div>' +
          '<div style="margin-bottom:10px;">' +
            '<label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Email Address</label>' +
            '<input type="email" id="wiz-email-manual" value="' + email + '" placeholder="you@example.com" style="width:100%;padding:10px;border:2px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;outline:none;">' +
          '</div>' +
          '<div style="margin-bottom:10px;">' +
            '<label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Password / App Password</label>' +
            '<input type="password" id="wiz-password-manual" placeholder="Your password or app password" style="width:100%;padding:10px;border:2px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;outline:none;">' +
          '</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">' +
            '<div><label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">IMAP Server</label>' +
              '<input type="text" id="wiz-imap" placeholder="imap.example.com" style="width:100%;padding:10px;border:2px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;outline:none;"></div>' +
            '<div><label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">IMAP Port</label>' +
              '<input type="number" id="wiz-imap-port" value="993" style="width:100%;padding:10px;border:2px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;outline:none;"></div>' +
          '</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">' +
            '<div><label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">SMTP Server</label>' +
              '<input type="text" id="wiz-smtp" placeholder="smtp.example.com" style="width:100%;padding:10px;border:2px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;outline:none;"></div>' +
            '<div><label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">SMTP Port</label>' +
              '<input type="number" id="wiz-smtp-port" value="587" style="width:100%;padding:10px;border:2px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;outline:none;"></div>' +
          '</div>' +
          '<button onclick="testManualConnection()" style="margin-top:4px;width:100%;padding:11px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;">Test & Connect →</button>' +
          '<div style="margin-top:12px;padding:10px 14px;background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.15);border-radius:8px;display:flex;align-items:center;gap:8px;">' +
            '<span style="font-size:13px;color:#059669;">&#128274;</span>' +
            '<span style="font-size:11px;color:#6b7280;line-height:1.4;">All email data stays on your PC. Nothing is sent to YOY servers.</span>' +
          '</div>' +
          '<button onclick="renderEmailWizardStep1()" style="margin-top:10px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">← Back</button>';
      }

      /**
       * Test and save email connection using password (IMAP mode)
       */
      async function testAndSaveEmailPassword(email, provider) {
        // [app-password-ws] Gmail app passwords are displayed as 4 groups of 4
        // ("abcd efgh ijkl mnop") and users paste them with spaces. Strip all
        // whitespace before auth, otherwise IMAP/SMTP rejects a valid app password.
        const password = (document.getElementById("wiz-password")?.value || "").replace(/\s+/g, "");
        if (!password) {
          showToast("Please enter your password", "error");
          return;
        }
        const body = document.getElementById("wizard-body");
        body.innerHTML = '<div style="text-align:center;padding:40px;">' +
          '<div style="font-size:32px;animation:spin 1s linear infinite;display:inline-block;">⚙️</div>' +
          '<div style="font-weight:700;font-size:14px;margin-top:12px;">Testing connection...</div>' +
          '<div style="font-size:12px;color:var(--gray);margin-top:6px;">Connecting to your email server</div>' +
        '</div>';

        try {
          // Use the IMAP connector to test
          // [email-host-resolve] The wizard ALREADY knows the provider (preset, or MX-detected
          // for Google Workspace / custom domains such as liteco.com.au). Hand the detected
          // hosts over explicitly — passing undefined left the connector guessing by email
          // domain, which fails for every custom domain and surfaced the dead-end
          // "IMAP server not detected. Please enter your IMAP server manually."
          const _det = _lastEmailProviderInfo || {};
          const result = await window.YOY.invoke("integration-connect", "imap", {
            email: email,
            password: password,
            imapHost: _det?.imap?.host || undefined,
            imapPort: _det?.imap?.port || 993,
            smtpHost: _det?.smtp?.host || undefined,
            smtpPort: _det?.smtp?.port || 587,
            provider: provider,
          });

          if (result && (result.success || result.connected)) {
            connectState.email = {
              provider: provider,
              email: email,
              connected: true,
            };
            const cfg = (await window.YOY.getConfig()) || {};
            if (!cfg.connectors) cfg.connectors = {};
            if (!cfg.connectors.email) cfg.connectors.email = {};
            Object.assign(cfg.connectors.email, {
              provider: provider,
              email: email,
              connected: true,
            });
            // [W68-saveConfig-guard] A {success:false} answer is a FAILURE, not a save.
            // Ignoring it painted "connected" for a connection that was never persisted.
            assertIpcOk(await window.YOY.saveConfig(cfg), "save email connection");
            updateConnectSummary();
            // Register the mailbox as a connected account: the proactive digest
            // reads accountManager.listAccounts() and skips the run when it is
            // empty — without this an IMAP connect never arms "proactive".
            try {
              let _imapHost = "";
              try {
                const det = await window.YOY.emailMemory.detectProvider(email);
                _imapHost = det?.imap?.host || "";
              } catch (e) { console.warn("[email-wizard] detectProvider best-effort:", e?.message || e); }
              if (_imapHost) {
                await window.YOY.invoke("email-accounts-add", {
                  label: provider || "Email",
                  email,
                  imapHost: _imapHost,
                  imapPort: 993,
                  imapUser: email,
                  imapPass: password,
                });
              }
            } catch (e) { console.warn("[email-wizard] accounts-add non-fatal:", e?.message || e); }
            renderEmailConnected(email, provider);
          } else {
            showToast("Connection failed: " + (result?.error || result?.message || "Check credentials"), "error");
            renderEmailWizardStep2(email, _lastEmailProviderInfo || { provider, displayName: provider, authMethod: "password" });
            // keep what the user already typed — asking for the password twice is the bug
            const _pwKeep = document.getElementById("wiz-password");
            if (_pwKeep) _pwKeep.value = password;
          }
        } catch (e) {
          _emailErr("Connection error: ", e.message);
          renderEmailWizardStep2(email, _lastEmailProviderInfo || { provider, displayName: provider, authMethod: "password" });
          const _pwKeep2 = document.getElementById("wiz-password");
          if (_pwKeep2) _pwKeep2.value = password;
        }
      }

      /**
       * Test manual IMAP connection
       */
      async function testManualConnection() {
        const email = document.getElementById("wiz-email-manual")?.value?.trim();
        // [app-password-ws] strip whitespace pasted with 4x4-grouped app passwords
        const password = (document.getElementById("wiz-password-manual")?.value || "").replace(/\s+/g, "");
        const imapHost = document.getElementById("wiz-imap")?.value?.trim();
        const imapPort = parseInt(document.getElementById("wiz-imap-port")?.value, 10) || 993;
        const smtpHost = document.getElementById("wiz-smtp")?.value?.trim();
        const smtpPort = parseInt(document.getElementById("wiz-smtp-port")?.value, 10) || 587;

        if (!email || !password || !imapHost) {
          showToast("Email, password and IMAP server are required", "error");
          return;
        }

        const body = document.getElementById("wizard-body");
        body.innerHTML = '<div style="text-align:center;padding:40px;">' +
          '<div style="font-size:32px;animation:spin 1s linear infinite;display:inline-block;">⚙️</div>' +
          '<div style="font-weight:700;font-size:14px;margin-top:12px;">Testing connection to ' + imapHost + '...</div>' +
          '<div style="font-size:12px;color:var(--gray);margin-top:6px;">This may take a few seconds</div>' +
        '</div>';

        try {
          const result = await window.YOY.invoke("integration-connect", "imap", {
            email, password, imapHost, imapPort, smtpHost, smtpPort,
          });

          if (result && (result.success || result.connected)) {
            connectState.email = { provider: "imap", email, connected: true };
            const cfg = (await window.YOY.getConfig()) || {};
            if (!cfg.connectors) cfg.connectors = {};
            cfg.connectors.email = { provider: "imap", email, connected: true, imapHost, imapPort, smtpHost, smtpPort };
            assertIpcOk(await window.YOY.saveConfig(cfg), "save IMAP connection");
            // Register the mailbox as a connected account (same reason as the
            // auto-detected path): the proactive digest skips when listAccounts()
            // is empty, so a manual IMAP connect must land an account too.
            try {
              await window.YOY.invoke("email-accounts-add", {
                label: "IMAP (" + imapHost + ")",
                email,
                imapHost,
                imapPort: imapPort || 993,
                imapUser: email,
                imapPass: password,
              });
            } catch (e) { console.warn("[email-wizard] accounts-add non-fatal:", e?.message || e); }
            updateConnectSummary();
            renderEmailConnected(email, "IMAP (" + imapHost + ")");
          } else {
            showToast("Connection failed: " + (result?.error || "Check settings"), "error");
            renderEmailWizardManual(email);
          }
        } catch (e) { _emailErr("Error: ", e.message); renderEmailWizardManual(email); }
      }

      /**
       * Show connected success screen + sync options
       */
      function renderEmailConnected(email, provider) {
        const body = document.getElementById("wizard-body");
        body.innerHTML =
          '<div style="text-align:center;padding:20px 0 10px;">' +
            '<div style="width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#10b981,#059669);display:flex;align-items:center;justify-content:center;margin:0 auto 16px;box-shadow:0 4px 20px rgba(16,185,129,0.3);">' +
              '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>' +
            '</div>' +
            '<div style="font-weight:700;font-size:16px;color:#065f46;">Connected!</div>' +
            '<div style="font-size:13px;color:#6b7280;margin-top:4px;">' + email + '</div>' +
            '<div style="font-size:11px;color:#9ca3af;margin-top:2px;">via ' + provider + '</div>' +
          '</div>' +
          '<div style="margin-top:16px;padding:12px;background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.15);border-radius:8px;display:flex;align-items:center;gap:8px;">' +
            '<span style="font-size:13px;color:#059669;">&#128274;</span>' +
            '<span style="font-size:11px;color:#6b7280;">All email data stays on your PC. Nothing sent to YOY servers.</span>' +
          '</div>' +
          '<div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border);">' +
            '<div style="font-weight:700;font-size:13px;margin-bottom:10px;">Email Memory</div>' +
            '<div style="font-size:12px;color:#6b7280;margin-bottom:12px;">YOY is now checking your recent emails and building your memory in the background. Nothing to set up.</div>' +
            '<button onclick="closeConnectWizard()" style="width:100%;padding:12px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;">Done</button>' +
          '</div>';
        // [auto-index] No download-range question: a connected mailbox is indexed
        // automatically (last 6 months) so the user is never asked again.
        try {
          if (window.YOY?.emailMemory?.startSync) window.YOY.emailMemory.startSync({ since: "6m" });
        } catch (e) { console.warn("[email-wizard] auto-index kick-off non-fatal:", e?.message || e); }
        // [ext-refresh-fix] repaint the accounts-first panel right away — without
        // this the Email card still read "No email account connected yet" until
        // a manual Refresh / reopening Settings.
        try {
          if (typeof extRefreshAccounts === "function") extRefreshAccounts();
        } catch (e) { console.warn("[email-wizard] ext refresh non-fatal:", e?.message || e); }
      }

      /**
       * Start email sync from the connected wizard screen
       */
      async function startEmailSyncFromWizard() {
        const range = document.getElementById("email-sync-range")?.value || "3m";
        closeConnectWizard();
        // Navigate to Memory tab and show sync
        try {
          const settingsBtn = document.querySelector('[data-tab="settings"]');
          if (settingsBtn) settingsBtn.click();
          // Show the email memory panel
          const emailPanel = document.getElementById("email-memory-panel");
          if (emailPanel) emailPanel.style.display = "block";
        } catch (e) { console.warn("[renderer:connect-tab:2728]", e); }
        showToast("Email sync starting — check the Memory tab for progress", "info");
        // Actually start the sync
        try {
          await window.YOY.emailMemory.startSync({ since: range });
        } catch (e) { _emailErr("Sync error: ", e.message); }
      }

      /**
       * Enhanced startGmailOAuth — uses the new connected screen
       */
      async function startGmailOAuth() {
        const body = document.getElementById("wizard-body");
        body.innerHTML =
          '<div style="text-align:center;padding:30px;">' +
          '<div style="font-size:32px;animation:spin 1s linear infinite;display:inline-block;">⚙️</div>' +
          '<div style="font-weight:700;font-size:14px;margin-top:12px;">Opening Google Sign-in…</div>' +
          '<div style="font-size:12px;color:var(--gray);margin-top:6px;">A browser tab will open. Sign in and allow YOY access.</div>' +
          "</div>";

        try {
          const result = await window.YOY.emailMemory.oauthStart();
          if (result?.success) {
            // Google sign-in only proves identity: gmail.readonly is a Google
            // RESTRICTED scope, so unless the extended opt-in is on, NO mailbox
            // access was granted. Never paint "connected" in that case — send
            // the user to the App Password path, which actually reads the inbox.
            const _granted = String(result.scope || "");
            if (!/gmail\.(readonly|metadata|modify)/.test(_granted)) {
              showToast("Google 只批咗身份（冇 Gmail 讀取權限）— 請用 App Password 連你個信箱", "error");
              renderEmailWizardStep2(result.email, { provider: "gmail", displayName: "Gmail", authMethod: "password" });
              return;
            }
            connectState.email = {
              provider: "gmail-oauth",
              email: result.email,
              connected: true,
            };
            const cfg = (await window.YOY.getConfig()) || {};
            if (!cfg.connectors) cfg.connectors = {};
            if (!cfg.connectors.email) cfg.connectors.email = {};
            Object.assign(cfg.connectors.email, {
              provider: "gmail-oauth",
              email: result.email,
              connected: true,
            });
            assertIpcOk(await window.YOY.saveConfig(cfg), "save Gmail connection");
            updateConnectSummary();
            renderEmailConnected(result.email, "Gmail (OAuth)");
          } else {
            showToast("OAuth failed: " + (result?.error || "Unknown error"), "error");
            renderEmailWizardStep1();
          }
        } catch (e) { _emailErr("OAuth error: ", e.message || "Unknown"); renderEmailWizardStep1(); }
      }

      /**
       * Enhanced manageEmailConnection — shows current state + sync status + disconnect
       */
      async function manageEmailConnection() {
        const overlay = document.getElementById("connect-wizard-overlay");
        if (overlay) overlay.style.display = "flex";
        document.getElementById("wizard-title").textContent = "Email Settings";

        const oauthStatus = await window.YOY.emailMemory.oauthStatus().catch(() => ({}));
        const syncState = await window.YOY.emailMemory.getState().catch(() => ({}));
        const email = oauthStatus.email || connectState.email?.email || "";
        const provider = connectState.email?.provider === "gmail-oauth" ? "Gmail (OAuth)" :
                         connectState.email?.provider === "microsoft" ? "Outlook (OAuth)" :
                         connectState.email?.provider || "Email";

        let syncStatusText = "Not syncing";
        let syncPct = 0;
        if (syncState?.running) {
          syncPct = syncState.progress ? Math.round(syncState.progress) : 0;
          syncStatusText = "Syncing... " + syncPct + "%";
        } else if (syncState?.completed) {
          syncStatusText = "Sync complete";
        } else if (syncState?.totalEmails > 0) {
          syncStatusText = syncState.totalEmails + " emails indexed";
        }

        const body = document.getElementById("wizard-body");
        body.innerHTML =
          '<div style="padding:8px;">' +
            '<div style="background:linear-gradient(135deg,#f0fdfa,#ecfeff);border:1px solid rgba(8,145,178,0.2);border-radius:12px;padding:20px;margin-bottom:16px;">' +
              '<div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">' +
                '<div style="width:44px;height:44px;border-radius:12px;background:linear-gradient(135deg,#0891b2,#0e7490);display:flex;align-items:center;justify-content:center;font-size:20px;color:#fff;">&#9993;</div>' +
                '<div>' +
                  '<div style="font-weight:700;font-size:14px;color:#134e4a;">' + (email || "Connected") + '</div>' +
                  '<div style="font-size:12px;color:#0891b2;">' + provider + '</div>' +
                '</div>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:6px;font-size:12px;color:#6b7280;">' +
                '<span style="width:8px;height:8px;border-radius:50%;background:#10b981;display:inline-block;"></span>' +
                syncStatusText +
              '</div>' +
            '</div>' +
            '<div style="padding:12px;background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.15);border-radius:8px;display:flex;align-items:center;gap:8px;margin-bottom:16px;">' +
              '<span style="font-size:13px;color:#059669;">&#128274;</span>' +
              '<span style="font-size:11px;color:#6b7280;">All email data stays on your PC. Nothing sent to YOY servers.</span>' +
            '</div>' +
            '<div style="border-top:1px solid var(--border);padding-top:14px;margin-bottom:16px;">' +
              '<div style="font-weight:700;font-size:13px;margin-bottom:8px;">Email Accounts &#128232;</div>' +
              '<div style="font-size:11px;color:#6b7280;margin-bottom:10px;">Connect up to 5 inboxes \u2014 digests &amp; search cover them all, tagged by account.</div>' +
              '<div id="email-accounts-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;"></div>' +
              '<div id="email-accounts-actions" style="display:flex;gap:8px;">' +
                '<button id="email-accounts-refresh" style="padding:7px 12px;font-size:11px;border:1px solid var(--border);border-radius:6px;background:var(--bg-2);cursor:pointer;">Refresh</button>' +
              '</div>' +
            '</div>' +
            '<div style="border-top:1px solid var(--border);padding-top:14px;margin-bottom:16px;">' +
              '<div style="font-weight:700;font-size:13px;margin-bottom:8px;">Proactive Email Check &#128231;</div>' +
              '<div style="font-size:11px;color:#6b7280;margin-bottom:10px;">YOY checks your inbox on a schedule and briefs you in chat — only new items, never the ones you already handled.</div>' +
              '<div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">' +
                '<select id="digest-freq" style="flex:1;padding:8px;border:1px solid var(--border);border-radius:6px;font-size:12px;">' +
                  '<option value="four">4&times; a day (default) — 08:00 · 12:00 · 16:00 · 20:00</option>' +
                  '<option value="three">3&times; a day — 08:00 · 12:00 · 20:00</option>' +
                  '<option value="twice">2&times; a day — 08:00 · 20:00</option>' +
                  '<option value="daily">Once a day</option>' +
                  '<option value="custom">Custom times</option>' +
                  '<option value="weekly">Weekly (Mon)</option>' +
                  '<option value="off">Off</option>' +
                '</select>' +
                '<input id="digest-time" type="time" title="Time for Once a day / Weekly" style="width:100px;padding:8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" />' +
              '</div>' +
              '<input id="digest-times" type="text" placeholder="Custom times, e.g. 07:30, 12:00, 18:30" style="width:100%;padding:8px;border:1px solid var(--border);border-radius:6px;font-size:12px;margin-bottom:8px;" />' +
              '<button onclick="saveDigestSettings()" style="width:100%;padding:8px;background:#fff;color:#0891b2;border:1.5px solid rgba(8,145,178,0.3);border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;margin-bottom:6px;">Save Briefing Settings</button>' +
              '<button onclick="fireDigestNow()" style="width:100%;padding:8px;background:#fff;color:#6b7280;border:1px solid var(--border);border-radius:8px;font-size:11px;cursor:pointer;">Send me a briefing now (test)</button>' +
            '</div>' +
            '<div style="border-top:1px solid var(--border);padding-top:14px;margin-bottom:16px;">' +
              '<div style="font-weight:700;font-size:13px;margin-bottom:8px;">VIP Senders &#11088;</div>' +
              '<div style="font-size:11px;color:#6b7280;margin-bottom:10px;">VIP senders skip the schedule \\u2014 you get an instant chat ping the moment they email you.</div>' +
              '<div id="vip-senders-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px;"></div>' +
              '<div style="display:flex;gap:8px;">' +
                '<input id="vip-sender-add" type="text" placeholder="name@domain.com" style="flex:1;padding:8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" />' +
                '<button onclick="addVipSender()" style="padding:8px 12px;font-size:11px;border:1px solid var(--border);border-radius:6px;background:var(--bg-2);cursor:pointer;">Add VIP</button>' +
              '</div>' +
            '</div>' +
            '<div style="border-top:1px solid var(--border);padding-top:14px;">' +
              '<div style="font-weight:700;font-size:13px;margin-bottom:10px;">Actions</div>' +
              '<button onclick="startEmailSyncFromSettings()" style="width:100%;padding:10px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;margin-bottom:8px;">Sync Emails Now</button>' +
              '<button onclick="disconnectEmail()" style="width:100%;padding:10px;background:#fff;color:#dc2626;border:1.5px solid #fecaca;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">Disconnect Email</button>' +
            '</div>' +
            '<div style="border-top:1px solid var(--border);padding-top:14px;margin-top:14px;">' +
              '<div style="font-weight:700;font-size:13px;margin-bottom:8px;">Needs your reply</div>' +
              '<div style="font-size:11px;color:#6b7280;margin-bottom:10px;">What YOY found in your mailbox that is still waiting on you.</div>' +
              '<div id="email-open-items-list" style="display:flex;flex-direction:column;gap:6px;"></div>' +
            '</div>' +
          '</div>';
        _renderVipList();
        _renderOpenItems();
      }

      // ── VIP Senders (list + add + remove) — backend email:vip-list/-add/-remove existed
      // since v1 but the renderer only ever called vipAdd from the ✦ account-row button, so
      // a VIP could be added and never seen or removed. Single owner for the escaping.
      function _vipEsc(s) {
        return String(s == null ? "" : s)
          .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
      }

      async function _renderVipList() {
        const el = document.getElementById("vip-senders-list");
        if (!el) return;
        try {
          const r = await window.YOY.emailMemory.vipList();
          const list = (r && Array.isArray(r.vipSenders)) ? r.vipSenders : [];
          if (!list.length) {
            el.innerHTML = '<div style="font-size:11px;color:#9ca3af;">No VIP senders yet.</div>';
            return;
          }
          el.innerHTML = list.map((a) =>
            '<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;">' +
              '<span style="flex:1;min-width:0;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + _vipEsc(a) + '</span>' +
              '<button onclick="removeVipSender(\'' + _vipEsc(a) + '\')" style="border:none;background:none;color:#ef4444;cursor:pointer;font-size:12px;padding:2px;" title="Remove from VIP">\u2715</button>' +
            '</div>'
          ).join("");
        } catch (e) {
          el.innerHTML = '<div style="font-size:11px;color:#9ca3af;">' + _vipEsc((e && e.message) || "VIP list unavailable") + '</div>';
        }
      }

      async function addVipSender() {
        const inp = document.getElementById("vip-sender-add");
        const addr = String((inp && inp.value) || "").trim().toLowerCase();
        if (!addr) { showToast("Enter an email address or domain", "error"); return; }
        try {
          const r = await window.YOY.emailMemory.vipAdd(addr);
          if (r && r.success) {
            if (inp) inp.value = "";
            showToast("\u2b50 " + addr + " added to VIP list", "success");
            _renderVipList();
          } else {
            showToast((r && r.error) || "VIP add failed", "error");
          }
        } catch (e) { showToast("VIP add failed: " + ((e && e.message) || e), "error"); }
      }

      async function removeVipSender(addr) {
        try {
          const r = await window.YOY.emailMemory.vipRemove(addr);
          if (r && r.success) {
            showToast(addr + " removed from VIP list", "success");
            _renderVipList();
          } else {
            showToast((r && r.error) || "VIP remove failed", "error");
          }
        } catch (e) { showToast("VIP remove failed: " + ((e && e.message) || e), "error"); }
      }

      async function startEmailSyncFromSettings() {
        closeConnectWizard();
        showToast("Starting email sync...", "info");
        try {
          await window.YOY.emailMemory.startSync({ since: "3m" });
        } catch (e) { _emailErr("Sync error: ", e.message); }
      }

      // ── Needs your reply (EmailMemory open items) — 2026-12-21 ─────────────
      // email:memory-open-items shipped in email-handlers.js and the LLM could call it
      // via the email_memory tool, but the preload bridge never exposed it, so the user
      // had no way to see what is still waiting on them. Read-only list.
      async function _renderOpenItems() {
        const el = document.getElementById("email-open-items-list");
        if (!el) return;
        try {
          if (typeof window.YOY?.emailMemory?.memoryOpenItems !== "function") {
            el.innerHTML = '<div style="font-size:11px;color:#9ca3af;">Unavailable in this build.</div>';
            return;
          }
          const r = await window.YOY.emailMemory.memoryOpenItems({ limit: 5 });
          const items = (r && Array.isArray(r.items)) ? r.items : [];
          if (!items.length) {
            el.innerHTML = '<div style="font-size:11px;color:#9ca3af;">Nothing waiting on you.</div>';
            return;
          }
          el.innerHTML = items.map((it) => {
            const who = _vipEsc(it.address || "");
            const txt = _vipEsc(it.text || "");
            const kind = it.kind === "promise" ? "You promised" : "They asked";
            const age = typeof it.ageDays === "number" ? (it.ageDays === 0 ? "today" : it.ageDays + "d ago") : "";
            const meta = [who, kind, age].filter(Boolean).join(" \u00b7 ");
            const stale = it.stale === true;
            return '<div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;' + (stale ? 'opacity:0.6;' : '') + '">' +
              '<div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + txt + '</div>' +
              '<div style="font-size:11px;color:#6b7280;">' + meta + (stale ? ' \u00b7 stale' : '') + '</div>' +
            '</div>';
          }).join("");
        } catch (e) {
          el.innerHTML = '<div style="font-size:11px;color:#9ca3af;">Open items unavailable</div>';
        }
      }

      /**
       * Enhanced disconnectEmail — cleaner, with confirmation
       */
      async function disconnectEmail() {
        if (!confirm("Disconnect email? YOY will lose access but your downloaded email memory stays.")) return;
        try {
          await _quietTeardown("oauthDisconnect", window.YOY.emailMemory.oauthDisconnect());
          const cfg = (await window.YOY.getConfig()) || {};
          const _provD = (cfg.connectors && cfg.connectors.email && cfg.connectors.email.provider) || "gmail";
          await _quietTeardown("integration-disconnect", window.YOY.invoke("integration-disconnect", _provD));
          if (cfg.connectors) cfg.connectors.email = {};
          try {
            const _listD = (await window.YOY?.emailAccountsList?.(true)) || {};
            for (const a of Array.isArray(_listD.accounts) ? _listD.accounts : []) {
              if (a && a.id) await window.YOY?.emailAccountsRemove?.(a.id);
            }
          } catch (e) { console.warn("[email-wizard] account teardown non-fatal:", e?.message || e); }
          if (cfg.emailMemory) {
            delete cfg.emailMemory.oauthAccessToken;
            delete cfg.emailMemory.oauthRefreshToken;
            delete cfg.emailMemory.oauthEmail;
            delete cfg.emailMemory.oauthExpiry;
          }
          assertIpcOk(await window.YOY.saveConfig(cfg), "save email disconnect");
          delete connectState.email;
          delete connectState.gmail;
          updateConnectSummary();
          closeConnectWizard();
          showToast("Email disconnected", "info");
        } catch (e) { _emailErr("Error disconnecting: ", e.message); }
      }
