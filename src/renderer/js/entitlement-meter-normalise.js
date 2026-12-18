/* -- AME u301 seam-1: pure normalise/format family, lifted byte-verbatim from
   src/renderer/js/entitlement-meter.js (host lines 111-333 at the cut).
   Nothing in here touches the DOM, a timer, or the bridge: every member is a
   pure function of its arguments plus the host locals injected through
   install(). Loaded BEFORE entitlement-meter.js; that file keeps thin const
   bindings so all of its call sites stay byte-identical. */
(function (global) {
  "use strict";

  // Module-level dep bindings: install() (bottom) is wiring-only — it assigns
  // the four host locals once, then returns the 12-binding API. Bodies below
  // are byte-verbatim lifts from the old install() body (only scope changed).
  let T, BASE_SHARE_URL, WALL_ACTIONS, getTeachPlan;


    // Zone line 318 calls normaliseTeachPlan(); that function still lives in the
    // host file, so install() forwards lazily (no load-order cycle).
    function normaliseTeachPlan(raw) {
      const fn = getTeachPlan();
      return typeof fn === "function" ? fn(raw) : null;
    }

  const CANONICAL_OPTIONS = Object.freeze({
    teach: Object.freeze({
      id: "teach",
      label: "免費教我手動做",
      hint: "我一步步教你，唔收費",
      requiresCard: false,
    }),
    trial: Object.freeze({
      id: "trial",
      label: "開 Pro 免費試用",
      hint: "即刻解鎖，無限 Deep Task",
      requiresCard: true,
    }),
    refer: Object.freeze({
      id: "refer",
      label: "推薦朋友，即刻 +14 日",
      hint: "雙方各得 14 日全能力",
      requiresCard: false,
    }),
  });

  /** Coerce to a non-negative integer, or null when unusable. */
  function toCount(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  }

  function copyOption(canon) {
    return {
      id: canon.id,
      // Resolved at call time, so a locale switch repaints without a reload.
      label: T(`wall.option.${canon.id}.label`, canon.label),
      hint: T(`wall.option.${canon.id}.hint`, canon.hint),
      requiresCard: canon.requiresCard === true,
    };
  }

  /**
   * Normalise a raw meter payload into a safe, display-ready object.
   * No limit constant lives here: if the gate does not supply one, the meter
   * stays hidden rather than guessing the free quota.
   */
  /**
   * Launch Bible 4/5: when the 20-minute cap stops a task the user must be TOLD,
   * not left with a quota that silently vanished. Display only - main decides.
   */
  function normaliseCapNotice(raw) {
    if (!raw || typeof raw !== "object") return null;
    const at = Number(raw.at);
    return {
      taskKey: typeof raw.taskKey === "string" ? raw.taskKey : "",
      endReason: typeof raw.endReason === "string" ? raw.endReason : "",
      at: Number.isFinite(at) ? at : null,
      refunded: raw.refunded === true,
      refundable: raw.refundable === true,
      message: typeof raw.message === "string" ? raw.message : "",
    };
  }

  function normaliseMeter(raw) {
    const hidden = {
      visible: false,
      used: 0,
      limit: 0,
      remaining: 0,
      warn: false,
      exhausted: false,
      label: "",
      mode: "observe",
      state: "hidden",
      capNotice: null,
    };
    if (!raw || typeof raw !== "object") return hidden;

    const used = toCount(raw.used);
    const limit = toCount(raw.limit);
    if (used === null || limit === null || limit <= 0) return hidden;

    const remaining = Math.max(0, limit - Math.min(used, limit));
    const meter = {
      visible: raw.visible !== false,
      used: Math.min(used, limit),
      limit,
      remaining,
      warn: remaining === 1,
      exhausted: remaining === 0,
      label: typeof raw.label === "string" ? raw.label : "",
      mode: typeof raw.mode === "string" ? raw.mode : "observe",
      capNotice: normaliseCapNotice(raw.capNotice),
    };
    meter.state = meterState(meter);
    return meter;
  }

  function meterState(meter) {
    if (!meter || meter.visible !== true) return "hidden";
    if (meter.exhausted) return "exhausted";
    if (meter.warn) return "warn";
    return "ok";
  }

  /** The persistent pill text — Bible §4: "today 3/5". */
  function formatMeterText(raw) {
    const m = normaliseMeter(raw);
    if (!m.visible) return "";
    // W129 - the pill is the ONE surface always on screen (Bible 4: "show
    // today 3/5 persistently"). Hardcoded Cantonese here was the most visible
    // leak left after W128 localised the wall + the nudge around it.
    const pillVars = { used: m.used, limit: m.limit };
    let base = T("meter.pill", `今日 ${m.used}/${m.limit}`, pillVars);
    if (m.exhausted) {
      base = T("meter.pill.exhausted", `今日 ${m.used}/${m.limit} · 已用完`, pillVars);
    } else if (m.warn) {
      base = T("meter.pill.lastOne", `今日 ${m.used}/${m.limit} · 剩最後 1 個`, pillVars);
    }
    // A cap-stopped task is never a silent loss (Launch Bible 4/5).
    if (m.capNotice) base += ` · ${T("meter.pill.capStopped", "20分鐘上限已停")}`;
    return base;
  }

  function meterTooltip(raw) {
    const m = normaliseMeter(raw);
    if (!m.visible) return "";
    // The cap speaks for itself instead of the quota just disappearing.
    if (m.capNotice && m.capNotice.message) return m.capNotice.message;
    // W129 - same localisation rule as the pill. Never blank: T() keeps the
    // literal below whenever the table or the locale is missing.
    const tipVars = { used: m.used, limit: m.limit, remaining: m.remaining };
    if (m.exhausted) {
      return T("meter.tooltip.exhausted", `今日 ${m.used}/${m.limit} 個免費 Deep Task 用完。傾偈仍然免費 — 撳一下睇你嘅三個選擇。`, tipVars);
    }
    return T("meter.tooltip.remaining", `今日已用 ${m.used}/${m.limit} 個 Deep Task（剩 ${m.remaining} 個）。傾偈同讀檔永遠免費。`, tipVars);
  }

  /**
   * Guarantee exactly three choices, in canonical order, whatever arrives.
   * This is the "never silent" backbone of the wall.
   */
  function ensureOptions(candidates) {
    const supplied = Array.isArray(candidates) ? candidates : [];
    const byId = new Map();

    for (let i = 0; i < supplied.length; i += 1) {
      const c = supplied[i];
      if (!c || typeof c !== "object") continue;
      const id = typeof c.id === "string" ? c.id.trim().toLowerCase() : "";
      if (WALL_ACTIONS.indexOf(id) === -1 || byId.has(id)) continue;
      const canon = CANONICAL_OPTIONS[id];
      byId.set(id, {
        id,
        label:
          typeof c.label === "string" && c.label.trim() ? c.label.trim() : canon.label,
        hint: typeof c.hint === "string" && c.hint.trim() ? c.hint.trim() : canon.hint,
        requiresCard: c.requiresCard === true || canon.requiresCard === true,
      });
    }

    return WALL_ACTIONS.map((id) => byId.get(id) || copyOption(CANONICAL_OPTIONS[id]));
  }

  function fallbackWallMessage(used, limit, options) {
    const quota =
      used !== null && limit !== null
        ? T("wall.quota.withCount", `你今日 ${used}/${limit} 個免費任務用晒。`, {
            used,
            limit,
          })
        : T("wall.quota.noCount", "你今日嘅免費任務用晒。");
    return [
      `${T("wall.intro", "呢個任務要我郁手操作你部電腦，屬 Pro 能力。")}${quota}`,
      "",
      T("wall.canDo", "我而家可以："),
      `(a) ${options[0].label}`,
      `(b) ${options[1].label}`,
      `(c) ${options[2].label}`,
      "",
      T("wall.notSilent", "我唔會靜靜停低 — 揀邊個都得。"),
    ].join("\n");
  }

  /**
   * Normalise a wall notice. ALWAYS returns a message and all three options.
   */
  function normaliseWallNotice(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const options = ensureOptions(src.options);
    const used = toCount(src.used);
    const limit = toCount(src.limit);

    let message = typeof src.message === "string" ? src.message.trim() : "";
    if (!message) message = fallbackWallMessage(used, limit, options);

    const resetAt =
      typeof src.resetAt === "string" && src.resetAt.trim() ? src.resetAt.trim() : null;

    return {
      type: "deep_task_wall",
      title: T("wall.title", "今日免費 Deep Task 用完"),
      message,
      used,
      limit,
      resetAt,
      options,
      actions: options.map((o) => o.id),
      // Optional step list for choice (a). When absent the panel still
      // opens and offers a free walkthrough in chat, so (a) is never a
      // dead click.
      teachPlan: normaliseTeachPlan(src.teachPlan),
    };
  }

  /** Share text for the referral panel (Bible §6: both sides get 14 days). */
  function referralShareText(code, baseUrl) {
    const clean = typeof code === "string" ? code.trim().toUpperCase() : "";
    if (!clean) return "";
    const base =
      typeof baseUrl === "string" && baseUrl.trim() ? baseUrl.trim() : BASE_SHARE_URL;
    const url = `${base.replace(/\/+$/, "")}/${clean}`;
    return [
      "我用 YOY AI 慳咗好多時間。用我呢條 link 開通，我哋雙方各得 14 日全能力免費：",
      url,
    ].join("\n");
  }

  function install(deps) {
    T = deps.T;
    BASE_SHARE_URL = deps.BASE_SHARE_URL;
    WALL_ACTIONS = deps.WALL_ACTIONS;
    getTeachPlan = deps.getTeachPlan;
    return {
      CANONICAL_OPTIONS: CANONICAL_OPTIONS,
      toCount: toCount,
      copyOption: copyOption,
      normaliseCapNotice: normaliseCapNotice,
      normaliseMeter: normaliseMeter,
      meterState: meterState,
      formatMeterText: formatMeterText,
      meterTooltip: meterTooltip,
      ensureOptions: ensureOptions,
      fallbackWallMessage: fallbackWallMessage,
      normaliseWallNotice: normaliseWallNotice,
      referralShareText: referralShareText
    };
  }


  global.YOY_ENTITLEMENT_METER_NORMALISE = { install: install };
})(typeof window !== "undefined" ? window : globalThis);
