/**
 * web-browser-agent-tasks.js — AGENT_TOOLS part 2: form/task-flow tools.
 * [AME C83] phase-3 split from web-browser-agent-tools.js (was 45.1KB/1,185L).
 * Zone moved byte-verbatim (zone sha256:0b5564f84eed145d); methods return through
 * the agentTasksPart() factory and are composed into AGENT_TOOLS via object
 * spread at the original seam (key order preserved).
 */
const { S, NO_AGENT_SESSION, getPlaywrightForAgent, getPrivacyFilter, saveCheckpoint,
  loadCheckpoint, _adoptGlobalAgent, _syncGlobalAgent, _resetSelectorHealCache,
  PLAYWRIGHT_MISSING } = require("./web-browser-agent-session");
// [2026-12-12] Single launch owner: system-browser fallback (see playwright-launch.js).
const { launchChromium } = require("./playwright-launch");

// ── price-monitor single owners (CC67→0, 2026-11-18 beat) ─────────────────────────────
// Extracted verbatim from web_agent_price_monitor: same statements, same order,
// same result shapes — only the nesting depth left the dispatcher.
// _pmPersist is the ONE owner of the save-callback warn trail (was 3 inline copies).

async function _pmLoadMonitors() {
  if (!S._getPriceMonitorsCallback) return [];
  const cfg = await S._getPriceMonitorsCallback().catch(() => null);
  return Array.isArray(cfg) ? cfg : [];
}

async function _pmPersist(monitors) {
  if (S._savePriceMonitorsCallback)
    await S._savePriceMonitorsCallback(monitors).catch((e) => console.warn("[PRICE-MONITOR] save failed:", e?.message || e));
}

function _pmListResult(monitors, currency) {
  return {
    ok: true,
    monitors,
    count: monitors.length,
    message:
      monitors.length === 0
        ? "No price monitors active."
        : monitors
            .map(
              (m) =>
                `[${m.id}] ${m.url} — Target: ${currency}${m.targetPrice} (${m.direction}) | Last: ${m.lastPrice ? currency + m.lastPrice : "not yet checked"}`,
            )
            .join("\n"),
  };
}

function _pmNewMonitor({ url, selector, targetPrice, direction, currency }) {
  return {
    id: `pm_${Date.now()}`,
    url,
    selector,
    targetPrice: parseFloat(targetPrice),
    direction,
    currency: currency || "$",
    lastPrice: null,
    lastChecked: null,
    alertSent: false,
    createdAt: new Date().toISOString(),
  };
}

async function _pmStartArm({ url, selector, targetPrice, direction, currency, monitors }) {
  if (!url) return { ok: false, error: "url is required for action=start" };
  if (!selector)
    return { ok: false, error: "selector is required for action=start — CSS selector of the price element" };
  if (!targetPrice) return { ok: false, error: "targetPrice is required for action=start" };

  const newMonitor = _pmNewMonitor({ url, selector, targetPrice, direction, currency });
  monitors.push(newMonitor);
  await _pmPersist(monitors);

  getPrivacyFilter().auditLog("price_monitor_start", { id: newMonitor.id, url, targetPrice, direction });
  return {
    ok: true,
    monitor: newMonitor,
    message: `✅ Price monitor started [${newMonitor.id}]: watching ${url} for ${direction === "below" ? "price below" : direction === "above" ? "price above" : "any change in"} ${currency}${targetPrice}. Call web_agent_price_monitor with action='check' to run a check now, or use manage_schedule to automate periodic checks.`,
  };
}

function _pmTargetMet(monitor, priceNum) {
  if (Number.isNaN(priceNum)) return false;
  if (monitor.direction === "below") return priceNum <= monitor.targetPrice;
  if (monitor.direction === "above") return priceNum >= monitor.targetPrice;
  if (monitor.direction === "any") return true;
  return false;
}

function _pmPriceHit(monitor, priceText) {
  // Parse numeric price from text (strips currency symbols, commas, spaces)
  const priceNum = parseFloat(priceText.replace(/[^0-9.]/g, ""));
  monitor.lastPrice = Number.isNaN(priceNum) ? null : priceNum;
  monitor.lastChecked = new Date().toISOString();
  monitor.alertSent = false; // reset on new check

  const targetMet = _pmTargetMet(monitor, priceNum);
  return {
    id: monitor.id,
    url: monitor.url,
    currentPrice: priceNum,
    targetPrice: monitor.targetPrice,
    direction: monitor.direction,
    targetMet,
    priceText,
    alert: targetMet
      ? `🚨 ALERT: Price target met! ${monitor.currency}${priceNum} is ${monitor.direction} ${monitor.currency}${monitor.targetPrice}`
      : null,
  };
}

async function _pmCheckOne(ctx, monitor, results) {
  try {
    // [P1-1] Headless price-check page — lane-tagged + audited,
    // never anonymous.
    const page = await require("./lane-governor").createTracked(ctx, {
      lane: "price_monitor",
      wantUrl: monitor.url,
      why: "headless price check",
    });
    await page.goto(monitor.url, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForTimeout(1000); // let dynamic prices load

    // Extract price text from selector
    const priceText = await page.textContent(monitor.selector, { timeout: 5000 }).catch(() => null);
    await page.close();

    if (!priceText) {
      results.push({
        id: monitor.id,
        url: monitor.url,
        error: "Price element not found",
        selector: monitor.selector,
      });
      return;
    }
    results.push(_pmPriceHit(monitor, priceText));
  } catch (e) {
    /* non-fatal: per-monitor failure recorded in results and returned to the caller */
    results.push({ id: monitor.id, url: monitor.url, error: e.message });
  }
}

async function _pmCheckArm({ monitors }) {
  if (monitors.length === 0) {
    return { ok: true, message: "No monitors to check. Start one with action=start." };
  }

  // Check each monitor using headless Playwright
  const pw = await getPlaywrightForAgent();
  if (!pw) return PLAYWRIGHT_MISSING;

  const results = [];
  let checkBrowser = null;

  try {
    checkBrowser = await launchChromium(pw, { headless: true });
    const ctx = await checkBrowser.newContext();

    for (const monitor of monitors) {
      await _pmCheckOne(ctx, monitor, results);
    }
  } finally {
    if (checkBrowser) await checkBrowser.close().catch((e) => console.warn("[PRICE-MONITOR] close failed:", e?.message || e));
  }

  // Save updated monitors with last prices
  await _pmPersist(monitors);

  const alerts = results.filter((r) => r.targetMet && !r.error);
  getPrivacyFilter().auditLog("price_monitor_check", { checked: results.length, alerts: alerts.length });

  return {
    ok: true,
    results,
    alertCount: alerts.length,
    alerts: alerts.map((a) => a.alert),
    message:
      alerts.length > 0
        ? alerts.map((a) => a.alert).join("\n")
        : `Checked ${results.length} monitor(s). No targets hit yet. Current prices: ${results
            .filter((r) => r.currentPrice)
            .map((r) => `${r.currentPrice}`)
            .join(", ")}`,
  };
}

async function _pmStopArm({ id, monitors }) {
  if (!id) return { ok: false, error: "id is required for action=stop" };
  const remaining = monitors.filter((m) => m.id !== id);
  if (remaining.length === monitors.length) return { ok: false, error: `No monitor found with id: ${id}` };

  await _pmPersist(remaining);
  return { ok: true, message: `Price monitor [${id}] stopped and removed.` };
}

function agentTasksPart() {
  return {
  /**
   * web_agent_fill_profile — Fill common form fields from the user's saved profile.
   *
   * Uses the profile saved in YOY config (name, email, phone, address) to
   * automatically fill non-sensitive fields. The AI never needs to know the
   * user's address or phone number — it just calls this tool and the fields are filled.
   *
   * Profile fields (all optional, only fills what's saved):
   *   firstName, lastName, fullName, email, phone, address1, address2,
   *   city, state, postcode, country
   *
   * Safe: only fills non-sensitive fields. Never fills password/card fields.
   */
  async web_agent_fill_profile({ fieldMap = null } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;

    // Get profile from config via callback
    let profile = {};
    if (S._getProfileCallback) {
      profile = (await S._getProfileCallback()) || {};
    }

    if (Object.keys(profile).length === 0) {
      return {
        ok: false,
        message:
          "No browser profile saved yet. Ask the user to set up their profile: name, email, phone, address. They can save it via YOY Settings → Browser Agent Profile.",
        profileEmpty: true,
      };
    }

    const pf = getPrivacyFilter();

    // Default field map — common selector patterns → profile key
    // User can override with custom fieldMap if the site uses unusual selectors
    const defaultFieldMap = {
      // Name fields
      'input[autocomplete="given-name"], input[name*="firstName" i], input[id*="first" i][type="text"]': "firstName",
      'input[autocomplete="family-name"], input[name*="lastName" i], input[id*="last" i][type="text"]': "lastName",
      'input[autocomplete="name"], input[name*="fullName" i], input[name*="full_name" i]': "fullName",
      // Contact
      'input[autocomplete="email"], input[type="email"], input[name*="email" i]': "email",
      'input[autocomplete="tel"], input[type="tel"], input[name*="phone" i], input[name*="mobile" i]': "phone",
      // Address
      'input[autocomplete="address-line1"], input[name*="address1" i], input[id*="address1" i]': "address1",
      'input[autocomplete="address-line2"], input[name*="address2" i], input[id*="address2" i]': "address2",
      'input[autocomplete="address-level2"], input[name*="city" i], input[id*="city" i]': "city",
      'input[autocomplete="address-level1"], input[name*="state" i], input[id*="state" i]': "state",
      'input[autocomplete="postal-code"], input[name*="postcode" i], input[name*="zip" i], input[id*="postcode" i]':
        "postcode",
      'input[autocomplete="country"], input[name*="country" i], select[name*="country" i]': "country",
    };

    const activeMap = fieldMap || defaultFieldMap;
    const filled = [];
    const skipped = [];

    for (const [selector, profileKey] of Object.entries(activeMap)) {
      const value = profile[profileKey];
      if (!value) continue; // not in profile, skip

      // Try each selector in the comma-separated list
      const selectors = selector.split(",").map((s) => s.trim());
      for (const sel of selectors) {
        try {
          const el = await S._agentPage.$(sel);
          if (!el) continue;

          // Safety check — never fill sensitive fields
          const sensitive = await pf.isSensitiveField(S._agentPage, sel);
          if (sensitive) {
            skipped.push({ sel, reason: "sensitive_field" });
            continue;
          }

          await S._agentPage.fill(sel, String(value), { timeout: 3000 });
          filled.push({ field: profileKey, selector: sel, value: value.toString().substring(0, 3) + "***" });
          break; // found + filled, move to next mapping
        } catch (e) {
          /* expected: selector not found or not fillable — candidate loop tries the next profile mapping (non-fatal) */
        }
      }
    }

    pf.auditLog("fill_profile", { filled: filled.length, skipped: skipped.length });

    return {
      ok: true,
      filled,
      skipped,
      profileFields: Object.keys(profile).filter((k) => profile[k]),
      message:
        filled.length > 0
          ? `Filled ${filled.length} field(s) from your saved profile.`
          : "No matching fields found on this page for your profile data.",
    };
  },

  /**
   * web_agent_checkpoint — Save current task progress.
   *
   * Records where the agent is in a multi-step task so it can resume
   * if interrupted. Call after each major step.
   */
  async web_agent_checkpoint({ task, step, totalSteps, description, completedSteps = [] } = {}) {
    const url = S._agentPage ? S._agentPage.url() : null;
    const checkpoint = saveCheckpoint({
      task: task || "Unknown task",
      currentUrl: url,
      step: step || 1,
      totalSteps: totalSteps || null,
      description: description || "",
      completedSteps: completedSteps,
      startedAt: loadCheckpoint()?.startedAt || new Date().toISOString(),
    });

    if (!checkpoint) {
      return { ok: false, message: "Failed to save checkpoint (disk write error)." };
    }

    return {
      ok: true,
      checkpoint,
      message: `Checkpoint saved: step ${step || 1}${totalSteps ? "/" + totalSteps : ""} — "${description || task}"`,
    };
  },

  /**
   * web_agent_resume — Load the last saved task checkpoint.
   *
   * Returns the last checkpoint saved by web_agent_checkpoint.
   * Use at session start to check if there's an incomplete task to resume.
   */
  async web_agent_resume() {
    const checkpoint = loadCheckpoint();
    if (!checkpoint) {
      return { ok: true, hasCheckpoint: false, message: "No saved checkpoint found. Starting fresh." };
    }

    const ageMs = Date.now() - new Date(checkpoint.updatedAt).getTime();
    const ageMin = Math.round(ageMs / 60000);

    return {
      ok: true,
      hasCheckpoint: true,
      checkpoint,
      ageMinutes: ageMin,
      message: `Found checkpoint from ${ageMin} minutes ago: "${checkpoint.task}" at step ${checkpoint.step}${checkpoint.totalSteps ? "/" + checkpoint.totalSteps : ""} (${checkpoint.currentUrl})`,
    };
  },

  /**
   * web_agent_smart_fill — Intelligent one-shot form fill.
   *
   * Scans ALL form fields on the current page and handles each appropriately:
   *   - Non-sensitive fields (name, email, phone, address) → fill from saved profile
   *   - Sensitive fields (password, card number, CVV) → trigger browser autofill
   *   - Fields not in profile → flag as "needs user input"
   *
   * Returns a full per-field report so the AI can tell the user exactly
   * what was filled, what was autofilled, and what still needs manual input.
   */
  async web_agent_smart_fill() {
    if (!S._agentPage) return NO_AGENT_SESSION;

    const pf = getPrivacyFilter();

    // Get profile
    let profile = {};
    if (S._getProfileCallback) profile = (await S._getProfileCallback()) || {};

    // Gather all visible, fillable form fields
    const fields = await S._agentPage
      .$$eval(
        'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), select, textarea',
        (els) =>
          els
            .filter((el) => el.offsetParent !== null) // only visible
            .map((el) => ({
              tagName: el.tagName.toLowerCase(),
              type: el.type || "",
              name: el.name || "",
              id: el.id || "",
              placeholder: el.placeholder || "",
              autocomplete: el.autocomplete || "",
              label: el.labels?.[0]?.textContent?.trim() || "",
            })),
      )
      .catch(() => []);

    const report = { filled: [], autofilled: [], skipped: [], needsInput: [] };

    // Profile field mapping heuristics
    const heuristics = [
      { keys: ["given-name", "firstname", "first_name", "first-name", "fname"], profileKey: "firstName" },
      { keys: ["family-name", "lastname", "last_name", "last-name", "lname", "surname"], profileKey: "lastName" },
      { keys: ["name", "fullname", "full_name", "full-name"], profileKey: "fullName" },
      { keys: ["email", "e-mail", "mail"], profileKey: "email" },
      { keys: ["tel", "phone", "mobile", "cellphone", "cell"], profileKey: "phone" },
      { keys: ["address", "address1", "addr1", "street"], profileKey: "address1" },
      { keys: ["address2", "addr2", "apt", "suite", "unit"], profileKey: "address2" },
      { keys: ["city", "suburb", "town"], profileKey: "city" },
      { keys: ["state", "province", "region"], profileKey: "state" },
      { keys: ["postal", "postcode", "zipcode", "zip"], profileKey: "postcode" },
      { keys: ["country"], profileKey: "country" },
    ];

    function matchProfileKey(field) {
      const haystack = [field.autocomplete, field.name, field.id, field.placeholder, field.label]
        .join(" ")
        .toLowerCase();
      for (const { keys, profileKey } of heuristics) {
        if (keys.some((k) => haystack.includes(k))) return profileKey;
      }
      return null;
    }

    for (const field of fields) {
      const isSensitive =
        field.type === "password" ||
        [
          "cc-number",
          "cc-csc",
          "cc-exp",
          "cc-exp-month",
          "cc-exp-year",
          "cc-name",
          "current-password",
          "new-password",
        ].includes(field.autocomplete);

      const selector = field.id
        ? `#${CSS.escape ? CSS.escape(field.id) : field.id}`
        : field.name
          ? `[name="${field.name}"]`
          : null;

      if (!selector) {
        report.skipped.push({ reason: "no selector", field });
        continue;
      }

      if (isSensitive) {
        // Trigger autofill — never read value
        const result = await pf.triggerAutofill(S._agentPage, selector).catch(() => null);
        if (result?.ok) {
          report.autofilled.push({ selector, type: field.type || field.autocomplete });
        } else {
          report.skipped.push({ selector, reason: "autofill failed" });
        }
        continue;
      }

      // Non-sensitive: match against profile
      const profileKey = matchProfileKey(field);
      if (!profileKey || !profile[profileKey]) {
        report.needsInput.push({
          selector,
          field: profileKey || "unknown",
          label: field.label || field.placeholder || field.name,
        });
        continue;
      }

      try {
        if (field.tagName === "select") {
          await S._agentPage
            .selectOption(selector, { label: String(profile[profileKey]) }, { timeout: 3000 })
            .catch(() => S._agentPage.selectOption(selector, { value: String(profile[profileKey]) }, { timeout: 3000 }));
        } else {
          await S._agentPage.fill(selector, String(profile[profileKey]), { timeout: 3000 });
        }
        report.filled.push({ selector, profileKey, preview: String(profile[profileKey]).substring(0, 3) + "***" });
      } catch (e) {
        report.skipped.push({ selector, reason: e.message.substring(0, 60) });
      }
    }

    pf.auditLog("smart_fill", {
      filled: report.filled.length,
      autofilled: report.autofilled.length,
      skipped: report.skipped.length,
      needsInput: report.needsInput.length,
    });

    return {
      ok: true,
      ...report,
      summary: `Smart fill complete: ${report.filled.length} filled from profile, ${report.autofilled.length} autofilled (sensitive), ${report.needsInput.length} still need input, ${report.skipped.length} skipped.`,
      needsUserInput: report.needsInput.length > 0,
    };
  },

  /**
   * web_agent_select — Select an option in a dropdown (<select> element).
   *
   * Essential for forms with date pickers, country selectors, party-size dropdowns, etc.
   * Supports matching by visible label text OR by option value.
   */
  async web_agent_select({ selector, value = null, label = null } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;
    if (!selector) return { ok: false, error: "selector is required" };
    if (!value && !label) return { ok: false, error: "value or label is required" };

    const pf = getPrivacyFilter();
    pf.auditLog("select", { selector, value, label });

    try {
      let selectResult;
      if (label) {
        selectResult = await S._agentPage.selectOption(selector, { label }, { timeout: 8000 });
      } else {
        selectResult = await S._agentPage.selectOption(selector, { value }, { timeout: 8000 });
      }

      return {
        ok: true,
        selector,
        selected: selectResult,
        message: `Selected "${label || value}" in dropdown "${selector}"`,
      };
    } catch (e) {
      // Try getting available options to help the AI recover
      const options = await S._agentPage
        .$$eval(`${selector} option`, (els) => els.map((o) => ({ value: o.value, label: o.textContent?.trim() })))
        .catch(() => []);

      return {
        ok: false,
        error: `Could not select "${label || value}" in "${selector}": ${e.message}`,
        availableOptions: options.slice(0, 20),
      };
    }
  },

  /**
   * web_agent_scroll — Scroll the page or to a specific element.
   *
   * Use cases:
   *   - Scroll to a form or button below the fold
   *   - Trigger lazy-loaded content (infinite scroll pages)
   *   - Scroll to top/bottom for full-page content
   */
  async web_agent_scroll({ selector = null, direction = "down", distance = 500, behavior = "smooth" } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;

    try {
      if (selector) {
        // Scroll specific element into view
        await S._agentPage.locator(selector).scrollIntoViewIfNeeded({ timeout: 6000 });
        return { ok: true, scrolled: "element", selector, message: `Scrolled "${selector}" into view` };
      }

      // Scroll page
      const scrolled = await S._agentPage.evaluate(
        ({ direction, distance, behavior }) => {
          const opts = { behavior, left: 0, top: 0 };
          if (direction === "down") opts.top = distance;
          if (direction === "up") opts.top = -distance;
          if (direction === "bottom") {
            opts.top = document.body.scrollHeight;
          }
          if (direction === "top") {
            opts.top = -document.body.scrollHeight;
          }
          window.scrollBy(opts);
          return { scrollY: window.scrollY, scrollHeight: document.body.scrollHeight };
        },
        { direction, distance, behavior },
      );

      return {
        ok: true,
        scrolled: "page",
        direction,
        distance: direction === "top" || direction === "bottom" ? "full" : distance,
        pagePosition: scrolled,
        message: `Scrolled page ${direction}${selector ? "" : ` by ${distance}px`}`,
      };
    } catch (e) {
      return { ok: false, error: `Scroll failed: ${e.message}` };
    }
  },

  /**
   * web_agent_price_monitor — Monitor product/stock prices and alert when target is hit.
   *
   * Actions:
   *   'start'  — Add a new price monitor (url, selector, targetPrice, direction)
   *   'check'  — Check all monitors right now (runs headless Playwright, reads current prices)
   *   'list'   — List all monitors with last known prices
   *   'stop'   — Remove a monitor by id
   *
   * direction: 'below' (alert when price drops below target)
   *            'above' (alert when price rises above target)
   *            'any'   (alert when price changes at all)
   *
   * The AI can schedule periodic checks using: manage_schedule({ task: "check prices", interval: 3600 })
   */
  async web_agent_price_monitor({
    action = "list",
    url,
    selector,
    targetPrice,
    direction = "below",
    currency = "$",
    id,
  } = {}) {
    const monitors = await _pmLoadMonitors();
    if (action === "list") return _pmListResult(monitors, currency);
    if (action === "start") return _pmStartArm({ url, selector, targetPrice, direction, currency, monitors });
    if (action === "check") return _pmCheckArm({ monitors });
    if (action === "stop") return _pmStopArm({ id, monitors });
    return { ok: false, error: `Unknown action: ${action}. Use: start | check | list | stop` };
  },

  /**
   * web_agent_stop — Close the agent session and clean up.
   */
  async web_agent_stop() {
    _adoptGlobalAgent();
    const pf = getPrivacyFilter();
    pf.auditLog("session_stop", { tier: S._agentTier, url: S._agentUrl });
    _resetSelectorHealCache();

    try {
      if (S._agentBrowser) {
        if (S._agentTier !== "live") {
          // Don't close the user's real browser — only our isolated instance
          await S._agentBrowser.close();
        }
        S._agentBrowser = null;
        S._agentPage = null;
        S._agentTier = null;
        S._agentUrl = null;
        S._agentCdpUrl = null;
      }
      _syncGlobalAgent();
      return { ok: true, message: "Browser agent session closed." };
    } catch (e) {
      S._agentBrowser = null;
      S._agentPage = null;
      S._agentTier = null;
      _syncGlobalAgent();
      return { ok: true, message: "Browser agent session cleared (browser may have already closed)." };
    }
  },
  };
}

module.exports = { agentTasksPart };
