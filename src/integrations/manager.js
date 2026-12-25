// ============================================
// YOYAI Integration Manager
// Loads all connectors, manages connections,
// exposes tools to AI, handles IPC
// ============================================

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { tryRequireResult } = require("../runtime/util/optional-module");
const { listCapabilityDescriptors } = require("./registry/catalog");
const { resolveIntegrationDescriptor, resolveAllIntegrationDescriptors } = require("./registry/resolver");

const CONNECTOR_REGISTRY = [
  { id: "gmail", name: "Gmail", modulePath: "./connectors/gmail" },
  { id: "imap", name: "Email (IMAP)", modulePath: "./connectors/imap" },
  { id: "icloud", name: "iCloud (Mail + Calendar)", modulePath: "./connectors/icloud" },
  { id: "stripe", name: "Stripe", modulePath: "./connectors/stripe" },
  { id: "google-calendar", name: "Google Calendar", modulePath: "./connectors/google-calendar" },
  { id: "caldav", name: "Calendar (CalDAV)", modulePath: "./connectors/caldav" },
  { id: "google-drive", name: "Google Drive", modulePath: "./connectors/google-drive" },
  { id: "onedrive", name: "OneDrive", modulePath: "./connectors/onedrive" },
  { id: "icloud-drive", name: "iCloud Drive", modulePath: "./connectors/icloud-drive" },
  { id: "google-tasks", name: "Google Tasks", modulePath: "./connectors/google-tasks" },
  { id: "ticktick", name: "TickTick", modulePath: "./connectors/ticktick" },
  { id: "microsoft-todo", name: "Microsoft To Do", modulePath: "./connectors/microsoft-todo" },
  { id: "xero", name: "Xero", modulePath: "./connectors/xero" },
  { id: "hubspot", name: "HubSpot", modulePath: "./connectors/hubspot" },
  { id: "notion", name: "Notion", modulePath: "./connectors/notion" },
  { id: "mailchimp", name: "Mailchimp", modulePath: "./connectors/mailchimp" },
  { id: "todoist", name: "Todoist", modulePath: "./connectors/todoist" },
  { id: "shopify", name: "Shopify", modulePath: "./connectors/shopify" },
  { id: "github", name: "GitHub", modulePath: "./connectors/github" },
  { id: "slack", name: "Slack", modulePath: "./connectors/slack" },
  { id: "openweathermap", name: "OpenWeatherMap", modulePath: "./connectors/openweathermap" },
  { id: "newsapi", name: "NewsAPI", modulePath: "./connectors/newsapi" },
  { id: "trello", name: "Trello", modulePath: "./connectors/trello" },
  { id: "asana", name: "Asana", modulePath: "./connectors/asana" },
  { id: "quickbooks", name: "QuickBooks", modulePath: "./connectors/quickbooks" },
  { id: "jira", name: "Jira", modulePath: "./connectors/jira" },
  { id: "discord-bot", name: "Discord Bot", modulePath: "./connectors/discord-bot" },
  { id: "salesforce", name: "Salesforce", modulePath: "./connectors/salesforce" },
  { id: "airtable", name: "Airtable", modulePath: "./connectors/airtable" },
  { id: "calendly", name: "Calendly", modulePath: "./connectors/calendly" },
  { id: "zoom", name: "Zoom", modulePath: "./connectors/zoom" },
  { id: "dropbox", name: "Dropbox", modulePath: "./connectors/dropbox" },
  { id: "microsoft365", name: "Microsoft 365", modulePath: "./connectors/microsoft365" },
  { id: "linkedin", name: "LinkedIn", modulePath: "./connectors/linkedin" },
  { id: "paypal", name: "PayPal", modulePath: "./connectors/paypal" },
  { id: "google-sheets", name: "Google Sheets", modulePath: "./connectors/google-sheets" },
  { id: "myob", name: "MYOB", modulePath: "./connectors/myob" },
  { id: "pipedrive", name: "Pipedrive", modulePath: "./connectors/pipedrive" },
  { id: "zendesk", name: "Zendesk", modulePath: "./connectors/zendesk" },
  { id: "clickup", name: "ClickUp", modulePath: "./connectors/clickup" },
  { id: "monday", name: "Monday.com", modulePath: "./connectors/monday" },
  { id: "twilio", name: "Twilio", modulePath: "./connectors/twilio" },
  { id: "homeassistant", name: "Home Assistant", modulePath: "./connectors/homeassistant" },
  { id: "woocommerce", name: "WooCommerce", modulePath: "./connectors/woocommerce" },
  { id: "autocad", name: "AutoCAD", modulePath: "./connectors/autocad" },
  { id: "revit", name: "Autodesk Revit", modulePath: "./connectors/revit" },
  { id: "archicad", name: "ArchiCAD", modulePath: "./connectors/archicad" },
  { id: "ms-office-native", name: "MS Office (Native)", modulePath: "./connectors/ms-office-native" },
  { id: "ms-project", name: "MS Project", modulePath: "./connectors/ms-project" },
  { id: "figma", name: "Figma", modulePath: "./connectors/figma" },
  { id: "gitlab", name: "GitLab", modulePath: "./connectors/gitlab" },
  { id: "sentry", name: "Sentry", modulePath: "./connectors/sentry" },
  { id: "klaviyo", name: "Klaviyo", modulePath: "./connectors/klaviyo" },
  { id: "intercom", name: "Intercom", modulePath: "./connectors/intercom" },
  { id: "photoshop", name: "Adobe Photoshop", modulePath: "./connectors/photoshop" },
  { id: "illustrator", name: "Adobe Illustrator", modulePath: "./connectors/illustrator" },
  { id: "linear", name: "Linear", modulePath: "./connectors/linear" },
  { id: "basecamp", name: "Basecamp", modulePath: "./connectors/basecamp" },
  { id: "freshdesk", name: "Freshdesk", modulePath: "./connectors/freshdesk" },
  { id: "meta-ads", name: "Meta Ads", modulePath: "./connectors/meta-ads" },
  { id: "premiere-pro", name: "Adobe Premiere Pro", modulePath: "./connectors/premiere-pro" },
  { id: "google-ads", name: "Google Ads", modulePath: "./connectors/google-ads" },
  { id: "linkedin-ads", name: "LinkedIn Ads", modulePath: "./connectors/linkedin-ads" },
  { id: "tiktok-ads", name: "TikTok Ads", modulePath: "./connectors/tiktok-ads" },
  { id: "bigcommerce", name: "BigCommerce", modulePath: "./connectors/bigcommerce" },
  { id: "etsy", name: "Etsy", modulePath: "./connectors/etsy" },
  { id: "acuity", name: "Acuity Scheduling", modulePath: "./connectors/acuity" },
  { id: "blender", name: "Blender", modulePath: "./connectors/blender" },
  { id: "canva", name: "Canva", modulePath: "./connectors/canva" },
  { id: "copper", name: "Copper CRM", modulePath: "./connectors/copper" },
  { id: "zoho-crm", name: "Zoho CRM", modulePath: "./connectors/zoho-crm" },
  { id: "wordpress", name: "WordPress", modulePath: "./connectors/wordpress" },
  { id: "typeform", name: "Typeform", modulePath: "./connectors/typeform" },
  { id: "webflow", name: "Webflow", modulePath: "./connectors/webflow" },
  { id: "buffer", name: "Buffer", modulePath: "./connectors/buffer" },
  { id: "google-analytics", name: "Google Analytics", modulePath: "./connectors/google-analytics" },
  { id: "youtube", name: "YouTube", modulePath: "./connectors/youtube" },
  { id: "activecampaign", name: "ActiveCampaign", modulePath: "./connectors/activecampaign" },
  { id: "convertkit", name: "ConvertKit", modulePath: "./connectors/convertkit" },
  { id: "square", name: "Square", modulePath: "./connectors/square" },
  { id: "miro", name: "Miro", modulePath: "./connectors/miro" },
  { id: "loom", name: "Loom", modulePath: "./connectors/loom" },
  { id: "whatsapp", name: "WhatsApp Business", modulePath: "./connectors/whatsapp" },
  { id: "beehiiv", name: "Beehiiv", modulePath: "./connectors/beehiiv" },
  { id: "squarespace", name: "Squarespace", modulePath: "./connectors/squarespace" },
  { id: "twitter", name: "Twitter / X", modulePath: "./connectors/twitter" },
  { id: "instagram", name: "Instagram", modulePath: "./connectors/instagram" },
  { id: "telegram-bot", name: "Telegram Bot", modulePath: "./connectors/telegram-bot" },
  { id: "sendgrid", name: "SendGrid", modulePath: "./connectors/sendgrid" },
  { id: "chargebee", name: "Chargebee", modulePath: "./connectors/chargebee" },
  { id: "spotify", name: "Spotify", modulePath: "./connectors/spotify" },
  { id: "aws-s3", name: "AWS S3", modulePath: "./connectors/aws-s3" },
  { id: "firebase", name: "Firebase", modulePath: "./connectors/firebase" },
  { id: "vercel", name: "Vercel", modulePath: "./connectors/vercel" },
  { id: "cloudflare", name: "Cloudflare", modulePath: "./connectors/cloudflare" },
  { id: "elevenlabs", name: "ElevenLabs", modulePath: "./connectors/elevenlabs" },
  { id: "replicate", name: "Replicate", modulePath: "./connectors/replicate" },
  { id: "supabase", name: "Supabase", modulePath: "./connectors/supabase" },
  { id: "reddit", name: "Reddit", modulePath: "./connectors/reddit" },
  { id: "pinterest", name: "Pinterest", modulePath: "./connectors/pinterest" },
  { id: "substack", name: "Substack", modulePath: "./connectors/substack" },
  { id: "netlify", name: "Netlify", modulePath: "./connectors/netlify" },
  { id: "posthog", name: "PostHog", modulePath: "./connectors/posthog" },
  { id: "openai-direct", name: "OpenAI", modulePath: "./connectors/openai-direct" },
  { id: "mixpanel", name: "Mixpanel", modulePath: "./connectors/mixpanel" },
  { id: "amplitude", name: "Amplitude", modulePath: "./connectors/amplitude" },
  { id: "teams", name: "Microsoft Teams", modulePath: "./connectors/teams" },
  { id: "zapier", name: "Zapier", modulePath: "./connectors/zapier" },
  { id: "make", name: "Make.com", modulePath: "./connectors/make" },
  { id: "pagerduty", name: "PagerDuty", modulePath: "./connectors/pagerduty" },
  { id: "n8n", name: "n8n", modulePath: "./connectors/n8n" },
  { id: "twitch", name: "Twitch", modulePath: "./connectors/twitch" },
  { id: "anthropic", name: "Anthropic (Claude)", modulePath: "./connectors/anthropic" },
  { id: "github-actions", name: "GitHub Actions", modulePath: "./connectors/github-actions" },
  { id: "google-workspace", name: "Google Workspace", modulePath: "./connectors/google-workspace" },
  { id: "docusign", name: "DocuSign", modulePath: "./connectors/docusign" },
  { id: "bigquery", name: "Google BigQuery", modulePath: "./connectors/bigquery" },
  { id: "brevo", name: "Brevo", modulePath: "./connectors/brevo" },
  { id: "google-forms", name: "Google Forms", modulePath: "./connectors/google-forms" },
  { id: "wix", name: "Wix", modulePath: "./connectors/wix" },
  { id: "onesignal", name: "OneSignal", modulePath: "./connectors/onesignal" },
  { id: "microsoft-calendar", name: "Microsoft Calendar", modulePath: "./connectors/microsoft-calendar" },
  { id: "datadog", name: "Datadog", modulePath: "./connectors/datadog" },
  { id: "freshsales", name: "Freshsales", modulePath: "./connectors/freshsales" },
  { id: "coinbase", name: "Coinbase", modulePath: "./connectors/coinbase" },
  { id: "smartsheet", name: "Smartsheet", modulePath: "./connectors/smartsheet" },
  { id: "segment", name: "Segment", modulePath: "./connectors/segment" },
  { id: "okta", name: "Okta", modulePath: "./connectors/okta" },
  { id: "aws-lambda", name: "AWS Lambda", modulePath: "./connectors/aws-lambda" },
  { id: "surveymonkey", name: "SurveyMonkey", modulePath: "./connectors/surveymonkey" },
  { id: "mailgun", name: "Mailgun", modulePath: "./connectors/mailgun" },
  { id: "apollo", name: "Apollo", modulePath: "./connectors/apollo" },
  { id: "gusto", name: "Gusto", modulePath: "./connectors/gusto" },
  { id: "hotjar", name: "Hotjar", modulePath: "./connectors/hotjar" },
  { id: "ringcentral", name: "RingCentral", modulePath: "./connectors/ringcentral" },
  { id: "snowflake", name: "Snowflake", modulePath: "./connectors/snowflake" },
  { id: "freshbooks", name: "FreshBooks", modulePath: "./connectors/freshbooks" },
  { id: "procore", name: "Procore", modulePath: "./connectors/procore" },
  { id: "sketchup", name: "SketchUp", modulePath: "./connectors/sketchup" },
  { id: "vectorworks", name: "Vectorworks", modulePath: "./connectors/vectorworks" },
];

class IntegrationManager {
  constructor(options = {}) {
    this.connectors = new Map(); // id → connector instance
    this.dataDir = options.dataDir || path.join(process.env.APPDATA || ".", "yoyai");
    this.configLoader = typeof options.loadConfig === "function" ? options.loadConfig : null;
    this._loadedConnectorIds = new Set();
    this._allRegistered = false;
    this._calendarSync = null;
  }

  /** Register a connector */
  register(connector) {
    if (!connector?.id) return null;
    if (this.connectors.has(connector.id)) {
      return this.connectors.get(connector.id);
    }
    this.connectors.set(connector.id, connector);
    this._loadedConnectorIds.add(connector.id);
    this._wireCalendarSync(connector);
    connector.loadCredentials(); // Auto-load saved state
    logger.debug(
      `[Integrations] Registered: ${connector.name} (${connector.connected ? "✅ connected" : "⚙️ not configured"})`,
    );
    return connector;
  }

  getConfiguredIntegrationIds() {
    if (!this.configLoader) return [];
    try {
      const config = this.configLoader() || {};
      const integrations = config.integrations || config.connectors || {};

      if (Array.isArray(integrations)) {
        return integrations.filter((item) => item?.id && item.enabled !== false).map((item) => String(item.id));
      }

      return Object.entries(integrations)
        .filter(([_, value]) => value && value.enabled !== false)
        .map(([id]) => String(id));
    } catch (e) {
      logger.debug("[Integrations] Config read failed, defaulting to zero eager integrations:", e.message);
      return [];
    }
  }

  loadConnector(id) {
    if (!id) return null;
    if (this.connectors.has(id)) return this.connectors.get(id);

    const descriptor = CONNECTOR_REGISTRY.find((item) => item.id === id);
    if (!descriptor) {
      logger.debug(`[Integrations] Unknown connector requested: ${id}`);
      return null;
    }

    // Connector modules come from CONNECTOR_REGISTRY (an internal constant list), but loading one can still fail —
    // the owner returns the error so this log keeps naming the connector.
    // descriptor.modulePath is written relative to THIS file ("./connectors/…"). tryRequireResult() calls require()
    // from inside runtime/util/optional-module.js, so a bare relative specifier resolves against that directory
    // (src/runtime/util/connectors/…) and misses every time. Resolve against manager.js's own dir first.
    const _loaded = tryRequireResult(path.resolve(__dirname, descriptor.modulePath));
    if (!_loaded.ok) {
      console.error(`[Integrations] Failed to load ${descriptor.name}:`, _loaded.error && _loaded.error.message);
      return null;
    }
    try {
      return this.register(new _loaded.module());
    } catch (e) {
      console.error(`[Integrations] Failed to construct ${descriptor.name}:`, e.message);
      return null;
    }
  }

  /** Load only configured connectors at startup */
  loadConfigured() {
    const configuredIds = this.getConfiguredIntegrationIds();
    if (!configuredIds.length) {
      logger.debug("[Integrations] No configured integrations found - skipping eager connector load");
    } else {
      for (const id of configuredIds) {
        this.loadConnector(id);
      }

      logger.debug(
        `[Integrations] ${this.connectors.size} configured integrations loaded, ${this.getConnectedCount()} connected`,
      );
    }

    this._loadConnectedFromDisk();
  }

  /**
   * 2026-12-21 — G4: a connector connected via Settings keeps a credential file
   * (integrations/<id>.json, connected:true) but nothing writes the id into
   * config.integrations. loadConfigured() only loads ids listed in config, so
   * after a restart those connectors never load — and getSDKTools() (which
   * iterates this.connectors) never surfaces their tools to the LLM.
   * Load any connector that has a saved credential file on disk.
   */
  _loadConnectedFromDisk() {
    try {
      const { getPath } = require("../runtime/paths");
      const dir = getPath("integrations", this.dataDir);
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -5);
        if (!this.connectors.has(id)) this.loadConnector(id);
      }
    } catch (e) {
      logger.debug("[Integrations] connected-from-disk scan skipped:", e.message);
    }
  }

  /** Load all built-in connectors */
  loadAll() {
    try {
      for (const descriptor of CONNECTOR_REGISTRY) {
        this.loadConnector(descriptor.id);
      }
      this._allRegistered = true;
      logger.debug(`[Integrations] ${this.connectors.size} integrations loaded, ${this.getConnectedCount()} connected`);
    } catch (e) {
      console.error("[Integrations] Load error:", e.message);
    }
  }

  /** Get count of connected integrations */
  getConnectedCount() {
    let count = 0;
    for (const c of this.connectors.values()) {
      if (c.connected) count++;
    }
    return count;
  }

  // ============================================
  // AI TOOL INTERFACE
  // ============================================

  /** Get ALL tools from ALL connected integrations (OpenAI format) */
  getAllTools() {
    const tools = [];
    for (const connector of this.connectors.values()) {
      tools.push(...connector.getTools());
    }
    return tools;
  }

  /** Get ids of all currently connected integrations */
  getConnectedIds() {
    const ids = [];
    for (const [id, connector] of this.connectors.entries()) {
      if (connector.connected) ids.push(id);
    }
    return ids;
  }

  /**
   * Get AI SDK v6 format tools for specific connected connectors.
   * Used by ConnectorSpecialist to load scoped tools on-demand.
   *
   * @param {string[]} [connectorIds] — limit to these ids (omit = all connected)
   * @returns {object}                — AI SDK v6 tool set { toolName: { description, inputSchema, execute } }
   */
  getSDKTools(connectorIds = null) {
    try {
      const { convertAllConnectedTools } = require("./sdk-tools-converter");
      return convertAllConnectedTools(this, connectorIds);
    } catch (e) {
      logger.debug("[Integrations] getSDKTools error (non-fatal):", e.message);
      return {};
    }
  }

  /** Get a single loaded connector by id (lazy-loads if not yet loaded) */
  getConnector(id) {
    return this.connectors.get(id) || this.loadConnector(id);
  }

  /**
   * Hand a Calendar/Drive connector the lazy provider that returns the shared
   * incremental sync engine (used for cache-first reads).
   */
  _wireCalendarSync(connector) {
    const id = String((connector && connector.id) || "");
    if (id !== "gcalendar" && id !== "google-calendar" && id !== "google-drive") return;
    if (typeof connector.calendarSyncProvider === "function") return;
    connector.calendarSyncProvider = () => this.getCalendarSync();
  }

  /**
   * Lazily build the shared Calendar/Drive incremental sync engine.
   * Refs come from already-registered instances (never force-loads a connector).
   * @returns {object|null} CalendarDriveSync instance, or null when unavailable
   */
  getCalendarSync() {
    try {
      const { CalendarDriveSync } = require("../calendar/calendar-drive-sync");
      const calendar = this.connectors.get("gcalendar") || this.connectors.get("google-calendar") || null;
      const drive = this.connectors.get("google-drive") || null;
      if (!this._calendarSync) {
        this._calendarSync = new CalendarDriveSync({ dataDir: this.dataDir, calendar, drive });
      } else {
        if (calendar) this._calendarSync.calendar = calendar;
        if (drive) this._calendarSync.drive = drive;
      }
      return this._calendarSync;
    } catch (e) {
      logger.debug("[Integrations] calendar sync engine unavailable:", e.message);
      return null;
    }
  }

  /** Get combined system prompt for all connected integrations */
  getSystemPrompt() {
    const parts = [];
    for (const connector of this.connectors.values()) {
      const prompt = connector.getSystemPrompt();
      if (prompt) parts.push(prompt);
    }
    if (parts.length === 0) return "";
    return "\n\n--- CONNECTED INTEGRATIONS ---" + parts.join("");
  }

  /** Execute a tool call — routes to correct connector */
  async executeTool(fullToolName, args) {
    // Tool names use __ separator: integrationId__toolName (e.g., google-calendar__list_events)
    const sep = fullToolName.indexOf("__");
    if (sep === -1) {
      return { error: `Invalid integration tool name: ${fullToolName}` };
    }

    const integrationId = fullToolName.substring(0, sep);
    const toolName = fullToolName.substring(sep + 2);

    const connector = this.connectors.get(integrationId) || this.loadConnector(integrationId);
    if (!connector) {
      return { error: `Integration "${integrationId}" not found.` };
    }

    return await connector.executeTool(toolName, args);
  }

  // ============================================
  // UI / IPC INTERFACE
  // ============================================

  /** Get all integrations info for UI */
  getAllInfo() {
    const list = [];
    const seen = new Set();
    for (const connector of this.connectors.values()) {
      list.push(connector.getInfo());
      seen.add(connector.id);
    }
    for (const descriptor of CONNECTOR_REGISTRY) {
      if (seen.has(descriptor.id)) continue;
      const connector = this.loadConnector(descriptor.id);
      if (connector) {
        list.push(connector.getInfo());
        seen.add(connector.id);
      }
    }
    return list;
  }

  /** Get curated Wave 1 capability catalog for product/UI use */
  getCapabilityCatalog() {
    return listCapabilityDescriptors();
  }

  /** Get one resolved capability descriptor merged with live connector state */
  getResolvedCapability(id) {
    return resolveIntegrationDescriptor(id, this);
  }

  /** Get all resolved capability descriptors merged with live connector state */
  getResolvedCapabilities() {
    return resolveAllIntegrationDescriptors(this);
  }

  /** Setup/connect an integration with credentials */
  async setupIntegration(id, credentials) {
    const connector = this.connectors.get(id) || this.loadConnector(id);
    if (!connector) {
      return { success: false, error: `Integration "${id}" not found.` };
    }

    // Save credentials first
    connector.saveCredentials(credentials);

    // Test connection
    const test = await connector.testConnection();
    if (!test.success) {
      connector.disconnect(); // Remove bad credentials
      return { success: false, error: test.message };
    }

    return { success: true, message: `${connector.name} connected successfully!` };
  }

  /** Disconnect an integration */
  disconnectIntegration(id) {
    const connector = this.connectors.get(id) || this.loadConnector(id);
    if (!connector) return { success: false, error: "Not found" };
    connector.disconnect();
    return { success: true, message: `${connector.name} disconnected.` };
  }

  /** Test an integration's connection */
  async testIntegration(id) {
    const connector = this.connectors.get(id) || this.loadConnector(id);
    if (!connector) return { success: false, error: "Not found" };
    if (!connector.connected) return { success: false, error: "Not configured" };
    return await connector.testConnection();
  }
}

module.exports = IntegrationManager;
