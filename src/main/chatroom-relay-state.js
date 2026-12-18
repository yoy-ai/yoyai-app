/**
 * [AME C224 2026-10-23] cluster-R knife-B: chatroom relay/handler live state — extracted from src/main.js L741-761 + L266.
 * Electron-main restart required (dev reload insufficient) — YOY_GET_RELAY re-registers at module load.
 * Semantics: getter/setter accessors over module-private state — identical live-binding behaviour to the
 * original main.js top-level lets; ctx write-through (18 setters) + usage live write retained.
 */

const state = {
  chatroomRelay: null,
  chatroomRelayInitialized: false,
  _yoyLastUsage: null, // Wave 2: stores latest token usage { input, output, total, cached }
  telegramHandler: null,
  discordHandler: null,
  whatsappHandler: null,
  slackHandler: null,
  matrixHandler: null,
  dingtalkHandler: null,
  lineHandler: null,
  messengerHandler: null,
  larkHandler: null,
  wecomHandler: null,
  zaloHandler: null,
  qqHandler: null,
  weixinHandler: null,
  yoyLinkHandler: null,
  webhookServer: null,
};

const relayState = {
  get chatroomRelayInitialized() { return state.chatroomRelayInitialized; }, set chatroomRelayInitialized(v) { state.chatroomRelayInitialized = v; },
  get chatroomRelay() { return state.chatroomRelay; }, set chatroomRelay(v) { state.chatroomRelay = v; },
  get _yoyLastUsage() { return state._yoyLastUsage; }, set _yoyLastUsage(v) { state._yoyLastUsage = v; },
  get telegramHandler() { return state.telegramHandler; }, set telegramHandler(v) { state.telegramHandler = v; },
  get discordHandler() { return state.discordHandler; }, set discordHandler(v) { state.discordHandler = v; },
  get whatsappHandler() { return state.whatsappHandler; }, set whatsappHandler(v) { state.whatsappHandler = v; },
  get slackHandler() { return state.slackHandler; }, set slackHandler(v) { state.slackHandler = v; },
  get matrixHandler() { return state.matrixHandler; }, set matrixHandler(v) { state.matrixHandler = v; },
  get dingtalkHandler() { return state.dingtalkHandler; }, set dingtalkHandler(v) { state.dingtalkHandler = v; },
  get lineHandler() { return state.lineHandler; }, set lineHandler(v) { state.lineHandler = v; },
  get messengerHandler() { return state.messengerHandler; }, set messengerHandler(v) { state.messengerHandler = v; },
  get larkHandler() { return state.larkHandler; }, set larkHandler(v) { state.larkHandler = v; },
  get wecomHandler() { return state.wecomHandler; }, set wecomHandler(v) { state.wecomHandler = v; },
  get zaloHandler() { return state.zaloHandler; }, set zaloHandler(v) { state.zaloHandler = v; },
  get qqHandler() { return state.qqHandler; }, set qqHandler(v) { state.qqHandler = v; },
  get weixinHandler() { return state.weixinHandler; }, set weixinHandler(v) { state.weixinHandler = v; },
  get yoyLinkHandler() { return state.yoyLinkHandler; }, set yoyLinkHandler(v) { state.yoyLinkHandler = v; },
  get webhookServer() { return state.webhookServer; }, set webhookServer(v) { state.webhookServer = v; },
};

// 2026-09-17 lineage: live-relay accessor for IPC handlers (security live-sync) — moved verbatim from main.js (AME C224)
global.YOY_GET_RELAY = () =>
  relayState.chatroomRelay ? relayState.chatroomRelay : global.YOY_MAIN_RELAY || null;

module.exports = relayState;
