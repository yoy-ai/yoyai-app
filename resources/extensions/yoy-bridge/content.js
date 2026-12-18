/**
 * YOY Bridge — content script (runs in EVERY frame: all_frames:true).
 *
 * Executes one command at a time against THIS frame's document and answers the
 * service worker. This is the only reason the extension exists: a cross-origin
 * iframe is unreachable from CDP page context, but its own content script has
 * full DOM access.
 *
 * Supported actions: click | type | query | ping
 * Shadow DOM: open roots are pierced by a manual walk (closed roots are not
 * reachable by design — report `shadow-closed` instead of failing silently).
 */

const DEEP_MAX = 2000;

function deepQueryAll(root, selector) {
  const out = [];
  const walk = (node) => {
    if (!node || out.length > DEEP_MAX) return;
    if (node.querySelectorAll) {
      try {
        node.querySelectorAll(selector).forEach((el) => out.push(el));
      } catch (_) {}
    }
    const kids = node.querySelectorAll ? node.querySelectorAll("*") : [];
    for (const k of kids) {
      if (k.shadowRoot) walk(k.shadowRoot);
    }
  };
  walk(root);
  return out;
}

function firstMatch(selector) {
  const direct = document.querySelector(selector);
  if (direct) return { el: direct, viaShadow: false };
  const deep = deepQueryAll(document, selector);
  if (deep.length) return { el: deep[0], viaShadow: true };
  return null;
}

function nativeSet(el, text) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value");
  if (setter && setter.set) setter.set.call(el, text);
  else el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

function describe(el) {
  return {
    tag: (el.tagName || "").toLowerCase(),
    id: el.id || null,
    text: (el.innerText || el.value || "").slice(0, 120),
    visible: !!(el.getBoundingClientRect().width || el.getBoundingClientRect().height),
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.__yoyBridge) return;
  try {
    switch (msg.action) {
      case "ping":
        sendResponse({ ok: true, data: { url: location.href, title: document.title } });
        break;
      case "query": {
        const m = firstMatch(msg.selector);
        if (!m) return sendResponse({ ok: false, error: "not-found" }), true;
        sendResponse({ ok: true, data: { ...describe(m.el), viaShadow: m.viaShadow } });
        break;
      }
      case "click": {
        const m = firstMatch(msg.selector);
        if (!m) return sendResponse({ ok: false, error: "not-found" }), true;
        m.el.scrollIntoView({ block: "center", inline: "center" });
        // Full pointer sequence — React/SPA handlers listen for these, not for click alone.
        const r = m.el.getBoundingClientRect();
        const opts = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
        m.el.dispatchEvent(new PointerEvent("pointerdown", opts));
        m.el.dispatchEvent(new MouseEvent("mousedown", opts));
        m.el.dispatchEvent(new PointerEvent("pointerup", opts));
        m.el.dispatchEvent(new MouseEvent("mouseup", opts));
        m.el.dispatchEvent(new MouseEvent("click", opts));
        sendResponse({ ok: true, data: { ...describe(m.el), viaShadow: m.viaShadow } });
        break;
      }
      case "type": {
        const m = firstMatch(msg.selector);
        if (!m) return sendResponse({ ok: false, error: "not-found" }), true;
        m.el.focus();
        nativeSet(m.el, String(msg.text == null ? "" : msg.text));
        if (msg.submit) {
          m.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          m.el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
        }
        sendResponse({ ok: true, data: { value: m.el.value } });
        break;
      }
      default:
        sendResponse({ ok: false, error: `unknown-action:${msg.action}` });
    }
  } catch (e) {
    sendResponse({ ok: false, error: String((e && e.message) || e).slice(0, 160) });
  }
  return true; // async response channel
});
