/**
 * W148 — email one-time link for the Account tab (display + dispatch only:
 * no pricing, no entitlement, no billing write). This closed the signup-offer
 * lie: the promised "magic link" route now really sends via the account
 * bridge (Supabase sendMagicLink / verifyMagicLink) and binds Layer 2.
 * INVARIANTS: textContent only (never innerHTML) · bridge reasons shown
 * verbatim, never faked · fail-soft with a bounded trail · no direct IPC
 * (window.YOY.account only) · fresh mount clears state, re-render never
 * duplicates nodes.
 */
(function (root) {
  "use strict";

  var HOST_ID = "acc-email-link-host";

  // One bounded line per (key, process): fail-soft must not mean invisible.
  var _elTrailSeen = Object.create(null);
  function _elTrail(key, err) {
    if (_elTrailSeen[key]) return;
    _elTrailSeen[key] = 1;
    var detail = _elMsg(err);
    var sink = root && root.console;
    if (sink && sink.warn) {
      sink.warn("[renderer:account:email-link:" + key + "]", detail);
    }
  }

  // Owner of the error-detail contract: every catch in this part extracts the
  // message exactly one way. Drift here would make one degraded path lie
  // differently from the others (W148 fail-soft trail).
  function _elMsg(e) {
    return e && e.message ? e.message : String(e);
  }

  var COPY = {
    en: {
      title: "Email one-time link",
      sub: "No password. We email you a link — or a code you can type here.",
      emailLabel: "Email address",
      emailPlaceholder: "you@example.com",
      codeLabel: "Code from the email",
      codePlaceholder: "6-digit code or link token",
      send: "Email me a link",
      verify: "Sign in with code",
      sending: "Sending the link…",
      verifying: "Checking the code…",
      sent: "Link sent to {email}. Open it there, or paste the code below.",
      signedIn: "Signed in as {who}.",
      noBridge: "Email sign-in is unavailable in this build — please restart YOY and try again.",
      badEmail: "Enter your email address first.",
      badCode: "Paste the code from the email (or open the link) first.",
      unknownReason: "the sign-in service did not say why",
      sendFailed: "Couldn't send the link: {reason}",
      verifyFailed: "Couldn't sign in: {reason}",
    },
    "zh-HK": {
      title: "Email 一次性連結",
      sub: "唔使密碼。我哋會 email 條連結畀你，亦可以直接打個 code。",
      emailLabel: "電郵地址",
      emailPlaceholder: "you@example.com",
      codeLabel: "電郵收到嘅 code",
      codePlaceholder: "6 位 code 或連結 token",
      send: "Email 條連結畀我",
      verify: "用 code 登入",
      sending: "正在寄出連結…",
      verifying: "正在核對 code…",
      sent: "已寄到 {email}。喺電郵開條連結，或者將 code 貼落下面。",
      signedIn: "現時登入：{who}。",
      noBridge: "此版本未能使用 email 登入 — 請重新啟動 YOY 再試。",
      badEmail: "請先填電郵地址。",
      badCode: "請先貼上電郵收到嘅 code（或者直接開條連結）。",
      unknownReason: "登入服務冇講明原因",
      sendFailed: "寄唔到連結：{reason}",
      verifyFailed: "登入唔到：{reason}",
    },
    "zh-CN": {
      title: "邮箱一次性链接",
      sub: "不用密码。我们会把链接发到你邮箱，也可以直接输入验证码。",
      emailLabel: "邮箱地址",
      emailPlaceholder: "you@example.com",
      codeLabel: "邮件中的验证码",
      codePlaceholder: "6 位验证码或链接 token",
      send: "把链接发给我",
      verify: "用验证码登录",
      sending: "正在发送链接…",
      verifying: "正在核对验证码…",
      sent: "已发送到 {email}。在邮件里打开链接，或把验证码贴到下面。",
      signedIn: "当前登录：{who}。",
      noBridge: "此版本无法使用邮箱登录 — 请重新启动 YOY 再试。",
      badEmail: "请先填写邮箱地址。",
      badCode: "请先粘贴邮件中的验证码（或直接打开链接）。",
      unknownReason: "登录服务未说明原因",
      sendFailed: "发送链接失败：{reason}",
      verifyFailed: "登录失败：{reason}",
    },
  };

  function _elDoc() {
    return (root && root.document) || null;
  }

  function _elLang() {
    try {
      if (root && typeof root.getUiLanguage === "function") {
        var l = root.getUiLanguage();
        if (l && COPY[l]) return l;
      }
    } catch (_e) {
      _elTrail("lang", _e); // English is the documented default
    }
    return "en";
  }

  function _elT(key, vars) {
    var pack = COPY[_elLang()] || COPY.en;
    var s = pack[key] != null ? pack[key] : COPY.en[key] != null ? COPY.en[key] : key;
    if (vars && typeof s === "string") {
      Object.keys(vars).forEach(function (k) {
        s = s.split("{" + k + "}").join(String(vars[k]));
      });
    }
    return s;
  }

  function _elNode(tag, className, text) {
    var d = _elDoc();
    var n = d.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text; // textContent only — never innerHTML
    return n;
  }

  /** The account bridge, or null. Never throws. */
  function accountBridge() {
    try {
      var acc = root && root.YOY && root.YOY.account;
      return acc && typeof acc === "object" ? acc : null;
    } catch (_e) {
      return null;
    }
  }

  var state = {
    email: "",
    code: "",
    sent: false,
    busy: false,
    message: null, // { kind, text }
  };

  function statusNode(host) {
    if (!host || typeof host.querySelector !== "function") return null;
    return host.querySelector(".acc-el-status");
  }

  function _elPaint(host) {
    var n = statusNode(host);
    if (!n) return;
    var m = state.message;
    n.textContent = m && m.text ? m.text : "";
    n.setAttribute("data-tone", m && m.kind ? m.kind : "info");
    if (n.style) n.style.display = m && m.text ? "block" : "none";
  }

  function _elSay(host, kind, text) {
    state.message = text ? { kind: kind || "info", text: String(text) } : null;
    _elPaint(host);
  }

  function readValue(node) {
    try {
      return node && node.value != null ? String(node.value) : "";
    } catch (_e) {
      return "";
    }
  }

  function setBusy(host, busy) {
    state.busy = busy === true;
    try {
      var btns = host && typeof host.querySelectorAll === "function" ? host.querySelectorAll(".acc-el-btn") : [];
      for (var i = 0; i < btns.length; i++) btns[i].disabled = state.busy;
    } catch (_e) {
      // a disabled flag must never be the reason a sign-in fails
      _elTrail("busy", _e);
    }
  }

  /** Step 1 — ask for the link. Honest failure text, never a generic "failed". */
  async function sendLink(host) {
    var acc = accountBridge();
    if (!acc || typeof acc.sendMagicLink !== "function") {
      _elSay(host, "error", _elT("noBridge"));
      return { ok: false, error: "bridge-missing" };
    }
    var email = readValue(host.querySelector(".acc-el-email")).trim();
    if (!email) {
      _elSay(host, "error", _elT("badEmail"));
      return { ok: false, error: "email-missing" };
    }

    state.email = email;
    setBusy(host, true);
    _elSay(host, "info", _elT("sending"));

    try {
      var res = await acc.sendMagicLink({ email: email, source: "desktop" });
      if (res && res.success === false) {
        var reason = res.error || _elT("unknownReason");
        _elSay(host, "error", _elT("sendFailed", { reason: reason }));
        return { ok: false, error: reason };
      }
      state.sent = true;
      _elSay(host, "info", _elT("sent", { email: email }));
      render(host, lastStatus);
      return { ok: true };
    } catch (e) {
      var msg = _elMsg(e);
      _elSay(host, "error", _elT("sendFailed", { reason: msg }));
      return { ok: false, error: msg };
    } finally {
      setBusy(host, false);
    }
  }

  /** Step 2 — take the code/link token back and adopt the session. */
  async function verifyCode(host) {
    var acc = accountBridge();
    if (!acc || typeof acc.verifyMagicLink !== "function") {
      _elSay(host, "error", _elT("noBridge"));
      return { ok: false, error: "bridge-missing" };
    }
    var email = readValue(host.querySelector(".acc-el-email")).trim() || state.email;
    var code = readValue(host.querySelector(".acc-el-code")).trim();
    if (!email) {
      _elSay(host, "error", _elT("badEmail"));
      return { ok: false, error: "email-missing" };
    }
    if (!code) {
      _elSay(host, "error", _elT("badCode"));
      return { ok: false, error: "code-missing" };
    }

    state.email = email;
    setBusy(host, true);
    _elSay(host, "info", _elT("verifying"));

    try {
      var res = await acc.verifyMagicLink({ email: email, code: code });
      if (res && res.success === false) {
        var reason = res.error || _elT("unknownReason");
        _elSay(host, "error", _elT("verifyFailed", { reason: reason }));
        return { ok: false, error: reason };
      }

      // Layer 2 of the funnel is now real: bind the verified address and say so,
      // so the offer stops asking and the machine id is never re-issued.
      try {
        if (typeof acc.bindSignupEmail === "function") {
          await acc.bindSignupEmail({ email: email, verified: true, provider: "magic-link" });
        }
        if (typeof acc.markSignupVerified === "function") {
          await acc.markSignupVerified();
        }
      } catch (e) {
        // Session exists — a funnel miss must not undo it; bounded, not per click.
        _elTrail("funnel", e);
      }

      var who = (res && res.data && res.data.user && res.data.user.email) || email;
      _elSay(host, "ok", _elT("signedIn", { who: who }));
      if (typeof root.loadAccountTab === "function") {
        try {
          await root.loadAccountTab();
        } catch (_e) {
          // the session is real even if the tab repaint fails
          _elTrail("repaint", _e);
        }
      }
      return { ok: true };
    } catch (e) {
      var msg = _elMsg(e);
      _elSay(host, "error", _elT("verifyFailed", { reason: msg }));
      return { ok: false, error: msg };
    } finally {
      setBusy(host, false);
    }
  }

  var lastStatus = null;

  function render(host, status) {
    if (status !== undefined) lastStatus = status;
    if (!host) return { rendered: false, reason: "host-missing" };

    var d = _elDoc();
    if (!d) return { rendered: false, reason: "no-document" };

    host.textContent = "";
    state.busy = state.busy === true;

    var wrap = _elNode("div", "acc-el");

    wrap.appendChild(_elNode("div", "acc-el-title", _elT("title")));
    wrap.appendChild(_elNode("div", "acc-el-sub", _elT("sub")));

    var emailLabel = _elNode("label", "acc-el-label", _elT("emailLabel"));
    emailLabel.setAttribute("for", "acc-el-email-input");
    wrap.appendChild(emailLabel);

    var emailInput = _elNode("input", "acc-el-input acc-el-email");
    emailInput.setAttribute("type", "email");
    emailInput.setAttribute("id", "acc-el-email-input");
    emailInput.setAttribute("autocomplete", "email");
    emailInput.setAttribute("placeholder", _elT("emailPlaceholder"));
    emailInput.value = state.email || (lastStatus && lastStatus.email) || "";
    wrap.appendChild(emailInput);

    // One owner for click dispatch: a throw is trailed, never swallowed.
    function act(step, key) {
      return function () {
        step(host).catch(function (e) {
          _elTrail(key, e);
        });
      };
    }
    var sendBtn = _elNode("button", "acc-el-btn acc-el-send", _elT("send"));
    sendBtn.setAttribute("type", "button");
    sendBtn.addEventListener("click", act(sendLink, "send"));
    wrap.appendChild(sendBtn);

    // The code field only appears once a link was actually sent — asking for a
    // code nobody has been mailed is exactly the kind of dead end W148 removes.
    if (state.sent) {
      var codeLabel = _elNode("label", "acc-el-label", _elT("codeLabel"));
      codeLabel.setAttribute("for", "acc-el-code-input");
      wrap.appendChild(codeLabel);

      var codeInput = _elNode("input", "acc-el-input acc-el-code");
      codeInput.setAttribute("type", "text");
      codeInput.setAttribute("id", "acc-el-code-input");
      codeInput.setAttribute("autocomplete", "one-time-code");
      codeInput.setAttribute("placeholder", _elT("codePlaceholder"));
      codeInput.value = state.code || "";
      wrap.appendChild(codeInput);

      var verifyBtn = _elNode("button", "acc-el-btn acc-el-verify", _elT("verify"));
      verifyBtn.setAttribute("type", "button");
      verifyBtn.addEventListener("click", act(verifyCode, "verify"));
      wrap.appendChild(verifyBtn);
    }

    var status = _elNode("div", "acc-el-status");
    status.setAttribute("data-tone", "info");
    if (status.style) status.style.display = "none";
    wrap.appendChild(status);

    host.appendChild(wrap);
    _elPaint(host);
    return { rendered: true };
  }

  function _elMount(status) {
    var d = _elDoc();
    if (!d) return { mounted: false, reason: "no-document" };
    var host = d.getElementById(HOST_ID);
    if (!host) return { mounted: false, reason: "host-missing" };
    try {
      state.busy = false;
      render(host, status);
      return { mounted: true };
    } catch (e) {
      var msg = _elMsg(e);
      host.textContent = "";
      var warn = _elNode("div", "acc-el-status", _elT("noBridge"));
      warn.setAttribute("data-tone", "error");
      host.appendChild(warn);
      return { mounted: false, reason: msg };
    }
  }

  var API = {
    HOST_ID: HOST_ID,
    COPY: COPY,
    state: state,
    mount: _elMount,
    render: render,
    sendLink: sendLink,
    verifyCode: verifyCode,
    t: _elT,
    currentLang: _elLang,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.YOYAccountEmailLink = API;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
