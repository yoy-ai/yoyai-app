/**
 * app-context-store.js — Per-App Context Document Cache
 *
 * Context is platform-scoped and TTL-checked on every read. This matters for
 * app-control: stale capability documents can route an action to an old or
 * incomplete harness after an app update or a renderer restart.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");

function cacheDir() {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "yoyai", "app-contexts");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "yoyai", "app-contexts");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "yoyai", "app-contexts");
}

const CACHE_DIR = cacheDir();
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

class AppContextStore {
  constructor() {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    this._mem = new Map();
  }

  _slug(appName) {
    return String(appName || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "_");
  }

  _filePath(appName) {
    return path.join(CACHE_DIR, `${this._slug(appName)}.json`);
  }

  _isFresh(doc) {
    if (!doc || !doc.generatedAt) return false;
    const generated = Date.parse(doc.generatedAt);
    if (!Number.isFinite(generated) || Date.now() - generated >= CACHE_TTL_MS) return false;
    if (doc.source === "template" && doc.actions && typeof doc.actions === "object") {
      const hasDescriptions = Object.values(doc.actions).some(
        (a) => a && typeof a.description === "string" && a.description.length > 0,
      );
      if (!hasDescriptions) return false;
    }
    return true;
  }

  // Bounded log — single owner: non-ENOENT failures surface only under debug.
  _warn(op, err) {
    if (err && err.code !== "ENOENT" && global.YOY_DEBUG)
      console.warn(`[app-context-store] ${op} failed`, err.message || String(err));
  }

  // Single owner of the mem→disk refresh flow: has()/get() are thin views over it.
  _refresh(appName) {
    const mem = this._mem.get(appName);
    if (mem && this._isFresh(mem)) return mem;
    if (mem) this._mem.delete(appName);
    let doc = null;
    try {
      const raw = JSON.parse(fs.readFileSync(this._filePath(appName), "utf8"));
      doc = this._isFresh(raw) ? raw : null;
    } catch (err) {
      this._warn("read", err);
    }
    if (doc) this._mem.set(appName, doc);
    return doc;
  }

  has(appName) {
    return Boolean(this._refresh(appName));
  }
  get(appName) {
    return this._refresh(appName);
  }

  set(appName, doc) {
    const full = { ...doc, appName, generatedAt: new Date().toISOString() };
    this._mem.set(appName, full);
    try {
      fs.writeFileSync(this._filePath(appName), JSON.stringify(full, null, 2), "utf8");
    } catch (err) {
      if (global.YOY_DEBUG) console.warn("[app-context-store] write failed", err.message || String(err));
    }
  }

  invalidate(appName) {
    this._mem.delete(appName);
    try {
      fs.unlinkSync(this._filePath(appName));
    } catch (err) {
      this._warn("delete", err);
    }
  }

  /**
   * Action names referenced by a context document.
   */
  actionNames(doc) {
    if (!doc) return [];
    if (Array.isArray(doc.actions)) {
      return doc.actions.map((a) => (typeof a === "string" ? a : a && a.name)).filter(Boolean);
    }
    if (doc.actions && typeof doc.actions === "object") return Object.keys(doc.actions);
    return [];
  }

  /**
   * Stale-ref guard.
   *
   * The disk cache outlives an app update (CACHE_TTL_MS = 7 days), so a
   * template-sourced document can keep advertising verbs the current
   * template no longer defines - the action then routes to a harness that
   * does not exist. This reports those dead references instead of serving
   * them. Returns null when the live action set is unknown, so a document
   * we cannot re-derive is never discarded on guesswork.
   */
  findStaleRefs(doc, liveActionNames) {
    if (!doc || !Array.isArray(liveActionNames) || liveActionNames.length === 0) return null;
    const live = new Set(liveActionNames.map(String));
    const cached = this.actionNames(doc);
    if (cached.length === 0) return null;
    const missing = cached.filter((n) => !live.has(String(n)));
    const added = [...live].filter((n) => !cached.map(String).includes(n));
    return { stale: missing.length > 0, missing, added };
  }

  /**
   * Drop stale action references while keeping the rest of the document.
   */
  pruneStaleRefs(doc, liveActionNames) {
    const report = this.findStaleRefs(doc, liveActionNames);
    if (!report || !report.stale) return { doc, report };
    const live = new Set(liveActionNames.map(String));
    const next = { ...doc };
    if (Array.isArray(doc.actions)) {
      next.actions = doc.actions.filter((a) => live.has(String(typeof a === "string" ? a : a && a.name)));
    } else if (doc.actions && typeof doc.actions === "object") {
      next.actions = Object.fromEntries(Object.entries(doc.actions).filter(([n]) => live.has(String(n))));
    }
    return { doc: next, report };
  }
  formatForAI(doc) {
    if (!doc) return null;
    const lines = [
      `## ${doc.appName} — App Capabilities`,
      `Source: ${doc.source || "template"} | Method: ${doc.method || "unknown"}`,
      "",
    ];
    if (doc.actions && typeof doc.actions === "object") {
      lines.push("**Available actions:**");
      for (const [name, info] of Object.entries(doc.actions)) {
        const params = (info?.params || [])
          .map((p) => `${p.optional !== false ? "[" : ""}${p.name}${p.optional !== false ? "]" : ""}`)
          .join(", ");
        lines.push(`• **${name}**${params ? ` (${params})` : ""}`);
        if (info?.description) lines.push(`  ${info.description}`);
      }
      lines.push("");
    } else if (Array.isArray(doc.actionNames)) {
      lines.push(`**Available actions:** ${doc.actionNames.join(", ")}`, "");
    }
    if (doc.instructions) lines.push("**How to use:**", doc.instructions, "");
    if (doc.examples?.length) lines.push("**Examples:**", ...doc.examples.map((ex) => `• ${ex}`), "");
    lines.push(
      `**To execute:** \`{ "app": "${String(doc.appName || "").toLowerCase()}", "action": "<name>", ...params }\``,
    );
    return lines.join("\n");
  }

  list() {
    try {
      return fs
        .readdirSync(CACHE_DIR)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5));
    } catch (err) {
      this._warn("list", err);
      return [];
    }
  }
}

const appContextStore = new AppContextStore();
module.exports = { appContextStore };
