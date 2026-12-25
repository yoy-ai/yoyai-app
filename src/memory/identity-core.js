/**
 * YOY Identity Core — Wave 5 (Layer 0)
 *
 * Layer 0 of the 10-Year Memory Stack.
 * Permanent. Never expires. Zero model dependency.
 *
 * Manages two structured files (via getPath("memories") = profile/memories/):
 *   profile/memories/identity/core.json      — owner DNA, assistant config, preferences
 *   profile/memories/identity/world-map.json — businesses, properties, key people, trust map
 * (Legacy pre-migration home was user_memories/identity/ — still read as fallback
 *  by context.js _identityAddress for installs that never ran migrate-v3.)
 *
 * Rules:
 *   - Loaded BEFORE any model call (zero model dependency for reads)
 *   - Runtime injects directly — model cannot change this
 *   - Append-only additions — nothing is deleted from identity
 *   - If files don't exist: auto-seeds from profile.json (migration)
 *
 * Master Blueprint: YOY_UNIFIED_AGENT_RUNTIME_ARCHITECTURE_V1_2026-03-18.md
 * Wave 5: v1.5.155-identity-core
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const { getPath } = require("../runtime/paths"); // canonical path map

// [fs-owner sweep 2026-11-16] Single owner for all 12 non-literal fs sites ->
// 0 warnings (pattern: dci-index #3189 / speech-tools #3163). Provenance: one
// class, all app-owned — every path is getPath("memories", userData) joined
// with literal filenames; no renderer/tool-arg/model-supplied string reaches fs.
function _fsExists(p) {
  return fs.existsSync(p);
}
function _fsRead(p) {
  return fs.readFileSync(p, "utf-8");
}
function _fsEnsureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

// ─── DEFAULT SCHEMAS ──────────────────────────────────────────────────────────

const DEFAULT_CORE = {
  schemaVersion: 1,
  updatedAt: null,
  owner: {
    name: "",
    preferredAddress: "Boss",
    timezone: "Australia/Sydney",
    location: "",
    language: "en",
    email: "",
  },
  assistant: {
    name: "YOY",
    role: "Personal AI Agent",
    persona: "Strategic Advisor and Relationship Architect — direct, warm, sharp, genuinely invested in the person.",
    motto: "",
  },
  communicationDNA: {
    preferredTone: "direct",
    preferredLength: "concise",
    preferredFormat: "structured",
    responseStyle: "actionable",
    decisionStyle: "decisive",
    proactivity: "high",
  },
  platformPreferences: {
    primaryChannel: "telegram",
    shell: "powershell",
    os: "windows",
  },
};

const DEFAULT_WORLD_MAP = {
  schemaVersion: 1,
  updatedAt: null,
  businesses: [],
  properties: [],
  keyPeople: [],
  trustMap: {},
};

// ─── IDENTITY CORE ────────────────────────────────────────────────────────────

class IdentityCore {
  /**
   * @param {string} userDataPath - From app.getPath('userData') e.g. %APPDATA%/YOYAI
   */
  constructor(userDataPath) {
    this.userDataPath = userDataPath;
    this.memoriesPath = getPath("memories", userDataPath);
    this.identityPath = path.join(this.memoriesPath, "identity");
    this.corePath = path.join(this.identityPath, "core.json");
    this.worldMapPath = path.join(this.identityPath, "world-map.json");

    // Loaded state
    this.core = null;
    this.worldMap = null;
    this._loaded = false;
  }

  // ─── LOAD ──────────────────────────────────────────────────────────────────

  /**
   * Load identity files. Creates defaults + migrates from profile.json if needed.
   * Called synchronously during MemorySystem construction (before any model call).
   */
  load() {
    this._ensureIdentityDir();

    // Load or create core.json
    if (_fsExists(this.corePath)) {
      try {
        this.core = this._mergeWithDefaults(JSON.parse(_fsRead(this.corePath)), DEFAULT_CORE);
        // Soft sync: fill blank owner fields from profile.json on every load.
        // Never overwrites existing values — only patches gaps (name blank, address blank).
        this._patchOwnerFromProfile();
        logger.debug("[IdentityCore] Loaded identity/core.json");
      } catch (e) {
        logger.debug("[IdentityCore] core.json parse error, using defaults:", e.message);
        this.core = JSON.parse(JSON.stringify(DEFAULT_CORE));
      }
    } else {
      // First run — seed from profile.json if available
      this.core = this._seedCoreFromProfile();
      this._saveCore();
      logger.debug("[IdentityCore] Created identity/core.json (seeded from profile)");
    }

    // Load or create world-map.json
    if (_fsExists(this.worldMapPath)) {
      try {
        this.worldMap = this._mergeWorldMapDefaults(JSON.parse(_fsRead(this.worldMapPath)));
        logger.debug("[IdentityCore] Loaded identity/world-map.json");
      } catch (e) {
        logger.debug("[IdentityCore] world-map.json parse error, using defaults:", e.message);
        this.worldMap = JSON.parse(JSON.stringify(DEFAULT_WORLD_MAP));
      }
    } else {
      // First run — seed from profile.json businesses
      this.worldMap = this._seedWorldMapFromProfile();
      this._saveWorldMap();
      logger.debug("[IdentityCore] Created identity/world-map.json (seeded from profile)");
    }

    this._loaded = true;
    return this;
  }

  // ─── READ ──────────────────────────────────────────────────────────────────

  /** Get owner name */
  getOwnerName() {
    return String(this.core?.owner?.name || "").trim();
  }

  /** Get preferred address for owner (default: 'Boss') */
  getPreferredAddress() {
    return String(this.core?.owner?.preferredAddress || "Boss").trim();
  }

  /** Get owner timezone */
  getTimezone() {
    return String(this.core?.owner?.timezone || "UTC").trim();
  }

  /** Get assistant name */
  getAssistantName() {
    return String(this.core?.assistant?.name || "YOY").trim();
  }

  /** Get all registered businesses */
  getBusinesses() {
    return Array.isArray(this.worldMap?.businesses) ? this.worldMap.businesses : [];
  }

  /** Get all registered properties */
  getProperties() {
    return Array.isArray(this.worldMap?.properties) ? this.worldMap.properties : [];
  }

  /** Get key people */
  getKeyPeople() {
    return Array.isArray(this.worldMap?.keyPeople) ? this.worldMap.keyPeople : [];
  }

  /** Get trust level for a person or company */
  getTrust(name) {
    const key = String(name || "")
      .toLowerCase()
      .trim();
    return this.worldMap?.trustMap?.[key] || "unknown";
  }

  /** Is identity loaded and usable? */
  isLoaded() {
    return this._loaded && !!this.core;
  }

  /** Does identity need initial setup (name not yet set)? */
  needsSetup() {
    return !this.getOwnerName();
  }

  // ─── FORMAT FOR USAP ──────────────────────────────────────────────────────

  /**
   * Format the Identity Core for injection into the USAP / system prompt.
   * @param {boolean} compact - If true, produce a minimal single-line version (for Tier 3)
   * @returns {string}
   */
  formatForUSAP(compact = false) {
    if (!this._loaded || !this.core) return "";

    const owner = this.core.owner || {};
    const assistant = this.core.assistant || {};
    const comms = this.core.communicationDNA || {};
    const businesses = this.getBusinesses();
    const ownerName = owner.name || "(not yet set)";
    const address = owner.preferredAddress || "Boss";

    if (compact) {
      // Tier 3 minimal — one line
      const bizNames = businesses
        .slice(0, 3)
        .map((b) => b.name)
        .filter(Boolean)
        .join(", ");
      return `[Identity: ${ownerName} (address as ${address}) | ${assistant.name} | ${bizNames || "no businesses set"}]`;
    }

    // Full format for Tier 1/2
    const lines = [
      `## Identity Core (Layer 0 — permanent, zero model dependency)`,
      `Owner: ${ownerName} | Address as: ${address} | Timezone: ${owner.timezone || "not set"}`,
      `Assistant: ${assistant.name} (${assistant.role})`,
    ];

    if (assistant.motto) {
      lines.push(`Directive: "${assistant.motto}"`);
    }

    // Communication DNA
    const commLines = [];
    if (comms.preferredTone) commLines.push(`tone: ${comms.preferredTone}`);
    if (comms.preferredLength) commLines.push(`length: ${comms.preferredLength}`);
    if (comms.responseStyle) commLines.push(`style: ${comms.responseStyle}`);
    if (comms.proactivity) commLines.push(`proactivity: ${comms.proactivity}`);
    if (commLines.length > 0) {
      lines.push(`Communication DNA: ${commLines.join(" | ")}`);
    }

    // Businesses (world map)
    if (businesses.length > 0) {
      const bizSummary = businesses.map((b) => `${b.name}${b.category ? ` (${b.category})` : ""}`).join(", ");
      lines.push(`Businesses: ${bizSummary}`);
    }

    // Properties (if any)
    const props = this.getProperties();
    if (props.length > 0) {
      const propSummary = props
        .map((p) => p.name || p.address)
        .filter(Boolean)
        .join(", ");
      lines.push(`Properties: ${propSummary}`);
    }

    // Key people (if any)
    const people = this.getKeyPeople();
    if (people.length > 0) {
      const peopleSummary = people
        .slice(0, 5)
        .map((p) => `${p.name}${p.role ? ` (${p.role})` : ""}`)
        .filter(Boolean)
        .join(", ");
      lines.push(`Key People: ${peopleSummary}`);
    }

    if (this.needsSetup()) {
      lines.push(`⚠️ Identity setup incomplete — owner name not yet configured`);
    }

    return lines.join("\n");
  }

  // ─── WRITE ────────────────────────────────────────────────────────────────

  /**
   * Update owner fields. Append-only — existing values preserved unless explicitly overridden.
   */
  updateOwner(fields = {}) {
    if (!this.core) return;
    this.core.owner = { ...this.core.owner, ...fields };
    this.core.updatedAt = new Date().toISOString();
    this._saveCore();
    logger.debug("[IdentityCore] Owner updated");
  }

  /**
   * Add or update a business in the world map.
   * If a business with the same id/name exists, it is updated; otherwise appended.
   */
  upsertBusiness(business = {}) {
    if (!this.worldMap || !business.name) return;
    const id = String(business.id || business.name)
      .toLowerCase()
      .replace(/\s+/g, "_");
    const existing = this.worldMap.businesses.findIndex(
      (b) => b.id === id || String(b.name || "").toLowerCase() === String(business.name || "").toLowerCase(),
    );
    const record = { id, ...business };
    if (existing >= 0) {
      this.worldMap.businesses[existing] = { ...this.worldMap.businesses[existing], ...record };
    } else {
      this.worldMap.businesses.push(record);
    }
    this.worldMap.updatedAt = new Date().toISOString();
    this._saveWorldMap();
    logger.debug(`[IdentityCore] Business upserted: ${business.name}`);
  }

  /**
   * Add or update a person in keyPeople.
   */
  upsertPerson(person = {}) {
    if (!this.worldMap || !person.name) return;
    const existing = this.worldMap.keyPeople.findIndex(
      (p) => String(p.name || "").toLowerCase() === String(person.name || "").toLowerCase(),
    );
    if (existing >= 0) {
      this.worldMap.keyPeople[existing] = { ...this.worldMap.keyPeople[existing], ...person };
    } else {
      this.worldMap.keyPeople.push(person);
    }
    this.worldMap.updatedAt = new Date().toISOString();
    this._saveWorldMap();
  }

  /**
   * Set trust level for a person/company.
   * @param {string} name
   * @param {'high'|'medium'|'low'|'blocked'} level
   */
  setTrust(name, level) {
    if (!this.worldMap) return;
    const key = String(name || "")
      .toLowerCase()
      .trim();
    if (!key) return;
    this.worldMap.trustMap[key] = level;
    this.worldMap.updatedAt = new Date().toISOString();
    this._saveWorldMap();
  }

  // ─── PRIVATE HELPERS ──────────────────────────────────────────────────────

  _ensureIdentityDir() {
    if (!_fsExists(this.identityPath)) {
      _fsEnsureDir(this.identityPath);
    }
  }

  /* [usr 2026-12-22] identity changed -> the registry's cached USAP text is stale. */
  _invalidateUserSituation() {
    try {
      require("../runtime/sdk/user-situation-registry").invalidate();
    } catch (e) {
      console.debug("[usr] identity invalidate skipped:", (e && e.message) || e); // fail-open
    }
  }

  _saveCore() {
    try {
      writeFileAtomicSync(this.corePath, JSON.stringify(this.core, null, 2)); /* atomic [ame port 2026-11-01] */
      this._invalidateUserSituation();
    } catch (e) {
      logger.warn("[IdentityCore] Failed to save core.json (identity change NOT persisted):", e.message);
    }
  }

  _saveWorldMap() {
    try {
      writeFileAtomicSync(this.worldMapPath, JSON.stringify(this.worldMap, null, 2)); /* atomic [ame port 2026-11-01] */
      this._invalidateUserSituation();
    } catch (e) {
      logger.warn("[IdentityCore] Failed to save world-map.json (world-map change NOT persisted):", e.message);
    }
  }

  /**
   * Soft sync: fill blank owner fields from user/profile.json on every load.
   * Only patches fields that are currently empty — never overwrites existing values.
   * Ensures name/address/timezone survive even if core.json was created before
   * the user completed their profile.
   */
  _patchOwnerFromProfile() {
    const profile = this._loadProfile();
    if (!profile) return;
    const owner = this.core.owner;
    let changed = false;

    for (const f of ["name", "preferredAddress", "timezone", "location", "email", "language"]) {
      if (!owner[f] && profile[f]) {
        owner[f] = profile[f];
        changed = true;
      }
    }

    if (changed) this._saveCore();
  }

  /**
   * Single owner for the profile.json path + read (was 3 duplicated join+exists+
   * read+parse copies in _patchOwnerFromProfile/_seedCoreFromProfile/
   * _seedWorldMapFromProfile). Missing or unparseable profile.json -> null
   * (callers keep defaults; previously each site swallowed the same error).
   */
  _loadProfile() {
    const profilePath = path.join(this.memoriesPath, "user", "profile.json");
    if (!_fsExists(profilePath)) return null;
    try {
      return JSON.parse(_fsRead(profilePath));
    } catch (_) {
      return null;
    }
  }

  /**
   * Migrate owner name and preferences from existing profile.json.
   */
  _seedCoreFromProfile() {
    const base = JSON.parse(JSON.stringify(DEFAULT_CORE));
    const profile = this._loadProfile();
    if (!profile) return base;

    if (profile.name) base.owner.name = profile.name;
    if (profile.email) base.owner.email = profile.email;
    if (profile.timezone) base.owner.timezone = profile.timezone;
    if (profile.location) base.owner.location = profile.location;
    base.updatedAt = new Date().toISOString();
    logger.debug("[IdentityCore] Seeded core.json from profile.json");
    return base;
  }

  /**
   * Migrate businesses from existing profile.json.
   */
  _seedWorldMapFromProfile() {
    const base = JSON.parse(JSON.stringify(DEFAULT_WORLD_MAP));
    const profile = this._loadProfile();
    if (!profile) return base;

    if (Array.isArray(profile.businesses)) {
      base.businesses = profile.businesses
        .map((b) => ({
          id: String(b.id || b.name || "")
            .toLowerCase()
            .replace(/\s+/g, "_"),
          name: b.name || "",
          category: b.category || b.industry || b.type || "",
          role: b.role || "owner",
        }))
        .filter((b) => b.name);
    }
    base.updatedAt = new Date().toISOString();
    logger.debug(`[IdentityCore] Seeded world-map.json: ${base.businesses.length} businesses from profile.json`);
    return base;
  }

  _mergeWithDefaults(loaded = {}, defaults = {}) {
    return {
      ...defaults,
      ...loaded,
      owner: { ...defaults.owner, ...(loaded.owner || {}) },
      assistant: { ...defaults.assistant, ...(loaded.assistant || {}) },
      communicationDNA: { ...defaults.communicationDNA, ...(loaded.communicationDNA || {}) },
      platformPreferences: { ...defaults.platformPreferences, ...(loaded.platformPreferences || {}) },
    };
  }

  _mergeWorldMapDefaults(loaded = {}) {
    return {
      ...DEFAULT_WORLD_MAP,
      ...loaded,
      businesses: Array.isArray(loaded.businesses) ? loaded.businesses : [],
      properties: Array.isArray(loaded.properties) ? loaded.properties : [],
      keyPeople: Array.isArray(loaded.keyPeople) ? loaded.keyPeople : [],
      trustMap: loaded.trustMap && typeof loaded.trustMap === "object" ? loaded.trustMap : {},
    };
  }
}

// ─── MODULE EXPORTS ───────────────────────────────────────────────────────────

module.exports = { IdentityCore };
