/**
 * W118/W134 — Launch Readiness panel (display-only).
 * Surfaces the admin pre-launch audit (`admin-launch-readiness` IPC, W116/W117)
 * and the §10 activation verdict + Day-gate reminder, all rendered from the
 * payload — never recomputed here. Production emits `verdict` per check and
 * never `status`; `status` is a legacy fixture shape read as fallback only
 * (W134: reading `c.status` alone rendered every row "Unknown").
 *
 * Contract: src/tests/unit/w118-launch-readiness-panel.test.js
 *           src/tests/unit/w134-activation-admin-surface.test.js
 *
 * Rules (locked by tests):
 *   1. Display only — never decides readiness, never invents numbers/thresholds;
 *      the gate day and the activation threshold come from the payload.
 *   2. Never silent — missing bridge / error / empty / missing detail all render
 *      a human sentence. A broken audit must never look like "no problems".
 *   3. Read only — only ever calls the bridge's run(); mutates nothing.
 *   4. No innerHTML from audit data — textContent only (audit reads env/paths).
 *   5. i18n — user-facing copy resolves through window.t(key, englishFallback);
 *      zh-HK/zh-CN/zh-TW packs carry full translations, other languages fall
 *      back to English.
 */
(() => {
  var ROOT_ID = "yoy-launch-readiness";

  // Single owner of the check catalogue: i18n key + English fallback per id.
  // LABELS (test-pinned) is derived from this table, never hand-copied.
  var CHECKS = {
    stripe: { key: "lr_label_stripe", label: "Stripe payments" },
    supabase: { key: "lr_label_supabase", label: "Supabase database" },
    entitlements: { key: "lr_label_entitlements", label: "Trial & quotas" },
    referral: { key: "lr_label_referral", label: "Referral system" },
    signup: { key: "lr_label_signup", label: "Signup funnel" },
    activation: { key: "lr_label_activation", label: "Activation rate (§10 gate)" },
  };

  var LABELS = {};
  Object.keys(CHECKS).forEach((k) => {
    LABELS[k] = CHECKS[k].label;
  });

  // Single owner of the verdict vocabulary: class, badge copy, legacy-status
  // copy. i18n keys derive as lr_verdict_<id> / lr_status_<id>; VERDICT_NONE
  // carries its irregular statusKey (lr_status_unknown) explicitly.
  var VERDICTS = {
    blocked: { cls: "yoy-lr-bad", verdict: "Blocked — not ready to launch", status: "Blocked" },
    warning: { cls: "yoy-lr-warn", verdict: "Launchable with warnings", status: "Warning" },
    ready: { cls: "yoy-lr-good", verdict: "All clear", status: "Ready" },
    skipped: { status: "Skipped" },
  };
  var VERDICT_NONE = {
    cls: "yoy-lr-muted",
    verdict: "No result yet",
    statusKey: "lr_status_unknown",
    status: "Unknown",
  };

  // Bounded error visibility: renderer edge failures surface once each as a
  // console tag instead of being swallowed, without flooding per-render.
  var _warned = {};
  function _warnOnce(tag, e) {
    if (_warned[tag]) return;
    _warned[tag] = true;
    try {
      console.warn("[launch-readiness] " + tag + ": " + ((e && e.message) || e));
    } catch (_e2) {
      /* console unavailable — nothing further to do */
    }
  }

  /**
   * tr(key, fallback) — resolve through the UI language engine when available.
   * In Node test environments (no window) the English fallback is returned so
   * the contract stays deterministic. Never throws.
   */
  function tr(key, fallback) {
    try {
      if (typeof window !== "undefined" && window && typeof window.t === "function") {
        var v = window.t(key, fallback);
        if (v != null && v !== "") return v;
      }
    } catch (e) {
      _warnOnce("i18n", e); // a broken language engine falls back to English — once
    }
    return fallback !== undefined ? fallback : key;
  }

  /** fmt("Day {g} gate: {left} days remaining", { g: 60, left: 15 }) */
  function fmt(tpl, vars) {
    return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (vars && Object.hasOwn(vars, k) ? String(vars[k]) : m));
  }

  function getBridge(win) {
    try {
      var y = win && win.YOY;
      return (y && y.launchCheck) || null;
    } catch (e) {
      _warnOnce("bridge", e); // a window that throws on property access cannot host the bridge
      return null;
    }
  }

  function el(doc, tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  /** Finite number from a number or a numeric string; otherwise null. */
  function num(v) {
    if (typeof v === "number" && isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      var n = Number(v);
      if (isFinite(n)) return n;
    }
    return null;
  }

  function verdictOf(v) {
    var id = String(v || "").toLowerCase();
    return { id: VERDICTS[id] ? id : "none", row: VERDICTS[id] || VERDICT_NONE };
  }

  function verdictClass(v) {
    return verdictOf(v).row.cls || VERDICT_NONE.cls; // "skipped" carries no class
  }

  function verdictText(v) {
    var o = verdictOf(v);
    return tr("lr_verdict_" + o.id, o.row.verdict);
  }

  function statusText(s) {
    var o = verdictOf(s);
    return tr(o.row.statusKey || "lr_status_" + o.id, o.row.status);
  }

  /** Single owner of the "panel cleared to empty" shape (rules 1–2). */
  function emptyModel(note) {
    return { verdict: "", checks: [], todos: [], note: note || "", activation: null };
  }

  /**
   * "Day N of the gate" reminder (Bible §10). Pure display: every number comes
   * from the audit payload (`gateDay` + `daysSinceLaunch`). When either is
   * missing we say so — a countdown to an unknown deadline is worse than none.
   */
  function dayGateLine(detail) {
    if (!detail || typeof detail !== "object") return "";
    var d = num(detail.daysSinceLaunch);
    var g = num(detail.gateDay);
    if (g === null || d === null) {
      return tr("lr_gate_missing", "No launch-day data (gateDay/daysSinceLaunch) — countdown unavailable.");
    }
    var left = g - d;
    if (left > 0) {
      return fmt(tr("lr_gate_before", "Day {g} gate: {d} days in, {left} days remaining."), {
        g: g,
        d: d,
        left: left,
      });
    }
    if (left === 0) {
      return fmt(tr("lr_gate_today", "Day {g} gate: today is gate day — the launch decision is due today."), { g: g });
    }
    return fmt(tr("lr_gate_overdue", "Day {g} gate: {n} days overdue — the decision should already have been made."), {
      g: g,
      n: Math.abs(left),
    });
  }

  /**
   * Turn the activation check's `detail` into renderable rows. Every row only
   * appears when the payload actually carries a finite number — the UI never
   * prints `undefined`, `NaN`, or an invented threshold.
   */
  function describeActivation(detail) {
    var out = {
      present: false,
      missing: false,
      headline: "",
      rows: [],
      note: "",
      instruction: "",
      gateLine: "",
    };
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) {
      out.note = tr("lr_act_detail_unavailable", "Activation details unavailable.");
      return out;
    }
    out.present = true;
    out.headline = detail.headline ? String(detail.headline) : "";
    out.instruction = detail.instruction ? String(detail.instruction) : "";

    var installed = num(detail.installed);
    var signedIn = num(detail.signedIn);
    var firstDeepTask = num(detail.firstDeepTask);
    var ratePct = num(detail.ratePct);
    var thresholdPct = num(detail.thresholdPct);
    var minSample = num(detail.minSample);
    var signedInRatePct = num(detail.signedInRatePct);

    if (installed !== null) out.rows.push({ label: tr("lr_row_installed", "Installed"), value: String(installed) });
    if (signedIn !== null) {
      out.rows.push({
        label: tr("lr_row_signedin", "Signed in"),
        value: signedInRatePct !== null ? String(signedIn) + " (" + signedInRatePct + "%)" : String(signedIn),
      });
    }
    if (firstDeepTask !== null) {
      out.rows.push({
        label: tr("lr_row_first_task", "First deep task completed"),
        value: String(firstDeepTask),
      });
    }
    if (ratePct !== null && thresholdPct !== null) {
      out.rows.push({
        label: tr("lr_row_rate_threshold", "Activation / threshold"),
        value: ratePct + "% / " + thresholdPct + "%",
      });
    } else if (ratePct !== null) {
      out.rows.push({ label: tr("lr_row_rate", "Activation rate"), value: ratePct + "%" });
    }
    if (minSample !== null) {
      out.rows.push({ label: tr("lr_row_min_sample", "Min sample"), value: String(minSample) });
    }

    // Sample adequacy is a real caveat, not a styling detail (§10 gate).
    if (installed !== null && minSample !== null && installed < minSample) {
      out.note = fmt(
        tr(
          "lr_note_sample_small",
          "Small sample ({i} < {m}) — the activation rate is directional only, not a conclusion.",
        ),
        { i: installed, m: minSample },
      );
    } else if (installed === 0) {
      out.note = tr("lr_note_no_installs", "No install data yet — the gate cannot be evaluated.");
    } else if (!out.headline && !out.rows.length) {
      out.note = tr("lr_note_no_activation", "No activation data.");
    }

    out.gateLine = dayGateLine(detail);
    return out;
  }

  /** Normalise whatever the audit returned into a safe, renderable shape. */
  function normalise(raw) {
    var out = { verdict: "", checks: [], todos: [], note: "", activation: null };
    if (!raw || typeof raw !== "object") {
      out.note = tr("lr_note_no_result", "The check returned no usable result.");
      return out;
    }
    // IPC wraps as { success, data } — unwrap defensively.
    var body = raw && raw.data && typeof raw.data === "object" ? raw.data : raw;
    if (body && raw && raw.success === false) {
      out.note = raw.error ? String(raw.error) : tr("lr_note_check_failed", "Check failed.");
      return out;
    }
    out.verdict = String((body && body.verdict) || "").toLowerCase();

    // W134: production emits `verdict` on every check; `status` is the legacy
    // fixture shape. Read verdict first so the real payload is never "Unknown".
    var pushCheck = (id, c) => {
      if (!c || typeof c !== "object") return;
      var key = String(id || c.id || c.name || "");
      var meta = CHECKS[key];
      out.checks.push({
        id: key,
        label: meta ? tr(meta.key, meta.label) : key || tr("lr_generic_check", "Check"),
        status: String(c.verdict || c.status || "").toLowerCase(),
        todo: Array.isArray(c.todo)
          ? c.todo.filter(Boolean).map(String)
          : Array.isArray(c.todos)
            ? c.todos.filter(Boolean).map(String)
            : [],
        detail: c.detail && typeof c.detail === "object" && !Array.isArray(c.detail) ? c.detail : null,
      });
    };

    var checks = body && body.checks && typeof body.checks === "object" ? body.checks : null;
    if (checks && !Array.isArray(checks)) {
      Object.keys(checks).forEach((k) => {
        pushCheck(k, checks[k]);
      });
    } else if (Array.isArray(checks)) {
      checks.forEach((c) => {
        pushCheck(null, c);
      });
    }

    var todos = Array.isArray(body && body.todos) ? body.todos : [];
    out.todos = todos.filter(Boolean).map(String);
    // Flatten per-check todos when the rollup has none of its own.
    if (!out.todos.length) {
      out.checks.forEach((c) => {
        c.todo.forEach((t) => {
          out.todos.push(c.label + ": " + t);
        });
      });
    }

    // §10 activation block — rendered from the payload's own detail.
    var act = null;
    for (var i = 0; i < out.checks.length; i += 1) {
      if (out.checks[i].id === "activation") {
        act = out.checks[i];
        break;
      }
    }
    if (act) {
      out.activation = describeActivation(act.detail);
      if (!out.activation.present && !out.activation.note) {
        out.activation.note = tr("lr_act_detail_unavailable", "Activation details unavailable.");
      }
    } else if (out.checks.length) {
      // An audit that ran but omitted §10 is itself a wiring gap — say it.
      out.activation = {
        present: false,
        missing: true,
        headline: "",
        rows: [],
        note: tr("lr_act_missing_note", "Activation check not received (§10 gate cannot be evaluated)."),
        instruction: "",
        gateLine: "",
      };
    }

    if (!out.checks.length && !out.note) {
      out.note = tr("lr_note_no_checks", "No subsystem check results received.");
    }
    return out;
  }

  function paint(root, model, doc) {
    // U-C1: re-parent the statically-wired refresh button BEFORE wiping the
    // root, so its click listener survives the repaint (it used to die here).
    var btn = null;
    try {
      btn = doc.getElementById("yoy-lr-refresh");
      if (btn && btn.parent) btn.parent.removeChild(btn);
    } catch (e) {
      _warnOnce("refresh-button", e); // a DOM that throws here is repainted from scratch
      btn = null;
    }

    while (root.firstChild) root.removeChild(root.firstChild);

    var head = el(doc, "div", "yoy-lr-head");
    head.appendChild(el(doc, "span", "yoy-lr-title", tr("lr_title", "Pre-Launch Check")));
    if (model.verdict) {
      var badge = el(doc, "span", "yoy-lr-badge " + verdictClass(model.verdict), verdictText(model.verdict));
      head.appendChild(badge);
    }
    if (btn) head.appendChild(btn); // moved node keeps its listener
    root.appendChild(head);

    if (model.note) {
      root.appendChild(el(doc, "div", "yoy-lr-note", model.note));
    }

    if (model.checks.length) {
      var list = el(doc, "ul", "yoy-lr-list");
      model.checks.forEach((c) => {
        if (c.id === "activation") return; // W344: §10 row not user-facing
        var li = el(doc, "li", "yoy-lr-row");
        li.appendChild(el(doc, "span", "yoy-lr-name", c.label));
        li.appendChild(el(doc, "span", "yoy-lr-state " + verdictClass(c.status), statusText(c.status)));
        list.appendChild(li);
      });
      root.appendChild(list);
    }

    // W344 (Boss order 2026-11-07): §10 activation gate block removed from the
    // Account tab surface — 0-sample warning noise is dead weight for users.

    if (model.todos.length) {
      var td = el(doc, "div", "yoy-lr-todos");
      td.appendChild(el(doc, "div", "yoy-lr-todos-title", tr("lr_todos_title", "To-do")));
      var tu = el(doc, "ul", "yoy-lr-todo-list");
      model.todos
        .filter((t) => String(t).indexOf("\u00a710") === -1 && String(t).indexOf("\u555f\u52d5\u7387") === -1) // W344
        .slice(0, 12)
        .forEach((t) => {
          tu.appendChild(el(doc, "li", null, t));
        });
      td.appendChild(tu);
      root.appendChild(td);
    }
  }

  /**
   * Run the audit and render it. Always resolves to a rendered sentence —
   * a failure here must never look like "no problems found".
   */
  async function refresh(win, doc) {
    var d = doc || (win && win.document) || (typeof document !== "undefined" ? document : null);
    if (!d) return { ok: false, reason: "no-document" };
    var root = d.getElementById(ROOT_ID);
    if (!root) return { ok: false, reason: "no-root" };

    var br = getBridge(win || (typeof window !== "undefined" ? window : null));
    if (!br || typeof br.run !== "function") {
      paint(root, emptyModel(tr("lr_note_no_bridge", "Pre-launch check is not connected (restart the app).")), d);
      return { ok: false, reason: "no-bridge" };
    }

    paint(root, emptyModel(tr("lr_checking", "Checking…")), d);
    try {
      var raw = await br.run();
      var model = normalise(raw);
      paint(root, model, d);
      return { ok: true, verdict: model.verdict || "", checks: model.checks.length };
    } catch (e) {
      paint(
        root,
        emptyModel(
          fmt(tr("lr_note_check_error", "Check error: {msg}"), {
            msg: (e && e.message) || tr("lr_error_unknown", "Unknown error"),
          }),
        ),
        d,
      );
      return { ok: false, reason: "exception" };
    }
  }

  function boot(win) {
    var w = win || (typeof window !== "undefined" ? window : null);
    if (!w || !w.document) return null;
    var doc = w.document;
    var start = () => {
      var root = doc.getElementById(ROOT_ID);
      if (!root) return;
      if (typeof root.__yoyLrWired === "undefined") {
        root.__yoyLrWired = true;
        var btn = doc.getElementById("yoy-lr-refresh");
        if (btn) {
          btn.addEventListener("click", () => {
            refresh(w, doc);
          });
        }
      }
      refresh(w, doc);
    };
    if (doc.readyState === "loading") {
      doc.addEventListener("DOMContentLoaded", start);
    } else {
      start();
    }
    return {
      refresh: () => refresh(w, doc),
    };
  }

  var api = {
    ROOT_ID: ROOT_ID,
    LABELS: LABELS,
    normalise: normalise,
    verdictText: verdictText,
    statusText: statusText,
    describeActivation: describeActivation,
    dayGateLine: dayGateLine,
    refresh: refresh,
    boot: boot,
  };

  if (typeof window !== "undefined" && window.document) {
    if (window.document.readyState === "loading") {
      window.document.addEventListener("DOMContentLoaded", () => {
        boot(window);
      });
    } else {
      boot(window);
    }
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
