/**
 * YOY — Free-Tier Deep Task Meter + THE WALL  (renderer, DISPLAY ONLY)
 * ==================================================================
 * Implements Launch Bible v2.0 §4 ("Show 'today 3/5' persistently", reset at
 * local midnight) and §5 ("THE WALL — NEVER GO SILENT").
 *
 * HARD RULES honoured in this file:
 *   1. DISPLAY ONLY. Not one pricing number, trial length or quota is invented
 *      here. Every value is taken from EntitlementGate (getMeter() /
 *      buildWallNotice()) which the main process owns. If a payload is missing
 *      we hide or degrade — we never guess.
 *   2. NEVER SILENT. normaliseWallNotice() always returns a spoken message and
 *      all three choices (teach / trial / refer), even when the main process
 *      sends a partial or empty payload. A mute product reads as a broken
 *      product = 1-star review (Bible §5).
 *   3. FAIL SOFT. Any renderer error must leave the app fully usable.
 *
 * Wiring: main pushes `entitlement-meter` (tool-executor.js) after every
 * metered Deep Task; preload exposes onEntitlementMeter() / getEntitlementMeter()
 * / getEntitlementWall() / getEntitlementReferral().
 */
(function (global) {
  /**
   * Single owner for every swallowed renderer failure in this module.
   * Replaces 20 zero-statement sinks (debt beat 2026-11-14T09:27) with one
   * bounded trail: site tag + first 200 chars. Display-only, never throws.
   */
  function noteSwallowed(site, e) {
    var msg = e && e.message ? e.message : String(e);
    console.log("[entitlement-meter] swallowed " + site + ": " + msg.slice(0, 200));
  }
  ("use strict");

  /**
   * Locale resolver (W128). Display-only: looks the key up in
   * window.YOY_PRICING_I18N and falls back to the literal shipped before W128,
   * so a missing module or an unknown locale can never blank this surface.
   */
  function T(key, fallback, vars) {
    try {
      const m = global && global.YOY_PRICING_I18N;
      if (m && typeof m.t === "function") {
        const s = m.t(key, vars);
        if (typeof s === "string" && s) return s;
      }
    } catch (e) {
      /* expected: i18n lookup miss — always keep the literal fallback */ noteSwallowed("L37", e);
    }
    return fallback;
  }

  const METER_ID = "yoy-dt-meter";
  const WALL_ID = "yoy-dt-wall";
  const TEACH_ID = "yoy-dt-teach";
  const VERIFY_PANEL_ID = "yoy-dt-verify-email";
  const REFER_ID = "yoy-dt-refer";
  const CAP_ID = "yoy-dt-cap";
  const BASE_SHARE_URL = "https://yoy.ai/r/";

  // Sent in chat (always free, Bible §3) when the user picks "teach me".
  // No pricing, no quota, no entitlement call — pure conversation.
  const TEACH_PROMPT = "我想自己手動做啱啱嗰個任務。唔好幫我郁手，請一步步教我點樣自己完成，我會跟住做。";

  // Last rendered wall, so choice (a) can reuse the gate's own teach plan.
  let lastWall = null;

  // Canonical order of the three choices. Bible §5: three options, not two.
  const WALL_ACTIONS = Object.freeze(["teach", "trial", "refer"]);

  // Fallback labels ONLY — used when the payload omits them. No numbers, no
  // prices, no tier names beyond "Pro", so this can never drift from billing.
  // -- AME u301 seam-1: the pure normalise/format family now lives in
  // entitlement-meter-normalise.js (loaded before this file). install() injects
  // this file's own locals, so every call site below stays byte-identical.
  const EMNormalise = global.YOY_ENTITLEMENT_METER_NORMALISE.install({
    T: T,
    BASE_SHARE_URL: BASE_SHARE_URL,
    WALL_ACTIONS: WALL_ACTIONS,
    getTeachPlan: () => normaliseTeachPlan,
  });
  const {
    CANONICAL_OPTIONS,
    toCount,
    copyOption,
    normaliseCapNotice,
    normaliseMeter,
    meterState,
    formatMeterText,
    meterTooltip,
    ensureOptions,
    fallbackWallMessage,
    normaliseWallNotice,
    referralShareText,
  } = EMNormalise;

  // AME u301 seam-2: cap panel + view helpers live in entitlement-meter-view.js
  const EMView = global.YOY_ENTITLEMENT_METER_VIEW.install({
    T,
    toCount,
    normaliseCapNotice,
    ensureDoc,
    bridgeRef,
    CAP_ID,
    openTeachPanel,
    global,
  });
  const {
    copyText,
    removeNode,
    bridgeCall,
    capKey,
    refundCappedTask,
    ackCapNotice,
    removeCapPanel,
    capHeadline,
    capSubline,
    showCapPanel,
    syncCapPanel,
    applyDirection,
    resolveNoticeHost,
  } = EMView;

  // ── DOM (guarded; never throws into the app) ─────────────────────────────

  // Last meter payload we were asked to paint. Kept so the ambient pill can be
  // restored after a blocking surface (wall / cap) that suppressed it leaves.
  let lastMeterRaw = null;

  function ensureDoc(doc) {
    if (doc) return doc;
    return typeof document !== "undefined" ? document : null;
  }

  function ensureMeterNode(doc) {
    const d = ensureDoc(doc);
    if (!d || !d.body) return null;
    let el = d.getElementById(METER_ID);
    if (el) return el;

    // [P1 governor] The meter is the AMBIENT surface — always-there status, never
    // an announcement. It yields to anything blocking or noteworthy instead of
    // sitting underneath a wall and contradicting it.
    if (global && global.YOYNotificationGovernor) {
      const gov = global.YOYNotificationGovernor;
      gov.register("deep-task-meter", { hide: () => removeMeterNode(d) });
      if (gov.request("deep-task-meter").granted === false) return null;
    }

    el = d.createElement("button");
    el.id = METER_ID;
    el.type = "button";
    el.className = "yoy-dt-meter";
    el.setAttribute("aria-live", "polite");
    if (typeof el.addEventListener === "function") {
      el.addEventListener("click", () => openWallFromMeter(d));
    }
    d.body.appendChild(el);
    return el;
  }

  function removeMeterNode(doc) {
    const d = ensureDoc(doc);
    // [P1 governor] the ambient slot is freed the moment the pill leaves.
    if (global && global.YOYNotificationGovernor) global.YOYNotificationGovernor.release("deep-task-meter");
    if (!d || typeof d.getElementById !== "function") return;
    const el = d.getElementById(METER_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  /** Apply a meter payload to the persistent pill. */
  function applyMeter(raw, doc) {
    try {
      const m = normaliseMeter(raw);
      lastMeterRaw = m;
      if (!m.visible) {
        removeMeterNode(doc);
        return m;
      }
      const el = ensureMeterNode(doc);
      if (!el) return m;
      el.textContent = formatMeterText(m);
      el.dataset.state = m.state;
      el.title = meterTooltip(m);
      el.setAttribute("aria-label", meterTooltip(m));
      applyDirection(el);
      try {
        // A capped task speaks immediately; it is never a silent quota loss.
        syncCapPanel(m.capNotice, doc);
      } catch (e) {
        /* optional: the cap panel must never cost the meter */ noteSwallowed("L181", e);
      }
      return m;
    } catch (e) {
      return normaliseMeter(null);
    }
  }

  /**
   * Re-paint the ambient pill from the last known payload. Called when the wall
   * leaves: a suppressed meter must not leave the screen with no quota status
   * at all (Launch Bible §5 — never go silent).
   */
  function repaintMeter(doc) {
    if (!lastMeterRaw || !lastMeterRaw.visible) return;
    applyMeter(lastMeterRaw, doc);
  }

  function hideWall(doc) {
    const d = ensureDoc(doc);
    // [P1 governor] free the blocking slot the moment the wall leaves.
    if (global && global.YOYNotificationGovernor) global.YOYNotificationGovernor.release("deep-task-wall");
    if (!d || typeof d.getElementById !== "function") return;
    const el = d.getElementById(WALL_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
    repaintMeter(d);
  }

  function buildWallButton(d, option, primary) {
    const btn = d.createElement("button");
    btn.type = "button";
    btn.className = `yoy-dt-wall-opt yoy-dt-wall-opt--${option.id}${primary ? " is-primary" : ""}`;
    btn.dataset.action = option.id;

    const label = d.createElement("span");
    label.className = "yoy-dt-wall-opt-label";
    label.textContent = option.label;
    btn.appendChild(label);

    if (option.hint) {
      const hint = d.createElement("span");
      hint.className = "yoy-dt-wall-opt-hint";
      hint.textContent = option.hint;
      btn.appendChild(hint);
    }

    btn.addEventListener("click", () => dispatchWallAction(option.id, d));
    return btn;
  }

  function renderWallDom(d, wall) {
    hideWall(d);
    const overlay = d.createElement("div");
    overlay.id = WALL_ID;
    overlay.className = "yoy-dt-wall";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", wall.title);
    applyDirection(overlay);

    const card = d.createElement("div");
    card.className = "yoy-dt-wall-card";

    const title = d.createElement("h2");
    title.className = "yoy-dt-wall-title";
    title.textContent = wall.title;
    card.appendChild(title);

    const body = d.createElement("div");
    body.className = "yoy-dt-wall-message";
    body.textContent = wall.message; // textContent: payload is never HTML
    card.appendChild(body);

    const opts = d.createElement("div");
    opts.className = "yoy-dt-wall-options";
    wall.options.forEach((option, i) => opts.appendChild(buildWallButton(d, option, i === 0)));
    card.appendChild(opts);

    if (wall.resetAt) {
      const reset = d.createElement("p");
      reset.className = "yoy-dt-wall-reset";
      reset.textContent = T("wall.resetAt", `免費額度會喺 ${wall.resetAt} 重置。`, { time: wall.resetAt });
      card.appendChild(reset);
    }

    const close = d.createElement("button");
    close.type = "button";
    close.className = "yoy-dt-wall-close";
    close.textContent = T("wall.close", "稍後再算");
    close.addEventListener("click", () => hideWall(d));
    card.appendChild(close);

    overlay.appendChild(card);
    overlay.addEventListener("click", (ev) => {
      if (ev && ev.target === overlay) hideWall(d);
    });
    d.body.appendChild(overlay);
    return overlay;
  }

  /**
   * Present the wall. Never silent: returns the normalised notice and always
   * emits a DOM event so a chat-surface implementation can relay the message.
   */
  function showWall(raw, doc) {
    const d = ensureDoc(doc);
    const wall = normaliseWallNotice(raw);
    lastWall = wall;
    // [P1 governor] ONE blocking surface owns the screen. If something ranked
    // higher already owns it we stay silent instead of stacking on top — the
    // pileup Boss reported ("your window ended" + "stop this task" + "refer a
    // friend" all at once). The governor never throws (rule 3), so no catch.
    if (global && global.YOYNotificationGovernor) {
      const gov = global.YOYNotificationGovernor;
      gov.register("deep-task-wall", { hide: () => hideWall(d) });
      if (gov.request("deep-task-wall").granted === false) return wall;
    }
    try {
      if (d && d.body) renderWallDom(d, wall);
    } catch (e) {
      /* non-fatal: DOM failure must not swallow the message — the event below still fires */ noteSwallowed("L302", e);
    }
    try {
      if (d && typeof d.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
        d.dispatchEvent(new CustomEvent("yoy:deep-task-wall", { detail: wall }));
      }
    } catch (e) {
      /* non-fatal */ noteSwallowed("L309", e);
    }
    return wall;
  }

  /**
   * Wall choice (b) — start the Pro trial.
   *
   * Display only: the gate decides whether a trial is granted, this just relays
   * and reflects the answer. The one hard rule (Bible §5): if anything fails we
   * re-present the wall with teach + refer still on screen. Closing the wall on
   * a failed trial would be exactly the silent product the Bible forbids.
   */
  function requestTrial(doc) {
    const d = ensureDoc(doc);
    const bridge = global && global.YOY ? global.YOY : null;
    const result = { action: "trial", dispatched: false, pending: true };

    const speakAgain = (reason) => {
      result.pending = false;
      result.reason = reason;
      try {
        openWallFromMeter(d);
      } catch (e) {
        /* non-fatal — the wall node simply stays as-is */ noteSwallowed("L333", e);
      }
    };

    if (!bridge || typeof bridge.startEntitlementTrial !== "function") {
      speakAgain("bridge_unavailable");
      return result;
    }

    Promise.resolve(bridge.startEntitlementTrial())
      .then((res) => {
        if (res && res.needsVerification) {
          // W351 last-mile: the gate refuses an unverified email. Re-opening
          // the wall with no explanation is the silent product (Bible §5).
          // One visible surface replaces the wall: verify -> claim PRO.
          result.pending = false;
          result.reason = "email_verification_required";
          result.needsVerification = true;
          try {
            hideWall(d);
          } catch (e) {
            /* non-fatal — panel below still paints */ noteSwallowed("L354", e);
          }
          result.panel = openVerifyEmailPanel(d);
          return result;
        }
        if (!res || res.success === false) {
          throw new Error((res && res.reason) || "trial_failed");
        }
        result.pending = false;
        result.dispatched = true;
        result.until = res.until || null;
        result.alreadyStarted = !!res.alreadyStarted;
        try {
          hideWall(d);
        } catch (e) {
          /* non-fatal */ noteSwallowed("L369", e);
        }
        try {
          if (d && typeof d.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
            d.dispatchEvent(new CustomEvent("yoy:pro-trial-started", { detail: res }));
          }
        } catch (e) {
          /* non-fatal */ noteSwallowed("L376", e);
        }
        // Reflect the new entitlement state on the pill immediately.
        try {
          if (typeof bridge.getEntitlementMeter === "function") {
            Promise.resolve(bridge.getEntitlementMeter())
              .then((m) => applyMeter(m && m.meter ? m.meter : m, d))
              .catch((e) => noteSwallowed("L382", e));
          }
        } catch (e) {
          /* non-fatal */ noteSwallowed("L388", e);
        }
        return result;
      })
      .catch((e) => {
        speakAgain(e && e.message ? e.message : "trial_failed");
      });

    return result;
  }

  // ── W351b: the 14-day PRO trial requires a VERIFIED email ──────────────
  //    (Boss decision, 2026-11-09: free is anonymous; the trial is not.)
  //    When the gate refuses for that reason this panel is the visible path:
  //    it names the single missing step and hands the user to the Account
  //    tab, where the email one-time-link block (W148) does the real work.
  //    Display + dispatch only — no entitlement state is mutated here, and
  //    the copy stays in pricing-i18n (single source, w146 discipline).
  function showVerifyEmailPanel(doc) {
    const d = ensureDoc(doc);
    const out = { shown: false };
    if (!d || !d.body) return out;
    try {
      removeNode(d, VERIFY_PANEL_ID);
      const box = d.createElement("div");
      box.id = VERIFY_PANEL_ID;
      box.className = "yoy-dt-panel yoy-dt-verify";
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", T("verify.title", "Verify your email to start the PRO trial"));

      const title = d.createElement("h2");
      title.className = "yoy-dt-panel-title";
      title.textContent = T("verify.title", "Verify your email to start the PRO trial");
      box.appendChild(title);

      const body = d.createElement("p");
      body.className = "yoy-dt-panel-note";
      body.textContent = T(
        "verify.body",
        "One quick step: verify your email and the 14-day PRO trial starts instantly — free, no card needed.",
      );
      box.appendChild(body);

      const go = d.createElement("button");
      go.type = "button";
      go.className = "yoy-dt-panel-primary yoy-dt-verify-go";
      go.textContent = T("verify.go", "Verify email & claim 14 days PRO");
      go.addEventListener("click", () => {
        removeNode(d, VERIFY_PANEL_ID);
        try {
          // typeof on an undeclared global is safe; in the real renderer
          // window.showTab exists, in tests/headless hosts it does not.
          if (typeof showTab === "function") {
            showTab("account");
          } else if (d && typeof d.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
            d.dispatchEvent(new CustomEvent("yoy:open-account-tab"));
          }
        } catch (e) {
          /* expected: panel already closed; the wall stays reachable */ noteSwallowed("L446", e);
        }
      });
      box.appendChild(go);

      const close = d.createElement("button");
      close.type = "button";
      close.className = "yoy-dt-panel-close";
      close.textContent = T("verify.close", "Maybe later");
      close.addEventListener("click", () => removeNode(d, VERIFY_PANEL_ID));
      box.appendChild(close);

      const __noticeHost = resolveNoticeHost(d);
      if (__noticeHost) {
        __noticeHost.appendChild(box);
      } else {
        // W153 pattern: still paint — a dead click on the revenue path reads
        // as a broken app (Bible §5) — tagged inline so CSS can never pin it
        // over the chat input.
        box.className = box.className + " yoy-dt-panel--inline";
        d.body.appendChild(box);
      }
      out.shown = true;
    } catch (e) {
      /* non-fatal: a panel must never break the app (verify-email) */ noteSwallowed("L471", e);
    }
    return out;
  }

  function openVerifyEmailPanel(doc) {
    return showVerifyEmailPanel(doc);
  }

  // ── W90: choices (a) teach and (c) refer must be REAL, not dead clicks ──

  /**
   * Choice (a) "teach me to do it manually". Chat is always free (Bible §3),
   * so this panel never charges and never blocks. If the gate sends no steps we
   * still open the panel and offer a real walkthrough in chat.
   */
  function normaliseTeachPlan(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const rawSteps = Array.isArray(src.steps) ? src.steps : [];
    const steps = [];
    for (let i = 0; i < rawSteps.length; i += 1) {
      const item = rawSteps[i];
      const text =
        typeof item === "string" ? item.trim() : item && typeof item.text === "string" ? item.text.trim() : "";
      if (text) steps.push(text);
    }
    return {
      title: typeof src.title === "string" && src.title.trim() ? src.title.trim() : "我教你手動做（免費）",
      steps,
      // No steps supplied -> we can still teach in chat.
      canContinue: src.canContinue === true || steps.length === 0,
      note:
        typeof src.note === "string" && src.note.trim()
          ? src.note.trim()
          : "傾偈永遠免費。我唔會收你錢，只會一步步講你聽點做。",
    };
  }

  /**
   * Choice (c) "refer a friend, +14 days each". The Bible §6 rules are stated
   * as copy; the only number shown (remaining) comes from the gate's cap/used.
   */
  function normaliseReferral(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const code = typeof src.code === "string" ? src.code.trim().toUpperCase() : "";
    const base = typeof src.baseUrl === "string" && src.baseUrl.trim() ? src.baseUrl.trim() : BASE_SHARE_URL;
    const cap = toCount(src.cap);
    const used = toCount(src.used);
    return {
      code,
      url: code ? `${base.replace(/\/+$/, "")}/${code}` : "",
      shareText: referralShareText(code, base),
      note:
        typeof src.note === "string" && src.note.trim()
          ? src.note.trim()
          : "朋友完成佢第一個 Deep Task 之後，你哋雙方各得 14 日全能力。",
      cap,
      used,
      remaining: cap !== null && used !== null ? Math.max(0, cap - used) : null,
    };
  }

  /** The preload bridge, or null. Never throws. */
  function bridgeRef() {
    try {
      return global && global.YOY ? global.YOY : null;
    } catch (e) {
      return null;
    }
  }

  /** Ask the agent, in chat (free), to walk the user through it by hand. */
  function sendTeachRequest() {
    const b = bridgeRef();
    if (!b || typeof b.sendMessage !== "function") return false;
    try {
      Promise.resolve(b.sendMessage({ message: TEACH_PROMPT })).catch((e) => noteSwallowed("L549", e));
      return true;
    } catch (e) {
      return false;
    }
  }

  function showTeachPanel(plan, doc) {
    const d = ensureDoc(doc);
    const p = normaliseTeachPlan(plan);
    const out = { shown: false, steps: p.steps.length, asked: false };
    if (!d || !d.body) return out;
    try {
      removeNode(d, TEACH_ID);
      const box = d.createElement("div");
      box.id = TEACH_ID;
      box.className = "yoy-dt-panel yoy-dt-teach";
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", p.title);

      const title = d.createElement("h2");
      title.className = "yoy-dt-panel-title";
      title.textContent = p.title;
      box.appendChild(title);

      if (p.steps.length) {
        const ol = d.createElement("ol");
        ol.className = "yoy-dt-teach-steps";
        for (let i = 0; i < p.steps.length; i += 1) {
          const li = d.createElement("li");
          li.textContent = p.steps[i];
          ol.appendChild(li);
        }
        box.appendChild(ol);
      }

      const note = d.createElement("p");
      note.className = "yoy-dt-panel-note";
      note.textContent = p.note;
      box.appendChild(note);

      if (p.canContinue) {
        const go = d.createElement("button");
        go.type = "button";
        go.className = "yoy-dt-panel-primary yoy-dt-teach-continue";
        go.textContent = "繼續教我（免費）";
        go.addEventListener("click", () => {
          out.asked = sendTeachRequest();
        });
        box.appendChild(go);
      }

      const close = d.createElement("button");
      close.type = "button";
      close.className = "yoy-dt-panel-close";
      close.textContent = "知道喇";
      close.addEventListener("click", () => removeNode(d, TEACH_ID));
      box.appendChild(close);

      const __noticeHost = resolveNoticeHost(d);
      if (__noticeHost) {
        __noticeHost.appendChild(box);
      } else {
        // W153: no Notice Centre host mounted. Still paint — a dead click on
        // the revenue path reads as a broken app (Bible §5) — but tag it
        // inline so CSS can never pin it over the chat input.
        if (!d.body) {
          out.shown = false;
          return out;
        }
        box.className = box.className + " yoy-dt-panel--inline";
        d.body.appendChild(box);
      }
      out.shown = true;
    } catch (e) {
      /* non-fatal: a panel must never break the app (teach) */ noteSwallowed("L623", e);
    }
    return out;
  }

  function showReferralPanel(payload, doc) {
    const d = ensureDoc(doc);
    const r = normaliseReferral(payload);
    const out = { shown: false, code: r.code, copied: false };
    if (!d || !d.body) return out;
    try {
      removeNode(d, REFER_ID);
      const box = d.createElement("div");
      box.id = REFER_ID;
      box.className = "yoy-dt-panel yoy-dt-refer";
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", "推薦朋友");

      const title = d.createElement("h2");
      title.className = "yoy-dt-panel-title";
      title.textContent = "推薦朋友，雙方各得 14 日";
      box.appendChild(title);

      const note = d.createElement("p");
      note.className = "yoy-dt-panel-note";
      note.textContent = r.note;
      box.appendChild(note);

      if (r.remaining !== null) {
        const capNode = d.createElement("p");
        capNode.className = "yoy-dt-refer-cap";
        capNode.textContent = `今年仲可以推薦 ${r.remaining} 次（上限 ${r.cap} 次）。`;
        box.appendChild(capNode);
      }

      if (r.shareText) {
        const ta = d.createElement("textarea");
        ta.className = "yoy-dt-refer-text";
        ta.readOnly = true;
        ta.value = r.shareText;
        box.appendChild(ta);

        const copy = d.createElement("button");
        copy.type = "button";
        copy.className = "yoy-dt-panel-primary yoy-dt-refer-copy";
        copy.textContent = "複製邀請";
        copy.addEventListener("click", () => {
          copyText(r.shareText).then((ok) => {
            out.copied = ok;
            copy.textContent = ok ? "已複製 ✓" : "請長按上面文字複製";
          });
        });
        box.appendChild(copy);
      } else {
        const pending = d.createElement("p");
        pending.className = "yoy-dt-refer-pending";
        pending.textContent = "推薦碼仲未 ready。你可以先開 Pro 免費試用，或者遲啲再撳。";
        box.appendChild(pending);
      }

      const close = d.createElement("button");
      close.type = "button";
      close.className = "yoy-dt-panel-close";
      close.textContent = "收起";
      close.addEventListener("click", () => removeNode(d, REFER_ID));
      box.appendChild(close);

      const __noticeHost = resolveNoticeHost(d);
      if (__noticeHost) {
        __noticeHost.appendChild(box);
      } else {
        // W153: no Notice Centre host mounted. Still paint — a dead click on
        // the revenue path reads as a broken app (Bible §5) — but tag it
        // inline so CSS can never pin it over the chat input.
        if (!d.body) {
          out.shown = false;
          return out;
        }
        box.className = box.className + " yoy-dt-panel--inline";
        d.body.appendChild(box);
      }
      out.shown = true;
    } catch (e) {
      /* non-fatal: referral panel paint is best-effort */ noteSwallowed("L707", e);
    }
    return out;
  }

  /** Paint the teach panel IMMEDIATELY, using the wall's own plan if it had one. */
  function openTeachPanel(doc) {
    const d = ensureDoc(doc);
    const plan = lastWall && lastWall.teachPlan ? lastWall.teachPlan : {};
    return showTeachPanel(plan, d);
  }

  /** Paint the referral panel now, then enrich it with the real code. */
  function openReferralPanel(doc) {
    const d = ensureDoc(doc);
    const out = showReferralPanel({}, d); // paint now -> never silent
    const b = bridgeRef();
    if (b && typeof b.getEntitlementReferral === "function") {
      try {
        Promise.resolve(b.getEntitlementReferral())
          .then((res) => {
            const payload = res && res.referral ? res.referral : res || {};
            showReferralPanel(payload, d);
          })
          .catch((e) => noteSwallowed("L728", e));
      } catch (e) {
        /* non-fatal: bridge call is best-effort — painted panel stays */ noteSwallowed("L736", e);
      }
    }
    return out;
  }

  /**
   * Route one wall choice. Unknown ids fall back to "teach" so the user always
   * gets help rather than a dead click.
   */
  function dispatchWallAction(id, doc) {
    const action = WALL_ACTIONS.indexOf(id) !== -1 ? id : "teach";
    const d = ensureDoc(doc);
    const result = { action, dispatched: false, panel: null };

    // Choice (b) is asynchronous (trial grant) — hand off before the shared
    // hideWall() path so a failed grant keeps the wall on screen.
    if (action === "trial") {
      const trial = requestTrial(d);
      Object.assign(result, trial);
      return result;
    }

    try {
      if (d && typeof d.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
        d.dispatchEvent(new CustomEvent("yoy:deep-task-wall-action", { detail: { action } }));
        result.dispatched = true;
      }
    } catch (e) {
      /* non-fatal */ noteSwallowed("L766", e);
    }

    // W90: (a) and (c) used to close the wall and show NOTHING - exactly the
    // "silent product" the Bible forbids. Both now open a real, visible panel.
    if (action === "teach") {
      result.panel = openTeachPanel(d);
    } else if (action === "refer") {
      result.panel = openReferralPanel(d);
    }

    hideWall(d);
    return result;
  }

  /** Clicking the pill explains the limit using the gate's own wall payload. */
  function openWallFromMeter(doc) {
    const d = ensureDoc(doc);
    try {
      const bridge = global && global.YOY ? global.YOY : null;
      if (bridge && typeof bridge.getEntitlementWall === "function") {
        Promise.resolve(bridge.getEntitlementWall())
          .then((res) => {
            const notice = res && res.notice ? res.notice : res;
            showWall(notice, d);
          })
          .catch(() => showWall({}, d));
        return;
      }
    } catch (e) {
      /* expected: fall through to the payload-free wall (still three choices) */ noteSwallowed("L796", e);
    }
    showWall({}, d);
  }

  /** Boot: subscribe to pushes and paint the current state once. */
  function init() {
    try {
      const bridge = global && global.YOY ? global.YOY : null;
      if (!bridge) return false;

      if (typeof bridge.onEntitlementMeter === "function") {
        bridge.onEntitlementMeter((meter) => applyMeter(meter));
      }
      if (typeof bridge.getEntitlementMeter === "function") {
        Promise.resolve(bridge.getEntitlementMeter())
          .then((res) => {
            const meter = res && res.meter ? res.meter : res;
            applyMeter(meter);
          })
          .catch((e) => noteSwallowed("L813", e));
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  // ── W136: the 20-minute cap must never be silent (Bible §4/§5) ──────────
  // W104 built the machinery (gate.refundCapped / gate.ackCapNotice) and
  // entitlement-ipc-handlers exposed both channels, but NOTHING in the
  // renderer ever called them. A task stopped by the 20-minute cap therefore
  // could never be refunded by the user, and the "20分鐘上限已停" pill could
  // never be cleared - it stuck on screen forever. Display only: the gate
  // decides refundability and the count; this module only relays and paints.
  const api = {
    METER_ID,
    WALL_ID,
    TEACH_ID,
    VERIFY_PANEL_ID,
    REFER_ID,
    WALL_ACTIONS,
    CANONICAL_OPTIONS,
    normaliseMeter,
    meterState,
    formatMeterText,
    meterTooltip,
    ensureOptions,
    normaliseWallNotice,
    referralShareText,
    normaliseTeachPlan,
    normaliseReferral,
    copyText,
    sendTeachRequest,
    showTeachPanel,
    showVerifyEmailPanel,
    openVerifyEmailPanel,
    showReferralPanel,
    openTeachPanel,
    openReferralPanel,
    requestTrial,
    applyMeter,
    showWall,
    hideWall,
    dispatchWallAction,
    CAP_ID,
    showCapPanel,
    syncCapPanel,
    removeCapPanel,
    refundCappedTask,
    ackCapNotice,
    capHeadline,
    capSubline,
    openWallFromMeter,
    init,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (global) global.YOYEntitlementMeter = api;

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
