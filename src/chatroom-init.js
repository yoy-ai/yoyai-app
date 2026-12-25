const logger = require("./runtime/logger.js");
// [AME C68 2026-10-19] initChatroomRelay extracted from main.js L3648-4245 @ f856bc89
// Same-dir placement (src/) — all relative requires byte-verbatim & resolvable.
// Host contract (C63 ctx playbook): caller passes chatroomInitCtx; main.js top-level lets stay
// the single source of truth (18 get+set lets + 8 read-only getters + 4 stable refs).
// Electron main-process module — changes here need an app restart to take effect.
// Transforms (AST-guided, string/comment/property-safe): 1x +ctx signature; 2x shorthand →
// explicit; 111 identifier swaps → ctx.X (census in r70 G5). Round-trip: r70 G6.
// [W121 2026-10-20] Scope fix — this module is an extracted block (AME C68) from main.js.
// getPath()/getRegistry() were top-level lets in main.js, so after extraction the two
// call sites below threw ReferenceError and were swallowed by try/catch, silently killing
// the RegistryClient warm-up ("getRegistry is not defined") and the daily-memory dir.
// Re-require them here (canonical modules) so the same-dir contract still holds.
// [2026-11-02] Notification is NOT a main-process global — the bare reference inside
// the device-join toast threw ReferenceError every run and the surrounding catch
// swallowed it, so that desktop notification never fired. Module scope = outside the
// r70 G1 pinned function body.
// [2026-11-18 queue 5.0] Cognitive-complexity 75→≤30 (sonarjs threshold 30): the 627-line
// initChatroomRelay body was split into single-owner module-scope helpers; the 11 uniform
// channel init try/catch blocks collapsed into registerChannelHandler + spec list.
// Side-effect order (channel registration sequence) preserved byte-for-byte; the
// ctx.X census was re-measured and re-pinned in r70 G5 the same commit.
let Notification;
try {
  ({ Notification } = require("electron"));
} catch (e) {
  console.debug("[chatroom-init] electron unavailable:", e.message);
}
if (!Notification || typeof Notification.isSupported !== "function") {
  Notification = { isSupported: () => false };
}
const { getPath } = require("./runtime/paths");
const { getRegistry } = require("./runtime/registry/RegistryClient");

function wireBetaFeedback(ctx) {
  // ── Wire BetaFeedback into SDK tools ────────────────────────────────────
  if (ctx.betaFeedback) {
    try {
      const { setSpecialists } = require("./runtime/sdk/tools");
      setSpecialists({ betaFeedback: ctx.betaFeedback });
      logger.debug("[Main] ✅ BetaFeedback wired into SDK tools");
    } catch (e) {
      console.log("[Main] BetaFeedback tools wiring skipped:", e.message);
    }
  }
}

function warmRegistryClient(ctx) {
  // v1.5.211: RegistryClient warm-up — pre-load registry cache
  // [Wave 1 Cleanup] Removed contextManager wiring — relay no longer has contextManager
  setImmediate(async () => {
    try {
      const reg = getRegistry({ cacheDir: getPath("cache", ctx.DATA_DIR) });
      await reg._ensureLoaded();
      logger.debug("[RegistryClient] ✅ Registry cache loaded | version:", await reg.getVersion());
    } catch (e) {
      console.log("[RegistryClient] Warm-up error (non-fatal):", e.message);
    }
  });
}

function installTokenUsageHook(ctx) {
  // Wave 2: Token usage hook
  // Wave 2: Hook AIEngine.processMessage to capture token usage from relay path
  // Uses setTimeout to ensure aiEngine is fully initialized after relay.init()
  setTimeout(() => {
    try {
      if (ctx.chatroomRelay?.aiEngine && typeof ctx.chatroomRelay.aiEngine.processMessage === "function") {
        const _origAIProcess = ctx.chatroomRelay.aiEngine.processMessage.bind(ctx.chatroomRelay.aiEngine);
        ctx.chatroomRelay.aiEngine.processMessage = async (...args) => {
          const r = await _origAIProcess(...args);
          // R04-F001 (2026-10-11): this badge chain omitted cachedInputTokens
          // (the real AI SDK v6 field) and DeepSeek's native
          // prompt_cache_hit_tokens, so genuine cache hits displayed as 0%.
          // One shared normaliser now serves every usage path.
          const _usageNorm = require("./runtime/sdk/usage-normalize").normalizeUsage(r.usage);
          if (_usageNorm) {
            ctx._yoyLastUsage = {
              input: _usageNorm.input,
              output: _usageNorm.output,
              total: _usageNorm.total,
              cached: _usageNorm.cached,
              // honest reporting: callers must not claim a cache hit the
              // provider never announced (no fixed discount, no invention).
              cachedReported: _usageNorm.cachedReported,
              cacheWrite: _usageNorm.cacheWrite,
            };
            logger.debug("[Main] Token usage captured:", ctx._yoyLastUsage);
          }
          return r;
        };
        logger.debug("[Main] AIEngine usage hook installed");
      }
    } catch (e) {
      console.log("[Main] AIEngine hook error:", e.message);
    }
  }, 1500);
}

function initTelegramChannel(ctx, config, relay, TelegramHandler) {
  // Initialize Telegram handler — auto-start if channel is already configured + enabled in saved config
  try {
    ctx.telegramHandler = new TelegramHandler();
    const _tgCfg = config.channel || config.channels?.telegram;
    const _tgAutoStart = !!(_tgCfg?.enabled && _tgCfg.botToken);
    ctx.telegramHandler.init(config, relay, { autoStart: _tgAutoStart });
    relay.registerChannel("telegram", async (message) => {
      await ctx.telegramHandler.send(message);
    });
    // Give relay a direct reference so it can push media (photos/docs) to Telegram
    // independently of the text channel callback — mirrors the yoyLinkRef pattern.
    relay.telegramRef = ctx.telegramHandler;
  } catch (e) {
    console.log("[Main] Telegram relay init error:", e.message);
  }
}

function buildChannelConfigured(config) {
  // Helper: check if a channel is actually configured in settings
  // Unconfigured channels register as inactive (silent noop) to eliminate log noise
  const ch = config.channels || {};
  return {
    discord: !!(ch.discord?.botToken || ch.discord?.token || ch.discord?.clientId),
    whatsapp: !!(ch.whatsapp?.accessToken || ch.whatsapp?.accountSid || ch.whatsapp?.testNumber),
    slack: !!(ch.slack?.botToken || ch.slack?.token),
    matrix: !!(ch.matrix?.homeserverUrl || ch.matrix?.homeserver || ch.matrix?.accessToken),
    dingtalk: !!ch.dingtalk?.appKey,
    line: !!(ch.line?.accessToken || ch.line?.channelAccessToken),
    messenger: !!ch.messenger?.pageAccessToken,
    lark: !!ch.lark?.appId,
    wecom: !!ch.wecom?.corpId,
    zalo: !!ch.zalo?.appId,
    qq: !!(ch.qq?.appId || ch.qq?.channelId || ch.qq?.token),
    weixin: !!(ch.weixin?.token || ch.weixin?.accountId),
  };
}

// Single owner for the uniform channel init dance (was 11 near-identical inline
// try/catch blocks — queue 158 cognitive-complexity row). Preserves each original
// block's exact side-effect order: make → ctx[key]=handler → relay[ref] (only the
// matrix/line/messenger trio set their ref BEFORE init) → handler.init →
// registerChannel(send reads ctx[key] at send time, like the originals) →
// error logged only when that channel is actually configured.
function registerChannelHandler(ctx, config, relay, spec, channelConfigured) {
  try {
    const handler = new spec.Handler();
    ctx[spec.key] = handler;
    if (spec.refBeforeInit) relay[spec.ref] = handler; // direct ref for binary file push
    handler.init(config, relay);
    if (spec.ref && !spec.refBeforeInit) relay[spec.ref] = handler; // direct ref for binary file push
    relay.registerChannel(
      spec.name,
      async (message) => {
        await ctx[spec.key].send(message);
      },
      { active: channelConfigured[spec.name] },
    );
  } catch (e) {
    if (channelConfigured[spec.name]) console.log(`[Main] ${spec.label} relay init error:`, e.message);
  }
}

function initWhatsAppChannel(ctx, config, relay, ch, channelConfigured, handlers) {
  // Initialize WhatsApp handler - auto-detect Business API vs Twilio
  try {
    const whatsappCfg = ch.whatsapp || {};
    if (whatsappCfg.accessToken && whatsappCfg.phoneNumberId) {
      ctx.whatsappHandler = new handlers.WhatsAppBusinessHandler();
      logger.debug("[Main] Using WhatsApp Business API handler");
    } else {
      ctx.whatsappHandler = new handlers.WhatsAppHandler();
      if (channelConfigured.whatsapp) logger.debug("[Main] Using Twilio WhatsApp handler");
    }
    ctx.whatsappHandler.init(config, relay);
    relay.whatsappRef = ctx.whatsappHandler; // direct ref for binary file push
    relay.registerChannel(
      "whatsapp",
      async (message) => {
        if (ctx.whatsappHandler?.send) {
          const lastFrom = ctx.whatsappHandler.lastFrom || whatsappCfg.testNumber;
          if (lastFrom) await ctx.whatsappHandler.send(lastFrom, message);
        }
        // Removed per-message console.log â€" was spamming log with every AI response
      },
      { active: channelConfigured.whatsapp },
    );
  } catch (e) {
    if (channelConfigured.whatsapp) console.log("[Main] WhatsApp relay init error:", e.message);
  }
}

function initYoyLink(ctx, config, relay) {
  // Initialize YOY Chat Link (phone remote access via relay)
  // YOY Link DISABLED — 2026-09-16 incident: reconnect loop (2027 cycles,
  // every 2s from 14:23 UTC) degraded all agents. Root causes fixed in
  // yoy-link.js (session-overwrite backoff reset + pong-gated backoff +
  // status rate-limit) — but stay OFF until Boss re-approves R&D re-enable.
  // [OFF FOR LAUNCH 2026-12-07 — Boss directive] Chat Link (QR pairing → phone web app) is
  // not ready to ship. UI is hidden behind #yoy-link-hidden-wrapper[hidden] in index.html;
  // this flag keeps the relay channel unregistered so no phone can connect either.
  // RE-ENABLE: flip to true, drop the `hidden` attribute, restore the hero copy — guarded by
  // src/tests/unit/chatlink-off-for-launch.test.js. History: 2026-08-06 off → 2026-09-17
  // Boss re-approved R&D (root causes fixed in d0867eb1) → 2026-12-07 off again for launch.
  const YOY_LINK_ENABLED = false;
  if (!YOY_LINK_ENABLED || (ctx.HQ_CONFIG && ctx.HQ_CONFIG.disableChatLink === true)) {
    logger.debug("[Main] YOY Chat Link disabled (launch mode)");
  } else
    try {
      const { YOYLinkHandler } = require("./chatroom/yoy-link");
      ctx.yoyLinkHandler = new YOYLinkHandler();
      ctx.yoyLinkHandler.init(config, relay, {
        configPath: require("./runtime/paths").getPath("yoyLink", ctx.DATA_DIR),
        onStatusChange: (status) => {
          try {
            if (
              ctx.mainWindow &&
              !ctx.mainWindow.isDestroyed() &&
              ctx.mainWindow.webContents &&
              !ctx.mainWindow.webContents.isDestroyed()
            ) {
              ctx.mainWindow.webContents.send("yoy-link-status", status);
            }
          } catch (e) {
            /* renderer disposed — non-fatal */
          }
          // [FIX 2026-09-16] connected/disconnected churn (relay room fights) spammed
          // 4.5k lines/4h — only log meaningful events now.
          if (status.event !== "connected" && status.event !== "disconnected") {
            logger.debug("[Main] YOY Link status:", status.event, "| Phones:", status.phonesOnline);
          }

          // Desktop tray notification when a new device joins
          if (status.event === "new_device_registered") {
            try {
              const newDevice = Array.isArray(status.connectedDevices)
                ? status.connectedDevices[status.connectedDevices.length - 1]
                : null;
              const deviceName = newDevice ? newDevice.deviceName : "A new device";
              const platform = newDevice?.platform ? ` · ${newDevice.platform}` : "";
              const location = newDevice?.location ? ` · ${newDevice.location}` : "";
              if (Notification.isSupported()) {
                new Notification({
                  title: "📱 YOY Chat Link",
                  body: `${deviceName} connected${platform}${location}`,
                }).show();
              }
            } catch (e) {
              console.log("[Main] Notification error (non-fatal):", e.message);
            }
          }
        },
      });
      relay.registerChannel("yoy-link", async (message) => {
        if (ctx.yoyLinkHandler) await ctx.yoyLinkHandler.send(message);
      });
      // Give relay a direct reference so it can track user messages in the history buffer.
      // Used in receiveMessage() to store user messages alongside AI responses for phone sync.
      relay.yoyLinkRef = ctx.yoyLinkHandler;
      logger.debug("[Main] YOY Chat Link initialized");
    } catch (e) {
      console.log("[Main] YOY Chat Link not available:", e.message);
    }
}

function startHeartbeat(relay) {
  // Initialize Heartbeat System
  try {
    const { Heartbeat } = require("./chatroom/heartbeat");
    const heartbeat = new Heartbeat(relay);
    heartbeat.start();
    logger.debug("[Main] Heartbeat system started");
  } catch (e) {
    console.log("[Main] Heartbeat not available:", e.message);
  }
}

function appendCrashedTurnNotice(ctx, crashed, nSteps, outcome, savedPaths, lastSteps) {
  // [2026-12-21 Boss policy] A restart must NEVER look like an automatic re-run.
  // The old comment said the assistant "can ask whether to re-run" — but this
  // notice is re-injected EVERY turn, so that instruction turned into the
  // assistant re-raising (and re-running) the dead task on its own. Policy:
  // the turn stays dead until the USER sends a message. Never ask unprompted.
  try {
    const _fs = require("fs");
    const _path = require("path");
    const { getPath } = require("./runtime/paths");
    const _dailyDir = getPath("dailyMemory", ctx.DATA_DIR);
    _fs.mkdirSync(_dailyDir, { recursive: true });
    const _today = new Date().toISOString().split("T")[0];
    const _time = new Date().toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" });
    const _notice = [
      "",
      `## ⚠️ Turn Interrupted — ${_time}`,
      `**Task:** ${crashed.taskId}`,
      `**In flight:** ${nSteps} tool step(s) — interrupted by crash/restart.`,
      `**Requested:** ${outcome}`,
      ...(nSteps > 0
        ? ["**Last steps (oldest→newest):**", ...lastSteps]
        : ["**Last steps:** none recorded (crash hit before first tool completed)"]),
      ...(crashed.unresolvedCount > 0 ? [`**Unresolved errors:** ${crashed.unresolvedCount}`] : []),
      ...(savedPaths.length
        ? [
            "**Deliverables already saved (VERIFY + update these in place — do NOT create new files):**",
            ...savedPaths.map((pp) => `  - ${pp}`),
          ]
        : []),
      "**Policy (do NOT auto-run):** DO NOT re-run or resume this task, and DO NOT ask the user about it. It was cut off by a restart and the user may have stopped it on purpose. Wait — only continue if the user explicitly sends a message asking to continue, and then resume from the last completed step (never redo verified steps). Before regenerating any document, check ~/YOY/shared-knowledge/deliverable-manifests/ for an existing deliverable on this topic and update it in place.",
    ].join("\n");
    // One-shot per task: the same taskId must never be noted twice. Without
    // this, every restart appends another copy — and since the daily log is
    // injected on every turn, the notice is then re-paid for forever.
    const _marker = `<!-- turn-interrupted:${crashed.taskId} -->`;
    const _logPath = _path.join(_dailyDir, `${_today}.md`);
    let _existing = "";
    try {
      _existing = _fs.existsSync(_logPath) ? _fs.readFileSync(_logPath, "utf8") : "";
    } catch (_readErr) {
      _existing = "";
    }
    if (_existing.includes(_marker) || _existing.includes(`**Task:** ${crashed.taskId}`)) {
      logger.debug("[TaskState] interruption notice already present for this task — skipped (no duplicate)");
      return;
    }
    _fs.appendFileSync(_logPath, _notice + "\n" + _marker + "\n", "utf8");
    logger.debug("[TaskState] Interruption notice appended to daily log");
  } catch (_e) {
    console.log("[TaskState] daily-log notice failed (non-fatal):", _e.message);
  }
}

function recoverCrashedTurn(ctx) {
  // Tier 1 Part D: crash-resilient turn checkpoints + boot recovery
  try {
    const { tracker: taskTracker } = require("./task-state");
    taskTracker.init(ctx.DATA_DIR);
    const crashed = taskTracker.recoverCrashedTurn();
    if (crashed && crashed.taskId) {
      const nSteps = (crashed.stepsAttempted || []).length;
      console.warn(
        `[TaskState] ⚠️ Recovered crashed turn: ${crashed.taskId} (${nSteps} steps in flight). NOT re-running — waiting for the user to send a message.`,
      );
      // [P2 2026-09-28] Enrich the daily-log notice with checkpoint CONTENT.
      // The old notice showed only a meaningless taskId + count ("0 tool steps")
      // — the restarted agent could not resume because WHAT was asked and WHAT
      // was already done were both missing despite being in the checkpoint.
      // Zero side effects: this only widens the existing append below.
      const _outcome =
        (crashed.requestedOutcome &&
          (
            crashed.requestedOutcome.prompt ||
            crashed.requestedOutcome.summary ||
            String(crashed.requestedOutcome)
          ).substring(0, 200)) ||
        "(not recorded)";
      // [2026-11-05 G4] Resume protocol: surface deliverables ALREADY saved so
      // the resumed session verifies/updates in place instead of regenerating
      // (report-storm root cause #4: retry restarted instead of resuming).
      const _savedPaths = (crashed.stepsAttempted || []).filter((st) => st.success && st.path).map((st) => st.path);
      const _lastSteps = (crashed.stepsAttempted || [])
        .slice(-5)
        .map(
          (st) =>
            `  - ${st.tool}${st.success ? " ✅" : st.blocked ? " ⛔" : " ❌"}${st.path ? " → " + st.path : ""}${st.error ? " | " + st.error.substring(0, 80) : ""}`,
        );
      appendCrashedTurnNotice(ctx, crashed, nSteps, _outcome, _savedPaths, _lastSteps);
      taskTracker.clearCheckpoint(); // one-shot: surface once, then clear
    }
  } catch (e) {
    console.warn("[TaskState] checkpoint wiring failed:", e.message);
  }
}

function initWebhookServer(ctx, config) {
  // Initialize Webhook Server for incoming messages (WhatsApp, LINE, Messenger, etc.)
  try {
    const { WebhookServer } = require("./webhooks");
    // [2026-11-22 23:15 Charles, ported from window-sandbox 07eb5edc6] Single owner for the port. The old inline
    // expression read `ctx.HQ_CONFIG`, which is EMPTY in this ctx shape (the config is reached via ctx.getHQ_CONFIG),
    // so `??` silently dropped every instance onto 3847 — all of them, at once, with no error. resolveWebhookPort
    // names its source so the log can prove which carrier won.
    const { resolveWebhookPort } = require("./webhooks/port-resolver");
    const _webhookPort = resolveWebhookPort({
      getHqConfig: typeof ctx.getHQ_CONFIG === "function" ? ctx.getHQ_CONFIG : undefined,
      hqConfig: ctx.HQ_CONFIG,
      loadConfig: typeof ctx.loadConfig === "function" ? ctx.loadConfig : undefined,
      warn: (m) => logger.warn(m),
    });
    logger.info(`[Webhook] Port ${_webhookPort.port} (source: ${_webhookPort.source})`);
    ctx.webhookServer = new WebhookServer({
      port: _webhookPort.port,
    });

    // Register WhatsApp webhook handler
    if (ctx.whatsappHandler?.handleWebhook) {
      ctx.webhookServer.registerHandler("/whatsapp", async (body) => {
        await ctx.whatsappHandler.handleWebhook(body);
        return { success: true };
      });
    }

    // Register LINE webhook handler
    if (ctx.lineHandler?.handleWebhook) {
      ctx.webhookServer.registerHandler("/line", async (body) => {
        await ctx.lineHandler.handleWebhook(body);
        return { success: true };
      });
    }

    // Register Messenger webhook handler
    if (ctx.messengerHandler?.handleWebhook) {
      ctx.webhookServer.registerHandler("/messenger", async (body) => {
        await ctx.messengerHandler.handleWebhook(body);
        return { success: true };
      });
    }

    // Management endpoint — regenerate chat link / get current token (local only)
    ctx.webhookServer.registerHandler("/manage/link", async (body) => {
      if (!ctx.yoyLinkHandler) return { error: "YOY Link not initialised" };
      const action = body?.action || "status";
      if (action === "regenerate") {
        const url = ctx.yoyLinkHandler.regenerateToken?.();
        const token = ctx.yoyLinkHandler.getToken?.() || ctx.yoyLinkHandler.token;
        return { success: true, token, url };
      }
      if (action === "disconnect-all") {
        const devices = ctx.yoyLinkHandler.connectedDevices || [];
        const failed = [];
        let disconnected = 0;
        for (const d of devices) {
          // [code-review:success-after-catch 2026-11-23] A throw here means the
          // phone is STILL connected. The old code warned and fell through to
          // `success: true, disconnected: devices.length`, so the caller was told
          // every device was cut off even when none were. Count the wins, name
          // the losses, and only claim success when nothing failed.
          try {
            ctx.yoyLinkHandler.disconnectDevice(d.id || d);
            disconnected += 1;
          } catch (e) {
            failed.push(String(d.id || d));
            console.warn("[main:3413] disconnect-all: device not disconnected:", d.id || d, e);
          }
        }
        if (failed.length) {
          return {
            success: false,
            disconnected,
            total: devices.length,
            failed,
            error: `failed to disconnect ${failed.length} of ${devices.length} device(s)`,
          };
        }
        return { success: true, disconnected, total: devices.length };
      }
      // Default: status
      return {
        token: ctx.yoyLinkHandler.getToken?.() || ctx.yoyLinkHandler.token,
        url: ctx.yoyLinkHandler.getChatLink?.(),
        devices: (ctx.yoyLinkHandler.connectedDevices || []).length,
        phonesOnline: ctx.yoyLinkHandler.phonesOnline || 0,
      };
    });

    // [Debt #7] Fail fast: bind failure is terminal for this server (no
    // retry, no relocation). One loud error with the next step; the agent
    // keeps running with the webhook lane down, previous generation exits,
    // and the next restart reclaims the port cleanly.
    ctx.webhookServer
      .start()
      .then(() => {
        logger.debug("[Main] Webhook server started on port " + _webhookPort.port);
      })
      .catch((e) => {
        console.error("[Main] ❌ Webhook server failed to start — webhook lane is DOWN until restart:", e.message);
      });

    // Auto-start Cloudflare Tunnel if webhook channels are configured
    const needsTunnel =
      config.channels?.whatsapp?.enabled || config.channels?.line?.enabled || config.channels?.messenger?.enabled;
    if (needsTunnel) {
      try {
        const { CloudflareTunnel } = require("./webhooks/cloudflare-tunnel");
        const tunnel = new CloudflareTunnel({
          port: _webhookPort.port,
        });
        tunnel
          .findBinary()
          .then((binary) => {
            if (binary) {
              const cfConfigPath = require("path").join(require("os").homedir(), ".cloudflared", "config.yml");
              if (require("fs").existsSync(cfConfigPath)) {
                logger.debug("[Main] Starting Cloudflare named tunnel (yoy-webhook)...");
                tunnel
                  .startNamedTunnel("yoy-webhook")
                  .then((url) => {
                    logger.debug("[Main] ? Cloudflare Tunnel running: " + url);
                  })
                  .catch((e) => {
                    console.log("[Main] ⚠️ Named tunnel failed, trying quick tunnel...");
                    tunnel
                      .startQuickTunnel()
                      .then((url) => {
                        logger.debug("[Main] ? Quick tunnel running: " + url);
                      })
                      .catch((e2) => console.log("[Main] Tunnel unavailable:", e2.message));
                  });
              } else {
                logger.debug("[Main] Starting quick Cloudflare tunnel...");
                tunnel
                  .startQuickTunnel()
                  .then((url) => {
                    logger.debug("[Main] ? Quick tunnel running: " + url);
                  })
                  .catch((e) => console.log("[Main] Tunnel unavailable:", e.message));
              }
              global._cfTunnel = tunnel;
            } else {
              logger.debug("[Main] ⚠️ cloudflared not installed - webhook channels need a tunnel for incoming messages");
            }
          })
          .catch((e) => console.log("[Main] Tunnel binary search failed:", e.message));
      } catch (e) {
        console.log("[Main] Tunnel setup error:", e.message);
      }
    }
  } catch (e) {
    console.log("[Main] Webhook server not available:", e.message);
  }
}

function initChatroomRelay(ctx) {
  if (ctx.chatroomRelayInitialized && ctx.chatroomRelay) {
    logger.debug("[Main] Chatroom relay already initialized, skipping duplicate init");
    return ctx.chatroomRelay;
  }
  const config = ctx.loadConfig();

  try {
    // Load chatroom relay
    const { chatroomRelay: relay } = require("./chatroom/relay");
    const { TelegramHandler } = require("./chatroom/telegram");
    const { DiscordHandler } = require("./chatroom/discord");
    const { WhatsAppHandler, WhatsAppBusinessHandler } = require("./chatroom/whatsapp");
    const { SlackHandler } = require("./chatroom/slack");
    const { MatrixHandler } = require("./chatroom/matrix");
    const { DingTalkHandler } = require("./chatroom/dingtalk");
    const { LINEHandler } = require("./chatroom/line");
    const { MessengerHandler } = require("./chatroom/messenger");
    const { LarkHandler } = require("./chatroom/lark");
    const { WeComHandler } = require("./chatroom/wecom");
    const { ZaloHandler } = require("./chatroom/zalo");
    const { QQHandler } = require("./chatroom/qq");
    const { WeixinHandler } = require("./chatroom/weixin");

    // Initialize relay core first so runtime/QA can use it even if optional channels fail later
    relay.init(config, ctx.DATA_DIR, {
      memorySystem: ctx.memorySystem,
      toolExecutor: ctx.toolExecutor,
      agentRuntime: ctx.agentRuntime,
      sessionManager: ctx.sessionManager,
    });
    ctx.chatroomRelay = relay;
    global.chatroomRelay = relay;
    ctx.chatroomRelayInitialized = true;
    logger.debug("[Main] Chatroom relay core initialized");

    wireBetaFeedback(ctx);
    warmRegistryClient(ctx);
    installTokenUsageHook(ctx);

    // Register Desktop channel (sends to UI)
    relay.registerChannel("desktop", async (message) => {
      // Desktop already shows messages via IPC, no action needed
      logger.debug("[Chatroom] Desktop message processed");
    });

    const ch = config.channels || {};
    const channelConfigured = buildChannelConfigured(config);

    // Channel registration in the original extraction order: telegram → discord →
    // whatsapp → (slack … weixin via the single owner below).
    initTelegramChannel(ctx, config, relay, TelegramHandler);
    registerChannelHandler(
      ctx,
      config,
      relay,
      { name: "discord", label: "Discord", key: "discordHandler", ref: "discordRef", Handler: DiscordHandler },
      channelConfigured,
    );
    initWhatsAppChannel(ctx, config, relay, ch, channelConfigured, { WhatsAppHandler, WhatsAppBusinessHandler });
    const uniformChannels = [
      { name: "slack", label: "Slack", key: "slackHandler", ref: "slackRef", Handler: SlackHandler },
      {
        name: "matrix",
        label: "Matrix",
        key: "matrixHandler",
        ref: "matrixRef",
        refBeforeInit: true,
        Handler: MatrixHandler,
      },
      { name: "dingtalk", label: "DingTalk", key: "dingtalkHandler", Handler: DingTalkHandler },
      { name: "line", label: "LINE", key: "lineHandler", ref: "lineRef", refBeforeInit: true, Handler: LINEHandler },
      {
        name: "messenger",
        label: "Messenger",
        key: "messengerHandler",
        ref: "messengerRef",
        refBeforeInit: true,
        Handler: MessengerHandler,
      },
      { name: "lark", label: "Lark", key: "larkHandler", Handler: LarkHandler },
      { name: "wecom", label: "WeCom", key: "wecomHandler", Handler: WeComHandler },
      { name: "zalo", label: "Zalo", key: "zaloHandler", Handler: ZaloHandler },
      { name: "qq", label: "QQ", key: "qqHandler", Handler: QQHandler },
      { name: "weixin", label: "Weixin", key: "weixinHandler", Handler: WeixinHandler },
    ];
    for (const spec of uniformChannels) {
      registerChannelHandler(ctx, config, relay, spec, channelConfigured);
    }

    initYoyLink(ctx, config, relay);
    startHeartbeat(relay);

    // NOTE: No CronScheduler — RoutineAgent (src/runtime/routine-agent/index.js) handles
    // all scheduled and routine jobs. Wire dataDir to toolExecutor for path resolution.
    if (relay.toolExecutor) {
      relay.toolExecutor.dataDir = ctx.DATA_DIR;
    }

    recoverCrashedTurn(ctx);
    initWebhookServer(ctx, config);

    logger.debug("[Main] ? Chatroom Relay initialized (All channels + Webhook server + Heartbeat)");
    return ctx.chatroomRelay;
  } catch (e) {
    console.log("[Main] Chatroom relay init fatal error:", e.message);
    ctx.chatroomRelayInitialized = false;
    return null;
  }
}

module.exports = { initChatroomRelay };
// [2026-12-23] extra export for the channel-key parity test
// (src/tests/unit/anywhere-channel-configured.test.js). G8 contract line above is untouched.
module.exports.buildChannelConfigured = buildChannelConfigured;
