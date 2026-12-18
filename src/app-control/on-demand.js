/**
 * on-demand.js — W4: runtime harness generation for apps the startup scan missed.
 * ─────────────────────────────────────────────────────────────────────────────
 * Gap (2026-09-25 automation stack review): use_app dead-ended twice —
 *   1. app not in the registry        -> "not found" until restart
 *   2. discovered but no executor     -> "has no executor" until restart
 * Both forced a restart to recover. This module builds and registers a harness
 * the moment it is needed.
 *
 * All dependencies are injected (maps, probes, logger) so the module is pure
 * logic — fully unit-testable without touching the filesystem or spawning
 * subprocesses. AppControlEngine wires it with real deps at runtime
 * (_ensureOnDemand).
 *
 * Negative caching: a name confirmed NOT installed is cached for the session
 * (probing costs subprocesses; garbage names must not re-probe on every call).
 * An app that exists but fails to build is NOT cached — build may succeed later.
 *
 * License: YOY Proprietary
 */

"use strict";

/**
 * @param {object} deps
 * @param {Function} deps.appExists        async (name) => appPath string | true | null
 * @param {Function} deps.buildExecutor    async (name) => executor fn | null
 * @param {Map}       deps.harnesses       appName -> executor (registry to mutate)
 * @param {Map}       deps.discovered      appName -> { appPath, method } (observability)
 * @param {Map}       [deps.methods]       appName -> control method (observability)
 * @param {Set}       [deps.notFound]      session negative cache (shared if provided)
 * @param {object}    [deps.logger]        logger with debug()
 */
function createOnDemandGenerator(deps = {}) {
  const appExists = typeof deps.appExists === "function" ? deps.appExists : async () => null;
  const buildExecutor = typeof deps.buildExecutor === "function" ? deps.buildExecutor : async () => null;
  const harnesses = deps.harnesses instanceof Map ? deps.harnesses : new Map();
  const discovered = deps.discovered instanceof Map ? deps.discovered : new Map();
  const methods = deps.methods instanceof Map ? deps.methods : null;
  const notFound = deps.notFound instanceof Set ? deps.notFound : new Set();
  const logger = deps.logger && typeof deps.logger.debug === "function" ? deps.logger : null;

  return {
    /**
     * Build + register a harness for rawName on demand.
     * @returns {Promise<string|null>} canonical app name on success, null otherwise
     */
    async generate(rawName) {
      const name = String(rawName || "").trim();
      if (!name) return null;

      // Already registered — nothing to do (idempotent).
      if (harnesses.has(name)) return name;

      // Session negative cache — confirmed not installed earlier this session.
      if (notFound.has(name.toLowerCase())) return null;

      let exists;
      try {
        exists = await appExists(name);
      } catch (_) {
        return null; // probe failure is not evidence of absence — and not cached
      }
      if (!exists) {
        notFound.add(name.toLowerCase());
        if (logger) logger.debug(`[OnDemand] "${name}" not installed — cached negative for this session`);
        return null;
      }

      // Register in `discovered` BEFORE building: the engine's builder reads
      // this map (e.g. Priority 3 open-only needs appPath from it).
      if (!discovered.has(name)) {
        discovered.set(name, {
          appPath: typeof exists === "string" ? exists : null,
          method: methods ? methods.get(name) || "on-demand" : "on-demand",
        });
      }

      let executor;
      try {
        executor = await buildExecutor(name);
      } catch (_) {
        executor = null; // build failure is transient — never cached
      }
      if (typeof executor !== "function") return null;

      harnesses.set(name, executor);
      if (logger) logger.debug(`[OnDemand] ✅ harness generated at runtime for "${name}"`);
      return name;
    },

    /** Test/ops helper: forget negative caches. */
    resetCache() {
      notFound.clear();
    },

    /** Read-only view of the negative cache (diagnostics). */
    cachedMisses() {
      return Array.from(notFound);
    },
  };
}

module.exports = { createOnDemandGenerator };
