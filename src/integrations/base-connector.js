// ============================================
// YOYAI Integration Base Connector
// Template for ALL external integrations
// Every connector extends this class
// ============================================

const path = require("path");
const https = require("https");
const logger = require("../runtime/logger.js");
const boundary = require("../runtime/util/boundary-fs");
const { getPath, getDataDir } = require("../runtime/paths");

// safeStorage encryption (Electron) with graceful fallback
let _safeStorage = null;
try {
  _safeStorage = require("electron").safeStorage;
} catch (e) {
  // Bounded trail (once per process, at module load): without this the only
  // observable effect of a missing safeStorage was _encrypt() silently
  // downgrading every connector secret to plaintext JSON — an invisible
  // downgrade. No behaviour change: _encrypt() still falls back as before.
  logger.warn("[base-connector] safeStorage unavailable — connector secrets stored unencrypted: " + e.message);
}

function _encrypt(data) {
  const json = JSON.stringify(data);
  if (_safeStorage?.isEncryptionAvailable()) {
    return { encrypted: true, payload: _safeStorage.encryptString(json).toString("base64") };
  }
  return { encrypted: false, payload: json };
}

function _decrypt(blob) {
  if (!blob?.payload) return null;
  // W58: persisted credentials are external input (older builds stored plain
  // JSON; a partial write or a keychain reset leaves a truncated payload).
  // A throw here aborted BaseConnector construction and took down EVERY
  // integration in the app instead of reporting the one bad credential.
  try {
    if (blob.encrypted && _safeStorage?.isEncryptionAvailable()) {
      return JSON.parse(_safeStorage.decryptString(Buffer.from(blob.payload, "base64")));
    }
    return JSON.parse(blob.payload);
  } catch (e) {
    logger.warn(`[base-connector] Stored credentials unreadable (corrupt payload): ${e.message}`);
    return null;
  }
}

// ── Single owner: connector error-envelope flattening (debt row 9.0, beat 0708) ──
// Six hand-copies of `json.message || json.error?.message || ` + HTTP fallback had
// drifted apart (airtable/zendesk error-first, hubspot/salesforce message-first,
// shopify errors-first, homeassistant inline) — and this file's own default returned
// the RAW json.error object, the exact `[object Object]` class row 27.0 (PR #4287)
// killed in the provider lane. Precedence stays per-connector DATA at each call
// site; the bounded, never-[Object] rendering mechanism lives here exactly once.
function _envelopeValue(v) {
  let s;
  if (typeof v === "string") s = v.trim();
  else if (v == null) return null;
  else {
    try {
      s = JSON.stringify(v);
    } catch {
      return null;
    }
  }
  if (!s || !s.length) return null;
  return s.length > 200 ? s.slice(0, 200) + "..." : s;
}

function errorOfEnvelope(...keys) {
  return (json, statusCode) => {
    for (const key of keys) {
      const v = key.split(".").reduce((o, p) => (o == null ? undefined : o[p]), json);
      const rendered = _envelopeValue(v);
      if (rendered) return rendered;
    }
    return `HTTP ${statusCode}`;
  };
}

class BaseConnector {
  static errorOfEnvelope = errorOfEnvelope; // single shared owner — see module-scope definition
  /**
   * @param {string} id - Unique integration ID (e.g., 'gmail', 'stripe', 'xero')
   * @param {object} options
   * @param {string} options.name - Display name (e.g., 'Gmail')
   * @param {string} options.category - Category: 'business', 'finance', 'ecommerce', 'social', 'devops', 'apps'
   * @param {string} options.authType - 'apikey', 'oauth2', 'token', 'smtp'
   * @param {string} options.description - What this integration does
   * @param {Array} options.requiredFields - Fields needed for setup [{key, label, type, placeholder, help}]
   * @param {Array} options.tools - AI tools this integration exposes
   */
  constructor(id, options = {}) {
    this.id = id;
    this.name = options.name || id;
    this.category = options.category || "apps";
    this.authType = options.authType || "apikey";
    this.description = options.description || "";
    this.requiredFields = options.requiredFields || [];
    this.toolDefinitions = options.tools || [];

    this.dataDir = getDataDir(); // Per-instance canonical path
    this.credentials = null;
    this.connected = false;
  }

  // ============================================
  // CREDENTIAL MANAGEMENT
  // ============================================

  // ONE owner for the credential path (was hand-rolled in all 3 methods below).
  _credentialPath() {
    const id = String(this.id ?? "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.includes("..")) {
      throw new Error(`[${this.name}] Refusing unsafe integration id: ${JSON.stringify(this.id)}`);
    }
    return path.join(getPath("integrations", this.dataDir), `${id}.json`);
  }

  loadCredentials() {
    try {
      const raw = JSON.parse(boundary.read(this._credentialPath(), "utf8"));
      const data = raw.payload ? _decrypt(raw) : raw;
      this.credentials = data.credentials || null;
      this.connected = data.connected || false;
      return this.credentials;
    } catch (e) {
      if (e.code !== "ENOENT") logger.warn(`[${this.name}] Failed to load credentials: ${e.message}`);
      return null;
    }
  }

  saveCredentials(credentials) {
    try {
      const credPath = this._credentialPath();
      boundary.mkdirp(path.dirname(credPath));
      const blob = _encrypt({
        id: this.id,
        name: this.name,
        credentials,
        connected: true,
        updatedAt: new Date().toISOString(),
      });
      boundary.write(credPath, JSON.stringify(blob, null, 2));
      this.credentials = credentials;
      this.connected = true;
      logger.debug(`[${this.name}] Credentials saved`);
      return true;
    } catch (e) {
      logger.warn(`[${this.name}] Failed to save credentials: ${e.message}`);
      return false;
    }
  }

  disconnect() {
    try {
      boundary.rm(this._credentialPath(), { force: true });
      this.credentials = null;
      this.connected = false;
      logger.debug(`[${this.name}] Disconnected`);
      return true;
    } catch (e) {
      logger.warn(`[${this.name}] Disconnect error: ${e.message}`);
      return false;
    }
  }

  // ============================================
  // CONNECTION TESTING (override in subclass)
  // ============================================

  /**
   * Test if current credentials work.
   * @returns {Promise<{success: boolean, message: string}>}
   */
  async testConnection() {
    return { success: false, message: "testConnection() not implemented" };
  }

  // ============================================
  // AI TOOL INTERFACE
  // ============================================

  /**
   * Get tools in OpenAI function-calling format.
   * Only returns tools if connected.
   */
  getTools() {
    if (!this.connected) return [];

    return this.toolDefinitions.map((tool) => ({
      type: "function",
      function: {
        name: `${this.id}_${tool.name}`,
        description: `[${this.name}] ${tool.description}`,
        parameters: tool.parameters || { type: "object", properties: {}, required: [] },
      },
    }));
  }

  /**
   * Get system prompt addition describing this integration's capabilities.
   */
  getSystemPrompt() {
    if (!this.connected) return "";
    const toolNames = this.toolDefinitions.map((t) => `${this.id}_${t.name}`).join(", ");
    return `\n[${this.name} Integration - CONNECTED] Tools: ${toolNames}. ${this.description}`;
  }

  /**
   * Execute an AI tool call.
   * @param {string} toolName - Tool name WITHOUT the integration prefix
   * @param {object} args - Arguments from AI
   * @returns {Promise<object>}
   */
  // Single owner for the HTTPS JSON request/response transport. Connectors keep
  // their own `options` (host, path, headers) and their own error wording; the
  // body drain, JSON parse, >=400 rejection, timeout+destroy and the conditional
  // write all lived hand-copied in every connector, and had begun to drift.
  _requestJson(
    options,
    {
      payload = "",
      timeoutMs = 15000,
      invalidMsg = "Invalid API response",
      timeoutMsg = "API timeout",
      errorOf = errorOfEnvelope("message", "error", "error.message"),
    } = {},
  ) {
    return new Promise((resolve, reject) => {
      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (res.statusCode >= 400) {
              reject(new Error(errorOf(json, res.statusCode)));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error(invalidMsg));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        reject(new Error(timeoutMsg));
      });

      if (payload && options.method !== "GET") req.write(payload);
      req.end();
    });
  }

  /**
   * OAuth2 "Bearer + JSON" transport owner. Microsoft Calendar and YouTube each
   * hand-inlined this block identically except host/path-prefix/messages, which
   * is exactly how the two copies drift apart.
   * W58: 204 must resolve {} (Graph returns it for accept/decline) and 401/403
   * need connector-specific remediation text, not the generic `HTTP <code>`.
   */
  _requestBearerJson(
    { hostname, pathPrefix = "", errorPrefix, unauthorizedMsg, forbiddenMsg, invalidMsg, timeoutMsg },
    method,
    path,
    body = null,
  ) {
    const post = body ? JSON.stringify(body) : "";
    const options = {
      hostname,
      port: 443,
      path: `${pathPrefix}${path}`,
      method,
      headers: {
        Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "YOY-AI/1.0",
      },
    };
    return new Promise((resolve, reject) => {
      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error(unauthorizedMsg));
            if (res.statusCode === 403) return reject(new Error(forbiddenMsg));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `${errorPrefix}${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error(invalidMsg));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error(timeoutMsg));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async executeTool(toolName, args) {
    if (!this.connected) {
      return { error: `${this.name} is not connected. Please set up the integration first.` };
    }
    this.loadCredentials(); // Always reload fresh
    if (!this.credentials) {
      return { error: `${this.name} credentials not found.` };
    }
    // Subclass implements specific tool logic
    return { error: `Tool "${toolName}" not implemented in ${this.name} connector.` };
  }

  // ============================================
  // INFO (for UI)
  // ============================================

  /** Get integration info for UI display */
  getInfo() {
    return {
      id: this.id,
      name: this.name,
      category: this.category,
      authType: this.authType,
      description: this.description,
      requiredFields: this.requiredFields,
      connected: this.connected,
      toolCount: this.toolDefinitions.length,
    };
  }
}

module.exports = BaseConnector;
