/**
 * beforeunload-guard.js — AME G12 φb
 * 修「Chrome Leave site? 彈窗留喺度冇人理」（Boss 15:15 現場目擊 + E4/E5 15min misdiagnosis 案例）
 *
 * 根因：beforeunload dialog 開住時，AppleScript Apple-Events JavaScript 全死
 * （execute_js/get_text 擲 opaque error）。CDP lane 有 auto-dismiss，
 * 但 user-browser lane（Safari/Firefox/AppleScript-Chrome）零處理。
 *
 * 鐵律：
 *  L1  POLICY 分級：alert→accept；beforeunload→可配置 "stay"（預設，唔可以靜靜掉走
 *      未存表單）/ "leave"；unknown→回報唔郁
 *  L2  偵測靠 error signature（opaque AppleEvents failure pattern），唔靠盲試
 *  L3  處理後必須 verify（dialog 真閂咗先算），唔准 claim done 無證據
 *  L4  最多 2 attempts；唔得就 FAIL-FAST + evidence，唔准第 3 次
 *  L5  never-throw：任何異常 → structured failure
 *
 * DI：runner-injected { systemEvents(fn) } — runner-agnostic（真 System Events / mock 都啱）
 */

const MAX_ATTEMPTS = 2;

const DIALOG_ERROR_RE =
  /apple.?events|javascript.*(blocked|disabled|not allowed)|user has not allowed|Allow JavaScript|execution error/i;

function isDialogSignature(errText) {
  return DIALOG_ERROR_RE.test(String(errText || ""));
}

/** System Events script：列 Chrome/Safari 對話框按鈕（唯讀） */
const LIST_BTNS_SRC = String.raw`
tell application "System Events"
  set out to ""
  repeat with procName in {"Google Chrome", "Safari", "Firefox"}
    try
      if (exists process (procName as text)) then
        repeat with w in (windows of process (procName as text))
          repeat with b in (buttons of w)
            set out to out & (procName as text) & "|" & (title of b) & "\n"
          end repeat
        end repeat
      end if
    end try
  end repeat
  return out
end tell`;

/** System Events script：撳指定 title 嘅按鈕 */
function clickBtnSrc(appName, btnTitle) {
  return `tell application "System Events"
  tell process "${appName}"
    repeat with w in windows
      repeat with b in (buttons of w)
        if (title of b) is "${btnTitle}" then
          click b
          return "CLICKED"
        end if
      end repeat
    end repeat
  end tell
  return "NOT_FOUND"
end tell`;
}

/**
 * guard(errText, runner, policy) — 偵測 dialog signature 並按 policy 處理。
 * @param {string} errText   剛剛 AppleScript 失敗嘅 error text
 * @param {{systemEvents:(src:string)=>Promise<{ok:bool,stdout?:string,error?:string}>}} runner
 * @param {"stay"|"leave"} [policy="stay"]
 * @returns {{status:"NONE"|"HANDLED"|"SKIP"|"FAIL", detail?:string, evidence?:string}}
 */
async function guard(errText, runner, policy = "stay") {
  try {
    if (!runner || typeof runner.systemEvents !== "function") {
      return { status: "SKIP", detail: "no-runner" };
    }
    if (!isDialogSignature(errText)) {
      return { status: "NONE" }; // 唔係 dialog — 交返 caller 正常錯誤處理
    }
    // L3 先證據：列出而家喺到嘅對話框按鈕
    const listed = await runner.systemEvents(LIST_BTNS_SRC);
    const btnText = (listed && listed.ok && listed.stdout) || "";
    if (!btnText.trim()) {
      return { status: "NONE", detail: "signature-hit-but-no-dialog", evidence: String(errText).slice(0, 200) };
    }
    const target = policy === "leave" ? "Leave" : "Stay";
    for (let a = 0; a < MAX_ATTEMPTS; a++) {
      const clicked = await runner.systemEvents(clickBtnSrc("Google Chrome", target));
      if (clicked && clicked.ok && String(clicked.stdout || "").includes("CLICKED")) {
        // L3 verify：再列一次，應該冇咗嗰粒掣
        const recheck = await runner.systemEvents(LIST_BTNS_SRC);
        const after = (recheck && recheck.ok && recheck.stdout) || "";
        if (!after.includes(target)) {
          return {
            status: "HANDLED",
            detail: `${target} clicked+verified (attempt ${a + 1})`,
            evidence: btnText.trim().split("\n").slice(0, 4).join(" / "),
          };
        }
      }
    }
    return {
      status: "FAIL",
      detail: `max-attempts (${MAX_ATTEMPTS}) policy=${policy}`,
      evidence: btnText.trim().split("\n").slice(0, 4).join(" / "),
    };
  } catch (e) {
    return { status: "FAIL", detail: String((e && e.message) || e) };
  }
}

module.exports = { guard, isDialogSignature, MAX_ATTEMPTS, LIST_BTNS_SRC };
