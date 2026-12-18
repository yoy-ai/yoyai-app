/**
 * Morning Briefing — YOY Proactive AI
 *
 * Replaces the old 521-line broken data-gatherer approach.
 * Now simply builds an LLM-crafted prompt and fires it through the
 * executionFn (which calls YAR.run()) when the timer triggers.
 * The LLM does all the searching, browsing, and summarising.
 *
 * Design:
 *   1. User enables Morning Briefing in Proactive AI tab
 *   2. A timer watches for the configured time
 *   3. When time fires → builds prompt → executionFn() → intelligent briefing
 *   4. Result is delivered to chatroom via broadcastToDesktop
 */

const fs = require("fs");
const path = require("path");
const logger = require("../logger.js");

// ── Module refs ───────────────────────────────────────────────────────────
let _config = null;
let _executionFn = null; // The YAR.run() wrapper passed from relay.js
let _lastBriefingTime = 0;
let _briefingTimer = null;

/**
 * Wire refs. Called from RoutineAgent.init() or relay.js.
 * @param {object} opts
 * @param {object} opts.config - YOY config (user preferences, timezone, etc.)
 * @param {function} opts.executionFn - async (task) => {} — calls YAR.run()
 */
function initMorningBriefing({ config, executionFn }) {
  _config = config || null;
  _executionFn = executionFn || null;
  _scheduleNextBriefing();
  logger.debug("[MorningBriefing] Initialized (YAR-powered)");
}

/**
 * Update config live (no restart needed).
 */
function updateBriefingConfig(config) {
  _config = config;
  if (_briefingTimer) {
    clearInterval(_briefingTimer);
    _briefingTimer = null;
  }
  _scheduleNextBriefing();
}

/**
 * Build the rich prompt that the LLM will process at briefing time.
 * The LLM uses its full tool suite (web search, browse) to gather real data.
 */
function _buildBriefingPrompt() {
  const userName = _config?.personality?.userName || "the user";
  const city = _config?.proactive?.morningBriefing?.city || "Sydney";
  const interests = _config?.proactive?.morningBriefing?.topics || "technology, AI, business";
  const vipSenders = _config?.emailDigest?.vipSenders || _config?.proactive?.morningBriefing?.vipSenders || [];
  const watchList = _config?.proactive?.morningBriefing?.watchList || [];
  const quietHours = _config?.proactive?.morningBriefing?.quietHours || null;
  const now = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney" });

  return [
    "[MORNING BRIEFING — " + now + "]",
    "",
    "Generate a concise, useful morning briefing for " + userName + " in " + city + ".",
    "Delivery contract: write the final briefing directly into the user's main chatroom. Do not create, request, or display a link, URL, delivery destination selector, or remote-channel choice.",
    "The briefing is a filtered list, not a spoken one-minute script and not a generic 'fact important message' bucket.",
    "",
    "Include these sections:",
    "0. **📧 Email Inbox** — Use email_summary and email_classify tools if available. Flag urgent unread emails. Summarise any that need action today.",
    "0b. **📅 Calendar** — Use calendar_today tool if available. List today's meetings with times. Note any prep needed for upcoming meetings.",
    "1. **Weather** — Current conditions and forecast for " + city + " today. Use web search to get real data.",
    "2. **News** — Top 3 headlines relevant to: " + interests + ". Use web search for current stories.",
    "3. **Schedule** — If you have access to any task list, summarise pending items.",
    "4. **Suggested Focus** — Based on the above, suggest what " + userName + " should focus on today.",
    "",
    "Keep it concise and actionable. Use real data from web searches — don't guess.",
    "Format with clear headers and bullet points.",
  ].join("\n");
}

/**
 * Schedule the next briefing check.
 * Checks every 60 seconds if it's time to fire.
 */
function _scheduleNextBriefing() {
  if (_briefingTimer) clearInterval(_briefingTimer);

  const enabled = _config?.proactive?.morningBriefing?.enabled;
  if (!enabled) {
    logger.debug("[MorningBriefing] Disabled — skipping schedule");
    return;
  }

  const fireHour = parseInt(_config?.proactive?.morningBriefing?.hour, 10) || 7;
  const fireMinute = parseInt(_config?.proactive?.morningBriefing?.minute, 10) || 0;

  _briefingTimer = setInterval(() => {
    const now = new Date();
    const sydneyHour = new Date(now.toLocaleString("en-US", { timeZone: "Australia/Sydney" })).getHours();
    const sydneyMinute = new Date(now.toLocaleString("en-US", { timeZone: "Australia/Sydney" })).getMinutes();

    // Don't re-deliver within 6 hours
    if (Date.now() - _lastBriefingTime < 6 * 60 * 60 * 1000) return;

    if (sydneyHour === fireHour && sydneyMinute === fireMinute) {
      triggerMorningBriefing();
    }
  }, 60000);

  logger.debug(
    "[MorningBriefing] Scheduled for " + fireHour + ":" + String(fireMinute).padStart(2, "0") + " Sydney time",
  );
}

/**
 * Fire the morning briefing through YAR.run().
 */
async function triggerMorningBriefing() {
  if (!_executionFn) {
    logger.debug("[MorningBriefing] No executionFn — briefing cannot run");
    return { success: false, error: "No execution function wired" };
  }

  logger.debug("[MorningBriefing] Firing morning briefing...");
  _lastBriefingTime = Date.now();

  try {
    const prompt = _buildBriefingPrompt();
    const result = await _executionFn({
      id: "morning-briefing-" + Date.now(),
      label: "Morning Briefing",
      prompt: prompt,
      task: prompt,
      message: "Morning Briefing",
    });
    return { success: true, result };
  } catch (e) {
    logger.debug("[MorningBriefing] Failed:", e.message);
    return { success: false, error: e.message };
  }
}

/**
 * Get current status for the Proactive AI dashboard.
 */
function getMorningBriefingStatus() {
  return {
    enabled: !!_config?.proactive?.morningBriefing?.enabled,
    scheduledTime:
      (_config?.proactive?.morningBriefing?.hour || 7) +
      ":" +
      String(_config?.proactive?.morningBriefing?.minute || 0).padStart(2, "0"),
    lastBriefingAt: _lastBriefingTime ? new Date(_lastBriefingTime).toISOString() : null,
  };
}

/**
 * Cleanup on shutdown.
 */
function shutdown() {
  if (_briefingTimer) clearInterval(_briefingTimer);
  _briefingTimer = null;
  logger.debug("[MorningBriefing] Shutdown");
}

module.exports = {
  initMorningBriefing,
  updateBriefingConfig,
  triggerMorningBriefing,
  getMorningBriefingStatus,
  shutdown,
};
