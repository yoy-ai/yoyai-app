/**
 * scroll-primitive.js — AME G12 φc
 * 缺口：長頁面 automation 冇獨立 wheel scroll — 只有 trustedClick 內部 scrollIntoView。
 * 本模組補：CDP mouseWheel（可信輸入，觸發懶載入/無限滾動）+ window.scrollBy fallback。
 *
 * 鐵律：
 *  L1  首選 Input.dispatchMouseEvent mouseWheel（trusted event，React/懶載入識響）
 *  L2  fallback window.scrollBy（untrusted，只喺 mouseWheel 無效時用）
 *  L3  驗證：scrollY 有實際變化先算成功，唔准 claim done 無證據
 *  L4  never-throw：任何異常 → structured failure
 *  L5  支援 direction: up|down|top|bottom
 *
 * DI：runner-injected { dispatchMouseEvent(fn), evaluate(fn) } — runner-agnostic
 */

const STEP_PX = 300;

/**
 * scroll(dir, runner) — dir: "up"|"down"|"top"|"bottom"
 * @returns {{status:"OK"|"FAIL", method?:string, before?:number, after?:number, detail?:string}}
 */
async function scroll(dir, runner) {
  try {
    if (!runner || typeof runner.evaluate !== "function") {
      return { status: "FAIL", detail: "no-runner" };
    }
    const getScrollY = async () => {
      const out = await runner.evaluate("window.scrollY");
      return typeof out === "number" ? out : Number(out) || 0;
    };
    const before = await getScrollY();

    // L1: trusted mouseWheel
    let usedMethod = "mouseWheel";
    const deltaMap = { up: -STEP_PX, down: STEP_PX, top: -999999, bottom: 999999 };
    const dy = deltaMap[dir];
    if (!runner.dispatchMouseEvent) {
      usedMethod = "scrollBy";
    } else {
      try {
        await runner.dispatchMouseEvent({ type: "mouseWheel", x: 400, y: 300, deltaX: 0, deltaY: dy });
      } catch (_) {
        usedMethod = "scrollBy";
      }
    }
    // L2: fallback / top-bottom 直接 scrollTo
    if (usedMethod === "scrollBy" || dir === "top" || dir === "bottom") {
      usedMethod = dir === "top" || dir === "bottom" ? "scrollTo" : "scrollBy";
      const js =
        dir === "top"
          ? "window.scrollTo(0,0)"
          : dir === "bottom"
            ? "window.scrollTo(0, document.body.scrollHeight)"
            : `window.scrollBy(0,${dy})`;
      await runner.evaluate(js);
    }
    const after = await getScrollY();
    // L3 verify：位置要有變（top 已喺 0 時視為 OK-noop）
    const moved = before !== after;
    if (!moved && ((dir === "top" && before === 0) || (dir === "bottom" && before > 0))) {
      return { status: "OK", method: usedMethod, before, after, detail: "noop-at-boundary" };
    }
    if (!moved) {
      return { status: "FAIL", method: usedMethod, before, after, detail: "no-scroll-delta" };
    }
    return { status: "OK", method: usedMethod, before, after };
  } catch (e) {
    return { status: "FAIL", detail: String((e && e.message) || e) };
  }
}

module.exports = { scroll, STEP_PX };
