// Command Palette - extracted from index.html Block 1a

let _cmdPaletteVisible = false;
let _cmdPaletteIdx = 0;
let _cmdFiltered = [];

// YOY_COMMANDS lives in index-inline-1.js inside its DOMContentLoaded
// callback (function scope), so it is NOT a global here. Resolve it via
// the window export so the palette never throws a ReferenceError.
function _getYoyCommands() {
  try {
    if (typeof YOY_COMMANDS !== "undefined" && Array.isArray(YOY_COMMANDS)) return YOY_COMMANDS;
  } catch (e) {
    console.debug("[cmd-palette] YOY_COMMANDS probe failed:", e && e.message); /* fall through */
  }
  if (Array.isArray(window.YOY_COMMANDS)) return window.YOY_COMMANDS;
  return null;
}

function _renderCommandPalette(filter) {
  const palette = document.getElementById("command-palette");
  if (!palette) return;
  const _cmds = _getYoyCommands();
  if (!_cmds) {
    console.warn("[renderer:command-palette] YOY_COMMANDS not available yet; palette skipped");
    return;
  }
  const q = (filter || "").replace(/^\//, "").toLowerCase();
  _cmdFiltered = _cmds.filter((c) => {
    if (q === "") return true;
    return c.cmd.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q);
  });
  if (_cmdFiltered.length === 0) {
    _hideCommandPalette();
    return;
  }
  _cmdPaletteIdx = Math.min(_cmdPaletteIdx, _cmdFiltered.length - 1);
  let currentCat = "";
  let html = "";
  _cmdFiltered.forEach((c, i) => {
    if (c.cat !== currentCat) {
      currentCat = c.cat;
      html += '<div class="command-palette-header">' + currentCat + "</div>";
    }
    const active = i === _cmdPaletteIdx ? " active" : "";
    html += '<div class="command-palette-item' + active + '" data-idx="' + i + '" onclick="_selectCommand(' + i + ')">';
    html += '<span class="cmd-icon">' + c.icon + "</span>";
    html += '<span class="cmd-name">' + c.cmd + "</span>";
    html += '<span class="cmd-desc">' + c.desc + "</span>";
    html += "</div>";
  });
  html +=
    '<div class="command-palette-footer"><kbd>↑↓</kbd> Navigate &nbsp; <kbd>Enter</kbd> Select &nbsp; <kbd>Esc</kbd> Close</div>';
  palette.innerHTML = html;
  palette.classList.add("visible");
  _cmdPaletteVisible = true;
}

function _hideCommandPalette() {
  const palette = document.getElementById("command-palette");
  if (palette) {
    palette.classList.remove("visible");
    palette.innerHTML = "";
  }
  _cmdPaletteVisible = false;
  _cmdPaletteIdx = 0;
}

function _selectCommand(idx) {
  const c = _cmdFiltered[idx];
  if (!c) return;
  const input = document.getElementById("message-input");
  if (input) {
    input.value = c.cmd + " ";
    input.focus();
  }
  _hideCommandPalette();
}

// Hook into existing input listener
const _origMsgInput = document.getElementById("message-input");
if (_origMsgInput) {
  _origMsgInput.addEventListener("input", (e) => {
    const val = e.target.value;
    if (val.startsWith("/")) {
      _renderCommandPalette(val);
    } else if (_cmdPaletteVisible) {
      _hideCommandPalette();
    }
  });

  // Override keydown for palette navigation
  _origMsgInput.addEventListener(
    "keydown",
    (e) => {
      if (!_cmdPaletteVisible) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        _cmdPaletteIdx = Math.min(_cmdPaletteIdx + 1, _cmdFiltered.length - 1);
        _renderCommandPalette(_origMsgInput.value);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        _cmdPaletteIdx = Math.max(_cmdPaletteIdx - 1, 0);
        _renderCommandPalette(_origMsgInput.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        _hideCommandPalette();
      } else if (e.key === "Enter" && !e.shiftKey && _cmdFiltered.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        _selectCommand(_cmdPaletteIdx);
      } else if (e.key === "Tab") {
        e.preventDefault();
        _selectCommand(_cmdPaletteIdx);
      }
    },
    true,
  ); // capture phase to intercept before send
}

// Close palette when clicking outside
document.addEventListener("click", (e) => {
  if (_cmdPaletteVisible && !e.target.closest(".command-palette") && !e.target.closest("#message-input")) {
    _hideCommandPalette();
  }
});
if (typeof _initInputContextMenus === "function") _initInputContextMenus(); // AME-W7 guarded call

// Clock display

// ── Auto-export to window (for cross-file scope sharing) ──
// W333: tap-to-open — phone/remote users tap ⌘ instead of typing "/" blind.
function _openCommandPalette(ev) {
  if (ev && ev.preventDefault) ev.preventDefault();
  const input = document.getElementById("message-input");
  if (!input) return;
  _renderCommandPalette("/");
  input.focus();
}

window._hideCommandPalette = _hideCommandPalette;
window._renderCommandPalette = _renderCommandPalette;
window._selectCommand = _selectCommand;
window._openCommandPalette = _openCommandPalette;
