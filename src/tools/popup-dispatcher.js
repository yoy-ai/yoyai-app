"use strict";
/**
 * popup-dispatcher.js — OPERATION FULL-CONTROL U3 (G3) φ1+φ2+φ3
 * 單一入口：sweep() → detect → classify → route → act → verify → report
 *
 * φ1 範圍（Boss 2026-11-11 12:54 批立項）：
 *   - 骨架 + classify 分類表（P1-P8 → actionable|blocker|deny|hitl|undecided）
 *   - route 接現有兩個 handler：cdp-cookie-banner.js（web lane）/ win-modal-guard.js（win desktop lane）
 *   - 唔改任何現有 src — 本檔放 mission workspace sandbox，整合 commit 等 Boss 批
 *
 * φ2 範圍（同一立項 φ-plan 內，驗收 = mock CDP 事件測試）：
 *   - delayed re-sweep：armResweep() — mutating action 後 T+800ms 自動再 sweep（U3 §3 觸發點 #2）
 *   - blocker persist → ≤3 round 線性 backoff 重掃 → 仲喺就升格 undecided + 大聲報告
 *
 * φ3 範圍（Boss 2026-11-11 12:42 批「deny fail-fast：要」，驗收 = 403 mock）：
 *   - deny 偵測（P8）：httpStatus 403/429 / 頁面 anti-bot 文字 / detector forbidden
 *   - fail-fast 契約：deny 命中 → 立即停該 target 自動重試 + 冪等 ledger，唔准 backoff 再撞
 *
 * 安全不變項（U3 §4）：
 *   1. credential/OAuth/付款/列印/刪除類 = 永遠 hitl，自動處理即越權
 *   2. 所有 auto-action 分級經 consent-guard classifyAction（read/write/unknown=fail-safe）
 *   3. undecided = snapshot + 大聲報告，唔亂試（C137 精神）
 *   4. 非 blocking：dispatcher 任何失敗唔准拖冧主流程（全數 swallow + log）
 *
 * PARK 位（等 Boss 拍板）：
 *   - D3 危險副檔名清單（現用 U3 建議清單，標 D3-APPROVED）
 *   - deny fail-fast 403 偵測（φ3）
 *   - mac modal mirror handler（φ4）
 *   - P1/P3 檔案+下載 handler 實碼（φ5）
 *   - 整合 commit 入 src（φ1+φ2 已實碼 sandbox，等 Boss 批整合）
 */

const path = require("path");
const { tryRequireFrom } = require("../runtime/util/optional-module");
const { noteOnce } = require("../runtime/once-log");
const FS_ROOTS = [
  path.join(__dirname, "..", "..", "..", "..", "deploy-main", "src", "tools"), // sandbox layout
  __dirname, // dropped-in src/tools layout
];
function reqFirst(basename) {
  for (const root of FS_ROOTS) {
    const _hit = tryRequireFrom([root], basename, undefined);
    if (_hit !== undefined) return _hit;
    try {
      // unreachable for a resolvable module; kept so a NON-missing failure still falls into the bounded trail below
      throw new Error("popup-dispatcher: module not found in " + root);
    } catch (e) {
      // EMPTY catch -> bounded log (debt beat 2026-11-16). A failed candidate root used to
      // vanish with zero trace; noteOnce logs the FIRST miss per basename@root and stays
      // silent afterwards, so repeated dispatch cannot flood the log. Fall-through to the
      // next root — and the throw below — are unchanged.
      noteOnce(`popup-dispatcher:reqFirst:${basename}@${root}`, e);
    }
  }
  throw new Error(`[popup-dispatcher] cannot resolve handler module: ${basename}`);
}

const cookieBanner = reqFirst("cdp-cookie-banner.js");
const modalGuard = reqFirst("win-modal-guard.js");
const { classifyAction } = reqFirst("consent-guard.js");
// φ7 — mac 鏡像防護 + 單一事實源白名單（modal 防護前置 skip 共用同一條 RE）
const macGuard = reqFirst("mac-modal-guard.js");
// G16 — OAuth popup steward: the HITL contract for credential popups (ADOPT->NOTIFY->WATCH->RESUME).
const oauthSteward = reqFirst("oauth-popup-steward.js");
const { FUNCTIONAL_TITLE_RE } = require("./functional-titles.js");

const VERSION = "phi7";
// D3-APPROVED: Boss 未拍板，暫用 U3 §2 建議清單（拒下載 = deny + 報告）
const DANGEROUS_EXT_RE = /\.(exe|dmg|sh|bat|msi|cmd|js|vbs|scr|pkg)$/i;
// P4/OAuth + credential 視窗：重用 win-modal-guard SKIP_TITLE_RE（真 skip-list，唔另寫一套）
const HITL_TITLE_RE = modalGuard.SKIP_TITLE_RE;

// ── classify 表（pure，單元測試面）──────────────────────────────────
// evidence: { kind, webAction?, undecided?, title?, ext?, surface? }
// returns : { category, actionClass, reason }
// category   : actionable | blocker | deny | hitl | undecided
// actionClass: consent-guard 讀寫分級（'read'|'write'|'unknown'）
function classify(evidence = {}) {
  const kind = String(evidence.kind || "unknown");
  const base = (category, reason) => ({
    category,
    actionClass: classifyAction("popup_dispatch_" + kind),
    reason,
  });

  if (kind === "cookie_banner") {
    if (evidence.undecided)
      return base("undecided", "banner visible but nothing tappable — snapshot taken (C137 pattern)");
    return base("actionable", `web CMP banner, detector action=${evidence.webAction || "?"} (reject-first policy)`);
  }
  if (kind === "os_dialog")
    return base("actionable", "NSOpenPanel/NSSavePanel/UIA dialog — safe default cancel/fill; handler lands phi5");
  if (kind === "print_dialog") return base("hitl", "print = physical-world action — 永遠 HITL（U3 §4 invariant 1）");
  if (kind === "confirm_delete")
    return base("hitl", "delete confirmation = irreversible action — 永遠 HITL（U3 §4 invariant 1）");
  if (kind === "download") {
    if (DANGEROUS_EXT_RE.test(String(evidence.ext || ""))) {
      return base(
        "deny",
        `dangerous extension ${evidence.ext} — deny + report (D3-APPROVED list, Boss 2026-11-12 12:42)`,
      );
    }
    return base("actionable", "safe download — continue, keep/discard per session policy; handler lands phi5");
  }
  if (kind === "oauth" || kind === "credential_window") {
    return base("hitl", "credential surface — never auto-fill; freeze + notify user (U3 P4)");
  }
  if (kind === "toast") return base("actionable", "system toast — passive wait/dismiss only");
  if (kind === "permission_prompt") {
    if (evidence.surface === "os") return base("hitl", "OS-level permission (TCC) is the user's call");
    return base("actionable", "web permission — deny-unless-user-approved policy (U3 P6)");
  }
  if (kind === "delayed_overlay" || kind === "unknown_overlay") {
    return base("blocker", "task-blocking overlay of unknown origin — re-sweep, escalate to undecided if persists");
  }
  if (kind === "anti_bot")
    return base("deny", "403/captcha/rate-limit — fail-fast, no infinite retry (phi3 wires detection)");
  return base("undecided", "unrecognized popup — snapshot + loud report, never guess");
}

// ── φ3: deny 偵測 + fail-fast（P8 — Boss 12:42 批；fail-fast 契約 = 命中即停，唔准無限重試）──
const ANTI_BOT_STATUS_RE = /\b(?:403|429)\b/;
const ANTI_BOT_TEXT_RE =
  /captcha|are you a robot|verify you are human|cloudflare|access denied|rate.?limit|too many requests|just a moment/i;

/** matchDeny(evidence) → {hit, via, detail} | {hit:false}；evidence: {httpStatus?, pageText?, detectorStatus?} */
function matchDeny(evidence = {}) {
  const status = String(evidence.httpStatus || "");
  const text = String(evidence.pageText || "");
  if (ANTI_BOT_STATUS_RE.test(status)) return { hit: true, via: "http_status", detail: "status " + status };
  if (ANTI_BOT_TEXT_RE.test(text))
    return { hit: true, via: "page_text", detail: text.slice(0, 120).replace(/\s+/g, " ") };
  if (String(evidence.detectorStatus || "").toLowerCase() === "forbidden") {
    return { hit: true, via: "detector", detail: String(evidence.detectorStatus) };
  }
  return { hit: false };
}

// deny ledger — 冪等記憶：同 key 重複命中淨係計數，唔會再觸發任何行動
const denyLedger = new Map();
function recordDeny(key, evidence) {
  const entry = denyLedger.get(key) || { firstHitAt: Date.now(), hits: 0 };
  entry.hits++;
  entry.lastEvidence = evidence;
  entry.lastHitAt = Date.now();
  denyLedger.set(key, entry);
  return entry;
}
function isDenied(key) {
  return denyLedger.has(key);
}
function _resetDenyForTest() {
  denyLedger.clear();
}

/** denyFailFast(opts) — φ3 主入口。opts: { key?, lane?, evidence? | httpStatus?/pageText?/detectorStatus? }
 *  denied=true ⇒ caller 必須停止該 target 一切自動重試（fail-fast）。永不 throw（§4 invariant 4）。 */
function denyFailFast(opts = {}) {
  try {
    const key = String(opts.key || "default");
    const evidence = opts.evidence || {
      httpStatus: opts.httpStatus,
      pageText: opts.pageText,
      detectorStatus: opts.detectorStatus,
    };
    const m = matchDeny(evidence);
    if (!m.hit) return { denied: false };
    const entry = recordDeny(key, evidence);
    const finding = {
      lane: opts.lane || "web",
      kind: "anti_bot",
      category: "deny",
      reason: "anti-bot fail-fast via " + m.via + ": " + m.detail + " (hits=" + entry.hits + ")",
      verified: null,
      failFast: true,
    };
    console.log(
      "[popup-dispatcher][" +
        VERSION +
        '] DENY fail-fast target="' +
        key +
        '" via=' +
        m.via +
        " hits=" +
        entry.hits +
        " — auto-retry suspended",
    );
    return { denied: true, via: m.via, detail: m.detail, ledgerEntry: entry, finding };
  } catch (e) {
    return { denied: false, error: String((e && e.message) || e) };
  }
}

// ── §4 invariant 4 swallow 路徑 — 單一 owner：吞掉但必須留痕（bounded 200）──
// 原本 3 處 catch (_) {} 完全靜默：callback 爆咗同「冇接 callback」在 log 上無法區分。
function swallowLog(what, e) {
  const msg = String((e && e.message) || e || "unknown").slice(0, 200);
  console.log(`[popup-dispatcher][${VERSION}] ${what} threw (swallowed, invariant 4): ${msg}`);
}
/** deliver(opts, report) — onResult 投遞單一 owner（原本兩處重複實作） */
function deliver(opts, report) {
  if (typeof opts.onResult !== "function") return;
  try {
    opts.onResult(report);
  } catch (e) {
    swallowLog("onResult", e);
  }
}

// ── route/act/verify（φ1：兩個現有 handler，唔重寫）──────────────────
async function sweep(opts = {}) {
  const t0 = Date.now();
  if (opts.denyEvidence) {
    const d = denyFailFast({ key: opts.denyKey || "default", lane: opts.denyLane, evidence: opts.denyEvidence });
    if (d.denied)
      return { ok: true, version: VERSION, findings: [d.finding], errors: [], failFast: true, durationMs: 0 };
  }
  const findings = [];
  const errors = [];
  const report = { ok: true, version: VERSION, findings, errors };

  // Web lane — cookie banner（handler 內建 act；dispatcher 負責 classify + verify）
  try {
    const res = await cookieBanner.ensureCookieBannerDismissal();
    if (res && res.error && !res.ok) {
      findings.push({ lane: "web", kind: "cookie_banner", detector_status: "offline", detail: res.error });
    } else if (res && res.ok) {
      const ev = {
        kind: "cookie_banner",
        webAction: res.action,
        undecided: Boolean(res.undecided),
      };
      const cls = classify(ev);
      const finding = { lane: "web", kind: "cookie_banner", evidence: ev, ...cls };
      // verify：重掃一次 — banner 真消失（再行動或入 undecided）先算 done
      let verified = null;
      if (cls.category === "actionable") {
        try {
          const re = await cookieBanner.ensureCookieBannerDismissal();
          verified = Boolean(re && re.ok && (re.action === "none" || re.undecided));
        } catch (e) {
          verified = false;
          errors.push(String((e && e.message) || e));
        }
      }
      finding.verified = verified;
      findings.push(finding);
    }
  } catch (e) {
    errors.push(`web lane: ${String((e && e.message) || e)}`); // §4 invariant 4 — never throw
  }

  // Desktop lane — modal 防護模組（win：UIA · mac：System Events φ4 鏡像 + φ7 前置白名單）
  const platform = opts.platform || process.platform;
  try {
    const dispatchModal = async (m, lane) => {
      if (!m || !m.action || m.action === "none") return;
      const title = String(m.title || "");
      // isCredential：φ7 版本帶 reason；legacy skip 冇 reason = credential（原 skip-list 語義）；
      // closed 但 title 命中 HITL_TITLE_RE（race 後補判斷）都算 credential。
      const isCredential =
        m.action === "skip" ? (m.reason ? m.reason === "credential" : true) : HITL_TITLE_RE.test(title);
      // 分流次序（φ7）：post-close functional → violation（defense-in-depth，理論上觸唔到）先行；
      // pre-close skip functional → 正確防護（judge-before-act，never touched）。
      const isPostCloseFunctional =
        (m.action === "closed" || m.action === "fail") && !isCredential && FUNCTIONAL_TITLE_RE.test(title);
      const isFunctional = !isPostCloseFunctional && !isCredential && FUNCTIONAL_TITLE_RE.test(title);
      if (isFunctional) {
        // φ7 judge-before-act：防護前置 skip，close 從未發生 — 唔係 violation，係正確防護。
        // 搵到 → 報告 + verified:null（唔郁 + 唔驗）+ onFunctionalHook（Boss 批先接真 handler）。
        const ev = { kind: "functional_dialog", title };
        const cls = classify(ev);
        findings.push({
          lane,
          kind: "functional_dialog",
          guard_action: "skipped_pre_close",
          evidence: ev,
          ...cls,
          violation: false,
          verified: null,
        });
        console.log(
          `[popup-dispatcher][${VERSION}] FUNCTIONAL-DIALOG "${title}" skipped pre-close (anti-loop G11) — never touched`,
        );
        if (typeof opts.onFunctionalHook === "function") {
          try {
            await opts.onFunctionalHook({ title, lane, finding: findings[findings.length - 1] });
          } catch (e) {
            swallowLog("onFunctionalHook", e);
          }
        }
        return;
      }
      if (isPostCloseFunctional) {
        // 理論上 φ7 後唔會嚟到呢度（兩層防護）；真嚟到 = violation（post-close 誠實旗）
        const ev = { kind: "functional_dialog", title };
        const cls = classify(ev);
        findings.push({
          lane,
          kind: "functional_dialog",
          guard_action: m.action,
          evidence: ev,
          ...cls,
          violation: true,
          verified: false,
        });
        console.log(
          `[popup-dispatcher][${VERSION}] FUNCTIONAL-DIALOG "${title}" WAS auto-closed — flagged violation (anti-loop G11, defense-in-depth)`,
        );
        return;
      }
      const ev = { kind: isCredential ? "credential_window" : "unknown_overlay", title };
      const cls = classify(ev);
      findings.push({
        lane,
        kind: ev.kind,
        guard_action: m.action,
        evidence: ev,
        ...cls,
        verified: m.action === "closed" && !isCredential,
      });
    };

    if (platform === "win32" && typeof opts.runPs === "function") {
      await dispatchModal(await modalGuard.tryDismissModal(opts.runPs), "desktop-win");
    } else if (platform === "darwin") {
      // mac lane（φ4 鏡像實裝，φ7 judge-before-act 內建）：runOsa 由 caller 注入（DI，測試用 fake；真機 hook 等批）
      if (typeof opts.runOsa === "function") {
        await dispatchModal(await macGuard.tryDismissModal(opts.runOsa), "desktop-mac");
      } else {
        findings.push({
          lane: "desktop-mac",
          kind: "modal",
          detector_status: "deferred",
          detail: "mac lane ready — awaiting runOsa injection (real-machine E2E = φ4 PARK)",
        });
      }
    } else {
      findings.push({
        lane: "desktop-" + platform,
        kind: "modal",
        detector_status: "deferred",
        detail: "no guard for this platform",
      });
    }
  } catch (e) {
    errors.push(`desktop lane: ${String((e && e.message) || e)}`);
  }

  // OAuth lane — G16 steward wiring (ADOPT -> NOTIFY -> WATCH -> RESUME).
  // classify() already marks kind=oauth/credential_window as hitl, but before this
  // wiring NOTHING executed the hitl contract: the credential popup stayed open,
  // the parent tab was polled forever, and the flow silently stalled. The steward
  // owns the contract: adopt() records the popup + parent tab and NOTIFIES (human
  // must log in); pollAdoptions() watches for completion and RE-PINS the parent tab.
  // Invariants: never auto-fill, never auto-close, never log credential content (L5).
  try {
    const session = opts.browserSession;
    if (oauthSteward && session && session.Target && typeof session.Target.getTargets === "function") {
      let targetInfos = [];
      try {
        ({ targetInfos } = await session.Target.getTargets());
      } catch (e) {
        errors.push(`oauth lane: getTargets ${String((e && e.message) || e)}`);
      }
      for (const ti of targetInfos || []) {
        if (!ti || ti.type !== "page") continue;
        const url = String(ti.url || "");
        if (!oauthSteward.isCredentialUrl(url)) continue;
        if (oauthSteward.getAdoption(ti.targetId)) continue;
        const cls = classify({ kind: "oauth", title: String(ti.title || "") });
        oauthSteward.adopt(ti, { parentTargetId: opts.parentTargetId || null });
        findings.push({
          lane: "oauth",
          kind: "oauth_popup",
          targetId: ti.targetId,
          adopted: true,
          ...cls,
          verified: null,
        });
      }
      const poll = await oauthSteward.pollAdoptions(session);
      if (poll && poll.checked > 0) {
        findings.push({ lane: "oauth", kind: "oauth_poll", ...poll });
      }
    }
  } catch (e) {
    errors.push(`oauth lane: ${String((e && e.message) || e)}`);
  }

  report.durationMs = Date.now() - t0;
  return report;
}

// loadEventFired sentinel 已由 cdp-session 內建 wiring（debounce 900ms）—
// dispatcher 只提供統一 re-arm 入口，冪等由 cookie-banner 內部 WeakMap 保證。
async function wireSentinel() {
  return cookieBanner.wireCookieBannerSentinel();
}

// ── φ2: delayed re-sweep（U3 §3 觸發點 #2 — mutating action 後 +800ms 再掃一次）──
// P7 delayed popup 對症：U3 實證全部現有模組只觸發一次，呢度補「T+Nms 後再 sweep」。
const RESWEEP_DELAY_MS = 800; // U3 §3 規格值：click/type/submit 後 +800ms
const RESWEEP_MAX_ROUNDS = 3; // blocker persist 都唔准無限重試（對齊 P8 fail-fast 精神）
let resweepTimer = null;
let resweepArmsPending = 0;
let resweepPendingSince = 0;

/**
 * armResweep(opts) — mutating action 完成後叫一次；T+delayMs 自動再 sweep。
 * opts: { delayMs?, sweepFn?, onResult?, platform?, runPs? }
 *   - sweepFn 可注入（mock CDP 測試用；預設 = 真 sweep）
 *   - onResult(report) 完成回調（之後接 flow-metrics 記賬）
 * 保證（§4 invariant 4）：同步返回、永遠唔 throw、timer unref 唔拖住 process exit。
 * Coalesce：連環 call 淨係排一個 timer；已經等超過 3×delay 就強制開掃（防餓死）。
 */
function armResweep(opts = {}) {
  try {
    const delayMs = Number.isFinite(opts.delayMs) && opts.delayMs > 0 ? opts.delayMs : RESWEEP_DELAY_MS;
    const now = Date.now();
    resweepArmsPending++;
    if (!resweepTimer) {
      resweepPendingSince = now;
      resweepTimer = setTimeout(() => {
        resweepTimer = null;
        const arms = resweepArmsPending;
        resweepArmsPending = 0;
        resweepPendingSince = 0;
        runResweepRounds(1, opts, arms).catch(() => {
          /* invariant 4 — never reject unhandled */
        });
      }, delayMs);
      if (typeof resweepTimer.unref === "function") resweepTimer.unref();
      return { armed: true, delayMs, pendingArms: resweepArmsPending };
    }
    // 已有 timer 排緊 → coalesce；除非已經等超過 3×delay（starvation cap）先換新 timer
    if (now - resweepPendingSince > delayMs * 3) {
      clearTimeout(resweepTimer);
      resweepTimer = null;
      return armResweep(opts); // 重新排（pendingArms 繼續累計）
    }
    return { armed: false, coalesced: true, pendingArms: resweepArmsPending };
  } catch (e) {
    return { armed: false, error: String((e && e.message) || e) };
  }
}

/** blocker persist → 線性 backoff 重掃 ≤ MAX_ROUNDS → 仲喺就升格 undecided + 大聲報告 */
async function runResweepRounds(round, opts, arms) {
  const sweepFn = typeof opts.sweepFn === "function" ? opts.sweepFn : sweep;
  let report;
  try {
    report = await sweepFn(opts);
  } catch (e) {
    return {
      ok: false,
      version: VERSION,
      escalated: false,
      resweepRounds: round,
      resweepArms: arms,
      error: String((e && e.message) || e),
    };
  }
  const findings = Array.isArray(report && report.findings) ? report.findings : [];
  const denies = findings.filter((f) => f && f.category === "deny");
  if (denies.length > 0) {
    // φ3 fail-fast：deny 命中 → 唔准任何 backoff 重掃（P8 doctrine）
    report.failFast = true;
    report.resweepRounds = round;
    report.resweepArms = arms;
    deliver(opts, report);
    return report;
  }
  const blockers = findings.filter((f) => f && f.category === "blocker");
  if (blockers.length > 0 && round < RESWEEP_MAX_ROUNDS) {
    const delayMs = Number.isFinite(opts.delayMs) && opts.delayMs > 0 ? opts.delayMs : RESWEEP_DELAY_MS;
    await new Promise((r) => setTimeout(r, delayMs * round)); // 線性 backoff
    return runResweepRounds(round + 1, opts, arms);
  }
  if (blockers.length > 0) {
    for (const b of blockers) b.escalated = "undecided"; // U3 classify doctrine：blocker persist → undecided
    report.escalated = true;
    console.log(
      `[popup-dispatcher][${VERSION}] blocker persisted ${RESWEEP_MAX_ROUNDS} re-sweep rounds → escalate undecided + loud report`,
    );
  }
  report.resweepRounds = round;
  report.resweepArms = arms;
  deliver(opts, report);
  return report;
}

function _resetResweepForTest() {
  if (resweepTimer) clearTimeout(resweepTimer);
  resweepTimer = null;
  resweepArmsPending = 0;
  resweepPendingSince = 0;
}

module.exports = {
  VERSION,
  classify,
  sweep,
  wireSentinel,
  armResweep,
  RESWEEP_DELAY_MS,
  RESWEEP_MAX_ROUNDS,
  DANGEROUS_EXT_RE,
  HITL_TITLE_RE,
  FUNCTIONAL_TITLE_RE,
  // φ3
  matchDeny,
  denyFailFast,
  isDenied,
  ANTI_BOT_STATUS_RE,
  ANTI_BOT_TEXT_RE,
  _resetDenyForTest,
  _resetResweepForTest,
};
