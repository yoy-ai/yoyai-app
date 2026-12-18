/* global window */
/*
 * W119 — one-click API key validation for onboarding + API keys tab.
 *
 * WHY THIS EXISTS
 * ---------------
 * The `validate-api-key` IPC handler (src/ipc/model-handlers.js) and the
 * `window.YOY.validateApiKey` preload bridge have both existed for a long
 * time, but the renderer had ZERO callers. Consequence: a user pasted a
 * wrong, revoked or exhausted key during onboarding, got no feedback,
 * finished setup, and the agent then failed later with nothing explaining
 * why. Bible §10 requires "API key one-click validation" before launch.
 *
 * HARD RULES
 * ----------
 * 1. Display-only. This module never decides price, quota, trial length or
 *    eligibility. It only reports what the main process already told us.
 * 2. Never silent. Every outcome — including "bridge missing" and
 *    "provider unknown" — writes a human sentence.
 * 3. Never guesses the provider. Validating a key against the wrong provider
 *    is worse than not validating, so an unknown provider produces an honest
 *    message instead of a false ❌.
 * 4. textContent only. No innerHTML, no HTML injection surface.
 */
"use strict";

(function (root) {
  if (!root) return;

  var DEBOUNCE_MS = 700;
  var MIN_KEY_LEN = 8;
  var STATUS_SUFFIX = "-yoy-keycheck";

  var COPY = Object.freeze({
    idle: "",
    checking: "⏳ 驗證金鑰中…",
    valid: "✅ 金鑰有效",
    invalidPrefix: "❌ ",
    invalidFallback: "❌ 驗證失敗 — 請檢查你嘅 API key",
    noBridge: "⚠️ 暫時驗證唔到（未連上主程序），你可以繼續儲存，稍後再試",
    noProvider: "⚠️ 未確定供應商 — 揀好供應商就可以一鍵驗證",
    tooShort: "⚠️ 金鑰太短，貼完整條 key 先驗證",
    threw: "⚠️ 驗證時出錯，請再試一次",
  });

  // ── provider resolution ────────────────────────────────────────────────
  // Sources are checked in order; anything unrecognised returns null so the
  // caller can stay honest instead of validating against a wrong provider.
  var PROVIDER_KEYS = ["__yoyObProviderId", "obSelectedProviderId", "yoySelectedProviderId", "activeProviderId"];

  function cleanProvider(value) {
    if (typeof value !== "string") return null;
    var v = value.trim().toLowerCase();
    if (!v) return null;
    if (v.length > 40) return null;
    if (!/^[a-z0-9._-]+$/.test(v)) return null;
    return v;
  }

  function providerFromElement(doc) {
    if (!doc || typeof doc.getElementById !== "function") return null;

    // The API Keys tab keeps the selected provider in a native <select>.
    // Previously this resolver only inspected onboarding card data attributes,
    // so pasting a key in Settings always produced the red "unknown provider"
    // warning even when the user had already selected a provider. That warning
    // was display-only, but it was misleading and made the successful save
    // look like a failure.
    var select = doc.getElementById("new-key-provider");
    if (select) {
      var selected = cleanProvider(select.value);
      if (selected) return selected;
    }

    return null;
  }

  function resolveProvider(win, doc, explicit) {
    var direct = cleanProvider(explicit);
    if (direct) return direct;
    if (win) {
      for (var i = 0; i < PROVIDER_KEYS.length; i++) {
        var got = cleanProvider(win[PROVIDER_KEYS[i]]);
        if (got) return got;
      }
    }
    return providerFromElement(doc);
  }

  // ── bridge resolution ──────────────────────────────────────────────────
  function resolveBridge(win) {
    if (!win) return null;
    var candidates = [win.YOY, win.electronAPI];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (c && typeof c.validateApiKey === "function") return c;
    }
    return null;
  }

  // ── status rendering ───────────────────────────────────────────────────
  function statusId(inputId) {
    return String(inputId) + STATUS_SUFFIX;
  }

  function ensureStatusNode(doc, inputId) {
    if (!doc || typeof doc.getElementById !== "function") return null;
    var id = statusId(inputId);
    var node = doc.getElementById(id);
    if (node) return node;
    if (typeof doc.createElement !== "function") return null;
    node = doc.createElement("div");
    node.id = id;
    node.className = "yoy-keycheck";
    var input = doc.getElementById(inputId);
    var host = (input && input.parentNode) || (doc.body && doc.body.appendChild && doc.body) || null;
    if (!host) return null;
    if (host.insertBefore) host.insertBefore(node, input ? input.nextSibling : null);
    else if (host.appendChild) host.appendChild(node);
    return node;
  }

  function paint(doc, inputId, text, tone) {
    var node = ensureStatusNode(doc, inputId);
    if (!node) return null;
    node.textContent = text || ""; // textContent only — no HTML surface
    node.setAttribute("data-tone", tone || "idle");
    node.setAttribute("aria-live", "polite");
    return node;
  }

  // ── core validation ────────────────────────────────────────────────────
  function messageForResult(result) {
    if (!result || typeof result !== "object") {
      return { text: COPY.threw, tone: "warn" };
    }
    if (result.valid === true) {
      return { text: COPY.valid, tone: "ok" };
    }
    var err = typeof result.error === "string" ? result.error.trim() : "";
    return {
      text: COPY.invalidPrefix + (err || COPY.invalidFallback),
      tone: "bad",
    };
  }

  function validate(win, doc, inputId, opts) {
    var options = opts || {};
    var input = doc && typeof doc.getElementById === "function" ? doc.getElementById(inputId) : null;
    // No input element means there is nowhere to show feedback; creating a
    // detached status node on <body> would just be orphan DOM.
    if (!input) return Promise.resolve(null);
    var key = options.key != null ? String(options.key) : input ? String(input.value || "") : "";
    key = key.trim();

    if (!key) {
      return Promise.resolve(paint(doc, inputId, COPY.idle, "idle"));
    }
    if (key.length < MIN_KEY_LEN) {
      return Promise.resolve(paint(doc, inputId, COPY.tooShort, "warn"));
    }

    var bridge = resolveBridge(win);
    if (!bridge) {
      // Honest, never silent: saving still works, validating does not.
      return Promise.resolve(paint(doc, inputId, COPY.noBridge, "warn"));
    }

    var provider = resolveProvider(win, doc, options.provider);
    if (!provider) {
      return Promise.resolve(paint(doc, inputId, COPY.noProvider, "warn"));
    }

    paint(doc, inputId, COPY.checking, "busy");

    var call;
    try {
      call = Promise.resolve(bridge.validateApiKey({ key: key, provider: provider }));
    } catch (e) {
      return Promise.resolve(paint(doc, inputId, COPY.threw, "warn"));
    }

    return call.then(
      function (result) {
        var m = messageForResult(result);
        return paint(doc, inputId, m.text, m.tone);
      },
      function () {
        return paint(doc, inputId, COPY.threw, "warn");
      },
    );
  }

  // ── attach ─────────────────────────────────────────────────────────────
  function attach(win, doc, inputId, opts) {
    var options = opts || {};
    if (!doc || typeof doc.getElementById !== "function") return null;
    var input = doc.getElementById(inputId);
    if (!input || typeof input.addEventListener !== "function") return null;
    if (input.getAttribute && input.getAttribute("data-yoy-keycheck") === "1") return input;

    var timer = null;
    function schedule() {
      if (timer && typeof root.clearTimeout === "function") root.clearTimeout(timer);
      timer = root.setTimeout
        ? root.setTimeout(function () {
            timer = null;
            validate(win, doc, inputId, options);
          }, options.debounceMs || DEBOUNCE_MS)
        : null;
    }

    input.setAttribute("data-yoy-keycheck", "1");
    input.addEventListener("blur", function () {
      validate(win, doc, inputId, options);
    });
    input.addEventListener("input", schedule);
    return input;
  }

  function boot(win, doc) {
    var w = win || root;
    var d = doc || (w && w.document);
    if (!d) return [];
    return attach(w, d, "new-api-key") ? ["new-api-key"] : [];
  }

  var API = {
    COPY: COPY,
    DEBOUNCE_MS: DEBOUNCE_MS,
    MIN_KEY_LEN: MIN_KEY_LEN,
    STATUS_SUFFIX: STATUS_SUFFIX,
    cleanProvider: cleanProvider,
    resolveProvider: resolveProvider,
    resolveBridge: resolveBridge,
    messageForResult: messageForResult,
    validate: validate,
    attach: attach,
    boot: boot,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.YOYKeyCheck = API;

  if (root.document && typeof root.document.addEventListener === "function") {
    root.document.addEventListener("DOMContentLoaded", function () {
      boot(root, root.document);
    });
  }
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
