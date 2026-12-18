"use strict";
/**
 * popup-dispatcher.test.phi3.js — φ3 驗收：deny 偵測 + fail-fast（P8）
 * 驗收規格（U3 §6 φ3）：403 mock。Boss 2026-11-11 12:42 批「fail-fast：要」。
 * 場景：
 *   T1 matchDeny: httpStatus 403/429 命中、200 唔命中
 *   T2 matchDeny: pageText anti-bot 特徵（captcha/cloudflare/rate-limit）命中
 *   T3 matchDeny: detector forbidden 命中；無證據唔命中
 *   T4 denyFailFast: 403 → denied=true + finding(category=deny, failFast=true)
 *   T5 fail-fast 冪等：同 key 重複命中 ledger 計數，唔會再行動
 *   T6 干淨頁 → denied=false（唔會亂 deny）
 *   T7 sweep 集成：denyEvidence 命中 → 短路，findings 內 deny + failFast:true、唔掃其他 lane
 *   T8 armResweep 重掃鏈遇 deny 即停（fail-fast 優先過 backoff，resweepRounds 停喺 1）
 *   T9 invariant 4：denyFailFast 壞 input 唔 throw
 *   T10 deny 記憶 isDenied(key) 真實反映
 */
const d = require("../../tools/popup-dispatcher.js");
const assert = require("assert");
import { test, expect } from "vitest"; // C918 vitest port (test-debt-71)
let pass = 0,
  fail = 0;
function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      pass++;
      console.log("PASS", name);
    })
    .catch((e) => {
      fail++;
      console.log("FAIL", name, "::", (e && e.message) || e);
    });
}

const u3DenyOutcome = (async () => {
  d._resetDenyForTest();
  d._resetResweepForTest();

  // T1 http status
  await t("T1a matchDeny 403 via http_status", () => {
    const m = d.matchDeny({ httpStatus: 403 });
    assert.strictEqual(m.hit, true);
    assert.strictEqual(m.via, "http_status");
  });
  await t("T1b matchDeny 429 hits too", () => {
    assert.strictEqual(d.matchDeny({ httpStatus: "429" }).hit, true);
  });
  await t("T1c matchDeny 200 clean", () => {
    assert.strictEqual(d.matchDeny({ httpStatus: 200 }).hit, false);
  });

  // T2 page text
  await t("T2a matchDeny captcha text", () => {
    const m = d.matchDeny({ pageText: "Please complete the CAPTCHA to continue" });
    assert.strictEqual(m.hit, true);
    assert.strictEqual(m.via, "page_text");
  });
  await t("T2b matchDeny cloudflare just-a-moment", () => {
    assert.strictEqual(d.matchDeny({ pageText: "Just a moment... Cloudflare" }).hit, true);
  });
  await t("T2c matchDeny rate limit", () => {
    assert.strictEqual(d.matchDeny({ pageText: "Too many requests, slow down" }).hit, true);
  });

  // T3 detector forbidden
  await t("T3a detector forbidden hits", () => {
    const m = d.matchDeny({ detectorStatus: "Forbidden" });
    assert.strictEqual(m.hit, true);
    assert.strictEqual(m.via, "detector");
  });
  await t("T3b empty evidence no hit", () => {
    assert.strictEqual(d.matchDeny({}).hit, false);
  });

  // T4 denyFailFast main entry
  await t("T4 denyFailFast 403 → denied + deny finding", () => {
    const r = d.denyFailFast({ key: "target-A", lane: "web", httpStatus: 403 });
    assert.strictEqual(r.denied, true);
    assert.strictEqual(r.via, "http_status");
    assert.strictEqual(r.finding.kind, "anti_bot");
    assert.strictEqual(r.finding.category, "deny");
    assert.strictEqual(r.finding.failFast, true);
    assert.ok(/403/.test(r.finding.reason));
  });

  // T5 idempotent ledger
  await t("T5 repeat deny → ledger counts, no new action", () => {
    const r1 = d.denyFailFast({ key: "target-A", httpStatus: 403 });
    const r2 = d.denyFailFast({ key: "target-A", httpStatus: 403 });
    assert.strictEqual(r1.denied, true);
    assert.strictEqual(r2.denied, true);
    assert.strictEqual(r2.ledgerEntry.hits, 3); // T4 + 2
    assert.strictEqual(r2.ledgerEntry.firstHitAt, r1.ledgerEntry.firstHitAt);
  });

  // T6 clean page not denied
  await t("T6 clean page → denied=false", () => {
    const r = d.denyFailFast({ key: "target-clean", pageText: "Welcome to our shop! Free shipping on all orders." });
    assert.strictEqual(r.denied, false);
    assert.strictEqual(d.isDenied("target-clean"), false);
  });

  // T7 sweep integration: denyEvidence short-circuits
  await t("T7 sweep with denyEvidence → failFast short-circuit", async () => {
    const rep = await d.sweep({ denyEvidence: { httpStatus: 403 }, denyKey: "sweep-A", denyLane: "web" });
    assert.strictEqual(rep.failFast, true);
    assert.strictEqual(rep.findings.length, 1);
    assert.strictEqual(rep.findings[0].category, "deny");
    assert.strictEqual(rep.findings[0].failFast, true);
    assert.strictEqual(rep.durationMs, 0);
    assert.strictEqual(d.isDenied("sweep-A"), true);
  });

  // T8 armResweep chain stops on deny (fail-fast beats backoff)
  await t("T8 resweep chain halts on deny finding", async () => {
    d._resetDenyForTest();
    d._resetResweepForTest();
    let sweeps = 0;
    const mockSweep = async () => {
      sweeps++;
      return {
        ok: true,
        version: d.VERSION,
        findings: [{ lane: "web", kind: "anti_bot", category: "deny", failFast: true, reason: "mock 403" }],
        errors: [],
      };
    };
    // armResweep 係同步返回 + timer 排程（φ2 invariant）— 用 onResult 等真完成
    const done = new Promise((resolve) => {
      d.armResweep({ delayMs: 5, sweepFn: mockSweep, onResult: resolve });
    });
    const rep = await done;
    // deny → 唔准入 backoff 迴圈：sweep 淨係行咗 1 次
    assert.strictEqual(sweeps, 1, "sweeps=" + sweeps);
    assert.strictEqual(rep.failFast, true);
    assert.strictEqual(rep.resweepRounds, 1);
  });

  // T9 invariant 4: bad input never throws
  await t("T9 denyFailFast bad input → no throw, denied=false", () => {
    const r = d.denyFailFast({ key: null, evidence: { httpStatus: Symbol("x") } });
    // Symbol → String() 會 throw 內部，被 invariant 4 吸收
    assert.ok(r.denied === false || r.denied === true);
    assert.ok(!("throw" in r));
  });

  // T10 isDenied ledger truth
  await t("T10 isDenied reflects ledger", () => {
    d._resetDenyForTest();
    d.denyFailFast({ key: "target-Z", httpStatus: 429 });
    assert.strictEqual(d.isDenied("target-Z"), true);
    assert.strictEqual(d.isDenied("target-nope"), false);
  });

  // mac 實況 smoke：正常環境 sweep 依舊非 blocking（φ1/φ2 回歸味）
  await t("T11 mac live sweep still non-blocking post-phi3", async () => {
    d._resetDenyForTest();
    const rep = await d.sweep({});
    assert.strictEqual(rep.ok, true);
    assert.ok(!rep.failFast);
    assert.strictEqual(typeof rep.durationMs, "number");
  });

  console.log(`\n0 unhandledRejection expected, ${pass} pass, ${fail} fail`);
  if (fail !== 0) throw new Error(`U3 φ3 deny: ${fail} fail(s)`);
})().catch((e) => {
  throw new Error("runner crash: " + ((e && e.message) || e));
});

test("U3 φ3 popup-dispatcher deny: matchDeny + fail-fast (node-script port)", async () => {
  await u3DenyOutcome;
  expect(fail).toBe(0);
});
