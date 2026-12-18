// credentials-env-bridge.js — config store -> process.env bridge for ops credentials
//
// WHY THIS EXISTS
// ---------------
// src/account/* reads every ops credential from `process.env`:
//   YOY_SUPABASE_URL / YOY_SUPABASE_SERVICE_KEY / SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY
//   YOY_STRIPE_SECRET_KEY / STRIPE_SECRET_KEY
//   YOY_STRIPE_PRICE_{MONTHLY,YEARLY} / YOY_STRIPE_PRICE_PRO_{MONTHLY,YEARLY}
//   YOY_EMAIL_API_KEY / YOY_EMAIL_FROM / YOY_EMAIL_TO
//   YOY_SMTP_HOST / YOY_SMTP_PORT / YOY_SMTP_USER / YOY_SMTP_PASS
//   YOY_TELEGRAM_BOT_TOKEN / YOY_TELEGRAM_CHAT_ID
//
// But a desktop install never has those in its environment: it stores the same
// secrets in the encrypted config store (config.stripeKey,
// config.integrations.email.*, config.channels.telegram.*). Nothing bridged the
// two, so a FULLY CONFIGURED machine still reported "creds MISSING", and every
// referral / checkout / notification path degraded to TODO_NO_* forever.
// (Audit 2026-11-07: Hugo's account-domain report claimed 18 vars missing —
// the values were present in config; only the bridge was absent.)
//
// RULES (non-negotiable)
// ----------------------
//  1. env ALWAYS wins. An explicit process.env value is never overwritten, so a
//     launcher/CI can still override without editing config.
//  2. Never log a secret VALUE. Only key names and bridged/missing status.
//  3. Fail-soft. A broken or unreadable config must never stop the boot; the
//     bridge reports what it could not do and the caller carries on.
//  4. No write-back. This module only reads config; it never calls saveConfig.
//
// The generic `opsCredentials` passthrough lets ops add any future YOY_/SUPABASE_/
// STRIPE_ key to config without a code change.

"use strict";

/** Every env key the account domain looks up. Used for the "still missing" report. */
const REQUIRED_KEYS = Object.freeze([
  "YOY_SUPABASE_URL",
  "YOY_SUPABASE_SERVICE_KEY",
  "YOY_STRIPE_SECRET_KEY",
  "YOY_STRIPE_PRICE_MONTHLY",
  "YOY_STRIPE_PRICE_YEARLY",
  "YOY_STRIPE_PRICE_PRO_MONTHLY",
  "YOY_STRIPE_PRICE_PRO_YEARLY",
  "YOY_EMAIL_API_KEY",
  "YOY_EMAIL_FROM",
  "YOY_SMTP_HOST",
  "YOY_SMTP_PORT",
  "YOY_SMTP_USER",
  "YOY_SMTP_PASS",
  "YOY_TELEGRAM_BOT_TOKEN",
  "YOY_TELEGRAM_CHAT_ID",
]);

/** Keys that are accepted aliases; satisfied if either name is present. */
const ALIAS_GROUPS = Object.freeze([
  ["YOY_SUPABASE_URL", "SUPABASE_URL"],
  ["YOY_SUPABASE_SERVICE_KEY", "SUPABASE_SERVICE_ROLE_KEY"],
  ["YOY_STRIPE_SECRET_KEY", "STRIPE_SECRET_KEY"],
  ["YOY_TELEGRAM_CHAT_ID", "YOY_CHAT_ID"],
]);

/** Allowed shape for the generic opsCredentials passthrough. */
const PASSTHROUGH_RE = /^(?:YOY|SUPABASE|STRIPE)_[A-Z0-9_]+$/;

function isFilled(v) {
  return typeof v === "string" ? v.trim().length > 0 : v !== undefined && v !== null && v !== "";
}

function pickStr() {
  for (let i = 0; i < arguments.length; i += 1) {
    const v = arguments[i];
    if (isFilled(v)) return String(v).trim();
  }
  return null;
}

/**
 * Derived mappings: config store field -> env key(s).
 * Each `read(cfg)` returns the raw config value (or null).
 */
const DERIVED = Object.freeze([
  {
    id: "stripe.secret",
    read: (cfg) => pickStr(cfg.stripeKey, cfg.stripe?.secretKey, cfg.stripe?.secret),
    env: ["YOY_STRIPE_SECRET_KEY", "STRIPE_SECRET_KEY"],
  },
  {
    id: "email.smtpHost",
    read: (cfg) => pickStr(cfg.integrations?.email?.smtpHost),
    env: ["YOY_SMTP_HOST"],
  },
  {
    id: "email.smtpPort",
    read: (cfg) => {
      const p = cfg.integrations?.email?.smtpPort;
      return isFilled(p) ? String(p) : null;
    },
    env: ["YOY_SMTP_PORT"],
  },
  {
    id: "email.from",
    read: (cfg) => pickStr(cfg.integrations?.email?.email, cfg.integrations?.email?.user),
    env: ["YOY_EMAIL_FROM", "YOY_SMTP_USER"],
  },
  {
    id: "email.password",
    read: (cfg) =>
      pickStr(
        cfg.integrations?.email?.appPassword,
        cfg.integrations?.email?.password,
        cfg.integrations?.email?.smtpPass,
      ),
    env: ["YOY_SMTP_PASS", "YOY_EMAIL_API_KEY"],
  },
  {
    id: "telegram.botToken",
    read: (cfg) => pickStr(cfg.channels?.telegram?.botToken, cfg.channels?.telegram?.token),
    env: ["YOY_TELEGRAM_BOT_TOKEN"],
  },
  {
    id: "telegram.chatId",
    read: (cfg) =>
      pickStr(cfg.channels?.telegram?.chatId, cfg.channels?.telegram?.chat_id),
    env: ["YOY_TELEGRAM_CHAT_ID", "YOY_CHAT_ID"],
  },
]);

/**
 * Bridge config-store credentials into process.env.
 *
 * @param {object} [opts]
 * @param {function} [opts.loadConfig]  config-store loader (returns plain object)
 * @param {object}   [opts.env]         target env object (default process.env)
 * @param {object}   [opts.logger]      optional {info,warn}; silent by default
 * @returns {{bridged:string[], alreadySet:string[], missing:string[], errors:string[]}}
 */
function bridgeCredentials(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const logger = o.logger || null;
  const report = { bridged: [], alreadySet: [], missing: [], errors: [] };

  const setKey = (key, value, source) => {
    if (!key) return;
    if (isFilled(env[key])) {
      if (report.alreadySet.indexOf(key) === -1) report.alreadySet.push(key);
      return;
    }
    env[key] = value;
    report.bridged.push(key);
    if (logger && typeof logger.info === "function") {
      logger.info(`[CREDS] ${key} bridged from ${source}`);
    }
  };

  let cfg = null;
  if (typeof o.loadConfig === "function") {
    try {
      cfg = o.loadConfig();
    } catch (e) {
      report.errors.push(`loadConfig: ${e.message}`);
      cfg = null;
    }
  }
  if (!cfg || typeof cfg !== "object") {
    if (!report.errors.length) report.errors.push("no config object");
    cfg = {};
  }

  // 1. Derived mappings (the fields the desktop UI already writes).
  for (const rule of DERIVED) {
    let value = null;
    try {
      value = rule.read(cfg);
    } catch (e) {
      report.errors.push(`${rule.id}: ${e.message}`);
      continue;
    }
    if (!isFilled(value)) continue;
    for (const key of rule.env) setKey(key, value, `config.${rule.id}`);
  }

  // 2. Generic passthrough: config.opsCredentials["YOY_*" | "SUPABASE_*" | "STRIPE_*"].
  const passthrough = cfg.opsCredentials;
  if (passthrough && typeof passthrough === "object" && !Array.isArray(passthrough)) {
    for (const key of Object.keys(passthrough)) {
      if (!PASSTHROUGH_RE.test(key)) {
        report.errors.push(`opsCredentials: ignored non-ops key "${key}"`);
        continue;
      }
      const value = passthrough[key];
      if (!isFilled(value)) continue;
      setKey(key, String(value).trim(), `config.opsCredentials.${key}`);
    }
  }

  // 3. Report what is still missing (alias-aware).
  for (const key of REQUIRED_KEYS) {
    const group = ALIAS_GROUPS.find((g) => g.indexOf(key) !== -1);
    const names = group || [key];
    const satisfied = names.some((n) => isFilled(env[n]));
    if (!satisfied) report.missing.push(key);
  }

  return report;
}

/**
 * Boot helper: bridge, then emit a single non-secret summary line.
 * Never throws — a broken config must not stop the boot.
 */
function bridgeAtBoot(deps) {
  const d = deps || {};
  const logger = d.logger || console;
  try {
    const report = bridgeCredentials({ loadConfig: d.loadConfig, env: d.env, logger });
    if (report.bridged.length) {
      logger.log(`[CREDS] bridged ${report.bridged.length} credential var(s) from config store`);
    }
    if (report.missing.length) {
      // Names only — never values.
      logger.log(`[CREDS] still missing: ${report.missing.join(", ")}`);
    }
    return report;
  } catch (e) {
    try {
      logger.warn(`[CREDS] bridge skipped: ${e.message}`);
    } catch (_) {
      /* logging must never break the boot */
    }
    return { bridged: [], alreadySet: [], missing: [], errors: [e.message] };
  }
}

module.exports = { bridgeCredentials, bridgeAtBoot, REQUIRED_KEYS, DERIVED, PASSTHROUGH_RE };
