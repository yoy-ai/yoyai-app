/**
 * channel-save-functions.js — channel save/QR family (AME Cycle 21)
 *
 * Byte-verbatim extraction from channel-functions.js (pinned commit 19c07ddb374806986db17848cce277e39429bbfe)
 * lines 848-1288: saveDiscord / saveSlack / saveMatrix / saveDingTalk /
 * saveLINE / saveMessenger / saveLark / saveWeCom / saveZalo / saveQQ /
 * startWeixinQR / pollWeixinQRStatus / cancelWeixinQR / saveWeixin /
 * saveWhatsAppBusiness / saveWhatsApp / saveTwilio (17 functions).
 *
 * 跨檔語義: 本檔與 channel-functions.js 都係 defer classic script，本檔排
 * channel-functions 之前載入 (index.html load-order load-bearing)。函數為
 * classic-script global declarations:
 * - 本檔消費嘅外部符號 (confirmAndSaveChannel@channel-device defer 更早、
 *   showToast/restoreChatInput@ui-utilities defer 更早、flashSaveButton
 *   @index-inline-1 同步載入更早、window.YOY@preload) 全部 call time 取值 —
 *   順序安全。
 * - 剩餘 channel-functions.js 的 window.X = X export riders 在 load 時刻經
 *   global lexical scope 解析到本檔已建嘅 global bindings。
 *
 * 契約由 src/tests/unit/r27-channel-save-split.test.js 鎖死 (zone sha256 +
 * head round-trip lossless + defer 順序)。
 */
      async function saveDiscord() {
        const botToken = document
          .getElementById("discord-bot-token")
          .value.trim();
        const channelId = document
          .getElementById("discord-channel-id")
          ?.value?.trim();
        const connectionName =
          document.getElementById("discord-connection-name").value.trim() ||
          "Discord";

        if (!botToken) {
          showToast("Please enter a Bot Token", "error");
          return;
        }
        if (!channelId) {
          showToast("Please enter a Channel ID", "error");
          return;
        }

        // Test connection first
        showToast("🔄 Testing Discord connection...", "info");
        try {
          const res = await fetch("https://discord.com/api/v10/users/@me", {
            headers: { Authorization: "Bot " + botToken },
            signal: AbortSignal.timeout(15000),
          });
          const data = await res.json();
          if (!data.username) {
            showToast(
              "❌ Invalid bot token: " + (data.message || "Check your token"),
              "error",
            );
            return;
          }
          showToast("✅ Bot verified: " + data.username, "success");
        } catch (e) {
          showToast("❌ Connection test failed: " + e.message, "error");
          return;
        }

        const config = {
          botToken,
          channelId,
          enabled: true,
          type: "discord",
          connectionName,
        };
        await confirmAndSaveChannel("discord", config, connectionName);
      }

      async function saveSlack() {
        const botToken = document.getElementById("slack-bot-token").value;
        const appToken = document.getElementById("slack-app-token").value;
        if (!botToken) {
          showToast("Bot Token required!", "error");
          return;
        }
        if (!appToken) {
          showToast("App-Level Token required for Socket Mode!", "error");
          return;
        }
        const config = {
          botToken: botToken,
          appToken: appToken,
          channelId: document.getElementById("slack-channel-id").value || "",
          enabled: true,
        };
        await confirmAndSaveChannel("slack", config, "Slack");
      }

      async function saveMatrix() {
        const accessToken = document.getElementById(
          "matrix-access-token",
        ).value;
        if (!accessToken) {
          showToast("Access Token required!", "error");
          return;
        }
        const config = {
          homeserverUrl:
            document.getElementById("matrix-homeserver").value ||
            "https://matrix.org",
          accessToken: accessToken,
          roomId: document.getElementById("matrix-room-id").value || "",
          enabled: true,
        };
        await confirmAndSaveChannel("matrix", config, "Matrix");
      }

      async function saveDingTalk() {
        const appKey = document.getElementById("dingtalk-app-key").value;
        const appSecret = document.getElementById("dingtalk-app-secret").value;
        if (!appKey || !appSecret) {
          showToast("App Key and App Secret required!", "error");
          return;
        }
        const config = {
          appKey: appKey,
          appSecret: appSecret,
          enabled: true,
        };
        await confirmAndSaveChannel("dingtalk", config, "DingTalk");
      }

      async function saveLINE() {
        const accessToken = document.getElementById("line-access-token").value;
        const channelSecret = document.getElementById(
          "line-channel-secret",
        ).value;
        if (!accessToken || !channelSecret) {
          showToast(
            "Channel Access Token and Channel Secret required!",
            "error",
          );
          return;
        }
        const config = {
          accessToken: accessToken,
          channelSecret: channelSecret,
          webhookUrl: document.getElementById("line-webhook-url").value || "",
          enabled: document.getElementById("line-enabled")?.checked ?? true,
        };
        await confirmAndSaveChannel("line", config, "LINE");
      }

      async function saveMessenger() {
        const pageToken = document.getElementById("messenger-page-token").value;
        const appSecret = document.getElementById("messenger-app-secret").value;
        const verifyToken = document.getElementById(
          "messenger-verify-token",
        ).value;
        const pageId = document.getElementById("messenger-page-id").value;
        if (!pageToken || !appSecret || !verifyToken || !pageId) {
          showToast("All fields required!", "error");
          return;
        }
        const config = {
          pageAccessToken: pageToken,
          appSecret: appSecret,
          verifyToken: verifyToken,
          pageId: pageId,
          webhookUrl:
            document.getElementById("messenger-webhook-url").value || "",
          enabled:
            document.getElementById("messenger-enabled")?.checked ?? true,
        };
        await confirmAndSaveChannel("messenger", config, "Messenger");
      }

      async function saveLark() {
        const appId = document.getElementById("lark-app-id").value;
        const appSecret = document.getElementById("lark-app-secret").value;
        const verifyToken = document.getElementById("lark-verify-token").value;
        if (!appId || !appSecret || !verifyToken) {
          showToast(
            "App ID, App Secret, and Verification Token required!",
            "error",
          );
          return;
        }
        const config = {
          appId: appId,
          appSecret: appSecret,
          verificationToken: verifyToken,
          encryptKey: document.getElementById("lark-encrypt-key").value || "",
          webhookUrl: document.getElementById("lark-webhook-url").value || "",
          enabled: document.getElementById("lark-enabled")?.checked ?? true,
        };
        await confirmAndSaveChannel("lark", config, "Feishu");
      }

      async function saveWeCom() {
        const corpId = document.getElementById("wecom-corp-id").value;
        const secret = document.getElementById("wecom-secret").value;
        const token = document.getElementById("wecom-token").value;
        const aesKey = document.getElementById("wecom-aes-key").value;
        if (!corpId || !secret || !token || !aesKey) {
          showToast("Corp ID, Secret, Token, and AES Key required!", "error");
          return;
        }
        const config = {
          corpId: corpId,
          secret: secret,
          token: token,
          encodingAESKey: aesKey,
          webhookUrl: document.getElementById("wecom-webhook-url").value || "",
          enabled: document.getElementById("wecom-enabled")?.checked ?? true,
        };
        await confirmAndSaveChannel("wecom", config, "WeCom");
      }

      async function saveZalo() {
        const appId = document.getElementById("zalo-app-id").value;
        const appSecret = document.getElementById("zalo-app-secret").value;
        const accessToken = document.getElementById("zalo-access-token").value;
        if (!appId || !appSecret || !accessToken) {
          showToast("App ID, App Secret, and Access Token required!", "error");
          return;
        }
        const config = {
          appId: appId,
          appSecret: appSecret,
          accessToken: accessToken,
          refreshToken:
            document.getElementById("zalo-refresh-token").value || "",
          webhookUrl: document.getElementById("zalo-webhook-url").value || "",
          enabled: document.getElementById("zalo-enabled")?.checked ?? true,
        };
        await confirmAndSaveChannel("zalo", config, "Zalo");
      }

      async function saveQQ() {
        const appId = document.getElementById("qq-app-id").value;
        const appSecret = document.getElementById("qq-app-secret").value;
        const token = document.getElementById("qq-token").value;
        if (!appId || !appSecret || !token) {
          showToast("App ID, App Secret, and Token required!", "error");
          return;
        }
        const config = {
          appId: appId,
          appSecret: appSecret,
          token: token,
          webhookUrl: document.getElementById("qq-webhook-url").value || "",
          enabled: document.getElementById("qq-enabled")?.checked ?? true,
        };
        await confirmAndSaveChannel("qq", config, "QQ");
      }

      let _weixinQrTimer = null;
      let _weixinQrCode = null;

      async function startWeixinQR() {
        const startBtn = document.getElementById("weixin-qr-start");
        if (startBtn) startBtn.disabled = true;
        const display = document.getElementById("weixin-qr-display");
        const statusEl = document.getElementById("weixin-qr-status");
        const imgEl = document.getElementById("weixin-qr-img");
        if (display) display.style.display = "block";
        if (statusEl) statusEl.textContent = "Requesting QR code...";

        try {
          const res = await window.YOY.invoke("weixin-get-qr");
          if (!res?.success) {
            throw new Error((res?.error) || "Failed to get QR code");
          }
          _weixinQrCode = res.qrcode;
          if (imgEl && res.img) {
            imgEl.src = "data:image/png;base64," + res.img;
          } else if (imgEl && res.url) {
            imgEl.src = res.url;
          }
          if (statusEl) statusEl.textContent = "Scan with WeChat to confirm login";
          pollWeixinQRStatus();
        } catch (e) {
          if (statusEl) statusEl.textContent = "Error: " + e.message;
          if (startBtn) startBtn.disabled = false;
        }
      }

      function pollWeixinQRStatus() {
        clearTimeout(_weixinQrTimer);
        _weixinQrTimer = setTimeout(async () => {
          const statusEl = document.getElementById("weixin-qr-status");
          try {
            const res = await window.YOY.invoke("weixin-check-qr", { qrcode: _weixinQrCode });
            if (res?.success && res.status === "confirmed" && res.token) {
              const accEl = document.getElementById("weixin-account-id");
              const tokEl = document.getElementById("weixin-token");
              const urlEl = document.getElementById("weixin-base-url");
              if (accEl) accEl.value = res.accountId || "";
              if (tokEl) tokEl.value = res.token;
              if (urlEl) urlEl.value = res.baseUrl || "";
              if (statusEl) {
                statusEl.textContent = "✅ Confirmed! Credentials auto-filled — click Connect Weixin below.";
                statusEl.style.color = "#16a34a";
              }
              return;
            }
            if (statusEl) statusEl.textContent = "Scan with WeChat to confirm login...";
            pollWeixinQRStatus();
          } catch (e) {
            if (statusEl) statusEl.textContent = "Error: " + e.message;
          }
        }, 1500);
      }

      function cancelWeixinQR() {
        clearTimeout(_weixinQrTimer);
        _weixinQrTimer = null;
        _weixinQrCode = null;
        const display = document.getElementById("weixin-qr-display");
        const startBtn = document.getElementById("weixin-qr-start");
        if (display) display.style.display = "none";
        if (startBtn) startBtn.disabled = false;
      }

      window.startWeixinQR = startWeixinQR;
      window.cancelWeixinQR = cancelWeixinQR;
      window.pollWeixinQRStatus = pollWeixinQRStatus;

      async function saveWeixin() {
        const accountId = document.getElementById("weixin-account-id")?.value?.trim();
        const token = document.getElementById("weixin-token")?.value?.trim();
        const baseUrl = document.getElementById("weixin-base-url")?.value?.trim();
        if (!accountId && !token) {
          showToast("Account ID or Token required!", "error");
          return;
        }
        const config = {
          accountId: accountId || "",
          token: token || "",
          baseUrl: baseUrl || "",
          enabled: document.getElementById("weixin-enabled")?.checked ?? true,
        };
        await confirmAndSaveChannel("weixin", config, "Weixin");
      }

      async function saveWhatsAppBusiness() {
        const phoneNumberId = document
          .getElementById("whatsapp-phone-id")
          ?.value?.trim();
        const accessToken = document
          .getElementById("whatsapp-access-token")
          ?.value?.trim();
        if (!phoneNumberId || !accessToken) {
          showToast("Please fill in Phone Number ID and Access Token", "error");
          return;
        }
        // Validate against Meta Graph API
        showToast("Testing WhatsApp Business API...", "success");
        try {
          const testResult = await window.YOY.invoke("check-whatsapp-status", {
            phoneNumberId,
            accessToken,
          });
          if (testResult.status !== "connected") {
            showToast(
              "❌ " + (testResult.message || "Invalid credentials"),
              "error",
            );
            return;
          }
        } catch (e) {
          showToast("❌ Connection failed: " + e.message, "error");
          return;
        }
        // Test passed - confirm replacement if needed
        const config = {
          phoneNumberId,
          accessToken,
          enabled: true,
          type: "whatsapp",
        };
        await confirmAndSaveChannel("whatsapp", config, "WhatsApp");
        restoreChatInput();
      }

      async function saveWhatsApp() {
        const accountSid = document
          .getElementById("whatsapp-account-sid")
          .value.trim();
        const authToken = document
          .getElementById("whatsapp-auth-token")
          .value.trim();
        const fromNumber = document
          .getElementById("whatsapp-from")
          .value.trim();
        if (!accountSid || !authToken || !fromNumber) {
          showToast("Please fill in all WhatsApp fields", "error");
          return;
        }
        // Test connection first
        showToast("Testing Twilio connection...", "success");
        try {
          const testUrl =
            "https://api.twilio.com/2010-04-01/Accounts/" +
            accountSid +
            ".json";
          const testResult = await window.YOY.invoke("test-twilio", {
            accountSid,
            authToken,
            testUrl,
          });
          if (!testResult.success) {
            showToast(
              "❌ Connection failed: " +
                (testResult.error || "Check credentials"),
              "error",
            );
            return;
          }
        } catch (e) {
          showToast("❌ Connection test failed: " + e.message, "error");
          return;
        }
        const config = {
          accountSid: accountSid,
          authToken: authToken,
          fromNumber: fromNumber.startsWith("whatsapp:")
            ? fromNumber
            : "whatsapp:" + fromNumber,
          enabled: true,
        };
        try {
          assertIpcOk(await window.YOY.saveChannel("whatsapp", config), "save WhatsApp");
        } catch (e) {
          console.error("saveWhatsApp failed:", e);
          showToast("❌ WhatsApp save failed: " + (e?.message || e), "error");
          restoreChatInput();
          return;
        }
        showToast("✅ WhatsApp connected!", "success");
        flashSaveButton(event?.target);
        restoreChatInput();
      }

      async function saveTwilio() {
        try {
          const accountSid = document
            .getElementById("twilio-sid")
            ?.value?.trim();
          const authToken = document
            .getElementById("twilio-auth")
            ?.value?.trim();
          const phoneNumber = document
            .getElementById("twilio-phone")
            ?.value?.trim();
          if (!accountSid) {
            showToast("⚠️ Account SID is required.", "error");
            return;
          }
          if (!authToken) {
            showToast("⚠️ Auth Token is required.", "error");
            return;
          }
          if (!phoneNumber) {
            showToast("⚠️ Phone Number is required.", "error");
            return;
          }
          const config = { accountSid, authToken, phoneNumber, enabled: true };
          assertIpcOk(await window.YOY.saveChannel("twilio", config), "save Twilio");
          showToast("✅ Twilio saved!", "success");
        } catch (e) {
          showToast("❌ Failed to save Twilio: " + e.message, "error");
        }
      }
