/**
 * YOY Email Provider Detection
 * ─────────────────────────────────────────────────────────────────────────────
 * Automatically detects the correct IMAP/SMTP servers from an email address.
 * Uses DNS MX record lookup for maximum accuracy, with static presets as fallback.
 *
 * Strategy:
 *   1. Check domain against known provider presets (instant)
 *   2. DNS MX record lookup via public DNS API (1-2s)
 *   3. Manual fallback — show server fields
 *
 * No external dependencies. Works offline for known providers.
 */

const https = require("https");
const dns = require("dns").promises;

// ── Provider Presets ──────────────────────────────────────────────────────────
// Covers ~95% of all email users. MX lookup handles the rest.
const PROVIDER_PRESETS = {
  // Google
  "gmail.com": {
    provider: "gmail",
    displayName: "Gmail",
    authMethod: "oauth", // prefer OAuth, fallback to app password
    imap: { host: "imap.gmail.com", port: 993, secure: true },
    smtp: { host: "smtp.gmail.com", port: 587, secure: false, requireTLS: true },
    appPasswordHelp: "Gmail → Settings → Security → 2-Step Verification → App Passwords",
    requiresAppPassword: true,
  },
  "googlemail.com": { _alias: "gmail.com" },
  "google.com": { _alias: "gmail.com" },

  // Microsoft
  "outlook.com": {
    provider: "microsoft",
    displayName: "Outlook",
    authMethod: "oauth",
    imap: { host: "outlook.office365.com", port: 993, secure: true },
    smtp: { host: "smtp.office365.com", port: 587, secure: false, requireTLS: true },
    appPasswordHelp:
      "Microsoft disabled password sign-in for IMAP — app passwords no longer work. Use Microsoft sign-in (OAuth) below.",
    note: "Microsoft disabled password sign-in for IMAP (Basic authentication deprecation). Outlook / Microsoft 365 mail needs OAuth sign-in — password sign-in will fail.",
    requiresAppPassword: false,
  },
  "hotmail.com": { _alias: "outlook.com" },
  "live.com": { _alias: "outlook.com" },
  "live.com.au": { _alias: "outlook.com" },
  "msn.com": { _alias: "outlook.com" },

  // Yahoo
  "yahoo.com": {
    provider: "yahoo",
    displayName: "Yahoo Mail",
    authMethod: "password",
    imap: { host: "imap.mail.yahoo.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.yahoo.com", port: 465, secure: true },
    appPasswordHelp: "Yahoo → Account Security → Generate App Password",
    requiresAppPassword: true,
  },
  "yahoo.com.au": { _alias: "yahoo.com" },
  "yahoo.co.uk": { _alias: "yahoo.com" },
  "yahoo.co.jp": { _alias: "yahoo.com" },
  "ymail.com": { _alias: "yahoo.com" },
  "rocketmail.com": { _alias: "yahoo.com" },

  // Apple
  "icloud.com": {
    provider: "apple",
    displayName: "iCloud Mail",
    authMethod: "password",
    imap: { host: "imap.mail.me.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.me.com", port: 587, secure: false, requireTLS: true },
    appPasswordHelp: "Apple ID → Sign-In and Security → App-Specific Passwords",
    requiresAppPassword: true,
  },
  "me.com": { _alias: "icloud.com" },
  "mac.com": { _alias: "icloud.com" },

  // Zoho
  "zoho.com": {
    provider: "zoho",
    displayName: "Zoho Mail",
    authMethod: "password",
    imap: { host: "imap.zoho.com", port: 993, secure: true },
    smtp: { host: "smtp.zoho.com", port: 587, secure: false, requireTLS: true },
    appPasswordHelp: "Zoho Mail → Account → Security → App Passwords (needed when 2FA is on)",
    requiresAppPassword: false,
  },

  // Fastmail
  "fastmail.com": {
    provider: "fastmail",
    displayName: "Fastmail",
    authMethod: "password",
    imap: { host: "imap.fastmail.com", port: 993, secure: true },
    smtp: { host: "smtp.fastmail.com", port: 587, secure: false, requireTLS: true },
    appPasswordHelp: "Fastmail → Settings → Privacy & Security → App Passwords (needed when 2FA is on)",
    requiresAppPassword: false,
  },
  "fastmail.fm": { _alias: "fastmail.com" },

  // ProtonMail (requires Bridge)
  "protonmail.com": {
    provider: "proton",
    displayName: "ProtonMail",
    authMethod: "password",
    imap: { host: "127.0.0.1", port: 1143, secure: false },
    smtp: { host: "127.0.0.1", port: 1025, secure: false },
    note: "Requires ProtonMail Bridge to be installed and running",
    requiresAppPassword: false,
  },
  "proton.me": { _alias: "protonmail.com" },
  "pm.me": { _alias: "protonmail.com" },

  // AOL
  "aol.com": {
    provider: "aol",
    displayName: "AOL Mail",
    authMethod: "password",
    imap: { host: "imap.aol.com", port: 993, secure: true },
    smtp: { host: "smtp.aol.com", port: 465, secure: true },
    appPasswordHelp: "AOL → Account Security → Generate App Password",
    requiresAppPassword: true,
  },

  // GMX
  "gmx.com": {
    provider: "gmx",
    displayName: "GMX Mail",
    authMethod: "password",
    imap: { host: "imap.gmx.com", port: 993, secure: true },
    smtp: { host: "mail.gmx.com", port: 587, secure: false },
    requiresAppPassword: false,
  },
  "gmx.net": { _alias: "gmx.com" },
  "gmx.co.uk": { _alias: "gmx.com" },

  // Web.de
  "web.de": {
    provider: "webde",
    displayName: "WEB.DE Mail",
    authMethod: "password",
    imap: { host: "imap.web.de", port: 993, secure: true },
    smtp: { host: "smtp.web.de", port: 587, secure: false },
    requiresAppPassword: false,
  },

  // T-Online (Germany)
  "t-online.de": {
    provider: "tonline",
    displayName: "T-Online",
    authMethod: "password",
    imap: { host: "secureimap.t-online.de", port: 993, secure: true },
    smtp: { host: "securesmtp.t-online.de", port: 465, secure: true },
    requiresAppPassword: false,
  },

  // 163.com (NetEase)
  "163.com": {
    provider: "netease",
    displayName: "163 Mail",
    authMethod: "password",
    imap: { host: "imap.163.com", port: 993, secure: true },
    smtp: { host: "smtp.163.com", port: 465, secure: true },
    appPasswordHelp: "163 Mail → Settings → POP3/SMTP/IMAP → turn on IMAP/SMTP → copy the authorization code (授權碼)",
    requiresAppPassword: true,
  },
  "126.com": {
    provider: "netease",
    displayName: "126 Mail",
    authMethod: "password",
    imap: { host: "imap.126.com", port: 993, secure: true },
    smtp: { host: "smtp.126.com", port: 465, secure: true },
    appPasswordHelp: "126 Mail → Settings → POP3/SMTP/IMAP → turn on IMAP/SMTP → copy the authorization code (授權碼)",
    requiresAppPassword: true,
  },
  "qq.com": {
    provider: "qq",
    displayName: "QQ Mail",
    authMethod: "password",
    imap: { host: "imap.qq.com", port: 993, secure: true },
    smtp: { host: "smtp.qq.com", port: 465, secure: true },
    appPasswordHelp: "QQ Mail → Settings → Account → POP3/IMAP → turn on IMAP → copy the authorization code (授權碼)",
    requiresAppPassword: true,
  },
};

// MX record patterns → provider mapping (for custom domains hosted by known providers)
const MX_PATTERNS = [
  { pattern: /google\.com$/i, provider: "gmail", displayName: "Gmail (Google Workspace)", authMethod: "oauth" },
  { pattern: /googlemail\.com$/i, provider: "gmail", displayName: "Gmail (Google Workspace)", authMethod: "oauth" },
  { pattern: /outlook\.com$/i, provider: "microsoft", displayName: "Outlook (Microsoft 365)", authMethod: "oauth" },
  { pattern: /microsoft\.com$/i, provider: "microsoft", displayName: "Microsoft 365", authMethod: "oauth" },
  { pattern: /hotmail\.com$/i, provider: "microsoft", displayName: "Outlook", authMethod: "oauth" },
  { pattern: /yahoo\.com$/i, provider: "yahoo", displayName: "Yahoo Mail", authMethod: "password" },
  { pattern: /yahoodns\.net$/i, provider: "yahoo", displayName: "Yahoo Mail", authMethod: "password" },
  { pattern: /icloud\.com$/i, provider: "apple", displayName: "iCloud Mail", authMethod: "password" },
  { pattern: /apple\.com$/i, provider: "apple", displayName: "iCloud Mail", authMethod: "password" },
  { pattern: /zoho\.com$/i, provider: "zoho", displayName: "Zoho Mail", authMethod: "password" },
  { pattern: /messagingengine\.com$/i, provider: "fastmail", displayName: "Fastmail", authMethod: "password" },
  { pattern: /protonmail\.ch$/i, provider: "proton", displayName: "ProtonMail", authMethod: "password" },
  { pattern: /aol\.com$/i, provider: "aol", displayName: "AOL Mail", authMethod: "password" },
];

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Detect email provider from email address.
 * Returns provider info with IMAP/SMTP settings.
 *
 * @param {string} email - Full email address (e.g. "user@example.com")
 * @returns {Promise<{detected: boolean, provider?: string, displayName?: string,
 *           authMethod?: string, imap?: object, smtp?: object,
 *           requiresAppPassword?: boolean, appPasswordHelp?: string, note?: string}>}
 */
async function detectProvider(email) {
  if (!email?.includes("@")) {
    return { detected: false };
  }

  const domain = email.split("@")[1]?.toLowerCase().trim();
  if (!domain) return { detected: false };

  // Step 1: Check presets (instant, works offline)
  const preset = _resolvePreset(domain);
  if (preset) {
    return {
      detected: true,
      method: "preset",
      domain,
      ...preset,
    };
  }

  // Step 2: DNS MX lookup (handles custom domains hosted by Google)
  const mxResult = await _lookupMX(domain);
  if (mxResult) {
    return {
      detected: true,
      method: "mx",
      domain,
      ...mxResult,
    };
  }

  // Step 3: No match — return manual setup hint
  return {
    detected: false,
    domain,
    hint: "Could not auto-detect your email provider. Please enter IMAP/SMTP settings manually.",
  };
}

/**
 * Get IMAP/SMTP settings for a known provider name
 * (Used when user selects provider manually)
 */
function getProviderSettings(providerName) {
  for (const [, preset] of Object.entries(PROVIDER_PRESETS)) {
    if (preset.provider === providerName && !preset._alias) {
      return { ...preset };
    }
  }
  return null;
}

/**
 * List all known providers (for manual selection dropdown)
 */
function listProviders() {
  const seen = new Set();
  return Object.entries(PROVIDER_PRESETS)
    .filter(([, v]) => !v._alias && !seen.has(v.provider) && seen.add(v.provider))
    .map(([domain, v]) => ({
      domain,
      provider: v.provider,
      displayName: v.displayName,
      authMethod: v.authMethod,
    }));
}

// ── Internal ──────────────────────────────────────────────────────────────────

function _resolvePreset(domain) {
  let preset = PROVIDER_PRESETS[domain];
  if (!preset) return null;

  // Resolve aliases
  while (preset._alias) {
    preset = PROVIDER_PRESETS[preset._alias];
    if (!preset) return null;
  }

  return { ...preset };
}

async function _lookupMX(domain) {
  let records;
  try {
    records = await dns.resolveMx(domain);
  } catch {
    // DNS lookup failed — try public DNS-over-HTTPS as fallback
    try {
      records = await _lookupMXviaDoH(domain);
    } catch {
      return null;
    }
  }

  if (!records || records.length === 0) return null;

  // Sort by priority (lowest = highest priority)
  records.sort((a, b) => a.priority - b.priority);
  const primaryMX = records[0].exchange.toLowerCase();

  // Match against known MX patterns
  for (const { pattern, ...providerInfo } of MX_PATTERNS) {
    if (pattern.test(primaryMX)) {
      // Get base preset for this provider (for IMAP/SMTP settings)
      const basePreset = _resolvePreset(
        Object.entries(PROVIDER_PRESETS).find(([, v]) => v.provider === providerInfo.provider && !v._alias)?.[0],
      );

      return {
        ...providerInfo,
        imap: basePreset?.imap || null,
        smtp: basePreset?.smtp || null,
        requiresAppPassword: basePreset?.requiresAppPassword || false,
        appPasswordHelp: basePreset?.appPasswordHelp || null,
        note: basePreset?.note || null,
        mxHost: primaryMX,
      };
    }
  }

  // MX record found but not a known provider — return what we know
  return {
    provider: "unknown",
    displayName: domain,
    authMethod: "password",
    mxHost: primaryMX,
    imap: null,
    smtp: null,
  };
}

/**
 * DNS-over-HTTPS fallback using Google Public DNS
 * Used when native DNS resolution fails (some environments block port 53)
 */
async function _lookupMXviaDoH(domain) {
  return new Promise((resolve, reject) => {
    const url = `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=MX`;
    // W53: no default timeout on the http client — a stalled dns.google hung the
    // await forever and blocked the whole email send path with no error surfaced.
    https
      .get(url, { timeout: 8000 }, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.Answer) {
              resolve(
                json.Answer.map((a) => {
                  const parts = a.data.split(" ");
                  return { priority: parseInt(parts[0], 10), exchange: parts[1]?.replace(/\.$/, "") };
                }).filter((r) => r.exchange),
              );
            } else {
              reject(new Error("No MX records"));
            }
          } catch {
            reject(new Error("DNS parse error"));
          }
        });
      })
      .on("error", reject);
  });
}

module.exports = { detectProvider, getProviderSettings, listProviders };
