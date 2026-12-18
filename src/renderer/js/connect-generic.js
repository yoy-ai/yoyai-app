/**
 * AME Cycle 106 (2026-10-20): connect-generic.js — extracted from connect-tab.js.
 * Zone: generic-wizard family — renderGenericWizardAPI/saveGenericAPIKey/renderConnector-
 * Fields (fossil 12-space indent, top-level per AST)/renderCLIAuthWizard/verifyCLITool/
 * renderGenericWizard (pre-cut L1270-1586, 317L). Loads after connect-cards.js;
 * consumers call-time (head call-sites + tail riders). Guard: r106-connect-generic-split.
 */
      // ── Fallback API wizard for apps that also support MCP ──
      async function renderGenericWizardAPI(appId, catApp) {
        const name = catApp.name;
        const connId = catApp.connectorId || catApp.id;

        let connectorInfo = null;
        try {
          connectorInfo = await window.YOY.getIntegrationInfo(connId);
        } catch (e) { console.warn("[renderer:connect-tab:2285]", e); }

        if (connectorInfo?.requiredFields?.length) {
          renderConnectorFields(appId, name, connectorInfo);
        } else {
          // Generic API key form
          document.getElementById('wizard-body').innerHTML =
            '<div style="font-size:13px;color:var(--gray);margin-bottom:14px;">Connect <strong>' + name + '</strong> using an API key.</div>' +
            '<div style="margin-bottom:14px;">' +
            '<label style="font-size:13px;font-weight:600;display:block;margin-bottom:4px;">API Key / Token</label>' +
            '<input type="password" id="wiz-api-key" placeholder="Enter your ' + name + ' API key" ' +
            'style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;">' +
            '</div>' +
            '<button onclick="saveGenericAPIKey(\'' + connId + '\')" style="width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">🔑 Connect with API Key</button>' +
            '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">Cancel</button>';
        }
      }

      async function saveGenericAPIKey(connId) {
        const apiKeyEl = document.getElementById('wiz-api-key');
        const apiKey = apiKeyEl?.value?.trim();
        if (!apiKey) {
          showToast('Please enter an API key', 'error');
          return;
        }
        const body = document.getElementById('wizard-body');
        body.innerHTML = '<div style="text-align:center;padding:30px;">' +
          '<div style="font-size:32px;animation:spin 1s linear infinite;display:inline-block;">⚙️</div>' +
          '<div style="font-weight:700;font-size:14px;margin-top:12px;">Saving connection...</div>' +
        '</div>';
        // Snapshot any prior state so a failed re-save cannot destroy a previously
        // valid connection badge (and cannot invent one either).
        const prevConnState = connectState[connId];
        const restoreConnState = () => {
          if (prevConnState === undefined) delete connectState[connId];
          else connectState[connId] = prevConnState;
        };
        // Retry hook kept off the inline handler string (no innerHTML quoting hell).
        window._connGenericRetry = () => {
          renderGenericWizardAPI('biz:' + connId, { id: connId, name: connId, connectorId: connId });
        };
        try {
          // Persist via integration setup. NOTE the contract (see
          // src/integrations/manager.js#setupIntegration): this bridge NEVER
          // throws on bad credentials — it RESOLVES { success: false, error }.
          // This path previously only guarded with try/catch and ignored
          // `result`, so a rejected API key still rendered the green
          // "Connected!" screen AND left a truthy connectState[connId] behind
          // (connect-cards.js / connect-render.js read that as pure truthiness,
          // so the card stayed green too). State is now committed only after
          // the backend confirms.
          const result = await window.YOY.setupIntegration(connId, { apiKey });
          if (!result || result.success === false) {
            restoreConnState();
            const errMsg = result?.error
              ? result.error
              : 'Could not connect. Please check the API key.';
            showToast('Connection failed: ' + errMsg, 'error');
            body.innerHTML = '<div style="text-align:center;padding:20px;">' +
              '<div style="font-size:48px;margin-bottom:12px;">❌</div>' +
              '<div style="font-weight:700;font-size:17px;">Connection failed</div>' +
              '<div style="font-size:13px;color:var(--danger);margin:8px 0 16px;">' + _ctEscape(errMsg) + '</div>' +
              '<button onclick="window._connGenericRetry()" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;">← Try Again</button>' +
              '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:none;background:none;cursor:pointer;font-size:12px;color:var(--gray);">Cancel</button>' +
            '</div>';
            return;
          }
          connectState[connId] = { connected: true, method: 'api-key', connectedAt: Date.now() };
          updateConnectSummary();
          renderBizCategories();
          body.innerHTML = '<div style="text-align:center;padding:20px;">' +
            '<div style="font-size:48px;margin-bottom:12px;">✅</div>' +
            '<div style="font-weight:700;font-size:17px;">Connected!</div>' +
            '<div style="font-size:13px;color:var(--gray);margin:8px 0 16px;">YOY now has access to ' + _ctEscape(connId) + '.</div>' +
            '<button onclick="closeConnectWizard()" style="width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">Done</button>' +
          '</div>';
        } catch (e) {
          restoreConnState();
          showToast('Connection error: ' + e.message, 'error');
          renderGenericWizardAPI('biz:' + connId, { id: connId, name: connId, connectorId: connId });
        }
      }

            function renderConnectorFields(appId, appName, info) {
        const fields = info.requiredFields || [];
        const authHint =
          info.authType === "local"
            ? "<strong>Local app connection</strong> &mdash; YOY controls " +
              appName +
              " directly on your computer via " +
              (info.description || "automation") +
              "."
            : info.authType === "hybrid"
              ? "<strong>Hybrid connection</strong> &mdash; supports both API token and local control."
              : "<strong>API connection</strong> &mdash; enter your " +
                appName +
                " API credentials below.";
        const formFields = fields
          .map((f, i) => {
            const inputType =
              f.type === "password"
                ? "password"
                : f.type === "number"
                  ? "number"
                  : f.type === "email"
                    ? "email"
                    : "text";
            return (
              '<div style="margin-top:10px;">' +
              '<label style="font-size:13px;font-weight:600;">' +
              f.label +
              "</label>" +
              (f.help
                ? '<div style="font-size:11px;color:var(--gray);margin-top:2px;">' +
                  f.help +
                  "</div>"
                : "") +
              '<input type="' +
              inputType +
              '" id="wiz-field-' +
              i +
              '" data-field="' +
              f.key +
              '" placeholder="' +
              (f.placeholder || "") +
              '" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;margin-top:4px;box-sizing:border-box;">' +
              "</div>"
            );
          })
          .join("");
        document.getElementById("wizard-body").innerHTML =
          '<div style="background:var(--primary-light);border:1px solid #BAE6FD;border-radius:8px;padding:12px;margin-bottom:14px;font-size:12px;line-height:1.7;">' +
          authHint +
          "</div>" +
          formFields +
          "<button onclick=\"testAndSaveConnection('" +
          appId +
          "','connector')\" style=\"margin-top:16px;width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;\">Test &amp; Connect &#8594;</button>" +
          '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">Cancel</button>';
      }

      // ── CLI Auth Wizard ──
      function renderCLIAuthWizard(appId, catApp) {
        const configs = {
          "google-workspace-cli": {
            icon: "🔵",
            name: "Google Workspace",
            what: "Controls Gmail, Calendar, Drive, Docs, Sheets and Chat via the official GWS CLI. 40+ built-in agent skills — no API key needed per request.",
            method: "CLI (gws)",
            steps: [
              '1. Install: <code style="background:var(--bg-subtle);padding:2px 6px;border-radius:4px;font-size:11px;">npm install -g @googleworkspace/cli</code>',
              "2. Create a Google Cloud project at <strong>console.cloud.google.com</strong> (free)",
              '3. Run <code style="background:var(--bg-subtle);padding:2px 6px;border-radius:4px;font-size:11px;">gws auth setup</code> and follow the browser prompt',
              "4. Click <strong>Verify & Connect</strong> below to confirm YOY can reach your Workspace",
            ],
            verifyFn: async () => {
              const r = await window.YOY.gws.status();
              return r.available
                ? {
                    ok: true,
                    msg: "GWS CLI detected: " + (r.version || "installed"),
                  }
                : {
                    ok: false,
                    msg: "GWS CLI not found. Run: npm install -g @googleworkspace/cli",
                  };
            },
          },
          notebooklm: {
            icon: "📓",
            name: "NotebookLM",
            what: "Feeds PDFs, URLs and YouTube links to Google NotebookLM and retrieves AI summaries, Q&A answers and audio overviews — using Google's compute, not your own API tokens.",
            method: "CLI (notebooklm-py)",
            steps: [
              '1. Install: <code style="background:var(--bg-subtle);padding:2px 6px;border-radius:4px;font-size:11px;">pip install "notebooklm-py[browser]"</code>',
              '2. Install browser: <code style="background:var(--bg-subtle);padding:2px 6px;border-radius:4px;font-size:11px;">playwright install chromium</code>',
              '3. Sign in: <code style="background:var(--bg-subtle);padding:2px 6px;border-radius:4px;font-size:11px;">notebooklm auth</code> — browser opens for Google login (one-time)',
              "4. Click <strong>Verify & Connect</strong> below",
            ],
            verifyFn: async () => {
              const r = await window.YOY.notebookLM.status();
              return r.available
                ? {
                    ok: true,
                    msg:
                      "NotebookLM CLI detected: " + (r.version || "installed"),
                  }
                : {
                    ok: false,
                    msg: 'NotebookLM not found. Run: pip install "notebooklm-py[browser]"',
                  };
            },
          },
        };
        const rawId = appId.replace(/^(mac:|biz:)/, "");
        const cfg = configs[rawId];
        if (!cfg) {
          renderGenericWizard(appId);
          return;
        }

        const body = document.getElementById("wizard-body");
        body.innerHTML = `
        <div style="font-size:13px;color:var(--gray);margin-bottom:10px;">${cfg.what}</div>
        <div style="background:var(--success-light);border:1px solid #86EFAC;border-radius:8px;padding:12px;margin-bottom:14px;">
          <div style="font-size:11px;font-weight:700;color:var(--success-dark);margin-bottom:8px;">⚡ METHOD: ${cfg.method} — Local, no API key per request</div>
          ${cfg.steps.map((s) => `<div style="font-size:12px;color:var(--text-secondary);padding:3px 0;line-height:1.6;">${s}</div>`).join("")}
        </div>
        <div id="cli-wizard-status" style="display:none;padding:10px;border-radius:8px;font-size:12px;margin-bottom:12px;"></div>
        <button onclick="verifyCLITool('${appId}')" style="width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">✓ Verify &amp; Connect</button>
        <button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">Cancel</button>`;

        // Store verifyFn on window for the onclick
        window._cliWizardVerifyFn = cfg.verifyFn;
      }

      async function verifyCLITool(appId) {
        const statusEl = document.getElementById("cli-wizard-status");
        if (statusEl) {
          statusEl.style.display = "block";
          statusEl.style.background = "#F8FAFC";
          statusEl.style.color = "var(--text-muted)";
          statusEl.textContent = "🔍 Checking CLI...";
        }
        try {
          const result = await (window._cliWizardVerifyFn
            ? window._cliWizardVerifyFn()
            : Promise.resolve({ ok: false, msg: "No verify function" }));
          const rawId = appId.replace(/^(mac:|biz:)/, "");
          if (result.ok) {
            connectState[rawId] = {
              method: "CLI",
              connectedAt: Date.now(),
              verified: true,
            };
            updateConnectSummary();
            renderBizCategories();
            document.getElementById("wizard-body").innerHTML = `
            <div style="text-align:center;padding:20px;">
              <div style="font-size:48px;margin-bottom:12px;">✅</div>
              <div style="font-weight:700;font-size:17px;">Connected!</div>
              <div style="font-size:13px;color:var(--gray);margin:8px 0 16px;">${_ctEscape(result.msg)}</div>
              <button onclick="closeConnectWizard()" style="width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">Done</button>
            </div>`;
          } else {
            if (statusEl) {
              statusEl.style.background = "var(--danger-light)";
              statusEl.style.color = "var(--danger)";
              statusEl.textContent = "❌ " + result.msg;
            }
          }
        } catch (e) {
          if (statusEl) {
            statusEl.style.background = "var(--danger-light)";
            statusEl.style.color = "var(--danger)";
            statusEl.textContent = "❌ Error: " + e.message;
          }
        }
      }

      async function renderGenericWizard(appId) {
        const isMac = appId.startsWith("mac:");
        const isBiz = appId.startsWith("biz:");
        const rawId = appId.replace(/^(mac:|biz:)/, "");
        let catApp = null;
        if (isBiz) {
          for (const cat of BIZ_CATALOGUE) {
            catApp = cat.apps.find((a) => a.id === rawId);
            if (catApp) break;
          }
        }
        if (!catApp && isMac) {
          catApp = connectMacApps.find((a) => a.id === rawId) || {
            id: rawId,
            name: rawId,
            icon: "desktop",
            method: "CLI",
            platform: "mac",
          };
        }
        const name = catApp ? catApp.name : rawId;
        const icon = catApp ? catApp.icon : "desktop";
        const connId = catApp ? catApp.connectorId || rawId : rawId;

        document.getElementById("wizard-title").textContent =
          icon + " Connect " + name;

        // CLI-auth tools: use dedicated CLI wizard instead of generic API form
        if (catApp && catApp.setupType === "cli-auth") {
          renderCLIAuthWizard(appId, catApp);
          return;
        }

        // ── MCP Support: show connection method picker ──
        if (catApp?.mcpSupport) {
          renderConnectionMethodPicker(appId, name, icon, catApp, connId);
          return;
        }

        // Try to load real connector definition for dynamic field rendering
        let connectorInfo = null;
        try {
          connectorInfo = await window.YOY.getIntegrationInfo(connId);
        } catch (e) { console.warn("[renderer:connect-tab:3032]", e); }

        if (
          connectorInfo?.requiredFields?.length
        ) {
          renderConnectorFields(appId, name, connectorInfo);
        } else {
          // Fallback: generic API key form
          const isLocal = catApp && catApp.platform !== "web";
          document.getElementById("wizard-body").innerHTML =
            '<div style="font-size:13px;color:var(--gray);margin-bottom:14px;">Connect <strong>' +
            name +
            "</strong> to give YOY deeper access.</div>" +
            '<div style="background:var(--background);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:16px;font-size:12px;">' +
            "<strong>Connection method:</strong> " +
            (catApp ? catApp.method : "API") +
            "<br>" +
            (isLocal
              ? "YOY will use AppleScript and CLI to control this app on your Mac."
              : "YOY connects via the official API. You will need an API key from your account.") +
            "</div>" +
            '<label style="font-size:13px;font-weight:600;">' +
            (isLocal ? "Install path (optional)" : "API Key or Token") +
            "</label>" +
            '<input type="' +
            (isLocal ? "text" : "password") +
            '" id="wiz-field-0" data-field="apiKey" placeholder="' +
            (isLocal
              ? "/Applications/" + name + ".app"
              : "Paste your API key here") +
            '" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;margin-top:4px;box-sizing:border-box;">' +
            (isLocal
              ? ""
              : '<p style="font-size:11px;color:var(--gray);margin-top:6px;">Find your API key in your account settings or developer portal.</p>') +
            "<button onclick=\"testAndSaveConnection('" +
            appId +
            "','generic')\" style=\"margin-top:14px;width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;\">Connect &#8594;</button>" +
            '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">Cancel</button>';
        }
      }

