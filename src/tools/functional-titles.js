"use strict";
/**
 * functional-titles.js — φ7 單一事實源（single source of truth）
 * ─────────────────────────────────────────────────────────────────────
 * 功能 dialog 白名單：呢啲係「用戶開緊嘅工具/編輯器」，唔係干擾彈窗。
 * 自動閂佢哋 = 打斷用戶/agent 手頭工作 →「開→閂→開→閂」死循環
 * （Boss 2026-11-11 15:15 親眼目擊 WPCode「Select code type for your snippet」loop）。
 *
 * φ7 doctrine（judge-before-act）：modal guard 喺 CLOSE 之前用呢條 RE 做前置 skip —
 * 命中 → 永遠唔好郁佢，交返俾上層（undecided + 大聲報告）。
 */

const FUNCTIONAL_TITLE_RE =
  /snippet|code type|code editor|block editor|gutenberg|wpcode|elementor|visual builder|page builder|inspector|devtools/i;

module.exports = { FUNCTIONAL_TITLE_RE };
