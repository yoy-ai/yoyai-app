"use strict";
// U3 φ2 驗收測試 — vitest port (C918 test-debt-71): outcome thrown & awaited by test() below.
// debt beat 2026-11-13: 7 個盲 await sleep(魔術數字) → 單一 waitFor(condition) owner，
// 直接等 onResult/計數器落地（等完成信號，唔同計時器賽跑）。行為唔變，斷言一樣。
import { test, expect } from "vitest";
// 驗收規格（U3 §5）：mock CDP 事件測試 — sweepFn stub 模擬「click 之後先彈出嚟嘅 delayed popup」
const d = require("../../tools/popup-dispatcher.js");

let pass = 0,
  fail = 0;
const t = (name, ok, detail) => {
  if (ok) {
    pass++;
    console.log("PASS", name, detail || "");
  } else {
    fail++;
    console.log("FAIL", name, detail || "");
  }
};

// §4 invariant 4 哨兵：dispatcher 爆咗都唔准有 unhandled rejection 炸主流程
let unhandled = 0;
process.on("unhandledRejection", () => {
  unhandled++;
});

// ── 單一 owner：所有等待都係「等條件成立」（完成信號），唯一例外係 §3 嘅到達節奏 pace ──
function waitFor(cond, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  const poll = (resolve) => {
    if (cond()) return resolve(true);
    if (Date.now() >= deadline) return resolve(false);
    const timer = setTimeout(() => poll(resolve), 15);
    if (typeof timer.unref === "function") timer.unref();
  };
  return new Promise((resolve) => poll(resolve));
}
const pace = (ms) => new Promise((r) => setTimeout(r, ms)); // §3 scenario 到達節奏专用（模擬連環 arm 嘅 cadence）

// ── 單一 owner：sweepFn 回傳嘅 report 形狀（5 個 fixture 唔准各自手砌；key order 之前已經漂咗 2 款）──
const sweepReport = (findings = []) => ({ ok: true, version: "phi2", errors: [], durationMs: 1, findings });

async function main() {
  // 0) 規格常數
  t("RESWEEP_DELAY_MS === 800 (U3 §3 規格值)", d.RESWEEP_DELAY_MS === 800);
  t("RESWEEP_MAX_ROUNDS === 3 (anti-infinite-retry)", d.RESWEEP_MAX_ROUNDS === 3);
  t("VERSION bumped to phi7 (φ7 judge-before-act)", d.VERSION === "phi7");

  // 1) delayed popup persist（mock CDP）：每輪 re-sweep 都掃到 click 後彈出嘅 overlay
  //    → backoff 重掃，第 3 輪確認 persist → 升格 undecided + 大聲報告，然後停（無 infinite retry）
  let calls = 0;
  let finalReport = null;
  const blockerFinding = () => ({
    lane: "web",
    kind: "delayed_overlay",
    category: "blocker",
    reason: "mock CDP: overlay appears only after click",
  });
  const delayedBanner = () => {
    calls++;
    return sweepReport([blockerFinding()]);
  };
  d.armResweep({
    delayMs: 30,
    sweepFn: delayedBanner,
    onResult: (r) => {
      finalReport = r;
    },
  });
  const escalatedHit = await waitFor(() => finalReport !== null, 800); // 等 escalation report 落地（3 輪 ≈ 120ms）
  t("mock CDP delayed overlay caught in re-sweep rounds", escalatedHit && calls >= 2, "sweep calls=" + calls);
  t(
    "persist → escalated=true after MAX rounds",
    Boolean(finalReport && finalReport.escalated === true),
    JSON.stringify({ rounds: finalReport && finalReport.resweepRounds, arms: finalReport && finalReport.resweepArms }),
  );
  t("resweepRounds === 3 (no infinite retry)", finalReport && finalReport.resweepRounds === 3);
  t(
    "blocker finding marked escalated=undecided",
    Boolean(
      finalReport &&
        (finalReport.findings || []).some((f) => f.kind === "delayed_overlay" && f.escalated === "undecided"),
    ),
  );

  d._resetResweepForTest();

  // 1b) self-heal 場景：round1 見 blocker，round2 唔見咗 → 停，唔 escalate
  let healCalls = 0;
  let healReport = null;
  const healing = () => {
    healCalls++;
    return healCalls === 1 ? sweepReport([blockerFinding()]) : sweepReport();
  };
  d.armResweep({
    delayMs: 20,
    sweepFn: healing,
    onResult: (r) => {
      healReport = r;
    },
  });
  const healHit = await waitFor(() => healReport !== null, 600);
  t(
    "self-heal: blocker cleared on re-sweep → stop, no escalate",
    healHit && healCalls === 2 && healReport && healReport.escalated !== true,
    "calls=" + healCalls,
  );

  d._resetResweepForTest();

  // 2) coalesce：5 連環 arm 淨係排一個 timer → 一嘢只 sweep 一次
  let coalesceCalls = 0;
  const counter = () => {
    coalesceCalls++;
    return sweepReport();
  };
  const arms = [];
  for (let i = 0; i < 5; i++) arms.push(d.armResweep({ delayMs: 60, sweepFn: counter }));
  t("arm#1 armed", arms[0].armed === true);
  t(
    "arm#2-5 coalesced（唔疊 timer）",
    arms.slice(1).every((a) => a.armed === false && a.coalesced === true),
  );
  const coalesceHit = await waitFor(() => coalesceCalls >= 1, 400);
  t("exactly 1 sweep for 5 arms", coalesceHit && coalesceCalls === 1, "calls=" + coalesceCalls);

  d._resetResweepForTest();

  // 3) starvation cap：連環 re-arm 累計超過 3×delay → 強制開掃，唔會永遠排唔到隊
  //    pace(25) 係到達節奏（scenario input），唔係等結果 — 10×25=250ms > cap 240ms
  let capCalls = 0;
  for (let i = 0; i < 10; i++) {
    d.armResweep({
      delayMs: 80,
      sweepFn: () => {
        capCalls++;
        return sweepReport();
      },
    });
    await pace(25);
  }
  const capHit = await waitFor(() => capCalls >= 1, 800);
  t("starvation cap forces a sweep", capHit && capCalls >= 1, "calls=" + capCalls);

  d._resetResweepForTest();

  // 4) sweepFn 爆咗都唔准炸：throw → swallow + 0 unhandledRejection
  let boom = 0;
  d.armResweep({
    delayMs: 20,
    sweepFn: () => {
      boom++;
      throw new Error("mock CDP exploded");
    },
  });
  const boomHit = await waitFor(() => boom >= 1, 300);
  await pace(50); // 俾一個 loop turn 任何理論上嘅 unhandledRejection 浮面
  t("throwing sweepFn swallowed, no crash", boomHit && unhandled === 0, "unhandled=" + unhandled);

  d._resetResweepForTest();

  // 5) 真跑整合（無 mock）：macOS 實況 sweep 經 armResweep → 非 blocking offline reporting
  let realReport = null;
  d.armResweep({
    delayMs: 50,
    onResult: (r) => {
      realReport = r;
    },
  });
  const realHit = await waitFor(() => realReport !== null, 4000);
  t(
    "real sweep via armResweep ok:true（mac 實況 offline reporting）",
    Boolean(realHit && realReport && realReport.ok === true),
    JSON.stringify({ ok: realReport && realReport.ok, durationMs: realReport && realReport.durationMs }),
  );

  // 6) timer unref：唔拖住 process exit（隱性驗證 — 無 pending handle，自然跑到尾）

  console.log(unhandled + " unhandledRejection, " + pass + " pass, " + fail + " fail");
  if (fail || unhandled) throw new Error(`U3 φ2 resweep: ${fail} fail(s), ${unhandled} unhandledRejection(s)`);
}

const u3ResweepOutcome = main().catch((e) => {
  throw new Error("FAIL harness: " + e.message);
});

test("U3 φ2 popup-dispatcher resweep: delayed-popup re-sweep (node-script port)", async () => {
  await u3ResweepOutcome;
  expect(fail).toBe(0);
  expect(unhandled).toBe(0);
}, 20000);
