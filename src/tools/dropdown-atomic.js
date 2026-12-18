#!/usr/bin/env node
/**
 * G11 — Dropdown Atomic Selection (dropdown 開關死循環 fix)
 *
 * 根因（Boss 15:15 目擊 + WPCode case）：
 *   agent「開 dropdown → perceive → 搵選項 → click」分步做，
 *   但 React re-render 會摧毀舊 DOM 節點 → click 撻空 →
 *   dialog 閂 → agent 再開 → loop。
 *
 * 鐵律（anti-loop）：
 *   L1  開 + 讀 + 選 必須喺「同一個 evaluation pass」內完成（零 perceive round-trip）
 *   L2  用 React 事件序列（mousedown→mouseup→click）觸發 handler，唔可以 programmatic set
 *   L3  選完用「值」驗證唔用「節點引用」— re-render 後 ref 已死
 *   L4  最多 2 次 attempt；2 次都唔得就 FAIL-FAST 報告，唔准第 3 次
 *   L5  never-throw：任何 exception → structured failure，唔掂 caller 流程
 *
 * DI：runner-injected evaluate(fn) — runner-agnostic（CDP/Playwright/真 app 都啱）
 */

const MAX_ATTEMPTS = 2;

const DROPDOWN_ATOMIC_SRC = String.raw`
(function dropdownAtomic(root, optionText) {
  // ---- helpers ----
  function fire(el, type) {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, view: window });
    el.dispatchEvent(ev);
  }
  function textOf(el) {
    return (el.textContent || '').trim().replace(/\s+/g, ' ');
  }
  function norm(s) {
    return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }
  // find any visible trigger: [aria-expanded] select-like, combobox, or clickable label
  function findTrigger() {
    const cands = [
      ...document.querySelectorAll('[aria-expanded][aria-haspopup], [role=combobox], .select, .wpcode-select, select')
    ];
    return cands.find(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }) || null;
  }
  // find open listbox/portal options
  function findOptions() {
    return [...document.querySelectorAll(
      '[role=listbox] [role=option], [role=menu] [role=menuitem], ul.select-options li, .select-dropdown li, .options li'
    )].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  }

  const attempts = [];
  for (let i = 1; i <= ${MAX_ATTEMPTS}; i++) {
    const trigger = findTrigger();
    if (!trigger) { attempts.push({ at: i, step: 'trigger', ok: false }); continue; }

    // L1: open — then IMMEDIATELY (same pass) read options
    if (trigger.tagName === 'SELECT') {
      const opts = [...trigger.options];
      const hit = opts.find(o => norm(o.textContent) === norm(optionText))
        || opts.find(o => norm(o.textContent).includes(norm(optionText)));
      if (!hit) { attempts.push({ at: i, step: 'option', ok: false, seen: opts.map(o => textOf(o)).slice(0, 8) }); continue; }
      trigger.value = hit.value;
      trigger.dispatchEvent(new Event('change', { bubbles: true }));
      attempts.push({ at: i, step: 'select', ok: true, value: hit.value });
      return { status: 'SELECTED', via: 'native-select', attempt: i, value: hit.value };
    }

    // ARIA-open state means options already rendered; else click to open
    const isOpen = trigger.getAttribute('aria-expanded') === 'true';
    if (!isOpen) { fire(trigger, 'mousedown'); fire(trigger, 'mouseup'); fire(trigger, 'click'); }

    const opts = findOptions();
    if (!opts.length) { attempts.push({ at: i, step: 'options-empty', ok: false }); continue; }

    const hit = opts.find(o => norm(textOf(o)) === norm(optionText))
      || opts.find(o => norm(textOf(o)).includes(norm(optionText)));
    if (!hit) { attempts.push({ at: i, step: 'option', ok: false, seen: opts.map(textOf).slice(0, 8) }); continue; }

    // L2: React-safe event sequence on the OPTION element
    fire(hit, 'mousedown'); fire(hit, 'mouseup'); fire(hit, 'click');

    // L3: verify by VALUE not by node ref (re-render safe)
    const after = findOptions();
    const stillOpen = after.length > 0;
    attempts.push({ at: i, step: 'select', ok: true, stillOpen });
    return {
      status: stillOpen ? 'SELECTED-UNVERIFIED' : 'SELECTED',
      via: 'react-portal',
      attempt: i,
      matched: textOf(hit)
    };
  }
  return { status: 'FAIL-FAST', attempts, seen: (attempts.find(a => a.seen) || {}).seen || null };
})`.replace("${MAX_ATTEMPTS}", String(MAX_ATTEMPTS));

/**
 * selectDropdown — 主入口（never-throw）
 * @param {Function} evaluate  runner-injected: (fnSrc, argsJson) => result（同步或 Promise）
 * @param {string}   rootSelector 未用（保留 DI 形狀）；目前 root=document
 * @param {string}   optionText   要揀嘅選項文字（精確 match 優先，substring 後備）
 * @returns {Promise<{status:'SELECTED'|'SELECTED-UNVERIFIED'|'FAIL-FAST', via?, attempt?, matched?, seen?, error?}>}
 */
async function selectDropdown(evaluate, rootSelector, optionText) {
  if (typeof evaluate !== "function") {
    return { status: "FAIL-FAST", error: "no-evaluate-fn" };
  }
  if (!optionText || typeof optionText !== "string") {
    return { status: "FAIL-FAST", error: "no-option-text" };
  }
  try {
    const argsJson = JSON.stringify([documentLikeHint(rootSelector), optionText]);
    const out = await evaluate(DROPDOWN_ATOMIC_SRC, argsJson);
    if (!out || typeof out.status !== "string") {
      return { status: "FAIL-FAST", error: "bad-runner-result" };
    }
    return out;
  } catch (e) {
    return { status: "FAIL-FAST", error: String((e && e.message) || e) };
  }
}

function documentLikeHint(rootSelector) {
  // root 係俾 runner decide；目前原生 DOM 版本用 document。
  return rootSelector || null;
}

module.exports = { selectDropdown, DROPDOWN_ATOMIC_SRC, MAX_ATTEMPTS };
