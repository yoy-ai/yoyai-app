/**
 * AME Cycle 120 (2026-10-21): connect-render.js — extracted from connect-tab.js.
 * Zone: L1078-1468 (391 lines / 20,364B) render/method/MCP region:
 * renderConnectionMethodPicker / selectConnectionMethod / renderMCPConnectionWizard /
 * connectViaMCP / renderMacApps /
 * renderResolvedIntegrationRegistry / renderScGroups.
 * Flat classic script; loads right after connect-tab.js; all consumers are call-time
 * (head call sites + connect-tail.js auto-export riders L405/431/439-443/449).
 * Guard: r120-connect-render.
 */
      // ── MCP Connection Method Picker ──────────────────────────────
      function renderConnectionMethodPicker(appId, name, icon, catApp, connId) {
        const methods = [];

        // Option 1: API Key (always available for biz apps)
        methods.push({
          id: 'api',
          label: '🔑 API Key / Token',
          desc: 'Connect using an API key or access token. Works everywhere.',
          recommended: false,
        });

        // Option 2: MCP Server (if supported)
        if (catApp.mcpSupport) {
          methods.push({
            id: 'mcp',
            label: '🔌 MCP Server',
            desc: 'Connect via Model Context Protocol — standardized AI agent access. Recommended for best YOY integration.',
            recommended: true,
          });
        }

        const methodCards = methods.map(m => {
          const badge = m.recommended
            ? '<span style="font-size:10px;background:var(--primary-light);color:#0369a1;padding:2px 8px;border-radius:999px;font-weight:700;margin-left:8px;">Recommended</span>'
            : '';
          return '<div onclick="selectConnectionMethod(\'' + appId + '\',\'' + m.id + '\',' + JSON.stringify(JSON.stringify(catApp)).replace(/"/g, '&quot;') + ')" ' +
            'style="padding:14px;border:1px solid var(--border);border-radius:10px;cursor:pointer;margin-bottom:8px;transition:all 0.15s;" ' +
            'onmouseover="this.style.borderColor=\'var(--primary)\';this.style.background=\'var(--primary-light)\'" ' +
            'onmouseout="this.style.borderColor=\'var(--border)\';this.style.background=\'transparent\'">' +
            '<div style="font-weight:700;font-size:13px;">' + m.label + badge + '</div>' +
            '<div style="font-size:11px;color:var(--gray);margin-top:4px;line-height:1.5;">' + m.desc + '</div>' +
            '</div>';
        }).join('');

        document.getElementById('wizard-body').innerHTML =
          '<div style="font-size:13px;color:var(--gray);margin-bottom:14px;">Choose how to connect <strong>' + name + '</strong>:</div>' +
          methodCards +
          '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">Cancel</button>';
      }

      // ── Select Connection Method ──
      function selectConnectionMethod(appId, methodId, catAppStr) {
        // Fail-safe: catApp flies through an inline onclick attribute, so it can
        // arrive truncated/corrupt (HTML-entity mangling, huge payloads, tampering).
        // A raw JSON.parse here killed the whole wizard with no user feedback.
        var catApp = null;
        try {
          catApp = typeof catAppStr === "string" ? JSON.parse(catAppStr) : catAppStr;
        } catch (e) {
          console.warn("[renderer:connect-tab:2204] bad catApp payload", e);
          catApp = null;
        }
        if (!catApp || typeof catApp !== "object") {
          if (typeof showToast === "function") {
            showToast("Could not open the connection wizard — app data unreadable. Please reopen Integrations.", "error");
          }
          return;
        }
        if (methodId === 'mcp') {
          renderMCPConnectionWizard(appId, catApp);
        } else {
          // Fall back to existing API key flow
          renderGenericWizardAPI(appId, catApp);
        }
      }

      // ── MCP Connection Wizard ──
      async function renderMCPConnectionWizard(appId, catApp) {
        const name = catApp.name;
        const envKey = catApp.mcpEnvKey || 'API_TOKEN';
        const envLabel = catApp.mcpEnvLabel || 'API Token';
        const envHelp = catApp.mcpEnvHelp || '';
        const pkg = catApp.mcpArgs || '';

        document.getElementById('wizard-body').innerHTML =
          '<div style="background:linear-gradient(135deg,#f0f9ff,#eff6ff);border:1px solid #bae6fd;border-radius:10px;padding:14px;margin-bottom:14px;">' +
          '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">' +
          '<span style="font-size:20px;">🔌</span>' +
          '<div style="font-weight:700;font-size:14px;">MCP Server Connection</div>' +
          '</div>' +
          '<div style="font-size:11px;color:var(--gray);line-height:1.5;">' +
          'YOY will run the official <strong>' + name + ' MCP server</strong> in the background. ' +
          'This gives YOY standardized access to your ' + name + ' data and actions.' +
          '</div>' +
          '<div style="margin-top:8px;font-size:10px;color:var(--gray-light);font-family:monospace;background:#fff;padding:6px 10px;border-radius:6px;">' +
          'npx ' + pkg +
          '</div>' +
          '</div>' +

          '<div style="margin-bottom:14px;">' +
          '<label style="font-size:13px;font-weight:600;display:block;margin-bottom:4px;">' + envLabel + '</label>' +
          (envHelp ? '<div style="font-size:11px;color:var(--gray);margin-bottom:6px;line-height:1.4;">' + envHelp + '</div>' : '') +
          '<input type="password" id="mcp-env-value" placeholder="' + envKey + ' (will be stored securely)" ' +
          'style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box;">' +
          '</div>' +

          '<div style="background:#fefce8;border:1px solid #fde68a;border-radius:8px;padding:10px;margin-bottom:12px;font-size:11px;color:#92400e;line-height:1.5;">' +
          '⚠️ Your token is stored locally and never shared. The MCP server runs as an isolated child process on your machine.' +
          '</div>' +

          '<div id="mcp-connect-status" style="display:none;padding:10px;border-radius:8px;font-size:12px;margin-bottom:12px;"></div>' +

          '<button onclick="connectViaMCP(\'' + appId + '\')" id="mcp-connect-btn" ' +
          'style="width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">' +
          '🔌 Connect via MCP</button>' +

          '<button onclick="selectConnectionMethod(\'' + appId + '\',\'api\',' + JSON.stringify(JSON.stringify(catApp)).replace(/"/g, '&quot;') + ')" ' +
          'style="margin-top:8px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:12px;color:var(--gray);">' +
          '← Use API Key instead</button>' +

          '<button onclick="closeConnectWizard()" ' +
          'style="margin-top:4px;width:100%;padding:8px;border:none;border-radius:8px;background:transparent;cursor:pointer;font-size:13px;color:var(--gray);">' +
          'Cancel</button>';
      }

      // ── Connect via MCP ──
      async function connectViaMCP(appId) {
        const btn = document.getElementById('mcp-connect-btn');
        const status = document.getElementById('mcp-connect-status');
        const envValue = document.getElementById('mcp-env-value').value.trim();

        if (!envValue) {
          status.style.display = 'block';
          status.style.background = '#fef2f2';
          status.style.color = '#991b1b';
          status.textContent = 'Please enter your token.';
          return;
        }

        btn.disabled = true;
        btn.textContent = 'Connecting...';
        status.style.display = 'block';
        status.style.background = '#f0f9ff';
        status.style.color = '#0369a1';
        status.textContent = 'Starting MCP server...';

        try {
          const rawId = appId.replace(/^(mac:|biz:)/, '');
          let catApp = null;
          for (const cat of BIZ_CATALOGUE) {
            catApp = cat.apps.find(a => a.id === rawId);
            if (catApp) break;
          }
          if (!catApp) throw new Error('App not found');

          const config = {
            id: rawId + '-mcp',
            name: catApp.name + ' (MCP)',
            command: catApp.mcpCommand,
            args: catApp.mcpArgs.split(' '),
            env: { [catApp.mcpEnvKey]: envValue },
            source: 'connector-tab',
            appId: rawId,
          };

          const result = await window.YOY.mcpAddServer(config);

          if (result?.success) {
            // Also save the connection state
            if (window.YOY.saveIntegration) {
              await window.YOY.saveIntegration(rawId, {
                method: 'mcp',
                connected: true,
                connectedAt: new Date().toISOString(),
                serverId: config.id,
              });
            }

            status.style.background = '#f0fdf4';
            status.style.color = '#166534';
            status.innerHTML = '✅ <strong>' + catApp.name + '</strong> connected via MCP! Tools discovered: ' + (result.toolCount || 'loading...') + '<br><span style="font-size:10px;">Close this panel to continue.</span>';
            btn.style.background = '#16a34a';
            btn.textContent = '✅ Connected';

            // Refresh the grid
            setTimeout(() => {
              initConnectTab();
              closeConnectWizard();
            }, 1500);
          } else {
            throw new Error(result?.error || 'Connection failed');
          }
        } catch (e) {
          status.style.background = '#fef2f2';
          status.style.color = '#991b1b';
          status.textContent = '❌ ' + e.message;
          btn.disabled = false;
          btn.textContent = '🔌 Retry Connection';
        }
      }

      function renderMacApps() {
        const container = document.getElementById("connect-mac-apps");
        if (!container) return;
        if (!connectMacApps.length) {
          container.innerHTML =
            '<div style="font-size:12px;color:var(--gray);padding:8px 0;">No additional productivity apps detected outside the catalogue below.</div>';
          return;
        }
        container.innerHTML = connectMacApps
          .map((app) => {
            const name = app.appName || app.name || app.id;
            const connected = !!(connectState[app.id] || connectState[app.connectorId] || (app.id && connectState[app.id.replace("-api", "")]));
            const btnTxt = connected ? "Manage" : "Connect";
            const btnCls = connected ? "btn btn-sm" : "btn btn-primary btn-sm";
            const dot = connected
              ? '<span style="color:var(--success);font-size:10px;">&#9679;</span>'
              : '<span style="color:#D1D5DB;font-size:10px;">&#9679;</span>';
            const statusTxt = connected
              ? '<span style="color:var(--success);font-size:11px;">Connected</span>'
              : '<span style="color:var(--gray-light);font-size:11px;">Not connected</span>';
            return `<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid #F1F5F9;">
          <div style="width:32px;height:32px;background:#F3F4F6;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:18px;">&#128421;</div>
          <div style="flex:1;min-width:0;"><div style="font-weight:600;font-size:13px;">${name}</div><div style="margin-top:2px;">${dot} ${statusTxt}</div></div>
          <button class="${btnCls}" onclick="openConnectWizard('mac:${app.id}')" style="font-size:11px;padding:4px 10px;white-space:nowrap;">${btnTxt}</button>
        </div>`;
          })
          .join("");
      }

      async function renderResolvedIntegrationRegistry() {
        try {
          const items = await window.YOY.getResolvedIntegrationCapabilities();
          const essentialGrid = document.getElementById(
            "recommended-essentials-grid",
          );
          const businessGrid = document.getElementById(
            "business-capabilities-grid",
          );
          const connectedList = document.getElementById("int-connected-list");
          const connectedCount = document.getElementById("int-connected-count");
          if (
            !essentialGrid ||
            !businessGrid ||
            !connectedList ||
            !connectedCount
          )
            return;

          const groups = buildCapabilityGroups(
            Array.isArray(items) ? items : [],
          );
          const essentialGroups = groups.essential || [];
          const businessGroups = groups.business || [];
          const allConnectedItems = (Array.isArray(items) ? items : []).filter(
            (item) => item.connectionState?.status === "connected",
          );

          essentialGrid.innerHTML =
            essentialGroups
              .map((group) => renderCapabilityCard(group, "essential"))
              .join("") ||
            '<div style="font-size:12px;color:var(--gray);">No essential capabilities available.</div>';
          businessGrid.innerHTML =
            businessGroups
              .map((group) => renderCapabilityCard(group, "business"))
              .join("") ||
            '<div style="font-size:12px;color:var(--gray);">No business capabilities available.</div>';

          connectedCount.textContent = `${allConnectedItems.length} connected`;
          connectedList.innerHTML = allConnectedItems.length
            ? allConnectedItems
                .map(
                  (item) => `
            <div style="padding:12px;border:1px solid var(--success-light);border-radius:12px;background:var(--success-light);">
              <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap;">
                <div>
                  <div style="font-weight:800;color:var(--success-dark);">${item.name}</div>
                  <div style="font-size:12px;color:var(--success-dark);margin-top:4px;line-height:1.5;">${item.userValueSummary || item.scopeSummary || ""}</div>
                  ${item.connectionState?.connectedAccountLabel ? `<div style="font-size:11px;color:var(--success-dark);margin-top:8px;">Connected account: ${item.connectionState.connectedAccountLabel}</div>` : ""}
                </div>
                <span style="font-size:11px;color:var(--success-dark);background:var(--success-light);padding:4px 8px;border-radius:999px;font-weight:700;">Ready to use</span>
              </div>
            </div>
          `,
                )
                .join("")
            : '<div style="font-size:12px;color:var(--gray);">Connected capabilities will appear here after you set one up.</div>';

          const renderedCards =
            essentialGrid.querySelectorAll(".int-card").length +
            businessGrid.querySelectorAll(".int-card").length;
          window.__YOY_INTEGRATIONS_QA__ = {
            ok:
              renderedCards === essentialGroups.length + businessGroups.length,
            reason:
              renderedCards === essentialGroups.length + businessGroups.length
                ? "rendered"
                : "card-count-mismatch",
            total: essentialGroups.length + businessGroups.length,
            connected: allConnectedItems.length,
            renderedCards,
            essentialCount: essentialGroups.length,
            businessCount: businessGroups.length,
            essentialNames: essentialGroups.map((group) => group.name),
            businessNames: businessGroups.map((group) => group.name),
            connectedNames: allConnectedItems.map((item) => item.name),
          };
          return window.__YOY_INTEGRATIONS_QA__;
        } catch (e) {
          console.log("Resolved integration registry render error:", e);
          window.__YOY_INTEGRATIONS_QA__ = {
            ok: false,
            reason: "exception",
            error: e?.message || String(e),
          };
          return window.__YOY_INTEGRATIONS_QA__;
        }
      }

      function renderScGroups() {
        const cfg = window._scConnectedCfg || {};
        const scan = window._scScanMap || {};
        const container = document.getElementById("sc-app-groups");
        if (!container) return;
        container.innerHTML = "";

        for (const group of SC_GROUPS) {
          const groupDiv = document.createElement("div");
          groupDiv.style.cssText = "margin-bottom:20px;";
          groupDiv.innerHTML = `<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:10px;">${group.label}</div>`;
          const grid = document.createElement("div");
          grid.style.cssText =
            "display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;";

          for (const app of group.apps) {
            const found = scan[app.id];
            const connected = cfg[app.id];
            const hasConnector = !!app.connector;
            const platformOk =
              app.platform === "both" ||
              (app.platform === "windows" &&
                navigator.userAgent.includes("Windows")) ||
              (app.platform === "mac" && navigator.userAgent.includes("Mac"));

            let statusHtml, actionHtml;
            if (connected) {
              statusHtml = `<span style="font-size:11px;color:var(--success-dark);font-weight:600;">🟢 Connected</span>`;
              actionHtml = `<button class="btn btn-sm" onclick="scDisconnectApp('${app.id}')" style="background:var(--danger-light);color:var(--danger-dark);border:1px solid #FECACA;font-size:11px;">Disconnect</button>`;
            } else if (found && hasConnector) {
              statusHtml = `<span style="font-size:11px;color:#0369A1;font-weight:600;">✅ Found</span>`;
              actionHtml = `<button class="btn btn-primary btn-sm" onclick="scConnectApp('${app.id}')" style="font-size:11px;">Connect</button>`;
            } else if (!platformOk) {
              statusHtml = `<span style="font-size:11px;color:var(--gray-light);">⊘ ${app.platform === "windows" ? "Windows only" : "Mac only"}</span>`;
              actionHtml = "";
            } else if (!hasConnector) {
              statusHtml = `<span style="font-size:11px;color:var(--gray-light);">Coming soon</span>`;
              actionHtml = "";
            } else {
              statusHtml = `<span style="font-size:11px;color:var(--gray-light);">● Not found</span>`;
              actionHtml = app.installUrl
                ? `<a href="${app.installUrl}" target="_blank" style="font-size:11px;color:var(--primary);">Install ↗</a>`
                : "";
            }

            const prereqHtml = app.prereq
              ? `<div style="font-size:10px;color:var(--warning);margin-top:2px;">⚠️ ${app.prereq}</div>`
              : "";

            grid.innerHTML += `
            <div style="padding:12px;background:var(--white);border:1px solid var(--border);border-radius:10px;display:flex;flex-direction:column;gap:6px;" id="sc-card-${app.id}">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;">
                <span style="font-weight:700;font-size:13px;">${app.icon} ${app.name}</span>
                ${statusHtml}
              </div>
              <div style="font-size:11px;color:var(--gray);line-height:1.4;">${app.desc}</div>
              ${prereqHtml}
              <div style="margin-top:4px;">${actionHtml}</div>
            </div>`;
          }
          groupDiv.appendChild(grid);
          container.appendChild(groupDiv);
        }
      }
