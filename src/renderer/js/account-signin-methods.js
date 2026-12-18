/**
 * W126 — Sign-in methods, reachable in the SIGNED-IN state. Mounts the provider
 * block inside the signed-in view via the existing window.acc*SignIn chain.
 * Pinned by w126-signin-methods.test.js. Owner notes: see projects/debt/beat-log.
 *
 * RULES (do not relax):
 * 1. Never silently switch identity — a signed-in user must confirm with a second
 *    tap naming the provider that replaces the session.
 * 2. Never fake a result — bridge errors are shown verbatim.
 * 3. No orphan nodes; 4. textContent only; 5. fail-soft; 6. display only.
 */
(function (root) {
  "use strict";

  var HOST_ID = "acc-signin-methods-host";

  /** Providers, in display order. `fn` is the global installed by social-signin.js. */
  var PROVIDERS = [
    { id: "google", label: "Google", fn: "accGoogleSignIn", mark: "G" },
    { id: "apple", label: "Apple", fn: "accAppleSignIn", mark: "\uF8FF" },
    { id: "microsoft", label: "Microsoft", fn: "accMicrosoftSignIn", mark: "M" },
    { id: "facebook", label: "Facebook", fn: "accFacebookSignIn", mark: "f" },
  ];

  /**
   * Copy table. Deliberately local (not data-i18n): this block is built at runtime
   * and the R17 i18n scan covers index.html only. English is the documented
   * baseline for the 19 packs not listed here.
   */
  var COPY = {
    en: {
      title: "Sign-in methods",
      sub: "Use any of these to sign in and keep your account in sync.",
      current: "Signed in as {who}",
      localMode: "Local mode — no account email on this device yet.",
      switchWarn:
        "You are already signed in as {who}. Continuing with {provider} REPLACES this session with the {provider} account.",
      switchConfirm: "Tap again to switch to {provider}",
      cancel: "Cancel",
      signOut: "Sign out",
      working: "Opening your browser to finish {provider} sign-in…",
      switching: "Switching to {provider}…",
      noBridge: "Sign-in is unavailable in this build — please restart YOY and try again.",
      noSignOut: "Sign-out is unavailable in this build.",
      failed: "{provider} sign-in failed: {reason}",
      signOutFailed: "Sign out failed: {reason}",
      unknownReason: "the sign-in service did not say why",
    },
    "zh-HK": {
      title: "登入方式",
      sub: "用以下任何一個方式登入，令帳戶保持同步。",
      current: "現時登入：{who}",
      localMode: "本機模式 — 此裝置尚未綁定帳戶電郵。",
      switchWarn: "你現時已用 {who} 登入。繼續用 {provider} 會用 {provider} 帳戶取代現有登入。",
      switchConfirm: "再按一次以切換到 {provider}",
      cancel: "取消",
      signOut: "登出",
      working: "正在開啟瀏覽器完成 {provider} 登入…",
      switching: "正在切換到 {provider}…",
      noBridge: "此版本未能使用登入功能 — 請重新啟動 YOY 再試。",
      noSignOut: "此版本未能使用登出功能。",
      failed: "{provider} 登入失敗：{reason}",
      signOutFailed: "登出失敗：{reason}",
      unknownReason: "登入服務冇講明原因",
    },
    "zh-CN": {
      title: "登录方式",
      sub: "使用以下任何一种方式登录，让账户保持同步。",
      current: "当前登录：{who}",
      localMode: "本地模式 — 此设备尚未绑定账户邮箱。",
      switchWarn: "你当前已用 {who} 登录。继续使用 {provider} 会以 {provider} 账户替换现有登录。",
      switchConfirm: "再按一次以切换到 {provider}",
      cancel: "取消",
      signOut: "退出登录",
      working: "正在打开浏览器完成 {provider} 登录…",
      switching: "正在切换到 {provider}…",
      noBridge: "此版本无法使用登录功能 — 请重新启动 YOY 再试。",
      noSignOut: "此版本无法使用退出登录功能。",
      failed: "{provider} 登录失败：{reason}",
      signOutFailed: "退出登录失败：{reason}",
      unknownReason: "登录服务没有说明原因",
    },
    "zh-TW": {
      title: "登入方式",
      sub: "使用以下任何一種方式登入，讓帳戶保持同步。",
      current: "目前登入：{who}",
      localMode: "本機模式 — 此裝置尚未綁定帳戶電子郵件。",
      switchWarn: "你目前已經用 {who} 登入。繼續使用 {provider} 會以 {provider} 帳戶取代現有登入。",
      switchConfirm: "再按一次以切換到 {provider}",
      cancel: "取消",
      signOut: "登出",
      working: "正在開啟瀏覽器完成 {provider} 登入…",
      switching: "正在切換到 {provider}…",
      noBridge: "此版本無法使用登入功能 — 請重新啟動 YOY 再試。",
      noSignOut: "此版本無法使用登出功能。",
      failed: "{provider} 登入失敗：{reason}",
      signOutFailed: "登出失敗：{reason}",
      unknownReason: "登入服務沒有說明原因",
    },
  };

  function doc() {
    return (root && root.document) || null;
  }

  function currentLang() {
    try {
      if (root && typeof root.getUiLanguage === "function") {
        var l = root.getUiLanguage();
        if (l && COPY[l]) return l;
      }
    } catch (_e) {
      /* fall through to English */
    }
    return "en";
  }

  function t(key, vars) {
    var pack = COPY[currentLang()] || COPY.en;
    var s = pack[key] != null ? pack[key] : COPY.en[key] != null ? COPY.en[key] : key;
    if (vars && typeof s === "string") {
      Object.keys(vars).forEach(function (k) {
        s = s.split("{" + k + "}").join(String(vars[k]));
      });
    }
    return s;
  }

  function el(tag, className, text) {
    var d = doc();
    var n = d.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text; // textContent only — never innerHTML
    return n;
  }

  /** Read the account bridge without throwing. Returns null when unusable. */
  function accountBridge() {
    try {
      var acc = root && root.YOY && root.YOY.account;
      return acc && typeof acc === "object" ? acc : null;
    } catch (_e) {
      return null;
    }
  }

  /** Identity actually present in this session, or "" when there is none. */
  function identityOf(status) {
    if (!status || typeof status !== "object") return "";
    if (status.email) return String(status.email);
    if (status.displayName) return String(status.displayName);
    return "";
  }

  var state = {
    pendingSwitch: null, // provider id awaiting the explicit second tap
    busy: false,
    // The current status sentence. It lives in state, NOT only in the DOM, because
    // render() rebuilds the subtree — a message written straight onto the old node
    // was silently destroyed on the very next render (w126 caught this).
    message: null, // { kind: "info"|"warning"|"error", text: string }
  };

  function statusLine(host) {
    if (!host || typeof host.querySelector !== "function") return null;
    return host.querySelector(".acc-sm-status");
  }

  /** Paint state.message onto the current status node. Safe to call any time. */
  function paint(host) {
    var n = statusLine(host);
    if (!n) return;
    var m = state.message;
    n.textContent = m && m.text ? m.text : "";
    n.setAttribute("data-tone", m && m.kind ? m.kind : "info");
    n.style.display = m && m.text ? "block" : "none";
  }

  function say(host, kind, text) {
    state.message = text ? { kind: kind || "info", text: String(text) } : null;
    paint(host);
  }

  var lastStatus = null;

  /**
   * Run one provider sign-in through the verified chain.
   * Never resolves to a fake success; never throws.
   */
  async function runProvider(host, provider) {
    var label = provider.label;

    var fn = root[provider.fn];
    if (typeof fn !== "function") {
      // The bridge can be present while the renderer helper is not (script order,
      // a partial build). Say so instead of leaving a dead button.
      say(host, "error", t("noBridge"));
      return { ok: false, error: "helper-missing" };
    }

    state.busy = true;
    say(host, "info", t(state.pendingSwitch ? "switching" : "working", { provider: label }));
    render(host, lastStatus);

    try {
      var res = await fn();
      state.busy = false;

      if (res && res.ok === false) {
        var reason = res.error || t("unknownReason");
        say(host, "error", t("failed", { provider: label, reason: reason }));
        render(host, lastStatus);
        return { ok: false, error: reason };
      }

      // Success — the session now belongs to this provider. Re-read real status
      // rather than assuming what it says.
      if (typeof root.loadAccountTab === "function") {
        await root.loadAccountTab();
      }
      return { ok: true };
    } catch (e) {
      state.busy = false;
      var msg = e && e.message ? e.message : String(e);
      say(host, "error", t("failed", { provider: label, reason: msg }));
      render(host, lastStatus);
      return { ok: false, error: msg };
    }
  }

  async function runSignOut(host) {
    var acc = accountBridge();
    if (!acc || typeof acc.signOut !== "function") {
      say(host, "error", t("noSignOut"));
      return { ok: false, error: "no-sign-out-bridge" };
    }
    state.busy = true;
    try {
      await acc.signOut();
      state.busy = false;
      if (typeof root.loadAccountTab === "function") await root.loadAccountTab();
      return { ok: true };
    } catch (e) {
      state.busy = false;
      var msg = e && e.message ? e.message : String(e);
      say(host, "error", t("signOutFailed", { reason: msg }));
      return { ok: false, error: msg };
    }
  }

  /**
   * Render the block into an existing host element.
   * @param {HTMLElement} host
   * @param {object|null} status account status from loadAccountTab()
   */
  function render(host, status) {
    if (!host) return;
    if (status) lastStatus = status;

    var who = identityOf(lastStatus);
    var acc = accountBridge();

    host.textContent = "";

    var wrap = el("div", "acc-sm");

    var head = el("div", "acc-sm-head");
    head.appendChild(el("div", "acc-sm-title", t("title")));
    head.appendChild(el("div", "acc-sm-sub", t("sub")));
    wrap.appendChild(head);

    // Honest identity line — the user must know whose session a tap would replace.
    wrap.appendChild(el("div", "acc-sm-who", who ? t("current", { who: who }) : t("localMode")));

    if (!acc) {
      var st = el("div", "acc-sm-status", t("noBridge"));
      st.setAttribute("data-tone", "error");
      wrap.appendChild(st);
      host.appendChild(wrap);
      return;
    }

    var grid = el("div", "acc-sm-grid");
    PROVIDERS.forEach(function (p) {
      var btn = el("button", "acc-sm-provider", null);
      btn.type = "button";
      btn.setAttribute("data-provider", p.id);

      btn.appendChild(el("span", "acc-sm-mark", p.mark));
      btn.appendChild(el("span", "acc-sm-label", p.label));

      if (state.busy) btn.disabled = true;

      if (state.pendingSwitch === p.id) {
        btn.className = "acc-sm-provider acc-sm-provider--confirm";
        btn.appendChild(el("span", "acc-sm-confirm", t("switchConfirm", { provider: p.label })));
      }

      btn.addEventListener("click", function () {
        if (state.busy) return;

        // Rule 1: an existing identity must be replaced by an explicit second tap.
        if (who && state.pendingSwitch !== p.id) {
          state.pendingSwitch = p.id;
          say(host, "warning", t("switchWarn", { who: who, provider: p.label }));
          render(host, lastStatus);
          return;
        }

        state.pendingSwitch = null;
        return runProvider(host, p);
      });

      grid.appendChild(btn);
    });
    wrap.appendChild(grid);

    if (state.pendingSwitch) {
      var cancel = el("button", "acc-sm-cancel", t("cancel"));
      cancel.type = "button";
      cancel.addEventListener("click", function () {
        state.pendingSwitch = null;
        say(host, "info", "");
        render(host, lastStatus);
      });
      wrap.appendChild(cancel);
    }

    var statusNode = el("div", "acc-sm-status", null);
    statusNode.style.display = "none";
    wrap.appendChild(statusNode);

    host.appendChild(wrap);

    // Sign out — the only way back to the email/password form.
    var out = el("button", "acc-sm-signout", t("signOut"));
    out.type = "button";
    if (state.busy) out.disabled = true;
    out.addEventListener("click", function () {
      if (state.busy) return;
      return runSignOut(host);
    });
    host.appendChild(out);

    // Re-apply whatever sentence is current, so a re-render can never mute it.
    paint(host);
  }

  /**
   * Public entry point — called by _renderAccountSignedIn().
   * No host, no work: never creates an orphan container.
   */
  function mount(status) {
    var d = doc();
    if (!d || typeof d.getElementById !== "function") {
      return { mounted: false, reason: "no-document" };
    }
    var host = d.getElementById(HOST_ID);
    if (!host) return { mounted: false, reason: "host-missing" };
    try {
      // Reset transient state on every fresh mount so a stale "confirm" cannot
      // survive a reload.
      state.pendingSwitch = null;
      state.busy = false;
      state.message = null;
      render(host, status);
      return { mounted: true };
    } catch (e) {
      var msg = e && e.message ? e.message : String(e);
      host.textContent = "";
      var warn = el("div", "acc-sm-status", t("signOutFailed", { reason: msg }));
      warn.setAttribute("data-tone", "error");
      host.appendChild(warn);
      return { mounted: false, reason: msg };
    }
  }

  var API = {
    HOST_ID: HOST_ID,
    PROVIDERS: PROVIDERS,
    COPY: COPY,
    mount: mount,
    render: render,
    identityOf: identityOf,
    currentLang: currentLang,
    t: t,
    state: state,
    runProvider: runProvider,
    runSignOut: runSignOut,
    paint: paint,
    say: say,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.YOYSignedInMethods = API;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
