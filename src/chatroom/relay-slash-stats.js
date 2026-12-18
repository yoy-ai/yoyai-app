/**
 * relay-slash-stats.js — [AME C139] /model + /usage slash family.
 * Byte-verbatim zone cut from relay-slash-commands.js L772-893 @ git e8396606
 * (C139 baseline) — third split of the slash deck (C33 topic-methods, C118
 * wiring pattern). Zero behavioral delta: same handler code, same proto attach.
 * Dispatcher-delegate contract (C33 pattern): invoked as
 *   applySlashStatsMethods.call(relay, msgText, channelName)
 * from inside the async slash dispatcher; returns { success, response } when
 * handled, undefined = fall through. Zone body byte-verbatim (this = relay).
 */
const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const registryLoader = require("../ai/registry-loader"); // friendly provider/model labels for /model & friends
const PriorityList = require("../shared/priority-list-resolver.js"); // single owner for priorityList read/write

// Reply shape (send + {success,response}) had 7 copies; this is the only sender.
async function _respond(relay, channelName, message) {
  await relay._sendCommandResponse(channelName, message);
  return { success: true, response: message };
}

// Token magnitudes: was an inline closure inside /usage.
function _fmtTokenCount(n) {
  if (n === Infinity) return "\u221e";
  if (n === null || n === undefined) return "\u2014";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

// [FIX 2026-10-29] prefer the actually-served key (see relay-slash-commands).
function _resolveCurrentIdx(relay, cfg, keys, priorityList) {
  if (typeof relay._resolveCurrentKey === "function") return relay._resolveCurrentKey(cfg).idx;
  if (priorityList.length === 0) return keys.length > 0 ? 0 : -1;
  const [provider, idx] = priorityList[0].split(":");
  const keyIdx = parseInt(idx, 10) || 0;
  const match =
    keys[keyIdx] && keys[keyIdx].provider === provider
      ? keys[keyIdx]
      : keys.find((k) => k.provider === provider) || keys[keyIdx];
  return match ? keys.indexOf(match) : -1;
}

// Tier messages: was an if/else-if/else chain reassigning `msg`.
function _buildUsageMessage(tier, report, budget) {
  const used = `\u2022 Used this cycle: **${_fmtTokenCount(report.totalTokens)}**\n`;
  if (tier === "power_user")
    return `\ud83d\udcca **Token Usage \u2014 Power User**\n\n` + used +
      `\u2022 Budget: **Unlimited** (BYO API key)\n` +
      `\u2022 Est. API cost: **$${report.estimatedCost}**\n` +
      `\u2022 Days left in cycle: **${report.daysRemaining}**`;
  if (tier === "free")
    return `\ud83d\udcca **Token Usage \u2014 Free Tier**\n\n` + used +
      `\u2022 Free tier uses local AI \u2014 no cloud token budget applies.\n` +
      `\u2022 Upgrade to Pro for cloud model access.`;
  return `\ud83d\udcca **Token Usage \u2014 ${tier}**\n\n` +
    `\u2022 Used: **${_fmtTokenCount(budget.used)} / ${_fmtTokenCount(budget.limit)}** (${budget.percentUsed}%)\n` +
    `\u2022 Remaining: **${_fmtTokenCount(budget.remaining)}**\n` +
    `\u2022 Est. cost: **$${report.estimatedCost}**\n` +
    `\u2022 Days left in cycle: **${budget.daysLeftInCycle}**`;
}

async function applySlashStatsMethods(msgText, channelName) {
  // ── /model — Show/switch active model ────────────────────────────────────────
  if (msgText === "/model" || msgText.startsWith("/model ")) {
    try {
      const configPath = getPath("config", this.dataDir || ".");
      const cfg = chatroomFs.existsSync(configPath) ? JSON.parse(chatroomFs.readFileSync(configPath, "utf8")) : {};
      const keys = cfg.apiKeys || [];
      // [2026-12-07 Charles — keyed E2E, P0] Keys on disk are SEALED at rest (secret-at-rest.js). The
      // live, DECRYPTED keys already sit in this.config.apiKeys. Use those for anything that selects,
      // labels or routes a key, and NEVER copy the disk list back into memory: that replaced the
      // decrypted keys with ciphertext, so every later call failed "Authentication Fails ****xpu8"
      // until restart (found by /model 2 on a keyed UAT instance, main 475e18c66).
      const liveKeys = Array.isArray(this.config?.apiKeys) && this.config.apiKeys.length ? this.config.apiKeys : keys;
      const priorityList = cfg.routing?.priorityList || [];

      if (msgText === "/model") {
        // Show current model + full key list with provider & model names
        // so the user can see WHAT each key is before switching.
        const currentIdx = _resolveCurrentIdx(this, cfg, keys, priorityList);
        const currentName = currentIdx >= 0 ? this._formatKeyEntry(keys[currentIdx], currentIdx) : "Unknown";
        const listLines = liveKeys
          .map((k, i) => `${i === currentIdx ? "\u25b6 " : "  "}${i + 1}. ${this._formatKeyEntry(k, i)}`)
          .join("\n");
        const modelMsg = `🤖 **Current:** ${currentName}\n\n**Available keys (provider \u00b7 model):**\n${listLines || "None"}\n\nUse \`/model 2\` to switch, or \`/nextkey\` to rotate.`;
        return await _respond(this, channelName, modelMsg);
      }

      // /model <n> — switch to key by 1-based index
      const n = parseInt(msgText.split(" ")[1], 10);
      if (isNaN(n) || n < 1 || n > keys.length) {
        const errMsg = `❌ Invalid key number. Use \`/model\` to list keys, or \`/nextkey\` to rotate.`;
        await this._sendCommandResponse(channelName, errMsg);
        return { success: true, response: errMsg };
      }
      const selectedKey = liveKeys[n - 1] || keys[n - 1];
      cfg.routing = cfg.routing || {};
      // Only routing changes — on disk (sealed keys untouched) and in memory (decrypted keys kept).
      cfg.routing.priorityList = PriorityList.buildPriorityList(liveKeys, n - 1);
      writeJsonAtomicSync(configPath, cfg);
      this.config = { ...this.config, routing: cfg.routing };
      // Fresh start for the selected route through the router's real API (smartRouter._degraded never
      // existed: every "/model n" threw AFTER persisting the switch and showed the user an error).
      if (this.smartRouter && typeof this.smartRouter.recordSuccess === "function") {
        this.smartRouter.recordSuccess(`${selectedKey.provider}:${n - 1}`);
      }
      const switchMsg = `✅ Switched to **${this._formatKeyEntry(selectedKey, n - 1)}** — active for next message`;
      return await _respond(this, channelName, switchMsg);
    } catch (e) {
      const errMsg = `❌ Error: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  }

  // ── /memory — Show memory stats ────────────────────────────────────────────

  // ── Usage slash command (Telegram + Desktop) — v1.5.214 Wave 4A ────────────
  if (msgText === "/usage") {
    try {
      if (!this.tokenBudgetManager) {
        const noBudgetMsg = "⚠️ Budget system not available.";
        await this._sendCommandResponse(channelName, noBudgetMsg);
        return { success: true, response: noBudgetMsg };
      }
      const report = await this.tokenBudgetManager.getMonthlyReport();
      const budget = await this.tokenBudgetManager.getRemainingBudget();
      const tier = this.tokenBudgetManager.usageData?.tier || "free";

      let msg = _buildUsageMessage(tier, report, budget);

      const topModels = Object.entries(report.byModel || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      if (topModels.length > 0) {
        msg +=
          "\n\n**Top models this cycle:**\n" +
          topModels.map(([m, t]) => `• ${this._formatModelLabel(m)}: ${_fmtTokenCount(t)}`).join("\n");
      }
      msg += "\n\n_Use `/usage` anytime to check. Data updates after each AI call._";

      return await _respond(this, channelName, msg);
    } catch (e) {
      const errMsg = `❌ Usage error: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  }
}

module.exports = { applySlashStatsMethods };
