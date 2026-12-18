/**
 * AME Cycle 101 (2026-10-20): connect-cards.js — extracted from connect-tab.js.
 * Zone: renderBizAppRow/renderBizCategories + EMAIL/CAL_PROVIDERS + SC_GROUPS +
 * renderCalendarWizardStep1/2 + renderCapabilityCard (pre-cut L1078-1553, 476L).
 * Flat classic script; loads right after connect-tab.js; all consumers are
 * call-time (head functions + html onclick strings). Guard: r101-connect-cards.
 */
      function renderBizAppRow(app) {
        // FIX #4: Normalize connectState lookup — check app.id, app.connectorId, and known aliases
        const connected = !!(connectState[app.id] || connectState[app.connectorId] || (app.id && connectState[app.id.replace("-api", "")]));
        const hasConnector = !!app.connectorId;
        const isLocalApp =
          app.platform !== "web" &&
          app.method !== "Playwright" &&
          app.method !== "API";
        const isWinOnly = app.platform === "windows";
        const isInstalled = !!_macScanMap[app.id];

        // Method badge — show MCP badge if supported
        const mCls = app.mcpSupport ? "mcp" : (app.method === "API" ? "api" : "cli");
        const mLabel = app.mcpSupport ? "MCP" : app.method;
        const methodBadge = `<span class="method-badge ${mCls}">${mLabel}</span>`;

        // Right-side action
        let action = "";
        if (connected) {
          action = `<div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
          <span style="font-size:11px;color:var(--success);font-weight:700;">&#10003; Connected</span>
          <button class="btn btn-sm" onclick="openConnectWizard('biz:${app.id}')" style="font-size:10px;padding:2px 7px;">Manage</button>
        </div>`;
        } else if (!hasConnector) {
          action = `<span style="font-size:10px;color:var(--gray-light);background:var(--bg-subtle);padding:3px 7px;border-radius:6px;white-space:nowrap;flex-shrink:0;">Coming soon</span>`;
        } else if (isWinOnly) {
          action = `<div style="flex-shrink:0;text-align:right;">
          <span class="platform-badge">Windows only</span><br>
          <a href="${app.installUrl || "#"}" target="_blank" class="install-link" style="font-size:10px;margin-top:2px;">Learn more &#8599;</a>
        </div>`;
        } else if (isLocalApp && !isInstalled) {
          const dlUrl = app.installUrl || "#";
          action = `<div style="flex-shrink:0;text-align:right;">
          <a href="${dlUrl}" target="_blank" class="install-link">&#128229; Download &amp; Install</a>
          <div class="platform-badge" style="margin-top:2px;">Required to connect</div>
        </div>`;
        } else {
          // Cloud API app, or local app that IS installed
          const btnLabel =
            isLocalApp && isInstalled ? "Connect &#10003;" : "Connect";
          action = `<button class="btn btn-primary btn-sm" onclick="openConnectWizard('biz:${app.id}')" style="font-size:11px;padding:4px 10px;white-space:nowrap;flex-shrink:0;">${btnLabel}</button>`;
        }

        // Status dot
        const dot = connected
          ? '<span style="color:var(--success);font-size:9px;">&#9679;</span>'
          : isLocalApp && isInstalled
            ? '<span style="color:var(--success);font-size:9px;">&#9679;</span>'
            : '<span style="color:#D1D5DB;font-size:9px;">&#9679;</span>';

        return `<div style="display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid #F1F5F9;">
        <div style="font-size:18px;width:26px;text-align:center;flex-shrink:0;">${app.icon}</div>
        <div style="flex:1;min-width:0;overflow:hidden;">
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <span style="font-weight:600;font-size:13px;">${app.name}</span>
            ${methodBadge}
            ${dot}
          </div>
          <div style="font-size:11px;color:var(--gray);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${app.desc}</div>
        </div>
        ${action}
      </div>`;
      }

      function renderBizCategories() {
        const container = document.getElementById("connect-biz-categories");
        if (!container) return;
        // Preserve open/closed state of accordions
        const openCats = new Set();
        container.querySelectorAll('[id^="biz-cat-"]').forEach((el) => {
          if (el.style.display !== "none")
            openCats.add(el.id.replace("biz-cat-", ""));
        });
        container.innerHTML = BIZ_CATALOGUE.map((cat) => {
          const isOpen = openCats.has(cat.id);
          return `<div style="border:1px solid var(--border);border-radius:10px;margin-bottom:8px;overflow:hidden;">
          <button onclick="toggleBizCat('${cat.id}')" style="width:100%;padding:12px 14px;background:var(--background);border:none;cursor:pointer;display:flex;align-items:center;gap:10px;text-align:left;">
            <span style="font-size:18px;">${cat.icon}</span>
            <span style="flex:1;font-weight:600;font-size:13px;">${cat.name}</span>
            <span style="font-size:11px;color:var(--gray-light);">${cat.apps.length} apps</span>
            <span id="biz-cat-arrow-${cat.id}" style="color:var(--gray-light);transition:transform .2s;${isOpen ? "transform:rotate(90deg)" : ""}">&#9658;</span>
          </button>
          <div id="biz-cat-${cat.id}" style="display:${isOpen ? "block" : "none"};padding:0 14px 12px;">
            ${cat.apps.map((app) => renderBizAppRow(app)).join("")}
          </div>
        </div>`;
        }).join("");
      }

      // ── Connect wizard provider lists ─────────────────────────────────────────
      const EMAIL_PROVIDERS = [
        { id: "gmail", icon: "📧", name: "Gmail", hint: "Google App Password" },
        {
          id: "outlook",
          icon: "📬",
          name: "Outlook",
          hint: "Microsoft account",
        },
        {
          id: "apple",
          icon: "🍎",
          name: "Apple Mail",
          hint: "iCloud App Password",
        },
        {
          id: "imap",
          icon: "🌐",
          name: "IMAP / Other",
          hint: "Any email provider",
        },
      ];

      const CAL_PROVIDERS = [
        {
          id: "apple-cal",
          icon: "🍎",
          name: "Apple Calendar",
          hint: "iCloud App Password",
        },
        {
          id: "outlook-cal",
          icon: "📬",
          name: "Outlook Calendar",
          hint: "Microsoft account",
        },
        {
          id: "caldav",
          icon: "🌐",
          name: "CalDAV / Other",
          hint: "Server URL + credentials",
        },
        {
          id: "google-calendar",
          icon: "📅",
          name: "Google Calendar",
          hint: "Google account",
        },
      ];

      // ── Connect scan groups (Mac + cross-platform apps) ───────────────────────
      const SC_GROUPS = [
        {
          label: "Productivity & Communication",
          apps: [
            {
              id: "vscode",
              icon: "💻",
              name: "VS Code",
              desc: "Code editor",
              connector: true,
              platform: "both",
            },
            {
              id: "figma",
              icon: "🎨",
              name: "Figma",
              desc: "Design tool",
              connector: true,
              platform: "both",
            },
            {
              id: "slack",
              icon: "💬",
              name: "Slack",
              desc: "Team messaging",
              connector: true,
              platform: "both",
            },
            {
              id: "discord",
              icon: "🎮",
              name: "Discord",
              desc: "Community chat",
              connector: true,
              platform: "both",
            },
            {
              id: "zoom",
              icon: "📹",
              name: "Zoom",
              desc: "Video conferencing",
              connector: true,
              platform: "both",
            },
            {
              id: "notion",
              icon: "📝",
              name: "Notion",
              desc: "Notes & wikis",
              connector: true,
              platform: "both",
            },
          ],
        },
        {
          label: "Creative Tools",
          apps: [
            {
              id: "blender",
              icon: "🎭",
              name: "Blender",
              desc: "3D creation",
              connector: true,
              platform: "both",
            },
            {
              id: "obs-studio",
              icon: "🎥",
              name: "OBS Studio",
              desc: "Streaming/recording",
              connector: true,
              platform: "both",
            },
            {
              id: "gimp",
              icon: "🖼",
              name: "GIMP",
              desc: "Image editor",
              connector: true,
              platform: "both",
            },
            {
              id: "inkscape",
              icon: "✏️",
              name: "Inkscape",
              desc: "Vector graphics",
              connector: false,
              platform: "both",
            },
          ],
        },
        {
          label: "Development & AI",
          apps: [
            {
              id: "ollama",
              icon: "🤖",
              name: "Ollama",
              desc: "Local AI models",
              connector: true,
              platform: "both",
            },
            {
              id: "docker",
              icon: "🐳",
              name: "Docker",
              desc: "Containers",
              connector: false,
              platform: "both",
            },
            {
              id: "github",
              icon: "🐙",
              name: "GitHub",
              desc: "Code hosting",
              connector: true,
              platform: "both",
            },
          ],
        },
      ];

      function renderCalendarWizardStep1() {
        document.getElementById("wizard-body").innerHTML =
          '<div style="font-size:13px;color:var(--gray);margin-bottom:16px;">Choose your calendar provider</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
          CAL_PROVIDERS.map(
            (p) =>
              "<button onclick=\"renderCalendarWizardStep2('" +
              p.id +
              '\')" style="padding:14px 10px;border:2px solid var(--border);border-radius:10px;background:#fff;cursor:pointer;text-align:center;transition:border-color .15s;" onmouseover="this.style.borderColor=\'#0ea5e9\'" onmouseout="this.style.borderColor=\'var(--border)\'">' +
              '<div style="font-size:24px;">' +
              p.icon +
              "</div>" +
              '<div style="font-weight:700;font-size:13px;margin-top:6px;">' +
              p.name +
              "</div>" +
              '<div style="font-size:11px;color:var(--gray);margin-top:3px;">' +
              p.hint +
              "</div>" +
              "</button>",
          ).join("") +
          "</div>" +
          '<button onclick="closeConnectWizard()" style="margin-top:14px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">Cancel</button>';
      }

      function renderCalendarWizardStep2(provider) {
        connectWizardProvider = provider;
        const helpMap = {
          "google-calendar":
            "Connects via Google OAuth (browser sign-in). Prefer an App Password? Add your calendar via CalDAV below.",
          "apple-cal":
            "Use your iCloud email and an App-Specific Password from appleid.apple.com.",
          "outlook-cal":
            "Use your Microsoft account email and password. Enable IMAP in Outlook settings.",
          caldav:
            "Enter your CalDAV server URL and login credentials from your calendar provider.",
        };
        const showServer = provider === "caldav";
        document.getElementById("wizard-body").innerHTML =
          '<div style="font-size:13px;color:var(--gray);margin-bottom:12px;">Calendar setup</div>' +
          '<div style="background:var(--primary-light);border:1px solid #BAE6FD;border-radius:8px;padding:12px;margin-bottom:14px;font-size:12px;line-height:1.7;">' +
          (helpMap[provider] || "") +
          "</div>" +
          '<label style="font-size:13px;font-weight:600;">Email / Account</label>' +
          '<input type="email" id="wiz-email" placeholder="your@email.com" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;margin-top:4px;box-sizing:border-box;">' +
          '<label style="font-size:13px;font-weight:600;display:block;margin-top:10px;">Password / App Password</label>' +
          '<input type="password" id="wiz-pass" placeholder="Password" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;margin-top:4px;box-sizing:border-box;">' +
          (showServer
            ? '<label style="font-size:13px;font-weight:600;display:block;margin-top:10px;">CalDAV Server URL</label><input type="url" id="wiz-server" placeholder="https://caldav.example.com" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;margin-top:4px;box-sizing:border-box;">'
            : "") +
          "<button onclick=\"testAndSaveConnection('calendar','" +
          provider +
          '\')" style="margin-top:14px;width:100%;padding:11px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">Test &amp; Connect &#8594;</button>' +
          '<button onclick="renderCalendarWizardStep1()" style="margin-top:8px;width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);">&#8592; Back</button>';
      }

      function renderCapabilityCard(group, sectionKind) {
        const CARD_ICONS = {
          "email-assistant": "📧",
          "calendar-scheduling": "📅",
          "notes-knowledge": "📝",
          "tasks-planning": "✅",
          "files-documents": "📁",
          "team-communication": "💬",
          "finance-accounting": "💰",
          "sales-crm": "🤝",
          "commerce-orders": "🛒",
          "projects-operations": "⚙️",
          "marketing-communication": "📣",
        };
        const icon =
          CARD_ICONS[group.id] || (sectionKind === "business" ? "🏢" : "⭐");
        const isPro = sectionKind === "business";

        // Determine connection state — check if any providerOption is connected
        const connectedProviders = (group.providerOptions || []).filter(
          (po) => {
            const item = (group.items || []).find(
              (it) => it && it.id === po.id,
            );
            return item?.connectionState?.status === "connected";
          },
        );
        const isAnyConnected = connectedProviders.length > 0;

        // PRO lock card
        if (isPro && !isAnyConnected) {
          const proChips = (group.providerOptions || [])
            .slice(0, 3)
            .map(
              (po) =>
                `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--primary);background:var(--primary-50);border:1px solid #bae6fd;padding:4px 9px;border-radius:999px;font-weight:500;">${po.icon} ${po.name}</span>`,
            )
            .join("");
          return `
          <div class="int-card" data-integration-name="${(group.name || "").toLowerCase()} ${(group.tagline || "").toLowerCase()}" style="display:flex;flex-direction:column;gap:12px;padding:18px;background:#FDFBFF;border:1px solid #bae6fd;border-radius:16px;box-shadow:0 1px 4px rgba(124,58,237,0.08);">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
              <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;">
                <div style="font-size:30px;line-height:1;flex-shrink:0;">${icon}</div>
                <div>
                  <div style="font-size:15px;font-weight:800;color:#0c4a6e;">${group.name}</div>
                  <div style="font-size:12px;color:var(--primary);margin-top:3px;line-height:1.45;">${group.tagline || ""}</div>
                </div>
              </div>
              <span style="font-size:10px;font-weight:700;color:var(--primary);background:var(--primary-50);padding:3px 8px;border-radius:999px;white-space:nowrap;flex-shrink:0;">⭐ PRO</span>
            </div>
            <ul style="padding:0;margin:0;list-style:none;">${(
              group.bullets || []
            )
              .slice(0, 3)
              .map(
                (b) =>
                  `<li style="display:flex;align-items:flex-start;gap:6px;margin-bottom:4px;font-size:12px;color:var(--primary-dark);"><span style="color:#38bdf8;flex-shrink:0;">✓</span>${b}</li>`,
              )
              .join("")}</ul>
            <div style="display:flex;flex-wrap:wrap;gap:5px;">${proChips}</div>
            <div style="margin-top:auto;background:linear-gradient(135deg,#f0f9ff,#e0f2fe);border:1px solid #bae6fd;border-radius:10px;padding:12px;text-align:center;">
              <div style="font-size:13px;font-weight:700;color:#0c4a6e;margin-bottom:3px;">⭐ Unlock with YOY PRO</div>
              <div style="font-size:11px;color:var(--primary);margin-bottom:10px;">Advanced business integrations, available with a PRO subscription.</div>
              <div style="display:flex;gap:8px;">
                <button onclick="showCapabilityDetails('${group.id}')" style="flex:1;padding:8px;font-size:12px;font-weight:600;background:var(--primary-50);color:var(--primary);border:1px solid #bae6fd;border-radius:8px;cursor:pointer;">Learn More</button>
              </div>
            </div>
          </div>`;
        }

        // Connected badge strip (show which providers are connected)
        const connectedBadge = isAnyConnected
          ? `<div style="display:flex;align-items:center;gap:6px;background:var(--success-light);border:1px solid var(--success-border);border-radius:8px;padding:7px 10px;margin-bottom:2px;">
             <span style="font-size:14px;">✅</span>
             <span style="font-size:12px;font-weight:700;color:var(--success-dark);">Connected:</span>
             <span style="font-size:12px;color:var(--success-dark);">${connectedProviders.map((p) => p.name).join(", ")}</span>
             ${connectedProviders[0] ? `<button onclick="disconnectCapability('${connectedProviders[0].id}', ${["gmail", "google-calendar", "google-drive", "google-tasks"].includes(connectedProviders[0].id) || ["outlook", "onedrive", "microsoft-todo"].includes(connectedProviders[0].id)})" style="margin-left:auto;font-size:11px;background:var(--danger-light);color:var(--danger);border:1px solid #FECACA;padding:3px 8px;border-radius:6px;cursor:pointer;font-weight:600;">✕ Disconnect</button>` : ""}
           </div>`
          : "";

        // Provider option chips
        const providerChips = (group.providerOptions || [])
          .map((po) => {
            const isConnected = connectedProviders.some(
              (cp) => cp.id === po.id && cp.name === po.name,
            );
            const isComingSoon = po.authType === "coming-soon";
            if (isComingSoon) {
              return `<button disabled title="Coming soon" style="display:inline-flex;flex-direction:column;align-items:center;gap:2px;padding:8px 10px;background:var(--background);border:1px solid var(--border);border-radius:10px;cursor:not-allowed;opacity:0.6;min-width:76px;">
            <span style="font-size:16px;">${po.icon}</span>
            <span style="font-size:11px;font-weight:600;color:var(--gray-light);">${po.name}</span>
            <span style="font-size:9px;color:var(--border-strong);">Soon</span>
          </button>`;
            }
            if (isConnected) {
              return `<button disabled style="display:inline-flex;flex-direction:column;align-items:center;gap:2px;padding:8px 10px;background:var(--success-light);border:2px solid #86EFAC;border-radius:10px;min-width:76px;">
            <span style="font-size:16px;">${po.icon}</span>
            <span style="font-size:11px;font-weight:700;color:var(--success-dark);">${po.name}</span>
            <span style="font-size:9px;color:var(--success);font-weight:600;">✓ On</span>
          </button>`;
            }
            const badgeHtml = po.badge
              ? `<span style="font-size:9px;color:var(--primary);font-weight:600;">${po.badge}</span>`
              : `<span style="font-size:9px;color:var(--gray-light);">${po.sub || ""}</span>`;
            return `<button onclick="setupIntegration('${po.id}')" title="${po.sub || po.name}" style="display:inline-flex;flex-direction:column;align-items:center;gap:2px;padding:8px 10px;background:var(--background);border:1px solid var(--border);border-radius:10px;cursor:pointer;min-width:76px;transition:all 0.15s;" onmouseover="this.style.background='var(--primary-light)';this.style.borderColor='#93C5FD'" onmouseout="this.style.background='#F8FAFC';this.style.borderColor='#E2E8F0'">
          <span style="font-size:16px;">${po.icon}</span>
          <span style="font-size:11px;font-weight:600;color:#0F172A;">${po.name}</span>
          ${badgeHtml}
        </button>`;
          })
          .join("");

        const cardBg = isAnyConnected ? "#FAFFFE" : "#FFFFFF";
        const cardBorder = isAnyConnected
          ? "1px solid var(--success-border)"
          : "1px solid #E2E8F0";

        return `
        <div class="int-card" data-integration-name="${(group.name || "").toLowerCase()} ${(group.tagline || "").toLowerCase()} ${(
          group.providerOptions || []
        )
          .map((p) => p.name)
          .join(" ")
          .toLowerCase()}" style="display:flex;flex-direction:column;gap:12px;padding:18px;background:${cardBg};border:${cardBorder};border-radius:16px;box-shadow:0 1px 3px rgba(15,23,42,0.05);">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
            <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;">
              <div style="font-size:30px;line-height:1;flex-shrink:0;">${icon}</div>
              <div>
                <div style="font-size:15px;font-weight:800;color:#0F172A;">${group.name}</div>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;line-height:1.45;">${group.tagline || ""}</div>
              </div>
            </div>
            ${
              isAnyConnected
                ? `<span style="font-size:10px;font-weight:700;color:var(--success-dark);background:var(--success-light);padding:3px 8px;border-radius:999px;white-space:nowrap;flex-shrink:0;">✓ Connected</span>`
                : `<span style="font-size:10px;font-weight:700;color:var(--primary);background:var(--primary-100);padding:3px 8px;border-radius:999px;white-space:nowrap;flex-shrink:0;">Essential</span>`
            }
          </div>
          ${connectedBadge}
          <ul style="padding:0;margin:0;list-style:none;">${(
            group.bullets || []
          )
            .slice(0, 4)
            .map(
              (b) =>
                `<li style="display:flex;align-items:flex-start;gap:6px;margin-bottom:4px;font-size:12px;color:#334155;"><span style="color:var(--primary);flex-shrink:0;margin-top:1px;">✓</span>${b}</li>`,
            )
            .join("")}</ul>
          <div>
            <div style="font-size:10px;font-weight:700;color:var(--gray-light);text-transform:uppercase;letter-spacing:0.6px;margin-bottom:8px;">Connect your app:</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">${providerChips}</div>
          </div>
          <div style="margin-top:auto;border-top:1px solid #F1F5F9;padding-top:10px;">
            <button onclick="showCapabilityDetails('${group.id}')" style="width:100%;padding:8px;font-size:12px;font-weight:600;color:var(--text-secondary);background:var(--background);border:1px solid var(--border);border-radius:8px;cursor:pointer;text-align:center;" onmouseover="this.style.background='#F1F5F9'" onmouseout="this.style.background='#F8FAFC'">What can YOY do with this? →</button>
          </div>
        </div>`;
      }

