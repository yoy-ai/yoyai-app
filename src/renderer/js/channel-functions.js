      async function saveTelegram() {
        const botToken = document
          .getElementById("telegram-bot-token")
          .value.trim();
        const chatId = document.getElementById("telegram-chat-id").value.trim();
        const connectionName =
          document.getElementById("telegram-connection-name").value.trim() ||
          "Telegram";

        if (!botToken) {
          showToast("Please enter a Bot Token", "error");
          return;
        }
        if (!chatId) {
          showToast("Please enter a Chat ID", "error");
          return;
        }

        // Test connection first
        showToast("🔄 Testing Telegram connection...", "info");
        try {
          const result = await window.YOY.testTelegram(botToken);
          if (result.status !== "connected") {
            showToast(
              "❌ Telegram test failed: " +
                (result.message || result.error || "Unknown error"),
              "error",
            );
            return;
          }
        } catch (e) {
          showToast("❌ Connection test failed: " + e.message, "error");
          return;
        }

        // Test passed - confirm and save (handles replacement flow)
        const config = {
          botToken,
          chatId,
          enabled: true,
          type: "telegram",
          connectionName,
        };
        await confirmAndSaveChannel("telegram", config, connectionName);
      }

      // ── HTML escape for IPC/device data rendered via innerHTML (RENDER-07 XSS sweep) ──
// -- Cloudflare Tunnel Functions --
      async function startTunnel() {
        document.getElementById("tunnel-start-btn").disabled = true;
        document.getElementById("tunnel-start-btn").textContent =
          "🔄 Starting...";
        document.getElementById("tunnel-status-text").textContent =
          "• Starting tunnel...";
        try {
          const result = await window.YOY.tunnelStart({ mode: "quick" });
          if (result.success) {
            document.getElementById("tunnel-status-text").textContent =
              "• Running";
            document.getElementById("tunnel-url").textContent = result.url;
            document.getElementById("tunnel-start-btn").style.display = "none";
            document.getElementById("tunnel-stop-btn").style.display = "block";
            showToast("✅ Tunnel started! URL: " + result.url, "success");
          } else {
            document.getElementById("tunnel-status-text").textContent =
              "• Failed: " + (result.error || "Unknown");
            showToast(
              "❌ Tunnel failed: " + (result.error || "Unknown error"),
              "error",
            );
          }
        } catch (e) {
          document.getElementById("tunnel-status-text").textContent = "• Error";
          showToast("❌ " + e.message, "error");
        }
        document.getElementById("tunnel-start-btn").disabled = false;
        document.getElementById("tunnel-start-btn").textContent =
          "• Start Tunnel (Free)";
      }

      async function stopTunnel() {
        try {
          const res = await window.YOY.tunnelStop();
          // IPC answers {success:false} instead of throwing, so an unread result
          // paints the panel as stopped over a tunnel that is still up (W67).
          if (!res || res.success === false) {
            showToast("\u274c Stop failed: " + ((res && res.error) || "tunnel still running"), "error");
            return;
          }
        } catch (e) {
          showToast("\u274c Stop failed: " + e.message, "error");
          return;
        }
        document.getElementById("tunnel-status-text").textContent =
          "⏹️ Not running";
        document.getElementById("tunnel-url").textContent = "";
        document.getElementById("tunnel-start-btn").style.display = "block";
        document.getElementById("tunnel-stop-btn").style.display = "none";
        showToast("Tunnel stopped", "success");
      }

      async function checkTunnelStatus() {
        try {
          const status = await window.YOY.tunnelStatus();
          if (status.running) {
            document.getElementById("tunnel-status-text").textContent =
              "• Running";
            document.getElementById("tunnel-url").textContent =
              status.publicUrl || "";
            document.getElementById("tunnel-start-btn").style.display = "none";
            document.getElementById("tunnel-stop-btn").style.display = "block";
          }
        } catch (e) {
          console.log("[channels] tunnel status check failed:", e && e.message);
        }
      }

      // ============================================
      // YOY CHAT LINK - QR Code + Status
      // ============================================

      async function initYOYLink() {
        // Option 2: no permanent QR on tab open — QR only shown when Add Device is pressed.
        // Just register the status listener and render initial device cards.
        try {
          if (YOY.onYoyLinkStatus) {
            YOY.onYoyLinkStatus((status) => {
              updateYOYLinkPhoneStatus(status);
            });
          }
          // Render initial device list
          await renderDeviceCards();
        } catch (e) {
          console.log("[UI] YOY Link status init:", e.message);
        }
      }

      /**
       * Render a QR code into #yoy-link-qr. Works whether the section currently
       * holds a <canvas> or an existing <img> (after first render / regenerate).
       * Size: 240×240 — large enough for reliable phone scanning.
       * NO third-party fallback: the link is a one-time secret; if the local
       * render fails we show an honest error and let the user Copy Link.
       */
      function _renderQRInSection(qrDataUrl, linkUrl) {
        const container = document.getElementById("yoy-link-qr");
        if (!container) return;

        // Find whatever element currently holds the QR area (canvas or existing img)
        const existing =
          container.querySelector("canvas") ||
          container.querySelector("img.yoy-qr-img");
        const resolved =
          typeof window.qrSourceFor === "function"
            ? window.qrSourceFor(qrDataUrl)
            : { ok: !!qrDataUrl, src: qrDataUrl || null, error: "QR unavailable" };
        if (!resolved.ok) {
          // Visible failure, inside the QR slot. The invite URL is still in
          // #yoy-chat-link for Copy Link, so the user is never stuck.
          const errEl = document.createElement("div");
          errEl.className = "yoy-qr-error";
          errEl.style.cssText =
            "padding:16px;text-align:center;color:#F87171;font-size:13px;line-height:1.5;";
          errEl.textContent = resolved.error;
          if (existing) existing.replaceWith(errEl);
          else container.replaceChildren(errEl);
          if (typeof showToast === "function") showToast("❌ " + resolved.error, "error");
          console.error("[YOY Link] QR unavailable:", resolved.error, linkUrl ? "(link present)" : "(no link)");
          return;
        }
        const src = resolved.src;

        // Single owner: one img built here, both branches just place it
        const img = document.createElement("img");
        img.src = src;
        img.width = 240;
        img.height = 240;
        img.className = "yoy-qr-img";
        img.style.cssText = "display:block;margin:0 auto;border-radius:4px;";
        img.alt = "YOY Chat QR Code";
        if (existing) {
          // Replace canvas/old-img with a clean <img>
          existing.replaceWith(img);
        } else {
          // Edge case: neither canvas nor img found — append fresh img
          const loadingDiv = container.querySelector("#yoy-link-loading");
          if (loadingDiv) loadingDiv.insertAdjacentElement("afterend", img);
          else container.insertAdjacentElement("afterbegin", img);
        }
      }

      const _phoneWasConnected = false; // Only show disconnect if phone was previously connected
      function updateYOYLinkPhoneStatus(status) {
        const ev = status?.event;
        if (ev === "new_device_registered") {
          // QR was just scanned — close panel, refresh list, show toast
          _onNewDeviceRegistered();
        } else if (
          ev === "phone_connected" ||
          ev === "phone_disconnected" ||
          ev === "device_list_updated"
        ) {
          renderDeviceCards();
        }
      }

      // Render connected device cards with disconnect buttons
      function _renderYoyDeviceList(devices) {
        const container = document.getElementById("yoy-devices-list");
        if (!container) return;
        if (!devices || devices.length === 0) {
          container.style.display = "none";
          container.innerHTML = "";
          return;
        }
        container.style.display = "block";
        const platformIcon = (p) =>
          p === "iOS" ? "🍎" : p === "Android" ? "🤖" : "🌐";
        const timeAgo = (ts) => {
          if (!ts) return "";
          const diff = Math.floor((Date.now() - ts) / 1000);
          if (diff < 60) return "just now";
          if (diff < 3600) return Math.floor(diff / 60) + "m ago";
          return Math.floor(diff / 3600) + "h ago";
        };
        container.innerHTML =
          '<div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;' +
          'letter-spacing:0.5px;margin-bottom:6px;">Connected Devices</div>' +
          devices
            .map(
              (d) =>
                '<div style="display:flex;align-items:center;justify-content:space-between;' +
                "background:var(--background);border:1px solid var(--border);border-radius:8px;" +
                'padding:8px 10px;margin-bottom:6px;gap:8px;">' +
                '<div style="display:flex;align-items:center;gap:8px;min-width:0;">' +
                '<span style="font-size:18px;flex-shrink:0">' +
                platformIcon(d.platform) +
                "</span>" +
                '<div style="min-width:0;">' +
                '<div style="font-size:12px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
                _escHtml(d.deviceName || "Phone") +
                "</div>" +
                '<div style="font-size:10px;color:var(--gray);">' +
                _escHtml(d.platform || "") +
                (d.connectedAt ? " · " + timeAgo(d.connectedAt) : "") +
                "</div>" +
                "</div></div>" +
                "<button onclick=\"window._yoyDisconnectDevice('" +
                _escHtml(d.id) +
                "')\" " +
                'style="flex-shrink:0;background:none;border:1px solid #EF4444;color:var(--danger);' +
                "border-radius:6px;padding:4px 10px;font-size:11px;font-weight:600;cursor:pointer;" +
                'white-space:nowrap;font-family:inherit;" ' +
                'title="Disconnect this device">✕ Disconnect</button>' +
                "</div>",
            )
            .join("");
      }

      window._yoyDisconnectDevice = async (deviceId) => {
        try {
          await YOY.yoyLinkDisconnectDevice(deviceId);
          showToast("📱 Device disconnected", "success");
        } catch (e) {
          showToast("❌ Could not disconnect device", "error");
        }
      };

      function copyYOYLink() {
        const link = document.getElementById("yoy-chat-link")?.value;
        if (link && !link.includes("Loading")) {
          window._writeClipboard(link);
          showToast(
            "Link copied — paste and share it with your contact",
            "success",
          );
          restoreChatInput();
        } else {
          showToast("⏳ Link not ready yet - try again in a moment", "info");
          restoreChatInput();
        }
      }

      async function regenerateYOYLink() {
        const ok = await _yoyConfirm({
          icon: "🔒",
          title: "Generate New Link?",
          body: "This disconnects ALL devices. Everyone must scan a new QR code to reconnect.",
          okText: "Reset & Disconnect All",
          okColor: "#EF4444",
        });
        if (!ok) return;
        try {
          // BOSS DIRECTIVE (2026-09-18): after reset, ALWAYS generate a fresh
          // single-use invite immediately. The old code rendered a QR of the
          // bare base URL (no room/invite) — a fresh device scanning it
          // dead-ended at the same gate forever.
          const result = await YOY.yoyLinkRegenerate(); // [W322 2026-11-06] REAL reset: regenerateToken() clears ALL devices first. Old call was GenerateInvite — dialog promised "disconnect ALL" but never disconnected (Boss hit this 2026-11-06).
          if (result?.error === "max_devices") {
            showToast("All devices reset. Tap Add Device to link a new one.", "info");
            restoreChatInput();
            return;
          }
          if (result?.url) {
            document.getElementById("yoy-chat-link").value = result.url;
            _renderQRInSection(result.qrDataUrl, result.url);
            _startInviteTimer(result.expiresAt);
            showToast(
              "🔄 All devices reset — new QR ready to scan",
              "success",
            );
          } else {
            showToast("❌ Failed to generate new link", "error");
          }
          restoreChatInput();
        } catch (e) {
          showToast("❌ Failed to regenerate link", "error");
          restoreChatInput();
        }
      }

      // ── YOY Chat Link Settings Management ────────────────────────────────────────
      function toggleYOYLinkSettings() {
        const panel = document.getElementById("yoy-link-settings-panel");
        if (!panel) return;
        if (panel.style.display === "none") {
          loadYOYLinkSettings();
          panel.style.display = "block";
        } else {
          panel.style.display = "none";
        }
      }

      function loadYOYLinkSettings() {
        try {
          const settings = JSON.parse(
            localStorage.getItem("yoy-link-settings") || "{}",
          );
          const deepThinkCheckbox = document.getElementById(
            "yoy-link-deep-think",
          );
          if (deepThinkCheckbox) {
            deepThinkCheckbox.checked = settings.deepThinking || false;
          }
          updateYOYLinkSettings();
        } catch (e) {
          console.error("Failed to load Chat Link settings:", e);
        }
      }

      function updateYOYLinkSettings() {
        const deepThinkCheckbox = document.getElementById(
          "yoy-link-deep-think",
        );
        const thinkingStatus = document.getElementById(
          "yoy-link-thinking-status",
        );
        const isDeepThinking = deepThinkCheckbox
          ? deepThinkCheckbox.checked
          : false;

        if (thinkingStatus) {
          thinkingStatus.textContent = isDeepThinking
            ? "Deep thinking — slower but more thorough"
            : "Fast mode — instant responses";
        }

        // Update model info from current desktop config
        updateYOYLinkModelInfo();
      }

      async function updateYOYLinkModelInfo() {
        try {
          // getConfig() returns a Promise — must await
          const config =
            window.YOY?.getConfig
              ? await window.YOY.getConfig()
              : {};
          const modelName =
            config?.routing?.task1 || config?.model || "Claude Sonnet";
          const modelEl = document.getElementById("yoy-link-model-name");
          if (modelEl) modelEl.textContent = modelName;
        } catch (e) {
          console.error("Failed to update model info:", e);
        }
      }

      function saveYOYLinkSettings() {
        try {
          const deepThinkCheckbox = document.getElementById(
            "yoy-link-deep-think",
          );
          const settings = {
            deepThinking: deepThinkCheckbox ? deepThinkCheckbox.checked : false,
            savedAt: new Date().toISOString(),
          };
          localStorage.setItem("yoy-link-settings", JSON.stringify(settings));

          // Note: settings are stored in localStorage — no IPC sync needed
          // (desktop reads yoy-link-settings when needed via loadConfig)
          showToast("✓ Chat Link settings saved", "success");
          toggleYOYLinkSettings(); // Close panel
        } catch (e) {
          showToast("❌ Failed to save settings", "error");
          console.error("Failed to save Chat Link settings:", e);
        }
      }

      // Update thinking activity indicator when API is thinking
      function updateThinkingActivityIndicator(isThinking, thinkingTokens = 0) {
        const indicator = document.getElementById("yoy-link-thinking-activity");
        const thinkingBadge = document.getElementById(
          "yoy-link-thinking-indicator",
        );
        const thinkingTokensEl = document.getElementById(
          "yoy-link-thinking-tokens",
        );

        if (isThinking) {
          if (indicator) {
            indicator.innerHTML =
              '<span style="color:#1976D2;font-weight:600;">Thinking<span id="thinking-dots">.</span></span>';
            // Animate dots — clear previous interval first to prevent accumulation
            if (window._thinkingDotsInterval)
              clearInterval(window._thinkingDotsInterval);
            let dotCount = 1;
            window._thinkingDotsInterval = setInterval(() => {
              const dotsEl = document.getElementById("thinking-dots");
              if (dotsEl) {
                dotCount = (dotCount % 3) + 1;
                dotsEl.textContent = ".".repeat(dotCount);
              }
            }, 500);
          }
          if (thinkingBadge) thinkingBadge.style.display = "inline-block";
        } else {
          if (window._thinkingDotsInterval) {
            clearInterval(window._thinkingDotsInterval);
            window._thinkingDotsInterval = null;
          }
          if (indicator) {
            indicator.innerHTML = '<span style="color:#999;">Idle</span>';
          }
          if (thinkingBadge) thinkingBadge.style.display = "none";
        }

        if (thinkingTokensEl && thinkingTokens > 0) {
          thinkingTokensEl.textContent = `Thinking: ${thinkingTokens} tokens`;
        }
      }

      // Link to API thinking activity
      function linkThinkingIndicatorToAPI() {
        // This will be called by the chat relay when thinking starts/stops
        // The relay will call updateThinkingActivityIndicator(isThinking, tokens)
        window._updateChatLinkThinking = updateThinkingActivityIndicator;
      }

      // Initialize on load
      setTimeout(() => {
        loadYOYLinkSettings();
        linkThinkingIndicatorToAPI();
      }, 500);

      // ============ MULTI-DEVICE CHAT LINK MANAGEMENT ============
      // Manages up to 5 YOY Chat Link device connections.
      // Devices stored in localStorage as yoy-devices: [{id, name, token, addedAt, lastSeen}]

      const YOY_MAX_DEVICES = 5;
      let _inviteTimerInterval = null;

      // ── Render registered device cards ────────────────────────────────────────
      async function renderDeviceCards() {
        const container = document.getElementById("yoy-devices-container");
        const badge = document.getElementById("yoy-device-count-badge");
        const addWrap = document.getElementById("yoy-add-device-wrap");
        if (!container) return;

        let devs = [];
        try {
          devs = (await YOY.yoyLinkGetDevices()) || [];
        } catch (e) {
          devs = [];
        }

        // Update badge
        if (badge) badge.textContent = devs.length + " / " + YOY_MAX_DEVICES;

        // Show/hide add button
        if (addWrap)
          addWrap.style.display =
            devs.length >= YOY_MAX_DEVICES ? "none" : "block";

        container.innerHTML = "";

        if (devs.length === 0) {
          container.innerHTML =
            '<div style="font-size:12px;color:var(--gray);text-align:center;padding:10px 0 4px;line-height:1.6;">' +
            "No devices connected yet.<br>Tap <strong>Connect a New Device</strong> below to add your phone.</div>";
          return;
        }

        const _ago = (ts) => {
          if (!ts) return "Never";
          const s = Math.floor((Date.now() - ts) / 1000);
          if (s < 60) return "Just now";
          if (s < 3600) return Math.floor(s / 60) + "m ago";
          if (s < 86400) return Math.floor(s / 3600) + "h ago";
          if (s < 2592000) return Math.floor(s / 86400) + "d ago";
          return new Date(ts).toLocaleDateString();
        };
        const _platformLabel = (p) =>
          p === "iOS" ? "iOS" : p === "Android" ? "And" : "Ph";
        const _platformBg = (p) =>
          p === "iOS" ? "#1D1D1F" : p === "Android" ? "#3DDC84" : "#2196F3";

        devs.forEach((dev) => {
          const card = document.createElement("div");
          const isOnline = dev.online;
          card.style.cssText =
            "background:" +
            (isOnline ? "#F1F8E9" : "#FAFAFA") +
            ";" +
            "border:1.5px solid " +
            (isOnline ? "#A5D6A7" : "#E0E0E0") +
            ";" +
            "border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:12px;";

          const onlineDot = isOnline
            ? '<span style="width:7px;height:7px;border-radius:50%;background:#4ADE80;display:inline-block;margin-right:4px;flex-shrink:0;"></span>'
            : "";
          const locStr = dev.location
            ? " &nbsp;&middot;&nbsp; " + _escHtml(dev.location)
            : "";

          card.innerHTML =
            '<div style="width:36px;height:36px;border-radius:9px;background:' +
            _platformBg(dev.platform) +
            ';display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;color:#fff;flex-shrink:0;">' +
            _platformLabel(dev.platform) +
            "</div>" +
            '<div style="flex:1;min-width:0;">' +
            '<div style="font-size:13px;font-weight:700;color:var(--text);display:flex;align-items:center;">' +
            onlineDot +
            _escHtml(dev.deviceName || "Unknown Device") +
            "</div>" +
            '<div style="font-size:10px;color:var(--gray);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
            (isOnline
              ? '<span style="color:#16A34A;font-weight:600;">Connected</span> &nbsp;&middot;&nbsp; '
              : "") +
            "Added " +
            _ago(dev.firstSeen) +
            locStr +
            " &nbsp;&middot;&nbsp; Last seen " +
            _ago(dev.lastSeen) +
            "</div>" +
            "</div>" +
            '<button class="dev-rm-btn" style="background:#FFEBEE;color:var(--danger-dark);border:1px solid #EF9A9A;border-radius:8px;padding:5px 10px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0;">Remove</button>';

          const rmBtn = card.querySelector(".dev-rm-btn");
          if (rmBtn)
            rmBtn.addEventListener(
              "click",
              ((id) => () => {
                  removeDevice(id);
                })(dev.id),
            );
          container.appendChild(card);
        });
      }

      // Custom in-app confirm — no Electron/OS native dialog
      let _confirmResolveCbCf = null;
      function _confirmResolve(result) {
        const overlay = document.getElementById("yoy-confirm-overlay");
        if (overlay) overlay.classList.remove("active");
        if (_confirmResolveCbCf) {
          _confirmResolveCbCf(result);
          _confirmResolveCbCf = null;
        }
      }
      function _yoyConfirm({
        icon = "⚠️",
        title = "Are you sure?",
        body = "",
        okText = "OK",
        okColor = "#EF4444",
      }) {
        return new Promise((resolve) => {
          _confirmResolveCbCf = resolve;
          const overlay = document.getElementById("yoy-confirm-overlay");
          document.getElementById("yoy-confirm-icon").textContent = icon;
          document.getElementById("yoy-confirm-title").textContent = title;
          document.getElementById("yoy-confirm-body").textContent = body;
          const okBtn = document.getElementById("yoy-confirm-ok");
          okBtn.textContent = okText;
          okBtn.style.background = okColor;
          overlay.classList.add("active");
        });
      }

      async function removeDevice(deviceId) {
        const ok = await _yoyConfirm({
          icon: "📱",
          title: "Remove this device?",
          body: "It will be disconnected and will need to scan a new QR code to reconnect.",
          okText: "Remove",
          okColor: "#EF4444",
        });
        if (!ok) return;
        try {
          await YOY.yoyLinkRemoveDevice(deviceId);
          await renderDeviceCards();
          showToast("Device removed", "info");
        } catch (e) {
          showToast("Could not remove device", "error");
        }
      }

      // [f248 #499 2026-11-05] removeDevice/regenerateYOYLink/revokeAllYOYInvites/
      // saveTelegram-and-friends YOY-link device family extracted to
      // channel-functions-yoylink-device.js (classic-script globals). Declared
      // in r27 G4 (W310-u3 revoke block moved with it; lineage continues there).

      // Render device cards when Anywhere tab opens
      const _origShowTabChannels = window.showTab;
      window.showTab = (tab) => {
        if (typeof _origShowTabChannels === "function")
          _origShowTabChannels(tab);
        if (tab === "channels") renderDeviceCards();
      };

      // ============ PHONE HEADER DOT — updates when phone connects/disconnects ============
      function updatePhoneHeaderDot(online) {
        const circle = document.getElementById("phone-dot-circle");
        const label = document.getElementById("phone-dot-label");
        if (circle) circle.style.background = online ? "#10B981" : "#EF4444";
        if (label) label.textContent = online ? "Online" : "Offline";
      }

      // Patch updateYOYLinkPhoneStatus to also drive the header dot
      const _baseUpdateYOYLinkStatus = window.updateYOYLinkPhoneStatus;
      window.updateYOYLinkPhoneStatus = (status) => {
        if (typeof _baseUpdateYOYLinkStatus === "function")
          _baseUpdateYOYLinkStatus(status);
        updatePhoneHeaderDot(status && status.phonesOnline > 0);
      };

      /**
       * Minimal QR Code generator (no external library)
       * Uses Canvas API to draw a QR code from URL
       * Based on simplified QR encoding for alphanumeric URLs
       */
      function copyTunnelUrl() {
        const url = document.getElementById("tunnel-url").textContent;
        if (url) {
          window._writeClipboard(url);
          showToast("• URL copied!", "success");
        }
      }

      // Check tunnel status on load
      setTimeout(checkTunnelStatus, 2000);

      // Test whichever channel is currently connected
      // row47: verdict owners extracted from testCurrentConnection — each
      // channel gets a single-owner reporter; await sites call them in place.
      const reportDiscord = (data) =>
        data.username
          ? showToast("✅ Discord connected: " + data.username, "success")
          : showToast("❌ Discord: Invalid token", "error");
      const reportWhatsapp = (ok) =>
        ok
          ? showToast("✅ WhatsApp Business API connected", "success")
          : showToast("❌ WhatsApp: Invalid credentials", "error");

      async function testCurrentConnection() {
        try {
          const statuses = await window.YOY.getChannelStatus();
          if (!statuses) {
            showToast("No channel connected", "error");
            return;
          }

          // Find connected channel
          for (const [name, info] of Object.entries(statuses)) {
            if (info.status === "connected" || info.enabled) {
              showToast("Testing " + name + " connection...", "info");
              if (name === "telegram") {
                const cfg = await window.YOY.loadChannelConfig("telegram");
                if (cfg?.botToken) {
                  await testTelegram();
                  return;
                }
              } else if (name === "discord") {
                const cfg = await window.YOY.loadChannelConfig("discord");
                if (cfg?.botToken) {
                  const res = await fetch(
                    "https://discord.com/api/v10/users/@me",
                    {
                      headers: { Authorization: "Bot " + cfg.botToken },
                      signal: AbortSignal.timeout(15000),
                    },
                  );
                  reportDiscord(await res.json());
                  return;
                }
              } else if (name === "whatsapp") {
                const cfg = await window.YOY.loadChannelConfig("whatsapp");
                if (cfg?.accessToken && cfg?.phoneNumberId) {
                  const res = await fetch(
                    "https://graph.facebook.com/v18.0/" + cfg.phoneNumberId,
                    {
                      headers: { Authorization: "Bearer " + cfg.accessToken },
                      signal: AbortSignal.timeout(15000),
                    },
                  );
                  reportWhatsapp(res.ok);
                  return;
                }
              }
              // Generic fallback
              showToast(
                "✅ " + name + " is configured (status: " + info.status + ")",
                "success",
              );
              return;
            }
          }
          showToast("No channel connected yet", "error");
        } catch (e) {
          showToast("❌ Test failed: " + e.message, "error");
        }
      }

      async function testTelegram() {
        const token = document.getElementById("telegram-bot-token").value;
        if (!token) {
          showToast("Please enter a bot token first", "error");
          return;
        }
        let result;
        try {
          result = await window.YOY.testTelegram(token);
        } catch (e) {
          showToast("\u274c Test failed: " + e.message, "error");
          return;
        }
        if (result.status === "connected") {
          showToast("✅ Telegram connected: " + result.message, "success");
        } else {
          showToast(
            "❌ Error: " + (result.message || result.error || "Unknown error"),
            "error",
          );
        }
      }



// ── Window exports for HTML onclick access ──
window._confirmResolve = _confirmResolve;
window.closeAddDevicePanel = closeAddDevicePanel;
window.copyYOYLink = copyYOYLink;
window.regenerateYOYLink = regenerateYOYLink;
window.revokeAllYOYInvites = revokeAllYOYInvites;
window.saveTelegram = saveTelegram;
window.saveYOYLinkSettings = saveYOYLinkSettings;
window.selectChannel = selectChannel;
window.showAddDevicePanel = showAddDevicePanel;
window.toggleYOYLinkSettings = toggleYOYLinkSettings;


// ── Auto-export to window (for cross-file scope sharing) ──
window._onNewDeviceRegistered = _onNewDeviceRegistered;
window._renderQRInSection = _renderQRInSection;
window._renderYoyDeviceList = _renderYoyDeviceList;
window._startInviteTimer = _startInviteTimer;
window._stopInviteTimer = _stopInviteTimer;
window._yoyConfirm = _yoyConfirm;
window.addNewChatLinkDevice = addNewChatLinkDevice;
window.cancelNewDevice = cancelNewDevice;
window.checkTunnelStatus = checkTunnelStatus;
window.copyTunnelUrl = copyTunnelUrl;
window.deleteDevice = deleteDevice;
window.initYOYLink = initYOYLink;
window.linkThinkingIndicatorToAPI = linkThinkingIndicatorToAPI;
window.loadYOYLinkSettings = loadYOYLinkSettings;
window.refreshDeviceList = refreshDeviceList;
window.removeDevice = removeDevice;
window.renderDeviceCards = renderDeviceCards;
window.saveDingTalk = saveDingTalk;
window.saveDiscord = saveDiscord;
window.saveLINE = saveLINE;
window.saveLark = saveLark;
window.saveMatrix = saveMatrix;
window.saveMessenger = saveMessenger;
window.saveNewDevice = saveNewDevice;
window.saveQQ = saveQQ;
window.saveWeixin = saveWeixin;
window.saveSlack = saveSlack;
window.saveTwilio = saveTwilio;
window.saveWeCom = saveWeCom;
window.saveWhatsApp = saveWhatsApp;
window.saveWhatsAppBusiness = saveWhatsAppBusiness;
window.saveZalo = saveZalo;
window.startTunnel = startTunnel;
window.stopTunnel = stopTunnel;
window.testCurrentConnection = testCurrentConnection;
window.testTelegram = testTelegram;
window.updatePhoneHeaderDot = updatePhoneHeaderDot;
window.updateThinkingActivityIndicator = updateThinkingActivityIndicator;
window.updateYOYLinkModelInfo = updateYOYLinkModelInfo;
window.updateYOYLinkSettings = updateYOYLinkSettings;
