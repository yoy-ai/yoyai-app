function _closeDeskCtx() {
  document.getElementById("desk-ctx-menu")?.remove();
}

// Selection is only meaningful for THIS bubble. A stale selection left
// anywhere else on the page (scrolling, reading another message) must not
// hijack Copy/Reply — otherwise the user copies a different message.
function _selectionInside(bubble) {
  try {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return "";
    const text = sel.toString();
    if (!text || !text.trim()) return "";
    const node = sel.getRangeAt(0).commonAncestorContainer;
    const host = node && node.nodeType === 1 ? node : node && node.parentElement;
    if (!host || !bubble.contains(host)) return "";
    return text.trim();
  } catch (e) {
    return "";
  }
}

function _showDeskCtxMenu(e, bubble, rawText, role) {
  e.preventDefault();
  e.stopPropagation();
  _closeDeskCtx();

  const menu = document.createElement("div");
  menu.id = "desk-ctx-menu";
  menu.className = "desk-ctx";

  const items = [
    {
      label: "Copy",
      action: async () => {
        const sel = _selectionInside(bubble);
        const ok = await _writeClipboard(sel || rawText);
        showToast(ok ? "Copied" : "Copy failed", ok ? "success" : "error");
        _closeDeskCtx();
      },
    },
    {
      label: "Reply",
      action: () => {
        _closeDeskCtx();
        const input = document.getElementById("message-input");
        if (!input) return;
        const sel = _selectionInside(bubble);
        const quoteSource = sel || rawText.substring(0, 500);
        const quote = "> " + quoteSource.replace(/\n/g, "\n> ") + "\n\n";
        input.value = quote + input.value;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        showToast("Reply quoted", "success");
      },
    },
    { sep: true },
    {
      label: "Share",
      action: async () => {
        _closeDeskCtx();
        const ok = await _writeClipboard(rawText);
        showToast(ok ? "Copied to clipboard" : "Copy failed", ok ? "success" : "error");
      },
    },
    {
      label: "Select",
      action: () => {
        _closeDeskCtx();
        bubble.style.userSelect = "text";
        bubble.style.webkitUserSelect = "text";
        bubble.style.outline = "2px solid var(--primary)";
        showToast("Click text to select", "success");
        setTimeout(() => {
          document.addEventListener(
            "click",
            (ev) => {
              if (!bubble.contains(ev.target)) {
                bubble.style.userSelect = "";
                bubble.style.webkitUserSelect = "";
                bubble.style.outline = "";
              }
            },
            { once: true },
          );
        }, 100);
      },
    },
  ];

  if (role === "user") {
    items.push({ sep: true });
    items.push({
      label: "Edit message",
      action: () => {
        _closeDeskCtx();
        const input = document.getElementById("message-input");
        if (!input) return;
        // Enter EDIT MODE. Remember WHICH bubble is being edited so the
        // resend supersedes it instead of silently growing the thread
        // with a second contradicting user turn (A5 chat:edit-message-and-resend).
        const _host = bubble && bubble.closest ? bubble.closest(".message") || bubble : bubble;
        window.__yoyEditTarget = { el: _host, rawText };
        window.__yoyEditDraft = input.value; // cancellable via Esc
        input.value = rawText;
        // fire input so autogrow + send-button state react (plain
        // .value= leaves the textarea stale)
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
        try {
          input.setSelectionRange(rawText.length, rawText.length);
        } catch (e) {
          // caret placement is a nicety; an input that refuses a range must not abort Edit mode
          if (typeof window !== "undefined" && typeof window.yoyWarnOnce === "function") window.yoyWarnOnce("edit:caret", e);
        }
        if (!window.__yoyEditEscBound) {
          window.__yoyEditEscBound = true;
          document.addEventListener(
            "keydown",
            (ev) => {
              if (ev.key !== "Escape" || !window.__yoyEditTarget) return;
              const inp = document.getElementById("message-input");
              if (inp) {
                inp.value = window.__yoyEditDraft || "";
                inp.dispatchEvent(new Event("input", { bubbles: true }));
                inp.focus();
              }
              window.__yoyEditTarget = null;
              window.__yoyEditDraft = null;
              showToast("Edit cancelled", "info");
            },
            true,
          );
        }
        showToast("Editing — press Esc to cancel", "success");
      },
    });
  }

  items.forEach((item) => {
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "desk-ctx-sep";
      menu.appendChild(sep);
      return;
    }
    const el = document.createElement("div");
    el.className = "desk-ctx-item" + (item.danger ? " danger" : "");
    el.textContent = item.label;
    el.addEventListener("mousedown", (ev) => {
      ev.stopPropagation();
      item.action();
    });
    menu.appendChild(el);
  });

  // Position near cursor, keep within viewport
  document.body.appendChild(menu);
  const vw = window.innerWidth,
    vh = window.innerHeight;
  const mw = menu.offsetWidth || 190,
    mh = menu.offsetHeight || 180;
  menu.style.left = Math.min(e.clientX, vw - mw - 8) + "px";
  menu.style.top = Math.min(e.clientY, vh - mh - 8) + "px";

  // Close on click anywhere else or Escape
  setTimeout(() => {
    document.addEventListener("mousedown", _closeDeskCtx, { once: true });
    document.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "Escape") _closeDeskCtx();
      },
      { once: true },
    );
  }, 50);
}

// Settings
function restoreChatInputFocus(delay = 120) {
  setTimeout(() => {
    const input = document.getElementById("message-input");
    const active = document.activeElement;
    const settingsOpen = document.getElementById("settings-modal")?.classList.contains("active");
    const isTypingTarget =
      active &&
      (active === input || active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
    if (!settingsOpen && input && !isTypingTarget) {
      input.focus();
      const len = input.value?.length || 0;
      input.setSelectionRange?.(len, len);
    }
  }, delay);
}
function openSettings(defaultTab) {
  document.getElementById("settings-modal").classList.add("active");
  // Load enhanced capabilities when settings opens
  loadEnhancedCapabilities();
  // Show requested tab — defaults to account; showTab() handles loadAccountTab()
  showTab(defaultTab || "account");
}
function closeSettings() {
  document.getElementById("settings-modal").classList.remove("active");
  // REVERT: Reload all settings from saved config to discard unsaved changes
  for (const load of [loadSecuritySettings, loadPersonalitySettings, loadApiKeys]) {
    try {
      load();
    } catch (e) {
      console.warn("[renderer:context-menus:reload]", e);
    }
  }
  // Auto-focus chat input after closing settings
  restoreChatInputFocus(100);
}

// Escape key closes Settings modal
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    // UX: the hamburger menu sits above the modal — let it consume Esc first
    const hm = document.getElementById("yoy-hamburger-menu");
    if (hm && hm.style.display && hm.style.display !== "none") return;
    const modal = document.getElementById("settings-modal");
    if (modal?.classList.contains("active")) {
      closeSettings();
    }
  }
});

// ── Global context menu handler for all input/textarea fields ──
// Right-click drift-collapse: rationale in drift-selection-guard.test.js.
const _preClickSel = new WeakMap();

function _initInputContextMenus() {
  // Track selection snapshot right before any mouse press
  document.addEventListener(
    "mousedown",
    (e) => {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) {
        _preClickSel.set(t, [t.selectionStart, t.selectionEnd, e.clientX, e.clientY]); // v1.5.217: + coords for drift detect
      }
    },
    true,
  );

  document.addEventListener(
    "contextmenu",
    (e) => {
      const target = e.target;
      if (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA") return;

      // Collapse accidental micro-selection created by the right-click
      // drag itself (only if selection is tiny AND appeared during this click)
      try {
        const pre = _preClickSel.get(target);
        const s0 = target.selectionStart,
          s1 = target.selectionEnd;
        const nowSelected = s0 !== s1;
        const wasSelected = pre && pre[0] !== pre[1];
        // v1.5.217 FIX (Boss 2026-10-09): trackpad drift <5px = accidental
        // selection at any length — collapse instead of letting paste eat it.
        const dx = e.clientX - (pre ? pre[2] : e.clientX);
        const dy = e.clientY - (pre ? pre[3] : e.clientY);
        const driftedTiny = Math.hypot(dx, dy) < 5;
        if (nowSelected && !wasSelected && (Math.abs(s1 - s0) <= 2 || driftedTiny)) {
          const caret = Math.min(s0, s1);
          target.focus();
          target.setSelectionRange(caret, caret);
        }
      } catch (e) {
        console.warn("[renderer:context-menus:231]", e);
      }

      // Let native Electron context-menu handle #message-input
      // so spelling suggestions work (main.js handler provides them)
      if (target.id === "message-input") return;

      e.preventDefault();
      e.stopPropagation();
      document.getElementById("desk-ctx-menu")?.remove();

      const menu = document.createElement("div");
      menu.id = "desk-ctx-menu";
      menu.className = "desk-ctx";

      // Selection read live per-action (menu-open snapshot goes stale).
      const selStart = target.selectionStart;
      const selEnd = target.selectionEnd;
      const hasSelection = selStart !== selEnd;
      const getLiveSel = () => ({
        start: target.selectionStart ?? selStart,
        end: target.selectionEnd ?? selEnd,
      });

      const items = [
        {
          label: "Cut",
          action: async () => {
            if (hasSelection) {
              const text = target.value.substring(selStart, selEnd);
              await _writeClipboard(text);
              target.value = target.value.substring(0, selStart) + target.value.substring(selEnd);
              target.selectionStart = target.selectionEnd = selStart;
              showToast("Cut", "success");
            }
            document.getElementById("desk-ctx-menu")?.remove();
          },
          disabled: !hasSelection,
        },
        {
          label: "Copy",
          action: async () => {
            const text = hasSelection ? target.value.substring(selStart, selEnd) : target.value;
            if (text) {
              await _writeClipboard(text);
              showToast("Copied", "success");
            }
            document.getElementById("desk-ctx-menu")?.remove();
          },
          disabled: !hasSelection && !target.value,
        },
        {
          label: "Paste",
          action: async () => {
            try {
              const { start, end } = getLiveSel();
              target.focus();
              let text = null;
              if (window.YOY?.nativeClipboardGet) {
                const result = await window.YOY.nativeClipboardGet();
                text = result?.text || null;
              }
              if (!text) {
                try {
                  text = await navigator.clipboard.readText();
                } catch (e) {
                  console.warn("[renderer:context-menus:299]", e);
                }
              }
              if (text) {
                target.value = target.value.substring(0, start) + text + target.value.substring(end);
                target.selectionStart = target.selectionEnd = start + text.length;
                target.dispatchEvent(new Event("input", { bubbles: true }));
                showToast("Pasted", "success");
              } else {
                showToast("Paste failed — clipboard empty or access denied", "error");
              }
            } catch (err) {
              showToast("Paste failed", "error");
            }
            document.getElementById("desk-ctx-menu")?.remove();
          },
        },
        { sep: true },
        {
          label: "Select All",
          action: () => {
            target.select();
            document.getElementById("desk-ctx-menu")?.remove();
          },
        },
      ];

      items.forEach((item) => {
        if (item.sep) {
          const sep = document.createElement("div");
          sep.className = "desk-ctx-sep";
          menu.appendChild(sep);
          return;
        }
        const el = document.createElement("div");
        el.className = "desk-ctx-item" + (item.disabled ? " disabled" : "");
        el.textContent = item.label;
        el.style.opacity = item.disabled ? "0.5" : "1";
        el.style.cursor = item.disabled ? "not-allowed" : "pointer";
        if (!item.disabled) {
          el.addEventListener("mousedown", (ev) => {
            ev.stopPropagation();
            item.action();
          });
        }
        menu.appendChild(el);
      });

      document.body.appendChild(menu);
      const vw = window.innerWidth,
        vh = window.innerHeight;
      const mw = menu.offsetWidth || 150,
        mh = menu.offsetHeight || 150;
      menu.style.left = Math.min(e.clientX, vw - mw - 8) + "px";
      menu.style.top = Math.min(e.clientY, vh - mh - 8) + "px";

      setTimeout(() => {
        document.addEventListener("mousedown", () => document.getElementById("desk-ctx-menu")?.remove(), {
          once: true,
        });
        document.addEventListener(
          "keydown",
          (ev) => {
            if (ev.key === "Escape") document.getElementById("desk-ctx-menu")?.remove();
          },
          { once: true },
        );
      }, 50);
    },
    true,
  ); // Use capture phase to intercept before other handlers
}

// ── Window exports for HTML onclick access ──
window.closeSettings = closeSettings;
window.openSettings = openSettings;

// ── Auto-export to window (for cross-file scope sharing) ──
window._closeDeskCtx = _closeDeskCtx;
if (typeof _initInputContextMenus !== "undefined") window._initInputContextMenus = _initInputContextMenus; // AME-W7 guard
window._showDeskCtxMenu = _showDeskCtxMenu;
window.restoreChatInputFocus = restoreChatInputFocus;
