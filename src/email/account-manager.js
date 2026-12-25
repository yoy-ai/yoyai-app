/**
 * Email Account Manager — YOY AI Assistant
 * Wave 2: Multi-account unified inbox
 *
 * Design:
 *  - Legacy flat credentials (cfg.emailMemory.oauth*) migrate to accounts[0] (primary) on boot
 *  - Each account: { id, label, email, oauth* tokens, imap*, enabled, addedAt }
 *  - Per-account archive subdirectory: knowledgeSource/email-archive/{accountId}/
 *  - Old flat archive files remain readable (no account tag = "primary")
 *
 * Read-only over credentials; tokens stay encrypted via config system.
 */

const crypto = require("crypto");
const logger = require("../runtime/logger.js");

const MAX_ACCOUNTS = 5;

class EmailAccountManager {
  constructor() {
    this._accounts = null; // [{id,label,email,...,enabled}]
    this._configSaver = null; // () => saves config (injected)
    this._ready = false;
  }

  /** Inject config save function (main.js pattern — no hard require) */
  init({ config, saveConfig, loadConfig }) {
    try {
      this._configSaver = saveConfig || null;
      this._configLoader = typeof loadConfig === "function" ? loadConfig : null;
      this._migrateLegacy(config);
      this._accounts = Array.isArray(config.emailMemory?.accounts) ? config.emailMemory.accounts : [];
      // [accounts-persist-fix] attach the live array to the config object —
      // _persist() must hand saveConfig() a config that carries accounts[].
      if (config) {
        if (!config.emailMemory) config.emailMemory = {};
        config.emailMemory.accounts = this._accounts;
      }
      this._config = config || null;
      this._ready = true;
      return { migrated: this._justMigrated || false, count: this._accounts.length };
    } catch (e) {
      logger?.warn?.(`[account-manager] init failed: ${e.message}`);
      return { migrated: false, count: 0, error: e.message };
    }
  }

  /** One-time: lift legacy flat oauth fields into accounts[0].idempotent */
  _migrateLegacy(config) {
    this._justMigrated = false;
    if (!config) return;
    if (!config.emailMemory) config.emailMemory = {};
    const em = config.emailMemory;
    if (Array.isArray(em.accounts) && em.accounts.length > 0) return; // already migrated

    const legacyToken = em.oauthRefreshToken || em.oauthAccessToken;
    if (!legacyToken) return;

    em.accounts = [
      {
        id: "primary",
        label: em.accountLabel || "Primary",
        email: em.oauthEmail || "",
        enabled: true,
        addedAt: new Date().toISOString(),
        // keep legacy refs pointing at flat fields for account[0] (single source, no duplication)
        _useLegacyFlat: true,
      },
    ];
    this._justMigrated = true;
    logger?.info?.("[account-manager] migrated legacy email credentials → accounts[0] (primary)");
  }

  /** All accounts (enabled only unless includeDisabled) */
  listAccounts(includeDisabled = false) {
    this._ensureReady();
    const list = includeDisabled ? this._accounts : this._accounts.filter((a) => a.enabled !== false);
    return list.map((a) => ({
      id: a.id,
      label: a.label,
      email: a.email || "",
      enabled: a.enabled !== false,
      addedAt: a.addedAt || null,
      provider: a._useLegacyFlat ? "gmail-legacy" : a.imapHost ? "imap" : "gmail",
    }));
  }

  /** Register a new connected account (called after OAuth/IMAP connect succeeds) */
  addAccount({
    label,
    email,
    oauthRefreshToken,
    oauthAccessToken,
    oauthExpiry,
    imapHost,
    imapPort,
    imapUser,
    imapPass,
  }) {
    this._ensureReady();
    if (this._accounts.length >= MAX_ACCOUNTS) {
      return { success: false, error: `Maximum ${MAX_ACCOUNTS} accounts reached` };
    }
    // de-dupe by email
    const dup = email && this._accounts.find((a) => (a.email || "").toLowerCase() === email.toLowerCase());
    if (dup) return { success: false, error: "Account already connected", accountId: dup.id };

    const id = "acct_" + crypto.randomBytes(4).toString("hex");
    const acct = {
      id,
      label: label || email?.split("@")[0] || "Account",
      email: email || "",
      enabled: true,
      addedAt: new Date().toISOString(),
    };
    if (oauthRefreshToken || oauthAccessToken) {
      acct.oauthRefreshToken = oauthRefreshToken;
      acct.oauthAccessToken = oauthAccessToken || null;
      acct.oauthExpiry = oauthExpiry || null;
    } else if (imapHost) {
      acct.imapHost = imapHost;
      acct.imapPort = imapPort || 993;
      acct.imapUser = imapUser || email;
      acct.imapPass = imapPass;
    } else {
      return { success: false, error: "No credentials supplied" };
    }
    this._accounts.push(acct);
    this._persist();
    logger?.info?.(`[account-manager] account added: ${acct.label} (${acct.email})`);
    return { success: true, accountId: id, count: this._accounts.length };
  }

  /** Remove by id (primary not removable — it owns legacy flat fields) */
  removeAccount(id) {
    this._ensureReady();
    const i = this._accounts.findIndex((a) => a.id === id);
    if (i === -1) return { success: false, error: "Not found" };
    if (this._accounts[i].id === "primary")
      return {
        success: false,
        error: "Primary account cannot be removed via multi-account (disconnect primary instead)",
      };
    this._accounts.splice(i, 1);
    this._persist();
    return { success: true, count: this._accounts.length };
  }

  /** Enable/disable an account for digests & sync */
  setEnabled(id, enabled) {
    this._ensureReady();
    const a = this._accounts.find((x) => x.id === id);
    if (!a) return { success: false, error: "Not found" };
    a.enabled = !!enabled;
    this._persist();
    return { success: true };
  }

  /** Update stored tokens for an account (refresh flow writes here) */
  updateTokens(id, { oauthAccessToken, oauthRefreshToken, oauthExpiry }) {
    const a = this._accounts.find((x) => x.id === id);
    if (!a) return { success: false, error: "Not found" };
    if (oauthAccessToken) a.oauthAccessToken = oauthAccessToken;
    if (oauthRefreshToken) a.oauthRefreshToken = oauthRefreshToken;
    if (oauthExpiry) a.oauthExpiry = oauthExpiry;
    this._persist();
    return { success: true };
  }

  /** Get live credentials for an account (resolves legacy flat fields for primary) */
  getCredentials(id, config) {
    const a = this._accounts.find((x) => x.id === id);
    if (!a) return null;
    if (a._useLegacyFlat && config?.emailMemory) {
      const em = config.emailMemory;
      return {
        refreshToken: em.oauthRefreshToken,
        accessToken: em.oauthAccessToken,
        expiryDate: em.oauthExpiry,
        email: em.oauthEmail || a.email,
        imapHost: em.imapHost,
        imapPort: em.imapPort,
        imapUser: em.imapUser,
        imapPass: em.imapPass,
      };
    }
    return {
      refreshToken: a.oauthRefreshToken,
      accessToken: a.oauthAccessToken,
      expiryDate: a.oauthExpiry,
      email: a.email,
      imapHost: a.imapHost,
      imapPort: a.imapPort,
      imapUser: a.imapUser,
      imapPass: a.imapPass,
    };
  }

  /** Account tag for labelling emails in unified views: "[Work]" etc */
  tagFor(id) {
    const a = this._accounts.find((x) => x.id === id);
    if (!a) return "";
    const label = (a.label || a.email || "").split("@")[0].trim();
    return label ? `[${label}]` : "";
  }

  _persist() {
    try {
      if (!this._configSaver) return;
      // [accounts-persist-fix] saveConfig(config) needs the config object —
      // the old zero-arg call made JSON.parse(JSON.stringify(undefined)) throw
      // and every added account was silently lost. Reload a fresh copy when a
      // loader is injected (avoids clobbering edits made since boot), then
      // write our live accounts array onto it.
      const cfg = this._configLoader ? this._configLoader() : this._config;
      if (!cfg) return;
      if (!cfg.emailMemory) cfg.emailMemory = {};
      cfg.emailMemory.accounts = this._accounts;
      const res = this._configSaver(cfg);
      if (res && res.success === false) {
        logger?.warn?.(`[account-manager] persist failed: ${res.error || "unknown"}`);
      }
    } catch (e) {
      logger?.warn?.(`[account-manager] persist failed: ${e.message}`);
    }
  }

  _ensureReady() {
    if (!this._ready) throw new Error("EmailAccountManager not initialised");
  }
}

module.exports = new EmailAccountManager();
