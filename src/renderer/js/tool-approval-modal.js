// === Tool Approval Modal — extracted from connect-tail.js (debt beat 2026-11-17 15:16) ===
// COMPLEXITY BATCH 3 (UI state): the onToolApprovalRequest callback was
// cognitive-complexity 138 (sonarjs limit 30). This file is the single owner
// of the devmode approval modal HTML build; the callback keeps wiring only
// (respond() + button handlers + toasts). Flat classic script, same pattern
// as connect-tail.js: MUST load AFTER connect-tail.js (index.html defer
// order) — bare-name refs (_ctEscape) resolve via global lexical scope.
// Helpers are mechanical extractions of the original build block
// (connect-tail.js L105-291) as early-return chains preserving evaluation
// order — rendered HTML is byte-identical to the pre-split inline build.

function _tamToolFlags(toolName) {
  return {
    isWrite: toolName === "write_source_file",
    isHITL: toolName === "request_user_confirmation",
    isShell: toolName === "run_command",
    isScreenshot: toolName === "take_screenshot",
    isFileWrite: toolName === "write_file" || toolName === "save_file" || toolName === "file_save_smart",
    isClipboard: toolName === "clipboard_read",
    isFileRead: toolName === "read_file",
    isBrowser: toolName === "open_url",
    isDesktop: toolName === "desktop_automation",
  };
}

// ── Argument scope (COPY HONESTY, 2026-11-24) ────────────────────────────────
// "Always Allow" and "This Session" persist a PER-ARGUMENT key for these tool
// families — src/main/approval-memory.js:41 (persisted) and
// src/init-subsystems.js:461 (session) both route through the scope key, so
// approving one file path / command / URL does NOT cover the next one.
// The footer used to say "Always = never asked again", which is false for every
// family below: the user clicked Always, got asked again on file #2, and read a
// correct re-prompt as a frozen app. The copy now states the real scope.
// Mirrors src/shared/approval-scope-tools.js (single owner). The renderer is a
// flat classic script with no require, hence the inline copy — the parity test
// (src/tests/unit/approval-modal-scoped-copy.test.js) fails if they drift.
const _TAM_FILE_SCOPED = [
  "read_file",
  "read_file_chunk",
  "write_file",
  "save_file",
  "append_file",
  "append",
  "edit",
  "edit_file",
  "write_source_file",
  "patch_source_file",
];
const _TAM_COMMAND_SCOPED = ["shell_exec", "run_command", "run_shell", "powershell", "exec_command"];
const _TAM_BROWSER_SCOPED = [
  "open_url",
  "web_navigate",
  "web_click",
  "web_type",
  "web_get_text",
  "web_screenshot",
  "web_get_html",
  "web_extract_links",
  "web_wait_for",
  "web_search_google",
];

/** "path" | "command" | "url" | "arguments" | null (null = tool name is enough). */
function _tamScopeKind(toolName) {
  if (typeof toolName !== "string" || !toolName) return null;
  if (_TAM_FILE_SCOPED.includes(toolName)) return "path";
  if (_TAM_COMMAND_SCOPED.includes(toolName)) return "command";
  if (_TAM_BROWSER_SCOPED.includes(toolName)) return "url";
  if (toolName.startsWith("mcp_")) return "arguments";
  return null;
}

// Risk level — use passed value, fall back to sensible per-tool defaults
function _tamRiskLevel(args, f) {
  if (args.risk) return args.risk;
  if (f.isWrite) return "high";
  if (f.isShell) return "medium";
  if (f.isFileWrite) return "medium";
  if (f.isScreenshot) return "medium";
  if (f.isClipboard) return "low";
  if (f.isFileRead) return "low";
  if (f.isBrowser) return "low";
  return "medium";
}

const _TAM_RISK_META = {
  high: {
    label: "HIGH RISK",
    bg: "#fef2f2",
    color: "#dc2626",
    border: "#fecaca",
  },
  medium: {
    label: "MEDIUM RISK",
    bg: "#fffbeb",
    color: "#d97706",
    border: "#fde68a",
  },
  low: {
    label: "LOW RISK",
    bg: "#f0fdf4",
    color: "#16a34a",
    border: "#bbf7d0",
  },
};

// Label + icon by tool type
function _tamLabel(toolName, f) {
  if (f.isWrite) return "⚠️ Source File Edit";
  if (f.isHITL) return "🛑 Confirmation Required";
  if (f.isShell) return "⚡ Shell Command";
  if (f.isScreenshot) return "📸 Screen Capture";
  if (f.isFileWrite) return "📝 File Write";
  if (f.isClipboard) return "📋 Clipboard Access";
  if (f.isFileRead) return "📄 File Read";
  if (f.isBrowser) return "🌐 Open in Browser";
  if (f.isDesktop) return "🖱️ Keyboard / Mouse Control";
  return `🔧 Tool Request: ${toolName}`;
}

// Toast-facing label (single owner — the wiring toasts reuse the same logic
// without re-deriving flags by hand).
function _tamToolLabel(toolName) {
  return _tamLabel(toolName, _tamToolFlags(toolName));
}

// Detail content — white-background code/info blocks
function _tamDetail(args, f) {
  const codeBg = "#f8fafc";
  const codeColor = "#1e293b";
  const privacyCard = (msg) =>
    `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 12px;font-size:12px;color:#92400e;line-height:1.5;">⚠️ ${_ctEscape(msg)}</div>`;
  if (f.isWrite) {
    return `<pre style="background:${codeBg};color:${codeColor};border:1px solid #e2e8f0;padding:12px;border-radius:8px;font-size:12px;max-height:260px;overflow-y:auto;white-space:pre-wrap;word-break:break-all;font-family:monospace;">${(args.diffSummary || "").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>`;
  }
  if (f.isHITL) {
    return `<div style="background:${codeBg};border:1px solid #e2e8f0;border-radius:8px;padding:12px;">
            <div style="font-size:13px;font-weight:700;color:#0D2260;margin-bottom:6px;">${(args.action || "").replace(/</g, "&lt;")}</div>
            <div style="font-size:12px;color:#44585C;white-space:pre-wrap;line-height:1.6;">${(args.details || "").replace(/</g, "&lt;")}</div>
          </div>`;
  }
  if (f.isShell) {
    return `<pre style="background:${codeBg};color:${codeColor};border:1px solid #e2e8f0;padding:12px 14px;border-radius:8px;font-size:13px;max-height:200px;overflow-y:auto;white-space:pre-wrap;word-break:break-all;font-family:'SF Mono','Fira Code',monospace;">$ ${(args.command || args.preview || "").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>`;
  }
  if (f.isScreenshot) {
    return privacyCard(args.privacy || "Screen content may include personal data, passwords, or private information.");
  }
  if (f.isFileWrite) {
    return `<pre style="background:${codeBg};color:${codeColor};border:1px solid #e2e8f0;padding:10px 14px;border-radius:8px;font-size:12px;white-space:pre-wrap;word-break:break-all;font-family:'SF Mono','Fira Code',monospace;">${(args.path || args.preview || "(path not specified)").replace(/</g, "&lt;")}</pre>`;
  }
  if (f.isClipboard) {
    return privacyCard(args.privacy || "Clipboard may contain passwords, API keys, or sensitive data.");
  }
  if (f.isFileRead) {
    return `<pre style="background:${codeBg};color:${codeColor};border:1px solid #e2e8f0;padding:10px 14px;border-radius:8px;font-size:12px;white-space:pre-wrap;word-break:break-all;font-family:'SF Mono','Fira Code',monospace;">${(args.preview || "(path not specified)").replace(/</g, "&lt;")}</pre>`;
  }
  if (f.isBrowser) {
    return `<pre style="background:${codeBg};color:${codeColor};border:1px solid #e2e8f0;padding:10px 14px;border-radius:8px;font-size:12px;white-space:pre-wrap;word-break:break-all;font-family:'SF Mono','Fira Code',monospace;">${(args.preview || "(URL not specified)").replace(/</g, "&lt;")}</pre>`;
  }
  if (f.isDesktop) {
    return `<div style="background:${codeBg};border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;font-size:13px;color:${codeColor};line-height:1.5;">${(args.preview || "(action not specified)").replace(/</g, "&lt;")}</div>
          ${privacyCard("Keyboard and mouse control can interact with any open window on your screen.")}`;
  }
  // Generic fallback — show description if available, else pretty-print args
  if (_ctEscape(args.description)) {
    return `<div style="background:${codeBg};border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;font-size:13px;color:${codeColor};line-height:1.5;">${args.description.replace(/</g, "&lt;")}</div>`;
  }
  return `<pre style="background:${codeBg};color:${codeColor};border:1px solid #e2e8f0;padding:12px;border-radius:8px;font-size:12px;max-height:260px;overflow-y:auto;white-space:pre-wrap;word-break:break-all;font-family:monospace;">${JSON.stringify(args, null, 2).replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>`;
}

// Subtext
function _tamSubtext(toolName, args, f) {
  if (f.isWrite) {
    return "YOY wants to modify one of its source files. Review the changes before allowing.";
  }
  if (f.isHITL) {
    return "YOY requires your approval before it can proceed with this action.";
  }
  if (f.isShell) {
    return _ctEscape(args.description) || "YOY wants to run a shell command on your computer.";
  }
  if (f.isScreenshot) {
    return "YOY wants to capture a screenshot of your screen.";
  }
  if (f.isFileWrite) {
    return _ctEscape(args.description) || "YOY wants to write a file to your system.";
  }
  if (f.isClipboard) {
    return "YOY wants to read your clipboard contents.";
  }
  if (f.isFileRead) {
    return _ctEscape(args.description) || "YOY wants to read a file from your computer.";
  }
  if (f.isBrowser) {
    return _ctEscape(args.description) || "YOY wants to open this URL in your browser.";
  }
  if (f.isDesktop) {
    return _ctEscape(args.description) || "YOY wants to control your keyboard and mouse.";
  }
  return (
    args.description || `YOY wants to use <strong style="color:#008080">${toolName}</strong>. Review before allowing.`
  );
}

// Build the devmode approval overlay node (single owner since COMPLEXITY
// BATCH 3). Wiring (respond + onclick handlers) stays in connect-tail.js.
function buildApprovalModal({ requestId, toolName, args }) {
  const overlay = document.createElement("div");
  // Use requestId in the overlay ID — multiple simultaneous approvals each get a unique ID.
  // A hardcoded ID caused getElementById to find the FIRST overlay, not the clicked one,
  // so clicked buttons appeared to do nothing (wrong overlay was removed).
  overlay.id = `devmode-approval-overlay-${requestId}`;
  overlay.style.cssText = [
    "position:fixed;inset:0;z-index:99999",
    "background:rgba(13,34,96,0.35)",
    "backdrop-filter:blur(4px)",
    "-webkit-backdrop-filter:blur(4px)",
    "display:flex;align-items:center;justify-content:center",
    "font-family:Inter,sans-serif",
  ].join(";");

  const f = _tamToolFlags(toolName);
  const riskLevel = _tamRiskLevel(args, f);
  const risk = _TAM_RISK_META[riskLevel] || _TAM_RISK_META.medium;
  const label = _tamLabel(toolName, f);
  const detail = _tamDetail(args, f);
  const subtext = _tamSubtext(toolName, args, f);

  // "Always Allow" offered for ALL tool types except HITL (request_user_confirmation).
  // HITL gates are intentional per-action checkpoints — they must always prompt.
  // Everything else (shell low/medium/high, file writes, browser, generic tools)
  // should let the user permanently trust a tool they've validated.
  const showAlwaysAllow = !f.isHITL;

  // Footer honesty: for an argument-scoped tool the grant covers ONE argument,
  // so promising "never asked again" is false and a legitimate re-prompt reads
  // as a frozen app. Non-scoped tools keep the original wording because for
  // them the bare tool name really is persisted.
  const _scopeKind = _tamScopeKind(toolName);
  const _scopeNoun =
    _scopeKind === "path"
      ? "file path"
      : _scopeKind === "command"
        ? "command"
        : _scopeKind === "url"
          ? "URL"
          : _scopeKind === "arguments"
            ? "arguments"
            : null;
  const trustNote = _scopeNoun
    ? `This Session = only this exact ${_scopeNoun} until you restart &nbsp;·&nbsp; Always = only this exact ${_scopeNoun}, saved permanently (a different ${_scopeNoun} asks again)`
    : `This Session = approved until you restart &nbsp;·&nbsp; Always = never asked again`;

  overlay.innerHTML = `
          <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;padding:28px;max-width:600px;width:92%;color:#0f172a;box-shadow:0 20px 60px rgba(13,34,96,0.12);">

            <!-- Header row: icon + title + risk badge -->
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:6px;">
              <div style="font-size:17px;font-weight:700;color:#0D2260;line-height:1.3;">${label}</div>
              <span style="flex-shrink:0;font-size:10px;font-weight:700;padding:3px 9px;border-radius:20px;background:${risk.bg};color:${risk.color};border:1px solid ${risk.border};white-space:nowrap;letter-spacing:.3px;">${risk.label}</span>
            </div>

            <div style="font-size:12px;color:#44585C;margin-bottom:14px;line-height:1.6;">${subtext}</div>

            ${detail}
            ${f.isWrite && args.reason ? `<div style="font-size:12px;color:#44585C;margin-top:10px;padding:8px 12px;background:#f8fafc;border-radius:6px;border-left:3px solid #008080;"><b>Reason:</b> ${_ctEscape(args.reason)}</div>` : ""}

            <!-- Action buttons -->
            <div style="display:flex;gap:8px;margin-top:20px;justify-content:flex-end;flex-wrap:wrap;align-items:center;">
              <button id="devmode-reject-btn" style="padding:9px 20px;border-radius:8px;border:1.5px solid #e2e8f0;background:#ffffff;color:#64748b;cursor:pointer;font-size:13px;font-weight:600;transition:all .15s;" onmouseover="this.style.borderColor='#dc2626';this.style.color='#dc2626';" onmouseout="this.style.borderColor='#e2e8f0';this.style.color='#64748b';">✕ ${f.isHITL ? "Cancel" : "Deny"}</button>
              <button id="devmode-approve-btn" style="padding:9px 20px;border-radius:8px;border:none;background:#008080;color:#fff;cursor:pointer;font-size:13px;font-weight:600;box-shadow:0 2px 8px rgba(0,128,128,.3);">✓ Allow Once</button>
              ${showAlwaysAllow ? `<button id="devmode-session-btn" style="padding:9px 20px;border-radius:8px;border:none;background:#4682B4;color:#fff;cursor:pointer;font-size:13px;font-weight:600;box-shadow:0 2px 8px rgba(70,130,180,.3);">🔄 This Session</button>` : ""}
              ${showAlwaysAllow ? `<button id="devmode-always-btn" style="padding:9px 20px;border-radius:8px;border:none;background:#0D2260;color:#fff;cursor:pointer;font-size:13px;font-weight:600;box-shadow:0 2px 8px rgba(13,34,96,.25);">⭐ Always Allow</button>` : ""}
            </div>
            ${showAlwaysAllow ? `<div style="font-size:10px;color:#94a3b8;margin-top:8px;text-align:right;">${trustNote}</div>` : ""}
          </div>`;

  return overlay;
}
