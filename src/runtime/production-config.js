/**
 * ProductionConfig — Production hardening defaults
 *
 * Separates dev-time settings from production settings.
 * Ensures no debug info, test paths, or dev credentials leak to users.
 */

const path = require("path");
const os = require("os");

const ProductionConfig = {
  /**
   * Logging level: production = warnings + errors only (no debug spam)
   */
  logLevel: process.env.NODE_ENV === "production" ? "warn" : "debug",

  /**
   * Get data directory based on environment
   * Production uses proper app data path
   */
  getDataDir() {
    if (process.env.NODE_ENV === "production") {
      return process.env.APPDATA ? path.join(process.env.APPDATA, "yoyai") : path.join(os.homedir(), ".yoyai");
    }
    // Dev: use workspace
    return process.env.YOY_DATA_DIR || path.join(os.homedir(), ".yoyai-dev");
  },

  /**
   * Get version from package.json
   */
  getVersion() {
    try {
      return require("../../package.json").version;
    } catch {
      return "0.0.0";
    }
  },

  /**
   * Security settings
   */
  security: {
    // Dev shortcuts only allowed in non-production
    allowDevShortcuts: process.env.NODE_ENV !== "production",

    // User consent required in production
    requireUserConsent: process.env.NODE_ENV === "production",

    // Sandbox file access in production
    sandboxFileAccess: process.env.NODE_ENV === "production",

    // API key exposure
    exposeApiKeys: process.env.NODE_ENV !== "production",
  },

  /**
   * Mask API key for logging
   * @param {string} key - API key to mask
   * @returns {string} Masked key
   */
  maskApiKey(key) {
    if (!key || key.length < 10) return "***";
    return key.substring(0, 6) + "..." + key.substring(key.length - 4);
  },

  /**
   * Get environment info (sanitized for production)
   */
  getEnvironmentInfo() {
    if (process.env.NODE_ENV === "production") {
      return {
        environment: "production",
        version: this.getVersion(),
        platform: process.platform,
        nodeVersion: process.version,
      };
    }

    return {
      environment: process.env.NODE_ENV || "development",
      version: this.getVersion(),
      platform: process.platform,
      nodeVersion: process.version,
      dataDir: this.getDataDir(),
    };
  },

  /**
   * Check if running in production
   */
  isProduction() {
    return process.env.NODE_ENV === "production";
  },

  /**
   * Get feature flags based on environment
   */
  features: {
    // Enable detailed logging in development only
    verboseLogging: process.env.NODE_ENV !== "production",

    // Enable debug endpoints in development only
    debugEndpoints: process.env.NODE_ENV !== "production",

    // Enable crash reporting
    crashReporting: process.env.NODE_ENV === "production",

    // Enable telemetry
    telemetry: process.env.NODE_ENV === "production",

    // Enable auto-updates
    autoUpdate: process.env.NODE_ENV === "production",
  },

  /**
   * Rate limiting configuration
   */
  rateLimits: {
    // Stricter limits in production
    maxRequestsPerMinute: process.env.NODE_ENV === "production" ? 60 : 120,
    maxTokensPerDay: process.env.NODE_ENV === "production" ? 1000000 : 5000000,
  },

  /**
   * Cache configuration
   */
  cache: {
    // Shorter TTL in production
    ttl: process.env.NODE_ENV === "production" ? 3600 : 300,
    maxSize: process.env.NODE_ENV === "production" ? 100 : 500,
  },
};

module.exports = ProductionConfig;
