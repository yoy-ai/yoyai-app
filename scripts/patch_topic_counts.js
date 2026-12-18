#!/usr/bin/env node
// Patch: reconcile topic messageCount from actual on-disk history files.
// Root cause: relay's saveHistory() writes the file but NEVER updates meta.messageCount,
// while saveTopicHistory() does. This created two divergent count sources — the Telegram
// /topics list read the stale meta value, showing wrong/zeroed counts (e.g. HOME 334 → 0
// after a switch). Fix: listTopics() reconciles each topic's count from its real history file.
const fs = require("fs");
const path = require("path");
const file = path.join(__dirname, "..", "src", "main", "topics", "topic-manager.js");
let src = fs.readFileSync(file, "utf8");

const method = `
  /**
   * Reconcile each topic's messageCount from its actual on-disk history file.
   * Ensures the displayed count is always truthful regardless of whether the
   * last write went through saveHistory() (which never updates meta) or
   * saveTopicHistory() (which does). Persists corrected counts back to meta.
   */
  _reconcileMessageCounts() {
    let changed = false;
    for (const t of this.meta.topics) {
      try {
        const hf = this._historyFile(t.id);
        if (fs.existsSync(hf)) {
          const data = JSON.parse(fs.readFileSync(hf, "utf8"));
          const real = Array.isArray(data.messages) ? data.messages.length : 0;
          if ((t.messageCount || 0) !== real) {
            t.messageCount = real;
            changed = true;
          }
        } else if (t.messageCount) {
          t.messageCount = 0;
          changed = true;
        }
      } catch (_) { /* non-fatal — leave as-is */ }
    }
    if (changed) this._saveMeta();
  }

  listTopics() {
    // Always reconcile counts from real history files so remote/desktop topic
    // lists show truthful message counts (fixes stale/zeroed count bug).
    this._reconcileMessageCounts();
    return [...this.meta.topics].sort((a, b) => {
      // HOME always first
      if (a.isHome) return -1;
      if (b.isHome) return 1;
      // Pinned next
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      // Then by lastActivity desc
      return new Date(b.lastActivity) - new Date(a.lastActivity);
    });
  }
`;

// Replace the existing listTopics method (old version) with reconciled version.
const oldList = src.match(/  listTopics\(\) \{[\s\S]*?\n  \}/);
if (!oldList) { console.error("FAIL: listTopics block not found"); process.exit(1); }
src = src.replace(oldList[0], method.trim());

fs.writeFileSync(file, src, "utf8");
console.log("PATCH OK: listTopics now reconciles messageCount from history files");
