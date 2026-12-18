// [R15-B8] Dangerous-action gate — irreversible browser actions need a human.
// Pure module so tests can verify the pattern WITHOUT a live CDP connection.
// Mirrors the inline regex inside cdp-browser.js click() — keep both in sync
// (source-guard test enforces this).

// Irreversible / financial actions. Deliberately NARROW:
// ordinary "submit" (login, search, forms) must NOT be blocked.
const DANGER_SOURCE = String.raw`place\s*order|buy\s*now|purchase|payment|checkout|pay\s*now|submit\s+order|confirm\s+(the\s+)?(order|payment|purchase|booking)|send\s+(money|transfer|payment)|donate(\s+now)?|renew\s+subscription|delete\s+(my\s+)?account`;

const DANGER_PATTERN = new RegExp(DANGER_SOURCE, "i");

function isDangerousLabel(label) {
  if (!label || typeof label !== "string") return false;
  return DANGER_PATTERN.test(label.trim());
}

// Compose the label a click() would see — same order as the inline version.
function labelForElement(el) {
  if (!el) return "";
  const inner = (el.innerText || el.value || el.getAttribute("aria-label") || "");
  return ((inner + " " + (el.id || "") + " " + (el.name || ""))).trim();
}

module.exports = { DANGER_SOURCE, DANGER_PATTERN, isDangerousLabel, labelForElement };
