/**
 * working-memory.js — working-memory + compat-adapter methods for DCIPureMemory.
 *
 * Extracted BYTE-VERBATIM from src/memory-dci-pure/index.js
 * (AME monster-clearance fire f318). Provenance:
 *   source : index.js lines 693-826
 *   sha256 : 75f70d7e0c87909d57f60906f625f09863696afc1fed30fade243b817ee067c4
 *
 * Methods keep their original prototype semantics; install() copies the
 * descriptors onto DCIPureMemory.prototype so all legacy call sites
 * (relay.js, main.js, relay-channel-methods.js, relay-ai-methods.js,
 *  relay-slash-commands.js) behave identically.
 */
"use strict";

const fs = require("fs");
const { getPath } = require("../runtime/paths");
const { DCI_INJECT_LIMIT, stashRecall } = require("./turn-recall-stash");

class DCIWorkingMemoryMixin {
  /**
   * inferWorkingMemoryPatch — lightweight heuristic working-memory update.
   * Called by relay.js:3006/3884. Restored from contract — was missing.
   */
  inferWorkingMemoryPatch(text, opts = {}) {
    try {
      const topic = opts.topic || opts.sessionTitle || null;
      const patch = {};
      if (topic) patch.currentTopic = topic;
      if (text && typeof text === "string" && text.length > 0) {
        patch.lastInput = text.slice(0, 500);
        patch.lastInputTs = new Date().toISOString();
      }
      return { patch, apply: true };
    } catch (_) {
      return { patch: {}, apply: false };
    }
  }

  /**
   * updateActiveWorkingMemory — apply a working-memory patch.
   * Called by relay.js:2987/3017/3867/3894.
   */
  async updateActiveWorkingMemory(patch, opts = {}) {
    try {
      if (!this.activeWorkingMemory) this.activeWorkingMemory = {};
      const p = patch || {};
      for (const k of Object.keys(p)) {
        if (k === "activeFiles" || k === "activeAttachments" || k === "pendingTasks") {
          this.activeWorkingMemory[k] = Array.isArray(p[k]) ? p[k] : this.activeWorkingMemory[k] || [];
        } else {
          this.activeWorkingMemory[k] = p[k];
        }
      }
      if (p.currentTopic) this.activeWorkingMemory.currentTopic = p.currentTopic;
      if (opts?.persist && typeof this.saveActiveWorkingMemory === "function") {
        await this.saveActiveWorkingMemory();
      }
      return { ok: true, workingMemory: this.activeWorkingMemory };
    } catch (e) {
      this._log?.warn?.("updateActiveWorkingMemory error: " + e.message);
      return { ok: false, error: e.message };
    }
  }

  /**
   * saveActiveWorkingMemory — persist working memory to disk.
   * Called by main.js:4613 and relay-channel-methods.js:123.
   */
  async saveActiveWorkingMemory() {
    try {
      const wm = this.activeWorkingMemory || {};
      const target = getPath("dciActiveMemory", this._dataDir);
      await fs.promises.writeFile(target, JSON.stringify(wm, null, 2), "utf8");
      return { ok: true };
    } catch (e) {
      this._log?.warn?.("saveActiveWorkingMemory error: " + e.message);
      return { ok: false, error: e.message };
    }
  }

  /**
   * resetActiveWorkingMemory — clear working memory for a new topic/session.
   * Called by relay-ai-methods.js:631 and relay-slash-commands.js:200.
   */
  async resetActiveWorkingMemory(opts = {}) {
    try {
      if (this.activeWorkingMemory) {
        this.activeWorkingMemory.activeFiles = [];
        this.activeWorkingMemory.activeAttachments = [];
        this.activeWorkingMemory.pendingTasks = [];
        if (opts && opts.resetTopic !== false) {
          this.activeWorkingMemory.currentTopic = null;
          this.activeWorkingMemory.topicIndex = null;
          this.activeWorkingMemory.topicWakeup = null;
        }
      }
      return { ok: true };
    } catch (e) {
      this._log?.warn?.("resetActiveWorkingMemory error: " + e.message);
      return { ok: false, error: e.message };
    }
  }

  // ==================== COMPAT ADAPTERS (for main.js / relay.js / IPC) ====================
  // These wrap the working search() method so legacy callers (MemoryKeeper,
  // memory-import-handlers IPC, agent.js memory recall) don't throw.
  // [Wave 1 fix] searchMemories/searchChatHistory/getRecentConversations were
  // called in 6 places but never defined on the class — silently dead code.

  async searchMemories(query, opts = {}) {
    try {
      const limit = opts?.limit || 8;
      // [single-recall-owner 2026-11-29] ONE search per turn, at the DEEPER of
      // the two consumers' budgets. The recall arm asks 4/8/12 (adaptive ladder
      // in memory-recall.js); the DCI inject arm asks 15 (dci-memory-inject.js).
      // Both used to hit DCITools.search separately with the SAME query text —
      // measured 1.8 s + 1.0 s inside a single turn (David, 2026-11-29 13:51):
      // grep + semantic + facts lanes run twice for no extra information.
      // The recall arm runs first, so it pays for the deeper result once and
      // stashes the already-formatted string; the inject arm takes it
      // (turn-recall-stash.js owns the contract). This consumer still sees at
      // most `limit` — the slice below is unchanged, so the number of memories
      // the recall path receives is identical to before.
      const depth = Math.max(limit, DCI_INJECT_LIMIT);
      const raw = await this.search(query, depth);
      stashRecall(this, query, raw, depth); // no-op unless raw is a non-empty string
      if (typeof raw === "string") {
        // String form: split into pseudo-results for compatible callers
        const lines = raw
          .split(/\n+/)
          .filter((l) => l.trim().length > 3)
          .slice(0, limit);
        return lines.map((line, i) => ({ id: "mem-" + i, text: line, title: line.slice(0, 40), score: 1 - i * 0.05 }));
      }
      if (Array.isArray(raw)) return raw.slice(0, limit);
      if (raw && typeof raw === "object" && raw.results) return raw.results.slice(0, limit);
      return [];
    } catch (e) {
      this._log?.warn?.("searchMemories() error (non-fatal): " + e.message);
      return [];
    }
  }

  async searchChatHistory(query, limit = 10) {
    try {
      return await this.searchMemories(query, { limit });
    } catch (e) {
      return [];
    }
  }

  async getRecentConversations(days = 7) {
    try {
      if (this._store && typeof this._store.getRecent === "function") {
        return await this._store.getRecent(days);
      }
      return [];
    } catch (e) {
      return [];
    }
  }

  async loadRecent(days = 7) {
    return await this.getRecentConversations(days);
  }
}

function install(target) {
  for (const name of Object.getOwnPropertyNames(DCIWorkingMemoryMixin.prototype)) {
    if (name === "constructor") continue;
    Object.defineProperty(
      target.prototype,
      name,
      Object.getOwnPropertyDescriptor(DCIWorkingMemoryMixin.prototype, name),
    );
  }
}

module.exports = { install, DCIWorkingMemoryMixin };
