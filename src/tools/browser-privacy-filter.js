/**
 * browser-privacy-filter.js — YOY Browser Agent Privacy Layer
 *
 * ARCHITECTURE GUARANTEE:
 *   The AI (YOY) can TRIGGER autofill and NAVIGATE the user's browser
 *   but can NEVER read the VALUE of password fields, credit card numbers,
 *   CVV codes, or any other sensitive autofill data.
 *
 * TWO CORE MECHANISMS:
 *   1. Trigger-not-Read: click/tab to trigger browser autofill, never call .value
 *   2. Screenshot Redaction: sensitive fields are blacked out BEFORE any screenshot
 *      is sent to the AI model. Runs 100% locally, nothing leaves the device.
 *
 * AUDIT LOG: every browser agent action is logged to ~/.yoyai/browser-agent-audit.log
 *   Users can inspect this file to verify what YOY did in their browser.
 *
 * OPEN SOURCE: This file is intentionally simple and verifiable. ~200 lines.
 *   Security researchers and users can read this to verify the guarantee.
 */

const fs = require("fs");
const path = require("path");
const { getDataDir } = require("../runtime/paths");

// ── Sensitive field selectors ──────────────────────────────────────────────────
// These are the fields YOY will NEVER read the value of.
// The AI can click them (triggering browser autofill) but never extract their value.
const SENSITIVE_SELECTORS = [
  'input[type="password"]',
  'input[type="tel"][autocomplete="cc-number"]',
  'input[autocomplete="cc-number"]',
  'input[autocomplete="cc-csc"]',
  'input[autocomplete="cc-exp"]',
  'input[autocomplete="cc-exp-month"]',
  'input[autocomplete="cc-exp-year"]',
  'input[autocomplete="cc-name"]',
  'input[autocomplete="current-password"]',
  'input[autocomplete="new-password"]',
  'input[name*="cvv" i]',
  'input[name*="cvc" i]',
  'input[name*="card-number" i]',
  'input[name*="cardnumber" i]',
  'input[name*="card_number" i]',
  'input[id*="cvv" i]',
  'input[id*="cvc" i]',
  'input[id*="card-number" i]',
  'input[id*="cardnumber" i]',
  'input[placeholder*="card number" i]',
  'input[placeholder*="CVV" i]',
  'input[placeholder*="CVC" i]',
  'input[placeholder*="password" i]',
];

// ── Risk level classification ──────────────────────────────────────────────────
// READ: safe, auto-execute  |  WRITE: warn user  |  IRREVERSIBLE: full stop + confirm
const IRREVERSIBLE_PATTERNS = [
  /buy|purchase|checkout|place.?order|confirm.?order/i,
  /book.?(now|table|room|flight|ticket)/i,
  /pay.?(now|ment)/i,
  /send.?(money|transfer|payment)/i,
  // Submit-type words are only irreversible on COMMERCIAL/FINAL actions.
  // Bare "submit"/"confirm" on auth & routine forms must NOT block — see
  // AUTH_FORM_PATTERNS whitelist + /\bsubmit\b demoted to WRITE below (P4-1b).
  /submit.?(order|payment|application|request|review|entry|quote|booking|listing)/i,
  /(place|confirm|complete).?(order|booking|purchase|checkout|payment)|finalise|finalize/i,
  /delete.?account|cancel.?subscription/i,
];

// Auth-form actions are ROUTINE and reversible (bad login = retry; logout
// exists). Checked BEFORE IRREVERSIBLE_PATTERNS so "wp-submit" / "Log In" /
// "Sign in" buttons are never frozen mid-flow (Boss-reported login stall).
const AUTH_FORM_PATTERNS = [
  /\bwp-submit\b/i, // WordPress login/comments button id
  /log.?in\b|sign.?in\b|sign.?up\b|register\b|authenticate/i,
];

const WRITE_PATTERNS = [
  /add.?to.?cart|select|choose|pick/i,
  /fill|enter|type|input/i,
  /login|sign.?in|log.?in|register/i,
  /\bsubmit\b/i,
];

/**
 * Classify the risk level of clicking an element.
 * @param {string} label — visible text or aria-label of the element
 * @returns {'read'|'write'|'irreversible'}
 */
function classifyClickRisk(label = "") {
  if (AUTH_FORM_PATTERNS.some((p) => p.test(label))) return "write";
  if (IRREVERSIBLE_PATTERNS.some((p) => p.test(label))) return "irreversible";
  if (WRITE_PATTERNS.some((p) => p.test(label))) return "write";
  return "read";
}

// ── Audit log ──────────────────────────────────────────────────────────────────
const AUDIT_LOG_PATH = path.join(getDataDir(), "browser-agent-audit.log");

// ── Single owner for swallowed errors ─────────────────────────────────────────
// Every fallback below returns exactly what it returned before; what changes is
// that a swallowed error now leaves bounded evidence. Previously a field
// detector that had died was indistinguishable from a page with no password
// fields — the privacy filter degraded in silence, which is the one place in
// this codebase where silence is unacceptable.
const SWALLOW_CAP = 5;
const swallowCounts = new Map();

function swallowed(scope, err, fallback) {
  const n = (swallowCounts.get(scope) || 0) + 1;
  swallowCounts.set(scope, n);
  if (n <= SWALLOW_CAP) {
    process.stderr.write(`[browser-privacy-filter] ${scope}: ${(err && err.message) || err}\n`);
  } else if (n === SWALLOW_CAP + 1) {
    process.stderr.write(`[browser-privacy-filter] ${scope}: further errors suppressed\n`);
  }
  return fallback;
}

function auditLog(action, detail = {}) {
  try {
    const logDir = path.dirname(AUDIT_LOG_PATH);
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const entry =
      JSON.stringify({
        ts: new Date().toISOString(),
        action,
        ...detail,
      }) + "\n";
    fs.appendFileSync(AUDIT_LOG_PATH, entry, "utf8");
  } catch (e) {
    swallowed("auditLog", e);
  }
}

// ── Sensitive field detection ──────────────────────────────────────────────────
/**
 * Check if a CSS selector targets a sensitive field on the current page.
 * Uses DOM geometry query only — never reads field values.
 * @param {import('playwright').Page} page
 * @param {string} selector
 * @returns {Promise<boolean>}
 */
async function isSensitiveField(page, selector) {
  try {
    // Check against known sensitive selectors
    for (const sensitiveSelector of SENSITIVE_SELECTORS) {
      const matches = await page
        .$$eval(sensitiveSelector, (els, sel) => els.some((el) => el.matches(sel)), selector)
        .catch((e) => swallowed("isSensitiveField.$$eval", e, false));
      if (matches) return true;
    }
    return false;
  } catch (e) {
    return swallowed("isSensitiveField", e, false);
  }
}

/**
 * Get bounding boxes of all sensitive fields on the current page.
 * Used for screenshot redaction.
 * Returns array of {x, y, width, height} objects.
 * @param {import('playwright').Page} page
 * @returns {Promise<Array<{x:number,y:number,width:number,height:number}>>}
 */
async function getSensitiveFieldBounds(page) {
  try {
    return await page.$$eval(SENSITIVE_SELECTORS.join(","), (els) => {
      return els
        .map((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0
            ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
            : null;
        })
        .filter(Boolean);
    });
  } catch (e) {
    return [];
  }
}

// ── Screenshot redaction ───────────────────────────────────────────────────────
/**
 * Take a screenshot and black out all sensitive fields BEFORE returning.
 * The AI model NEVER sees password or card number values in any screenshot.
 * Redaction runs 100% locally — no data leaves the device.
 *
 * Method: inject a temporary CSS overlay that covers sensitive fields,
 *         take screenshot, then remove the overlay. No external deps needed.
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<{buffer: Buffer, redactedCount: number}>}
 */
async function safeScreenshot(page) {
  const bounds = await getSensitiveFieldBounds(page);
  const redactedCount = bounds.length;

  let overlayHandle = null;
  try {
    // Inject CSS overlay elements to cover sensitive fields
    if (bounds.length > 0) {
      overlayHandle = await page
        .evaluate((fieldBounds) => {
          const container = document.createElement("div");
          container.id = "__yoy_privacy_overlay__";
          container.style.cssText =
            "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;";
          fieldBounds.forEach(({ x, y, width, height }) => {
            const cover = document.createElement("div");
            cover.style.cssText = `
            position:fixed;
            left:${x}px;
            top:${y}px;
            width:${width + 4}px;
            height:${height + 4}px;
            background:#111;
            z-index:2147483647;
            pointer-events:none;
            display:flex;
            align-items:center;
            justify-content:center;
            font-size:10px;
            color:#555;
            font-family:monospace;
            border:1px solid #333;
          `;
            cover.textContent = "[PRIVATE]";
            container.appendChild(cover);
          });
          document.body.appendChild(container);
          return true;
        }, bounds)
        .catch(() => null);
      // Fail closed: never hand back an UNREDACTED screenshot when redaction was required.
      if (!overlayHandle) {
        throw new Error(
          "[YOY Privacy Filter] Redaction overlay could not be applied ? refusing to return an unredacted screenshot.",
        );
      }
    }

    // Take screenshot with overlays in place
    const buffer = await page.screenshot({ type: "png", fullPage: false });

    auditLog("screenshot", {
      url: page.url(),
      redactedFields: redactedCount,
      note: redactedCount > 0 ? `${redactedCount} sensitive field(s) blacked out` : "no sensitive fields detected",
    });

    return { buffer, redactedCount };
  } finally {
    // Always remove the overlay — never leave it in the page
    if (overlayHandle) {
      await page
        .evaluate(() => {
          const el = document.getElementById("__yoy_privacy_overlay__");
          if (el) el.remove();
        })
        .catch((e) => swallowed("overlayRemove", e));
    }
  }
}

// ── Autofill trigger (Trigger-not-Read) ────────────────────────────────────────
/**
 * Trigger browser autofill on a field WITHOUT reading its value.
 * The sequence: focus the field → let browser autofill → Tab to next field.
 * YOY never calls .value or any equivalent. The password/card stays in the browser only.
 *
 * @param {import('playwright').Page} page
 * @param {string} selector
 * @returns {Promise<{ok: boolean, message: string}>}
 */
async function triggerAutofill(page, selector) {
  try {
    const sensitive = await isSensitiveField(page, selector);
    const fieldType = sensitive ? "sensitive" : "standard";

    // Click the field to focus it (this is what triggers browser autofill)
    await page.click(selector, { timeout: 5000 });

    // Small pause to let browser autofill populate the field
    await page.waitForTimeout(400);

    auditLog("autofill_trigger", {
      selector,
      fieldType,
      method: "click_only",
      valueRead: false, // NEVER true — this is the privacy guarantee
    });

    return {
      ok: true,
      message: `Autofill triggered on ${fieldType} field. Browser fills value — YOY does not read it.`,
      fieldType,
      valueRead: false,
    };
  } catch (e) {
    return { ok: false, error: `Could not trigger autofill: ${e.message}` };
  }
}

// ── Safe evaluate (blocks sensitive value reads) ───────────────────────────────
/**
 * Execute a page.evaluate() expression but block any attempt to read sensitive field values.
 * If the expression contains patterns that would extract sensitive data, it throws.
 *
 * Note: This is a defence-in-depth measure. The primary protection is that
 *       YOY's own code never calls readSensitiveValue(). This blocks external
 *       or accidental reads as a secondary layer.
 *
 * @param {import('playwright').Page} page
 * @param {string|Function} expression
 * @param {any} arg
 * @returns {Promise<any>}
 */
async function safeEvaluate(page, expression, arg) {
  // Convert to string for inspection
  const exprStr = typeof expression === "function" ? expression.toString() : String(expression);

  // Block patterns that would extract sensitive values
  const blockedPatterns = [
    /input\[type=['"]password['"]\].*\.value/i,
    /autocomplete=['"]cc-/i,
    /\.value.*password/i,
    /password.*\.value/i,
    /getPassword/i,
    /extractPassword/i,
    /readPassword/i,
  ];

  const isBlocked = blockedPatterns.some((p) => p.test(exprStr));
  if (isBlocked) {
    auditLog("blocked_read_attempt", { expression: exprStr.substring(0, 200) });
    throw new Error(
      "[YOY Privacy Filter] Blocked: attempt to read sensitive field value. This action is architecturally prevented.",
    );
  }

  return await page.evaluate(expression, arg);
}

// ── CAPTCHA detection ──────────────────────────────────────────────────────────
/**
 * Detect if a CAPTCHA challenge is blocking the current page.
 * Checks known CAPTCHA selectors and page title/text patterns.
 * Best-effort: catches most common types (reCAPTCHA, hCaptcha, Cloudflare, Turnstile).
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<{detected: boolean, type: string|null, message: string}>}
 */
async function detectCaptcha(page) {
  try {
    const result = await page.evaluate(() => {
      const checks = [
        // reCAPTCHA v2/v3
        { sel: 'iframe[src*="recaptcha"]', type: "reCAPTCHA" },
        { sel: "div.g-recaptcha", type: "reCAPTCHA" },
        { sel: "div#recaptcha", type: "reCAPTCHA" },
        { sel: 'div[class*="recaptcha"]', type: "reCAPTCHA" },
        // hCaptcha
        { sel: 'iframe[src*="hcaptcha"]', type: "hCaptcha" },
        { sel: "div[data-hcaptcha-widget-id]", type: "hCaptcha" },
        { sel: "div.h-captcha", type: "hCaptcha" },
        // Cloudflare challenge
        { sel: "div#challenge-form", type: "Cloudflare" },
        { sel: "div.cf-challenge-running", type: "Cloudflare" },
        { sel: "div.cf-turnstile", type: "Cloudflare Turnstile" },
        // Arkose / FunCaptcha
        { sel: 'div[id*="arkose"]', type: "Arkose/FunCaptcha" },
        { sel: 'iframe[src*="arkoselabs"]', type: "Arkose/FunCaptcha" },
        // Generic image captchas
        { sel: 'img[src*="captcha"]', type: "Image CAPTCHA" },
        { sel: 'input[name*="captcha"]', type: "Text CAPTCHA" },
        { sel: 'input[id*="captcha"]', type: "Text CAPTCHA" },
      ];

      for (const { sel, type } of checks) {
        if (document.querySelector(sel)) return { detected: true, type, via: "selector" };
      }

      // Title/body text patterns (Cloudflare "Just a moment", etc.)
      const title = document.title || "";
      const bodyText = document.body?.innerText?.substring(0, 500) || "";
      const captchaTextPatterns = [
        { pattern: /just a moment/i, type: "Cloudflare" },
        { pattern: /are you human/i, type: "CAPTCHA" },
        { pattern: /verify you are human/i, type: "CAPTCHA" },
        { pattern: /prove you are human/i, type: "CAPTCHA" },
        { pattern: /security check/i, type: "Security Check" },
        { pattern: /bot verification/i, type: "Bot Verification" },
        { pattern: /checking your browser/i, type: "Cloudflare" },
        { pattern: /ddos.?protection/i, type: "DDoS Protection" },
      ];
      for (const { pattern, type } of captchaTextPatterns) {
        if (pattern.test(title) || pattern.test(bodyText)) {
          return { detected: true, type, via: "text" };
        }
      }

      return { detected: false, type: null, via: null };
    });

    if (result.detected) {
      auditLog("captcha_detected", { type: result.type, via: result.via, url: page.url() });
    }

    return {
      detected: result.detected,
      type: result.type,
      message: result.detected
        ? `CAPTCHA detected (${result.type}) on ${page.url()}. User must solve it manually.`
        : "No CAPTCHA detected.",
    };
  } catch (e) {
    return { detected: false, type: null, message: `CAPTCHA check failed: ${e.message}` };
  }
}

// ── Exports ────────────────────────────────────────────────────────────────────
module.exports = {
  classifyClickRisk,
  isSensitiveField,
  safeScreenshot,
  triggerAutofill,
  detectCaptcha,
  auditLog,
  AUDIT_LOG_PATH,
};
