/**
 * session-bridge.js — Cross-session context persistence for YOY SCM v2
 * Creates snapshots, detects mood, extracts topic cards, generates WARRIOR_WAKEUP.md
 *
 * Now uses GenerativeService for AI-powered topic card extraction and
 * session title generation when available, with regex fallback.
 */

const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");

const BRIDGE_VERSION = "2.1.0";
const MAX_SNAPSHOT_SIZE = 50000; // chars

// Both sites below were bare catch blocks whose entire body was a "Fall through"
// comment — a swallow, so "model offline" and "model returned garbage" were
// indistinguishable from "no cards found". Reuse the shared bounded warn-once
// owner (src/tools/warn-once-owner.js) rather than minting another copy of the
// _warned/_emsg/_warnOnce trio: one log line per site per process, never silent.
const _warnSwallowed = makeWarnOnce("session-bridge");

class TopicCard {
  constructor(title, task) {
    this.title = title;
    this.task = task;
    this.createdAt = Date.now();
  }

  toJSON() {
    return { title: this.title, task: this.task, createdAt: this.createdAt };
  }
}

class SessionSnapshot {
  constructor(data = {}) {
    this.messageCount = data.messageCount || 0;
    this.topicCards = data.topicCards || [];
    this.missions = data.missions || [];
    this.userMood = data.userMood || "neutral";
    this.openQuestions = data.openQuestions || [];
    this.sessionTitle = data.sessionTitle || null;
    this.timestamp = Date.now();
  }

  toJSON() {
    return {
      version: BRIDGE_VERSION,
      messageCount: this.messageCount,
      topicCards: this.topicCards.map((c) => (typeof c.toJSON === "function" ? c.toJSON() : c)),
      missions: this.missions,
      userMood: this.userMood,
      openQuestions: this.openQuestions,
      sessionTitle: this.sessionTitle,
      timestamp: this.timestamp,
    };
  }
}

class SessionBridge {
  constructor() {
    this._saveDir = null;
    this._saveCallback = null;
    this._generativeService = null;
    this._aiTopicCardsCache = null; // cached AI topic cards
  }

  setSaveDir(dir) {
    this._saveDir = dir;
  }

  setSaveCallback(cb) {
    this._saveCallback = cb;
  }

  /**
   * Inject the GenerativeService for AI-powered topic extraction and titles.
   */
  setGenerativeService(service) {
    this._generativeService = service;
  }

  /**
   * Create snapshot — async to allow AI topic extraction.
   */
  async createSnapshot({ history = [], missionTracker = null } = {}) {
    const topicCards = await this._extractTopicCards(history);
    const userMood = this._detectMood(history);
    const openQuestions = this._extractOpenQuestions(history);
    const missions = missionTracker ? missionTracker.serialize() : [];
    const sessionTitle = await this._generateSessionTitle(history);

    return new SessionSnapshot({
      messageCount: history.length,
      topicCards,
      missions,
      userMood,
      openQuestions,
      sessionTitle,
    });
  }

  /**
   * AI-powered topic card extraction when model is available.
   * Falls back to regex keyword matching.
   */
  async _extractTopicCards(history) {
    // Always compute regex cards as fallback
    const regexCards = this._extractTopicCardsRegex(history);

    // Try AI extraction if model is loaded and there's enough history
    if (this._generativeService?.isReady && history.length >= 4) {
      try {
        const userMessages = history
          .filter((m) => m.role === "user")
          .map((m) => (m.content || "").slice(0, 300))
          .filter((c) => c.length > 10)
          .join("\n---\n");

        if (userMessages.length < 30) return regexCards;

        const aiResult = await this._generativeService.summarise(userMessages, {
          instruction:
            "/no_think\nExtract the main tasks or topics from these user messages. For each task, reply on a separate line: TITLE | DESCRIPTION. Maximum 5 tasks. TITLE = 2-4 words. DESCRIPTION = one sentence.",
          maxTokens: 200,
        });

        if (aiResult?.includes("|")) {
          const aiCards = [];
          for (const line of aiResult.split("\n")) {
            const trimmed = line.replace(/^[-*\d.\s]+/, "").trim();
            if (!trimmed?.includes("|")) continue;
            const parts = trimmed.split("|").map((s) => s.trim());
            if (parts.length >= 2 && parts[0].length > 1 && parts[1].length > 3) {
              aiCards.push(new TopicCard(parts[0].slice(0, 50), parts[1].slice(0, 150)));
            }
            if (aiCards.length >= 5) break;
          }
          if (aiCards.length > 0) return aiCards;
        }
      } catch (err) {
        _warnSwallowed("extract-topic-cards-ai", `AI topic extraction failed, using regex cards: ${emsg(err)}`);
      }
    }

    return regexCards;
  }

  /**
   * Original regex-based topic card extraction (fallback).
   */
  _extractTopicCardsRegex(history) {
    const cards = [];
    // [T2-BC w46 2026-11-16] MEASURED LINEAR, lint false positive (aa48f7ab6 +
    // followup-engine L276 precedent). Lazy (.+?) scans forward once per start
    // position with a terminator set (.!$) that cannot be consumed by the keyword
    // alternation (divergent first chars) => no ambiguous repartition. Probe
    // (keyword-sea / one-start-long-tail, doubling 4k->128k): all <=0.2ms FLAT.
    // Input = user chat history lines. @ f1ec4c0f8.
        const topicKeywords =
  // eslint-disable-next-line security/detect-unsafe-regex
      /(?:build|create|implement|design|set up|develop|fix|refactor|deploy|test|write)\s+(?:the\s+)?(.+?)(?:\.|!|$)/gi;

    const seen = new Set();
    for (const msg of history) {
      if (msg.role !== "user") continue;
      const content = msg.content || "";
      let match;
      while ((match = topicKeywords.exec(content)) !== null) {
        const task = match[1].trim();
        if (task.length > 3 && task.length < 100 && !seen.has(task.toLowerCase())) {
          seen.add(task.toLowerCase());
          const title = task
            .split(/\s+/)
            .slice(0, 3)
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(" ");
          cards.push(new TopicCard(title, task));
        }
      }
    }
    return cards;
  }

  /**
   * Generate a session title using AI or fallback.
   */
  async _generateSessionTitle(history) {
    if (this._generativeService?.isReady && history.length >= 2) {
      try {
        const title = await this._generativeService.generateSessionTitle(history);
        if (title && title.length > 2 && title.length < 60) {
          return title;
        }
      } catch (err) {
        _warnSwallowed("generate-session-title", `AI session title failed, using fallback: ${emsg(err)}`);
      }
    }

    // Fallback: use first topic card title or first few words
    const firstUser = history.find((m) => m.role === "user");
    if (firstUser?.content) {
      return firstUser.content.split(/\s+/).slice(0, 5).join(" ").slice(0, 50);
    }
    return "Untitled Session";
  }

  _detectMood(history) {
    const userMessages = history.filter((m) => m.role === "user").map((m) => m.content || "");
    if (userMessages.length === 0) return "neutral";

    const lastFew = userMessages.slice(-3).join(" ").toLowerCase();

    const negativeWords =
      /(?:frustrat|annoyed|angry|broken|stuck|confused|wrong|fail|hate|terrible|awful|doesn't work|not working|keep breaking|嬲|激氣|好煩|好嬲|壞咗|壞了|卡住|卡咗|迷茫|搞錯|錯咗|失敗|失敗咗|唔掂|唔得|唔work|冇用|慘|恐怖|失灵|坏了|出错|错了|烦死|生气)/i;
    const positiveWords = /(?:great|awesome|perfect|love|excellent|works|amazing|fantastic|thank|good|nice|好正|正嘢|完美|靚|勁|犀利|好嘢|得咗|work到|多謝|唔該晒|唔錯|太好|正|感谢|謝謝|太好了|厉害|真棒|搞定|搞掂|成功)/i;
    const urgentWords = /(?:urgent|asap|immediately|critical|deadline|emergency|blocker|緊急|即刻|立即|马上|立刻|关键|死線|期限|危急|救命|卡死|阻住|紧急)/i;

    if (urgentWords.test(lastFew)) return "urgent";
    if (negativeWords.test(lastFew)) return "frustrated";
    if (positiveWords.test(lastFew)) return "positive";
    return "neutral";
  }

  _extractOpenQuestions(history) {
    const questions = [];
    const questionPattern = /(?:should|could|would|can|do|does|is|are|will|how|what|which|why|when)\s+.+\?/gi;

    for (const msg of history) {
      if (msg.role !== "user") continue;
      const content = msg.content || "";
      let match;
      while ((match = questionPattern.exec(content)) !== null) {
        questions.push(match[0].trim());
      }
    }
    return questions;
  }

  formatAsWakeupMd(snapshot, history = []) {
    const lines = [];
    lines.push("# ⚡ WARRIOR_WAKEUP.md — Context Snapshot");
    lines.push("> Auto-saved at " + new Date().toLocaleString());
    lines.push("");

    if (snapshot.sessionTitle) {
      lines.push("## 📌 " + snapshot.sessionTitle);
      lines.push("");
    }

    lines.push("## 📋 TOPIC SUMMARY");
    if (snapshot.topicCards.length > 0) {
      for (const card of snapshot.topicCards.slice(0, 5)) {
        lines.push("- **" + card.title + "**: " + card.task);
      }
    } else {
      lines.push("- General conversation");
    }
    lines.push("");

    lines.push("## 🧠 SESSION STATS");
    lines.push("- Messages: " + snapshot.messageCount);
    lines.push("- User mood: " + snapshot.userMood);
    lines.push("- Open questions: " + snapshot.openQuestions.length);
    lines.push("");

    if (snapshot.missions.length > 0) {
      lines.push("## 📡 ACTIVE MISSIONS");
      for (const m of snapshot.missions) {
        lines.push("- **" + m.title + "** [" + m.priority + "] — " + m.status);
      }
      lines.push("");
    }

    // [Fix B 2026-11-11] REPORT DISCIPLINE — stop restart-session report storms.
    // Root cause: every restart, the new session sees "work was in progress"
    // and reflexively emits a "completion report" — without knowing a
    // near-identical report was emitted minutes ago by the pre-restart
    // session. Users see "final v1", "final v2", "final update" in 30 min
    // (Boss report 2026-11-11: "user 唔知睇邊個, 好浪費 resources").
    // This block is injected into EVERY wakeup snapshot so no restarted
    // session can claim ignorance.
    lines.push("## 📢 REPORT DISCIPLINE (MANDATORY)");
    lines.push("");
    lines.push("You are resuming after a restart. Before creating ANY report deliverable:");
    lines.push("1. **CHECK FIRST**: query the deliverable-manifests directory");
    lines.push("   (~/YOY/shared-knowledge/deliverable-manifests/) — a manifest on the");
    lines.push("   same topic may already exist from minutes ago. If so, UPDATE that");
    lines.push("   file in place — do NOT create a new file.");
    lines.push("2. **ONE FINAL REPORT**: never emit a final report while outstanding work");
    lines.push("   items remain open. Finish ALL items, then produce exactly ONE report.");
    lines.push("3. **NO REFLEX REPORTS**: the fact that you just restarted is NOT report-");
    lines.push("   worthy. Only report when there is substantive new work to communicate.");

    return lines.join("\n");
  }

  /**
   * Generate MISSION.md from conversation history.
   * Extracts: active directives, constraints, mistakes to avoid, current goal.
   * This file is ALWAYS loaded into the system prompt (P1: Mission Continuity).
   */
  generateMissionMd(history = [], existingMission = "") {
    const lines = [];
    lines.push("# 🎯 MISSION.md — Active Directives & Mistakes");
    lines.push("> Auto-updated at " + new Date().toLocaleString());
    lines.push("> This file is ALWAYS loaded. NEVER ignore directives listed here.");
    lines.push("");

    // Extract directives (user commands containing "don't", "always", "never", "must", "need to")
    const directivePattern = /(?:don'?t|never|always|must|need to|stop|no more|important|remember to)\s+[^.!?]+/gi;
    const directives = new Set();
    for (const msg of history) {
      if (msg.role !== "user") continue;
      const text = msg.content || "";
      let match;
      while ((match = directivePattern.exec(text)) !== null) {
        directives.add(match[0].trim().substring(0, 200));
      }
    }

    // Extract mistakes mentioned ("you keep", "again", "I told you", "unacceptable")
    const mistakePattern =
      /(?:you keep|again|I told you|unacceptable|how many times|wasted|derail|off track|wrong direction)\s*[^.!?]*/gi;
    const mistakes = new Set();
    for (const msg of history) {
      if (msg.role !== "user") continue;
      const text = msg.content || "";
      let match;
      while ((match = mistakePattern.exec(text)) !== null) {
        mistakes.add(match[0].trim().substring(0, 200));
      }
    }

    // Preserve existing directives if present
    if (existingMission) {
      const existingDirectives = existingMission.match(/^- .+/gm);
      if (existingDirectives) {
        for (const d of existingDirectives) directives.add(d.replace(/^- /, "").trim());
      }
    }

    // Write directives section
    lines.push("## ⛔ ACTIVE DIRECTIVES (user instructions)");
    if (directives.size > 0) {
      for (const d of [...directives].slice(-15)) {
        lines.push("- " + d);
      }
    } else {
      lines.push("- (none captured yet)");
    }
    lines.push("");

    // Write mistakes section
    if (mistakes.size > 0) {
      lines.push("## ⚠️ MISTAKES TO AVOID (user corrections)");
      for (const m of [...mistakes].slice(-10)) {
        lines.push("- " + m);
      }
      lines.push("");
    }

    return lines.join("\n");
  }

  restoreFromSnapshot(data) {
    return new SessionSnapshot({
      messageCount: data.messageCount || 0,
      topicCards: (data.topicCards || []).map((c) => new TopicCard(c.title, c.task)),
      missions: data.missions || [],
      userMood: data.userMood || "neutral",
      openQuestions: data.openQuestions || [],
      sessionTitle: data.sessionTitle || null,
    });
  }
}

const sessionBridge = new SessionBridge();

module.exports = {
  SessionBridge,
  sessionBridge,
  SessionSnapshot,
  TopicCard,
  BRIDGE_VERSION,
  MAX_SNAPSHOT_SIZE,
};
