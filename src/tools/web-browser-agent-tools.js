/**
 * web-browser-agent-tools.js — AGENT_TOOLS (17 web_agent_* methods) + selector self-heal.
 * [AME C82] phase-2 split from web-browser-agent.js (was 62.7KB/1,627L).
 * Zone moved verbatim except: the 9 mutable agent-state symbols (browser/page/
 * tier/url/cdpUrl agent lets + 4 callback lets) are now accessed through the S
 * accessor (see web-browser-agent-session.js) so both files share ONE live
 * state instead of frozen require-time copies.
 */
const {
  S,
  NO_AGENT_SESSION,
  getPlaywrightForAgent,
  getPrivacyFilter,
  saveCheckpoint,
  loadCheckpoint,
  _adoptGlobalAgent,
  _syncGlobalAgent,
  _isBrowserAlive,
  _getAgentPageFromBrowser,
  _resetSelectorHealCache,
  _clickWithHeal,
  PLAYWRIGHT_MISSING,
} = require("./web-browser-agent-session");
const { detectDialogs, describeDialogs } = require("./web-dialog-intercept");
const { agentTasksPart } = require("./web-browser-agent-tasks");
// [2026-12-12] Every Chromium launch goes through ONE owner so a missing bundled
// Chromium (fresh install — YOY ships no browsers) falls back to the system browser
// instead of killing the isolated tier. All 13 `session_start_error` rows in the
// browser-agent audit log carry exactly that error (see playwright-launch.js).
const { launchChromium } = require("./playwright-launch");
const { makeWarnOnce, emsg: _emsg } = require("./warn-once-owner"); // bounded warn-once single owner
const _warnAgent = makeWarnOnce("lane-b");

// [BU-gap U2 2026-11-29] Download ledger (G11, browser-use downloads() mirror).
// ONE arming wrapper so every S._agentPage assignment site arms the passive
// download ledger. Observation-only: arm failure degrades to "ledger
// unavailable" (counted in __downloadsLedgerStats), sessions never affected.
// [BU-gap U3 2026-11-29] hidden-tab capture guard (G6, additive) — bounded
// 10s hidden-try window, activation as last resort; CDP lane untouched.
const _hiddenTab = require("./hidden-tab-capture");
// [BU-gap U6 2026-11-29] captcha solver tier (G1, additive) — default OFF;
// human pause-modal flow remains the default tier when no env opt-in.
const _captchaTier = require("./captcha-solver-tier");
const _downloads = require("./downloads-list");
// [BU-gap U2] bounded visibility counter — arming failures are counted, never
// silently swallowed (empty-catch ratchet compliant, same seam as laneB b33).
let _downloadArmFailures = 0;
function _setAgentPage(page) {
  S._agentPage = page;
  try {
    _downloads.armBrowserDownloadLedger(page);
  } catch (e) {
    _downloadArmFailures += 1; // non-fatal: ledger unavailable, session unaffected
  }
}

// SINGLE OWNER for "drop the agent session": was 3 copy-pasted teardown blocks
// (reuse-fail / tier-switch / dead-handle), each try-close + empty catch + the same
// three-field state drop. Order kept: close() first, drop regardless of the outcome;
// a close failure is bounded (warn-once per reason) and never silent.
async function _dropAgentSession(why) {
  const closing = S._agentBrowser;
  try {
    if (closing) await closing.close();
  } catch (e) {
    _warnAgent("close:" + why, `agent session close() failed (${why}) — state dropped regardless: ${_emsg(e)}`);
  }
  S._agentBrowser = null;
  _setAgentPage(null);
  S._agentTier = null;
}

// [Lane B silent-catch b33] visibility counters — fail-open semantics unchanged (pin-tested).
let _reuseFailErrors = 0;
let _identityAuditFailures = 0;

// [row 120] SINGLE OWNERS for web_agent_start's inline concerns — extracted
// verbatim (guards-follow-code; every pinned phrase/test seam kept). The tool
// itself is now a flat step list: reconcile → connect/launch → sync →
// navigate → report. No threshold raised, no inline eslint-disable.
async function _reconcileExistingSession(tier, url, pf) {
  const _canReuse = S._agentBrowser && _isBrowserAlive(S._agentBrowser) && (!S._agentTier || S._agentTier === tier);

  if (_canReuse) {
    try {
      if (!S._agentPage || S._agentPage.isClosed()) {
        // [P1-4] pass the requested URL so the lane-governor can prefer a
        // same-origin or blank tab over blind pages[0] (fail-open inside).
        _setAgentPage(await _getAgentPageFromBrowser(S._agentBrowser, url || null));
      }
      if (url) {
        await _gotoDomLoaded(S._agentPage, url).catch((e) =>
          _warnAgent("goto", `goto(${url}) failed — staying on the current page: ${_emsg(e)}`),
        );
      }
      S._agentTier = tier;
      S._agentUrl = S._agentPage.url();
      _syncGlobalAgent();
      pf.auditLog("session_reused", { tier, url: S._agentUrl });
      return {
        ok: true,
        tier,
        reused: true,
        url: S._agentUrl,
        privacyFilter: "ACTIVE — passwords and card numbers are NEVER read by YOY",
        message:
          "Reusing the EXISTING browser window (no new window opened)." +
          (url ? " Navigated to " + url + "." : "") +
          " Continue with web_agent_click / web_agent_get_text / web_agent_screenshot. Do NOT call web_agent_start again for this task.",
      };
    } catch (e) {
      // Reuse failed — fall through to a clean relaunch (caller).
      _reuseFailErrors += 1;
      if (_reuseFailErrors === 1) {
        console.warn(
          `[lane-b] web_agent_start session reuse failed (${e && e.message ? String(e.message).slice(0, 200) : "unknown"}) — relaunching a clean session; warns once.`,
        );
      }
      await _dropAgentSession("reuse-fail");
    }
  } else if (S._agentBrowser && S._agentTier && S._agentTier !== tier) {
    // Tier switch (isolated <-> live) — close the previous session first.
    await _dropAgentSession("tier-switch");
  } else if (S._agentBrowser && !_isBrowserAlive(S._agentBrowser)) {
    // Dead handle — drop it (best-effort close, then forget).
    await _dropAgentSession("dead-handle");
  }
  return null;
}

async function _connectLiveOverCDP(pw) {
  // Try the common CDP debug ports; first one that answers wins.
  for (const port of [9222, 9223, 9229]) {
    try {
      S._agentBrowser = await pw.chromium.connectOverCDP(`http://localhost:${port}`, { timeout: 3000 });
      S._agentCdpUrl = `http://localhost:${port}`;
      return true;
    } catch (e) {
      /* expected: port refused — CDP scan tries next port */
    }
  }
  return false;
}

function _identityAuditFailOpen(url) {
  // Identity check is observability: it logs a mismatch card but must never
  // block a session start. Fail-open by design.
  try {
    const idc = require("./identity-card");
    const u = S._agentPage.url() || "";
    if (u && /^https?:/i.test(u)) {
      idc.assertAccount(u, null);
    }
  } catch (idErr) {
    try {
      getPrivacyFilter().auditLog("identity_check", {
        url,
        note: idErr && idErr.message ? String(idErr.message).slice(0, 200) : "unavailable",
      });
    } catch (_) {
      _identityAuditFailures += 1;
      if (_identityAuditFailures === 1) {
        console.warn(
          `[lane-b] identity-check auditLog fallback failed (${_ && _.message ? String(_.message).slice(0, 200) : "unknown"}) — privacy-filter observability degraded; warns once.`,
        );
      }
    }
  }
}

async function _launchIsolated(pw, url) {
  S._agentBrowser = await launchChromium(pw, {
    headless: false, // headed — user can see everything
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const ctx = await S._agentBrowser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  });
  // [P1-1] Brand-new isolated browser: no pre-existing tab to arbitrate,
  // but the creation is still lane-tagged + audited.
  _setAgentPage(
    await require("./lane-governor").createTracked(ctx, {
      lane: "web_agent_isolated",
      wantUrl: url || null,
      why: "isolated tier launch (fresh browser)",
    }),
  );
}

// SINGLE OWNER for the domcontentloaded goto — was 3 copy-pasted option
// literals (reuse path / start tail / web_agent_navigate). One definition.
async function _gotoDomLoaded(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
}

// [debt row 57] web_agent_type: fill + self-heal probe -> single owners.
// _typeFill = one owner for "fill a field" (was 2 literals). _healSelectorForType =
// the self-heal engine moved out verbatim - weights 40/25/40/35/20/30 (id-exact/id-substr/name-exact/placeholder/type), the 40-point
// accept bar (kept at the caller) and candidate selector shapes all unchanged.
async function _typeFill(page, selector, text, timeout = 8000) {
  await page.fill(selector, text, { timeout });
}

async function _healSelectorForType(page, selector) {
  return page.evaluate((sel) => {
    const target = ((s) => {
      const t = { id: null, name: null, type: null, placeholder: null };
      const idM = s.match(/^#([\w-]+)$/);
      if (idM) t.id = idM[1];
      const nameM = s.match(/\[name=["']?([\w-]+)["']?\]/);
      if (nameM) t.name = nameM[1];
      const phM = s.match(/\[placeholder=["']?(.+?)["']\]$/);
      if (phM) t.placeholder = phM[1];
      return t;
    })(sel);
    const TLIKE = ["text", "email", "search", "tel", "url", "number"];
    const inputs = Array.from(
      document.querySelectorAll('input:not([type="hidden"]):not([type="password"]), textarea, select'),
    ).filter((n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const score = (n) => {
      let s = 0;
      if (target.id && n.id === target.id) s += 40;
      else if (target.id && n.id && (n.id.includes(target.id) || target.id.includes(n.id))) s += 25;
      if (target.name && n.name === target.name) s += 40;
      if (target.placeholder && (n.placeholder || "").includes(target.placeholder)) s += 35;
      if (target.type && (n.type || "") === target.type) s += 20;
      if (s === 0 && n.tagName === "INPUT" && TLIKE.includes(n.type || "text")) s += 30; // text-like fallback
      return s;
    };
    const selFor = (n) =>
      n.id
        ? `#${n.id}`
        : n.name
          ? `[name="${n.name}"]`
          : n.placeholder
            ? `[placeholder="${n.placeholder.slice(0, 30)}"]`
            : `${n.tagName.toLowerCase()}:nth-of-type(${1 + Array.from(n.parentNode.children).indexOf(n)})`;
    let best = null;
    for (const n of inputs) {
      const sc = score(n);
      if (sc > (best?.score || 0)) best = { selector: selFor(n), score: sc, tag: n.tagName.toLowerCase() };
    }
    return best;
  }, selector);
}

// [debt row 480: CC31 -> orchestrator] The three cohesive units below were
// extracted verbatim from web_agent_click (single-owner split, zero behaviour
// change). The only fold: the `Clicked "<sel>" [risk: <r>]` message prefix had
// 3 hand-copies inside the message ternary chain — it now has ONE owner
// (`banner` in _clickOkPayload); all three arms render byte-identical strings.

// Post-click obstruction sweep — if this click OPENED a dialog the LLM must
// see it now, otherwise its next action silently no-ops. Never fatal.
async function _sweepDialogsAfterClick(page) {
  let dialogs = [];
  let dialogNotice = "";
  try {
    dialogs = await detectDialogs(page);
    if (dialogs.length) dialogNotice = describeDialogs(dialogs);
  } catch {
    dialogs = [];
  }
  return { dialogs, dialogNotice };
}

// ok:true payload for a landed click (params keep the original local names so
// every pinned literal — dialogNotice: _dialogNotice || undefined etc — is byte-stable).
function _clickOkPayload({ clickResult, label, selector, risk, _dialogs, _dialogNotice }) {
  // A click that landed but changed nothing is a SUSPECT, not a success.
  // Dropping `verified`/`warning` here is what made the 2026-11-18 lead-form
  // incident invisible: the caller saw a clean ok:true and retried for minutes.
  const suspect = clickResult.verified === false;
  const banner = `Clicked "${label || selector}" [risk: ${risk}]`;
  return {
    ok: true,
    selector: clickResult.selector,
    label,
    risk,
    url: S._agentUrl,
    dialogs: _dialogs.length ? _dialogs : undefined,
    dialogNotice: _dialogNotice || undefined,
    selfHealed: clickResult.healedFrom ? true : false,
    scope: clickResult.scope,
    verified: clickResult.verified,
    ...(suspect ? { warning: clickResult.warning, suspectTarget: true } : {}),
    message: suspect
      ? `${banner} — ⚠️ UNVERIFIED: the page did not change. Do NOT assume it worked and do NOT re-click the same selector; re-read state first.`
      : clickResult.healedFrom
        ? `${banner} — selector self-healed (${clickResult.healedFrom} → ${clickResult.selector}, score ${clickResult.healedScore}, via ${clickResult.via})`
        : `${banner}${clickResult.scope === "dialog-after-scroll" ? " — found after scrolling the open dialog" : ""}`,
  };
}

// Informed failure — propagate EVERY actionable signal either side produced.
// scopeMiss/ambiguous come from the resolver (2026-11-18 lead-form incident: a click that landed but changed
// nothing must not read as ok:true); blockedBy/dialogs/resolution come from the obstruction guard (2026-11-18
// Google Ads Material-dialog incident: retrying page-level selectors keeps hitting decoy chrome).
function _clickFailPayload(clickResult) {
  return {
    ok: false,
    error: clickResult.error,
    ...(clickResult.scopeMiss ? { scopeMiss: true } : {}),
    ...(clickResult.ambiguous ? { ambiguous: true, candidates: clickResult.candidates } : {}),
    ...(clickResult.blockedBy ? { blockedBy: clickResult.blockedBy } : {}),
    ...(clickResult.dialogs ? { dialogs: clickResult.dialogs } : {}),
    ...(clickResult.dialogNotice ? { dialogNotice: clickResult.dialogNotice } : {}),
    ...(clickResult.resolution ? { resolution: clickResult.resolution } : {}),
    healCandidates: clickResult.healCandidates,
    hint: clickResult.dialogNotice || clickResult.hint,
  };
}

const AGENT_TOOLS = {
  /**
   * web_agent_start — Launch a browser agent session.
   *
   * tier options:
   *   'isolated' (default) — YOY's own Playwright Chromium (safe sandbox, no user data)
   *   'live' — Attach to user's real running browser via CDP (all autofill/saved data available,
   *             Privacy Filter always ON — passwords and cards are NEVER read)
   *
   * For 'live' tier: the user must have Chrome/Edge running with remote debugging enabled.
   * YOY will guide the user through this if not detected.
   */
  async web_agent_start({ tier = "isolated", url = null } = {}) {
    const pw = await getPlaywrightForAgent();
    if (!pw) return PLAYWRIGHT_MISSING;

    const pf = getPrivacyFilter();
    pf.auditLog("session_start", { tier, url });

    try {
      _adoptGlobalAgent();

      // ── REUSE FIRST ────────────────────────────────────────────────────
      // The session is PERSISTENT: a repeat call must never open a second
      // window. _reconcileExistingSession returns a reused-session result, or
      // null after dropping a tier-switched / dead / failed-reuse handle so
      // we fall through to a clean relaunch below.
      const reused = await _reconcileExistingSession(tier, url, pf);
      if (reused) return reused;

      if (tier === "live") {
        // ── Tier 3: Attach to user's real browser via CDP ──────────────────
        if (!(await _connectLiveOverCDP(pw))) {
          return {
            ok: false,
            error: [
              "Could not connect to your browser. To enable live browser mode:",
              "",
              "Chrome/Edge — quit Chrome, then relaunch with:",
              '  Mac:     open -a "Google Chrome" --args --remote-debugging-port=9222',
              "  Windows: chrome.exe --remote-debugging-port=9222",
              "",
              "Then call web_agent_start again.",
              "",
              'Alternative: use tier="isolated" for a fresh browser (no saved passwords/cards).',
            ].join("\n"),
            tier: "live",
            setupRequired: true,
          };
        }

        // Reuse the user's existing tab; if none, add a TAB to the existing
        // window — never spawn an extra browser window.
        // [P1-4] The lane-governor now chooses WHICH tab: L0 identity → L1
        // same-origin → L2 blank → L3 new-tab-in-existing-window. If the
        // target origin has a known IdentityCard and the picked tab's login
        // mismatches, assertAccount fires so the agent is told BEFORE it
        // starts typing into the wrong account's page.
        _setAgentPage(await _getAgentPageFromBrowser(S._agentBrowser, url || null));
        _identityAuditFailOpen(url);
      } else {
        // ── Tier 1: Isolated Playwright Chromium (default, safest) ─────────
        await _launchIsolated(pw, url);
      }

      S._agentTier = tier;
      S._agentUrl = S._agentPage.url();
      _syncGlobalAgent();

      // Navigate to initial URL if provided
      if (url) {
        await _gotoDomLoaded(S._agentPage, url);
        S._agentUrl = S._agentPage.url();
      }

      const sessionInfo = {
        ok: true,
        tier,
        url: S._agentUrl,
        privacyFilter: "ACTIVE — passwords and card numbers are NEVER read by YOY",
        auditLog: pf.AUDIT_LOG_PATH,
        message:
          tier === "live"
            ? `✅ Connected to your browser via CDP (${S._agentCdpUrl}). Privacy Filter ON.`
            : `✅ Isolated browser launched. Privacy Filter ON. You can see the browser window.`,
      };

      pf.auditLog("session_started", { tier, url: S._agentUrl, cdpUrl: S._agentCdpUrl });
      _resetSelectorHealCache(); // fresh session — stale selector mappings must not leak
      return sessionInfo;
    } catch (e) {
      pf.auditLog("session_start_error", { tier, error: e.message });
      return { ok: false, error: `Failed to start browser agent: ${e.message}` };
    }
  },

  /**
   * web_agent_navigate — Navigate the agent browser to a URL.
   * Returns page title and a summary of interactive elements (no sensitive values).
   */
  async web_agent_navigate({ url } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;
    if (!url) return { ok: false, error: "url is required" };

    const pf = getPrivacyFilter();
    pf.auditLog("navigate", { url });

    try {
      await _gotoDomLoaded(S._agentPage, url);
      S._agentUrl = S._agentPage.url();

      // Get page summary (no values — structure only)
      const summary = await S._agentPage
        .evaluate(() => {
          const buttons = Array.from(
            document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]'),
          )
            .map((el) => el.textContent?.trim() || el.value || el.ariaLabel || "(button)")
            .filter((t) => t.length > 0)
            .slice(0, 10);

          const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), select, textarea'))
            .map((el) => {
              const label =
                el.labels?.[0]?.textContent?.trim() ||
                el.getAttribute("placeholder") ||
                el.getAttribute("name") ||
                el.getAttribute("id") ||
                el.type ||
                "field";
              const type = el.type || el.tagName.toLowerCase();
              // NEVER include .value for any field — structure only
              return `[${type}] ${label}`;
            })
            .slice(0, 15);

          return {
            title: document.title,
            buttons,
            inputs,
            url: window.location.href,
          };
        })
        .catch(() => ({ title: "Unknown", buttons: [], inputs: [], url }));

      return {
        ok: true,
        url: S._agentUrl,
        title: summary.title,
        buttons: summary.buttons,
        inputs: summary.inputs,
        note: "Field values are never shown for privacy — only field labels/types.",
      };
    } catch (e) {
      return { ok: false, error: `Navigation failed: ${e.message}`, url };
    }
  },

  /**
   * web_agent_screenshot — Take a privacy-safe screenshot.
   * ALL sensitive fields (password, card number, CVV, etc.) are BLACKED OUT
   * before the screenshot is processed. The AI never sees these values.
   */
  async web_agent_screenshot() {
    if (!S._agentPage) return NO_AGENT_SESSION;

    const pf = getPrivacyFilter();

    try {
      // [BU-gap U3] visibility-guarded capture: visible/probe-failed pages keep
      // the exact old path (no focus theft); hidden pages get ONE bounded 10s
      // hidden-try, then bringToFront + retry (BU mirror HIDDEN_CAPTURE_TRY_S).
      const guarded = await _hiddenTab.captureWithVisibilityGuard(S._agentPage, () => pf.safeScreenshot(S._agentPage), {
        hiddenTryS: _hiddenTab.HIDDEN_TRY_DEFAULT_S,
        label: "web_agent_screenshot",
      });
      if (!guarded.ok) {
        return { ok: false, error: `Screenshot failed: ${guarded.reason}`, activated: guarded.activated };
      }
      const { buffer, redactedCount } = guarded.result;
      const base64 = buffer.toString("base64");

      return {
        ok: true,
        url: S._agentPage.url(),
        screenshot: base64,
        mimeType: "image/png",
        redactedFields: redactedCount,
        captureProbe: guarded.probe,
        activated: guarded.activated,
        privacyNote:
          redactedCount > 0
            ? `⚠️ ${redactedCount} sensitive field(s) have been blacked out in this screenshot. YOY never sees passwords or card numbers.`
            : "✅ No sensitive fields detected on this page.",
      };
    } catch (e) {
      return { ok: false, error: `Screenshot failed: ${e.message}` };
    }
  },

  /**
   * web_agent_click — Click an element with risk classification.
   *
   * Risk levels:
   *   🟢 read        — safe, auto-execute (links, tabs, navigation)
   *   🟡 write       — warn user but proceed (add to cart, select option)
   *   🔴 irreversible — PAUSE and require explicit user confirmation first
   *                     (Buy Now, Book final, pay, order/payment submits)
   *   NOTE: login / sign-in / wp-submit buttons are routine WRITE actions —
   *         never block them mid-flow (P4-1b auth-form fix, 2026-11-05).
   *
   * For irreversible actions: call web_agent_confirm BEFORE calling web_agent_click.
   */
  async web_agent_click({ selector, label = "", force = false } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;
    if (!selector) return { ok: false, error: "selector is required" };

    const pf = getPrivacyFilter();
    const risk = pf.classifyClickRisk(label);

    // Block irreversible actions unless force=true (set by web_agent_confirm approval)
    if (risk === "irreversible" && !force) {
      return {
        ok: false,
        blocked: true,
        risk: "irreversible",
        message: `⛔ This action (${label || selector}) is classified as IRREVERSIBLE. Call web_agent_confirm first to get user approval, then call web_agent_click again with force=true.`,
      };
    }

    // [BU-gap select-guard 2026-12-18] A native <select> cannot be operated by a
    // click: the browser only opens the OS dropdown, no option is chosen, and the
    // call comes back as "click landed but the page did not change" — so the model
    // retries the same selector until it stalls. Detect the tag BEFORE clicking
    // and hand the caller the ONE tool that actually works (web_agent_select).
    let _clickTag = "";
    try {
      _clickTag = await S._agentPage.evaluate((sel) => {
        const el = document.querySelector(sel);
        return el && el.tagName ? String(el.tagName).toUpperCase() : "";
      }, selector);
    } catch (e) {
      _warnAgent("select-probe", `select probe failed for "${selector}" — click proceeds unguarded: ${_emsg(e)}`);
    }
    if (_clickTag === "SELECT") {
      pf.auditLog("click_blocked_select", { selector, label });
      return {
        ok: false,
        blocked: true,
        reason: "native_select",
        message: `⛔ "${selector}" is a native <select> dropdown — a click cannot choose an option. Use web_agent_select({ selector: "${selector}", label: "<visible option text>" }) or web_agent_select({ selector: "${selector}", value: "<option value>" }) instead.`,
      };
    }

    pf.auditLog("click", { selector, label, risk, force });

    try {
      const clickResult = await _clickWithHeal(S._agentPage, selector, label, 8000);
      S._agentUrl = S._agentPage.url();

      if (clickResult.ok) {
        // Post-click obstruction check (see _sweepDialogsAfterClick).
        const { dialogs: _dialogs, dialogNotice: _dialogNotice } = await _sweepDialogsAfterClick(S._agentPage);
        return _clickOkPayload({ clickResult, label, selector, risk, _dialogs, _dialogNotice });
      }
      // Informed failure (see _clickFailPayload).
      return _clickFailPayload(clickResult);
    } catch (e) {
      return { ok: false, error: `Click failed on "${selector}": ${e.message}` };
    }
  },

  /**
   * web_agent_autofill — Trigger browser autofill on a field.
   *
   * This is the ONLY way YOY interacts with password/card fields.
   * It CLICKS the field (triggering the browser's own autofill mechanism)
   * but NEVER reads the field's value. The password/card stays in the
   * browser's memory only — YOY never sees it.
   *
   * This is the "Trigger-not-Read" privacy guarantee in code.
   */
  async web_agent_autofill({ selector } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;
    if (!selector) return { ok: false, error: "selector is required" };

    const pf = getPrivacyFilter();
    return await pf.triggerAutofill(S._agentPage, selector);
  },

  /**
   * web_agent_type — Type text into a field.
   *
   * BLOCKED on sensitive fields (passwords, card numbers, CVV).
   * If the target is a sensitive field, returns an error directing YOY
   * to use web_agent_autofill instead (trigger browser autofill, not type the value).
   *
   * This ensures YOY never receives a password/card number as a tool parameter.
   */
  async web_agent_type({ selector, text } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;
    if (!selector) return { ok: false, error: "selector is required" };
    if (text === undefined || text === null) return { ok: false, error: "text is required" };

    const pf = getPrivacyFilter();

    // Block typing into sensitive fields — use autofill instead
    const sensitive = await pf.isSensitiveField(S._agentPage, selector);
    if (sensitive) {
      pf.auditLog("blocked_type_sensitive", { selector });
      return {
        ok: false,
        blocked: true,
        reason: "sensitive_field",
        message: `⛔ YOY cannot type into password/card fields directly (privacy protection). Use web_agent_autofill to trigger the browser's own autofill instead. The browser fills the value; YOY never receives it.`,
      };
    }

    pf.auditLog("type", { selector, textLength: text.length });

    try {
      await _typeFill(S._agentPage, selector, text);
      S._agentUrl = S._agentPage.url();

      return {
        ok: true,
        selector,
        message: `Typed text into "${selector}" (${text.length} chars)`,
      };
    } catch (origErr) {
      // Self-heal for input fields — find the best matching visible input
      try {
        const healed = await _healSelectorForType(S._agentPage, selector);

        if (healed && healed.score >= 40) {
          await _typeFill(S._agentPage, healed.selector, text, 5000);
          S._agentUrl = S._agentPage.url();
          return {
            ok: true,
            selector: healed.selector,
            selfHealed: true,
            message: `Typed text into "${healed.selector}" (healed from "${selector}", score ${healed.score}) (${text.length} chars)`,
          };
        }
      } catch {
        /* expected: heal failed — original error returned to caller below (non-fatal to flow) */
      }
      return { ok: false, error: `Type failed on "${selector}": ${origErr.message}` };
    }
  },

  /**
   * web_agent_confirm — HITL (Human-in-the-Loop) confirmation gate.
   *
   * Pause the agent and present a summary to the user for approval.
   * ALWAYS call this before any irreversible action (Buy, Book, Submit, Pay).
   *
   * The user sees: what action is about to happen, a full summary of details,
   *                and Approve / Cancel buttons.
   *
   * Returns approved=true if user confirmed, approved=false if cancelled.
   *
   * Note: In CLI/API mode, returns a pending confirmation object.
   *       The UI layer (renderer) handles displaying the confirmation modal.
   */
  async web_agent_confirm({ summary, action, details = {} } = {}) {
    if (!summary) return { ok: false, error: "summary is required (describe what is about to happen)" };

    const pf = getPrivacyFilter();
    pf.auditLog("confirmation_requested", { action, summary });

    // In this Wave 1 build, return a structured confirmation request.
    // The IPC layer / renderer will handle displaying this to the user.
    // Future Wave 2 will wire the actual UI modal and await user response.
    return {
      ok: true,
      confirmationRequired: true,
      action,
      summary,
      details,
      instructions: [
        `STOP: Before proceeding, the user must confirm this action.`,
        `Action: ${action || "Unknown action"}`,
        `Summary: ${summary}`,
        `Tell the user exactly what is about to happen and ask: "Shall I proceed? (yes/no)"`,
        `Only call web_agent_click with force=true AFTER the user explicitly says yes.`,
      ].join("\n"),
    };
  },

  /**
   * web_agent_status — Get current agent session status.
   */
  async web_agent_status() {
    if (!S._agentPage) {
      return { ok: true, active: false, message: "No browser agent session active." };
    }

    const pf = getPrivacyFilter();
    const url = S._agentPage.url();
    const title = await S._agentPage.title().catch(() => "Unknown");

    return {
      ok: true,
      active: true,
      tier: S._agentTier,
      url,
      title,
      privacyFilter: "ACTIVE",
      auditLog: pf.AUDIT_LOG_PATH,
    };
  },

  /**
   * web_agent_check_captcha — Detect CAPTCHA and pause if found.
   *
   * Checks the current page for any CAPTCHA challenge (reCAPTCHA, hCaptcha,
   * Cloudflare, Turnstile, etc.). If detected, pauses the agent and notifies
   * the user via the CAPTCHA modal — they solve it manually in the visible browser
   * window, then click "Done" to let the agent resume.
   *
   * Call this after every navigation on sites known to use bot protection.
   */
  async web_agent_check_captcha() {
    if (!S._agentPage) return NO_AGENT_SESSION;

    const pf = getPrivacyFilter();
    const detection = await pf.detectCaptcha(S._agentPage);

    if (!detection.detected) {
      return { ok: true, captchaFound: false, message: "No CAPTCHA detected. Page is clear." };
    }

    // [BU-gap U6] opt-in solver tier FIRST (default OFF → tier "human" → the
    // pause-modal flow below runs exactly as before). Never silent: a solve is
    // returned as resolved:true + method:"solver"; any solver/injection failure
    // falls through to the human flow untouched (audit-logged).
    try {
      const solver = await _captchaTier.solveCaptcha(detection);
      if (solver && solver.tier === "solver" && solver.solved && solver.token) {
        const injected = await S._agentPage.evaluate(
          ([t]) => {
            try {
              const els = document.querySelectorAll('[name="g-recaptcha-response"]');
              for (const el of els) el.value = t;
              return els.length;
            } catch (_e) {
              return 0;
            }
          },
          [solver.token],
        );
        await S._agentPage.waitForTimeout(1500);
        const recheck = await pf.detectCaptcha(S._agentPage);
        if (!recheck.detected) {
          pf.auditLog("captcha_solved_by_tier", { provider: solver.provider, fieldsInjected: injected });
          return {
            ok: true,
            captchaFound: true,
            resolved: true,
            method: "solver",
            provider: solver.provider,
            fieldsInjected: injected,
            message: `✅ CAPTCHA solved via ${solver.provider} solver tier — page is clear. Continuing task.`,
          };
        }
        pf.auditLog("captcha_solver_tier_miss", { provider: solver.provider }); // token didn't clear it → human flow
      }
    } catch (solverErr) {
      pf.auditLog("captcha_solver_tier_error", {
        reason: String((solverErr && solverErr.message) || solverErr).slice(0, 120),
      });
      // [W50 ratchet round 2] auditLog alone is not a recognized handler — also
      // warn-once through the lane-b owner so the swallow is visible.
      _warnAgent(
        "captcha-solver",
        `[web-browser-agent-tools] captcha solver tier threw (falling back to human flow): ${_emsg(solverErr)}`,
      );
    }

    // CAPTCHA found — pause and ask user to solve
    if (S._captchaCallback) {
      const requestId = `ba_captcha_${Date.now()}`;
      const userSolved = await S._captchaCallback({
        requestId,
        captchaType: detection.type,
        url: S._agentPage.url(),
        message: detection.message,
      });

      if (userSolved) {
        // User clicked Done — check if CAPTCHA is still there
        await S._agentPage.waitForTimeout(1500);
        const recheck = await pf.detectCaptcha(S._agentPage);
        if (recheck.detected) {
          return {
            ok: false,
            captchaFound: true,
            resolved: false,
            message: "CAPTCHA still detected after user marked as done. Try again or navigate manually.",
          };
        }
        return {
          ok: true,
          captchaFound: true,
          resolved: true,
          message: "✅ CAPTCHA resolved — page is clear. Continuing task.",
        };
      } else {
        return {
          ok: false,
          captchaFound: true,
          resolved: false,
          userCancelled: true,
          message: "User cancelled — stopping task due to CAPTCHA.",
        };
      }
    }

    // No callback — return detection result for AI to handle
    return { ok: false, captchaFound: true, ...detection };
  },

  /**
   * web_agent_downloads — [BU-gap U2] List downloads observed this session.
   *
   * Mirror of browser-use downloads(): lets the model CHECK what already
   * downloaded instead of re-clicking download buttons (a known failure loop).
   * Pure read — the ledger is armed passively on the agent page; this tool
   * never mutates download behavior. Verify files on disk (ls) for path+size.
   */
  async web_agent_downloads() {
    const r = _downloads.listAgentDownloads();
    return { ...r, active: Boolean(S._agentPage) };
  },

  /**
   * web_agent_extract — [cell-loop 2026-12-19] One-call structured list
   * extraction. Instead of screenshot → read → screenshot per row (N LLM
   * turns), pass ONE selector for the repeating item and get every row's
   * text (or the named sub-fields) back in a single tool result.
   *
   * Read-only: never clicks, types or navigates. Bounded: at most `limit`
   * items (default 20, hard cap 100) and each string truncated to 300 chars,
   * so a large table cannot blow the context window.
   */
  async web_agent_extract({ selector, fields = null, limit = 20 } = {}) {
    if (!S._agentPage) return NO_AGENT_SESSION;
    if (!selector) {
      return {
        ok: false,
        error:
          "selector is required — CSS selector of the repeating item (e.g. 'table tbody tr', '.product-card')",
      };
    }
    const pf = getPrivacyFilter();
    const cap = Math.max(1, Math.min(100, Number(limit) || 20));
    try {
      const res = await S._agentPage.evaluate(
        ({ sel, flds, max }) => {
          const MAXLEN = 300;
          const cut = (s) => {
            const t = String(s == null ? "" : s)
              .replace(/\s+/g, " ")
              .trim();
            return t.length > MAXLEN ? t.slice(0, MAXLEN) + "…" : t;
          };
          let nodes;
          try {
            nodes = Array.from(document.querySelectorAll(sel));
          } catch (e) {
            return { error: "invalid selector: " + sel };
          }
          const total = nodes.length;
          const items = nodes.slice(0, max).map((el) => {
            const rec = {};
            if (flds && typeof flds === "object") {
              for (const [k, sub] of Object.entries(flds)) {
                if (typeof sub !== "string" || !sub) {
                  rec[k] = cut(el.textContent);
                  continue;
                }
                if (sub.startsWith("@")) {
                  rec[k] = cut(el.getAttribute(sub.slice(1)));
                  continue;
                }
                const c = el.querySelector(sub);
                if (!c) {
                  rec[k] = null;
                  continue;
                }
                rec[k] = cut(c.textContent) || cut(c.getAttribute("href"));
              }
            } else {
              rec.text = cut(el.textContent);
              const a = el.querySelector && el.querySelector("a[href]");
              if (a) rec.href = cut(a.getAttribute("href"));
            }
            return rec;
          });
          return { total, items };
        },
        { sel: selector, flds: fields, max: cap }
      );
      if (res && res.error) return { ok: false, error: res.error };
      const total = Number(res && res.total) || 0;
      const items = (res && res.items) || [];
      pf.auditLog("extract", { selector, total, returned: items.length });
      return {
        ok: true,
        selector,
        total,
        returned: items.length,
        truncated: total > items.length,
        items,
      };
    } catch (e) {
      return { ok: false, error: `Extract failed on "${selector}": ${e.message}` };
    }
  },

  // [cell-loop Phase 2 2026-12-19] web_agent_batch lives in its own module
  // (web-browser-agent-batch.js) so this file stays under the r85 40KB tripwire.
  web_agent_batch: require("./web-browser-agent-batch")({
    getAgentTools: () => AGENT_TOOLS,
    getPrivacyFilter,
    S,
    NO_AGENT_SESSION,
  }),


  ...agentTasksPart(),
};
// [Lane B silent-catch b33] test seam — read-only counter accessor (no behavior change).
function __laneBCounters() {
  return {
    reuseFailErrors: _reuseFailErrors,
    identityAuditFailures: _identityAuditFailures,
    downloadArmFailures: _downloadArmFailures,
  };
}
module.exports = { AGENT_TOOLS, __laneBCounters };
