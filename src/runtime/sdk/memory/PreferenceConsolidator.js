"use strict";

const fs = require("fs");
const path = require("path");
const { getPath } = require("../../paths");
const { writeFileAtomicSync } = require("../../util/atomic-write");

/**
 * Conservative preference memory: only explicit preference statements are
 * counted, and a preference is promoted after three independent observations.
 */
class PreferenceConsolidator {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.path = dataDir ? path.join(getPath("workspace", dataDir), "user-preferences.json") : null;
    // [LaneB 2026-11-09 §5] W-signal holders — preference-store failures become
    // visible without changing fail-open semantics (learning never breaks a turn).
    this._sig = { dirFailures: 0, corruptReads: 0, quarantineFailures: 0, persistFailures: 0 };
    this._sigWarned = {};
  }

  // Mask secrets before anything enters the permanent preference store.
  // Same pattern as OutcomeLearning._maskSecrets — a confirmed preference
  // gets injected into every future system prompt, so a leaked key here
  // would echo into every turn.
  _maskSecrets(text) {
    return String(text || "")
      .replace(/\b(?:api[_-]?key|token|password|secret|bearer)\s*[:=]\s*["']?[^\s"']{8,}/gi, (m) => m.split(/[:=]/)[0] + "=[REDACTED]")
      // [R10-F004 2026-10-09] Parity with OutcomeLearning._maskSecrets — a confirmed
      // preference echoes into EVERY future system prompt; a leaked sk- key or JWT
      // here would repeat in every turn. OutcomeLearning had these two patterns,
      // this store did not.
      .replace(/(sk|pk|rk)-[a-zA-Z0-9_-]{16,}/g, "$1-[REDACTED]")
      .replace(/\beyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g, "[JWT-REDACTED]")
      .trim();
  }

  // [R10-F002 2026-10-09] One-time / tentative markers — a preference statement
  // qualified as temporary is NOT a durable preference. Acceptance contract:
  // "一次性要求被誤永久化". 3-strike confirm requires 3 UNQUALIFIED observations.
  _isOneTime(text) {
    return /(?:今次|這次|这次|just this (?:time|once)|this (?:one )?time only|for now|暫時|暂时|today only|one[- ]off|咁啦就好|就呢一次)/i.test(String(text || ""));
  }

  // [DEBT 2026-11-16 queue#85] Owner #1 — mkdir / read / corrupt-quarantine,
  // lifted verbatim from observe() (was cognitive complexity 53). Fail-open
  // contract byte-identical; pinned by laneb + w1109 tests.
  _loadState() {
    let state;
    try { fs.mkdirSync(path.dirname(this.path), { recursive: true }); } catch (_) {
      this._sig.dirFailures++; // [LaneB §5] counter
      if (!this._sigWarned.dir) { this._sigWarned.dir = true; console.warn("[PrefConsolidator] state dir unavailable:", _ && _.message); }
    }
    if (fs.existsSync(this.path)) {
      try {
        state = JSON.parse(fs.readFileSync(this.path, "utf8"));
      } catch (_) {
        // [RUNTIM-17 F1] Corrupt state file — quarantine and start fresh rather than
        // permanently disabling preference learning (silent no-op forever).
        this._sig.corruptReads++; // [LaneB §5] counter — corrupt preference state surfaced
        if (!this._sigWarned.corrupt) { this._sigWarned.corrupt = true; console.warn("[PrefConsolidator] corrupt user-preferences.json — quarantining, starting fresh:", _ && _.message); }
        try { fs.renameSync(this.path, this.path + ".corrupt-" + Date.now()); } catch (_) {
          this._sig.quarantineFailures++; // [LaneB §5] counter
          if (!this._sigWarned.quarantine) { this._sigWarned.quarantine = true; console.warn("[PrefConsolidator] quarantine rename failed:", _ && _.message); }
        }
        state = { observations: {}, confirmed: [] }; // fail-open pinned
      }
    } else {
      state = { observations: {}, confirmed: [] };
    }
    return state;
  }

  // [DEBT 2026-11-16 queue#85] Single owner for "persist a state whose only
  // change was a withdrawal" — was duplicated at the no-value and one-time
  // gates with drift (one site counted persistFailures, the other did not).
  // DEEP-173 rule: the correction wins at ANY stage, so BOTH gates persist.
  _persistWithdrawal(state) {
    try { this._persistAtomic(state); } catch (_) {
      this._sig.persistFailures++; // [LaneB §5] counter — user correction at risk
      if (!this._sigWarned.persist) { this._sigWarned.persist = true; console.warn("[PrefConsolidator] persist after withdrawal failed:", _ && _.message); }
    }
  }

  observe(text) {
    if (!this.path) return null;
    const raw = String(text || "");
    // [R10-F003 fix-2 2026-10-09] Withdrawal BEFORE the extract gate. A bare
    // negation ("唔再用深色模式") matches NO extraction pattern, so the old
    // ordering hit `if (!value) return null` first and the correction was
    // silently dropped. 用戶更正優先 — correction runs first, always.
    const state = this._loadState();
    // [R10-F005 2026-10-11] Withdrawal must ALSO cancel in-flight observations.
    // Previously only `confirmed` entries were matched, so a correction issued
    // before the 3rd strike was silently ignored and the very next observation
    // still reached the confirm threshold — resurrecting a preference the user
    // had already retracted. 用戶更正優先 means the correction wins at ANY stage.
    const _withdrawn = this._matchWithdrawal(raw, state);
    if (_withdrawn && _withdrawn.length) {
      for (const _wk of _withdrawn) {
        state.confirmed = state.confirmed.filter((item) => item.key !== _wk);
        delete state.observations[_wk];
      }
    }
    let value = this._extract(raw);
    // Nothing new to record — persist the withdrawal (if any) and exit.
    if (!value) {
      if (_withdrawn && _withdrawn.length) this._persistWithdrawal(state);
      return null;
    }
    if (this._isOneTime(raw)) {
      // [DEEP-173] The withdrawal above was applied to `state` in memory. Returning
      // here without persisting silently dropped a user correction whenever the
      // same message also carried a one-time marker (e.g. 今次就唔再用...).
      // R10-F005 rule: the correction wins at ANY stage — via _persistWithdrawal,
      // the single owner shared with the no-value gate above.
      if (_withdrawn && _withdrawn.length) this._persistWithdrawal(state);
      return null; // R10-F002: qualified statements never count
    }
    value = this._maskSecrets(value);
    if (!value) return null;
    return this._recordObservation(state, value);
  }

  // [DEBT 2026-11-16 queue#85] Owner #3 — count / cap / confirm / persist,
  // lifted verbatim from observe(). Fail-soft: never breaks a turn.
  _recordObservation(state, value) {
    try {
      const key = value.toLowerCase();
      state.observations[key] = (state.observations[key] || 0) + 1;
      // Cap: prevent unbounded growth of the observations map
      const _obsKeys = Object.keys(state.observations);
      if (_obsKeys.length > 200) {
        for (const _k of _obsKeys.slice(0, _obsKeys.length - 200)) delete state.observations[_k];
      }
      if (state.observations[key] >= 3 && !state.confirmed.some((item) => item.key === key)) {
        // [R10-F007 2026-10-11] Explainable item — every confirmed preference
        // records WHY it exists (how many independent observations) and WHERE it
        // came from, so it can be shown to the user and withdrawn with reason.
        state.confirmed.push({
          key,
          text: value,
          confirmedAt: new Date().toISOString(),
          confidence: state.observations[key],
          source: "user-explicit",
        });
      }
      this._persistAtomic(state);
      return state.confirmed.find((item) => item.key === key) || null;
    } catch (_) {
      // [W1109 2026-11-10 re-anchor] observe persist failure was the last fully
      // silent catch in this module — now leaves a [PrefConsolidator] warn trail
      // (same tag convention as the other four sites). Fail-soft contract unchanged.
      console.warn("[PrefConsolidator] observe persist failed:", _ && _.message);
      return null;
    }
  }

  // [RUNTIM-17 F1] Atomic persist — owner handles tmp+rename, so a crash cannot
  // leave torn JSON and concurrent writers no longer share one fixed ".tmp" path.
  _persistAtomic(state) {
    writeFileAtomicSync(this.path, JSON.stringify(state, null, 2) + "\n");
  }

  // [R10-F003 / R10-F005] Detect "no longer / don't / stop <preference>" statements.
  // Returns an ARRAY of preference keys to withdraw (may include unconfirmed
  // observations — a retraction before the 3rd strike still counts).
  _matchWithdrawal(text, state) {
    const keys = [];
    if (!state) return keys;
    const t = String(text || "").toLowerCase();
    const neg = /(?:唔再|不再|不要|别|別|stop|no longer|don't|dont|不要再用)/i.test(t);
    if (!neg) return keys;
    const candidates = [];
    if (Array.isArray(state.confirmed)) {
      for (const item of state.confirmed) candidates.push({ key: item.key, frag: item.text });
    }
    if (state.observations && typeof state.observations === "object") {
      for (const k of Object.keys(state.observations)) candidates.push({ key: k, frag: k });
    }
    for (const c of candidates) {
      const frag = String(c.frag || "").toLowerCase().replace(/[。.!！?？]+$/, "").trim();
      if (frag.length >= 4 && t.includes(frag.slice(0, Math.min(frag.length, 40)))) {
        if (!keys.includes(c.key)) keys.push(c.key);
      }
    }
    return keys;
  }

  _extract(text) {
    const patterns = [
      // English
      /(?:i|we)\s+(?:prefer|like|want|always use)\s+(.{3,120})/i,
      /(?:prefer|preference)\s*[:：]\s*(.{3,120})/i,
      // Chinese (trad + simplified incl Cantonese phrasing)
      /我(?:比較|更)?喜歡(.{2,80})/,
      /我(?:想要|要求|偏好|鍾意|钟意)(.{2,80})/,
      // Japanese — capture what precedes 好き (like) / 希望 (want)
      /(.{2,60})が好き/,
      /(?:希望|してほしい|して欲しい)(.{2,80})/,
      // Korean
      /(선호|좋아해|원해| preferable)/,
      /선호(?:합니다|해요)?\s*[:：]?\s*(.{2,80})/,
      // Spanish / French / German / Italian
      /(?:prefiero|me gusta|m[e'] gustaría)\s+(.{3,120})/i,
      /(?:je pr[eé]f[eè]re|j'aime mieux)\s+(.{3,120})/i,
      /(?:ich mag|ich bevorzuge|möchte ich)\s+(.{3,120})/i,
      /(?:preferisco|mi piace)\s+(.{3,120})/i,
      // Thai (explicit preference marker ชอบ = like/prefer)
      /ชอบ(.{2,80})/,
      // Vietnamese
      /(?:t[oô]i th[ií]ch|muo[o']?n)\s+(.{3,120})/i,
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        const captured = (match[1] || match[0] || "").trim();
        if (captured.length >= 2) return captured.replace(/[。.!！?？]+$/, "");
      }
    }
    return null;
  }
}

module.exports = PreferenceConsolidator;
