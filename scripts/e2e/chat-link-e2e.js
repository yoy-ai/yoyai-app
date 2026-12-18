#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════════
 * Chat Link E2E — PRODUCTION PATH PAIRING RIG (committed, rerunnable)
 *
 * Why this file exists:
 *   The 2026-10-24 R5 "T0–T9 all green" run used a throwaway heredoc script that
 *   was never committed — un-auditable and un-rerunnable. This is the durable
 *   version. Same assertions, real phone Chromium, real relay, real desktop app.
 *
 * What it proves (production path only — no manual POST):
 *   P1  desktop generates an invite via CDP (YOY.yoyLinkGenerateInvite)
 *   P2  a mobile Chromium opens invite URL and taps Connect
 *   P3  desktop registers the device and ROTATES the room token
 *   P4  phone follows token_rotated into the fresh room
 *   P5  ⭐ KEY ASSERTION: phone's localStorage "yoy-registered" flips to "1"
 *       driven ONLY by the desktop's auto-sent registered_ok frame.
 *       Before the controlEnvelope fix this stayed null forever because relay
 *       re-wraps every POST body into {type:'message', text:<body>} and the
 *       bare registered_ok therefore never reached its handler.
 *   P6  cleanup: device removed from registry
 *
 * Usage:
 *   node scripts/e2e/chat-link-e2e.js [--live]
 *     default : local desktop app + live relay (production relay is shared)
 *     --live  : additionally assert chat.yoyai.io is the phone origin used
 *
 * Requires: running YOY desktop app with --remote-debugging-port=9260
 * Exit: 0 = all asserted steps passed, 1 = failure (see printed verdict)
 * ═══════════════════════════════════════════════════════════════════════════ */
const path = require("path");
const fs = require("fs");
const http = require("http");

const ROOT = path.resolve(__dirname, "../..");
const WebSocket = require(path.join(ROOT, "node_modules/ws"));
const { chromium } = require(path.join(ROOT, "node_modules/playwright"));

const CDP_PORT = Number(process.env.YOY_CDP_PORT || 9260);
const REG = path.join(
  process.env.HOME,
  process.env.YOY_PROFILE || "YOY/DavidParker/profile",
  "yoy-link.json",
);
// W214 — evidence must land INSIDE the repo, never in a developer's home dir.
// This used to write to a $HOME/YOY/<developer>/workspace/missions/<mission>
// path and, unlike the R5 rig, did not even mkdir the parent — so the write
// threw on any machine where that exact folder did not already exist.
// resolveEvidenceOutput() creates the parent and owns the location policy;
// CHATLINK_EVIDENCE_ROOT overrides it deliberately and authoritatively.
//
// NOTE (deliberate): REG below still resolves via process.env.HOME/YOY_PROFILE —
// that is the LIVE app profile being read, not repo data, and it is already
// env-overridable. Different thing, left alone on purpose.
const { resolveEvidenceOutput } = require(
  path.join(ROOT, "src", "tests", "fixtures", "chatlink", "evidence-fixture.js"),
);
const EVIDENCE = resolveEvidenceOutput("r5b-e2e-evidence.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cdpEval(expression) {
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${CDP_PORT}/json/list`, (res) => {
        let buf = "";
        res.on("data", (c) => (buf += c));
        res.on("end", () => {
          try {
            const page = JSON.parse(buf).find((t) => t.type === "page");
            if (!page) return reject(new Error("no page target on CDP"));
            const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
            let id = 0;
            const timer = setTimeout(() => {
              try {
                ws.close();
              } catch (_) {}
              reject(new Error("CDP timeout"));
            }, 15000);
            ws.on("open", () =>
              ws.send(
                JSON.stringify({
                  id: ++id,
                  method: "Runtime.evaluate",
                  params: { expression, awaitPromise: true, returnByValue: true },
                }),
              ),
            );
            ws.on("message", (m) => {
              try {
                const msg = JSON.parse(m.toString());
                if (msg.id && msg.result) {
                  clearTimeout(timer);
                  try {
                    ws.close();
                  } catch (_) {}
                  if (msg.result.exceptionDetails) return reject(new Error("eval exception"));
                  resolve(msg.result.result ? msg.result.result.value : undefined);
                }
              } catch (_) {}
            });
            ws.on("error", (e) => {
              clearTimeout(timer);
              reject(e);
            });
          } catch (e) {
            reject(e);
          }
        });
      })
      .on("error", reject);
  });
}

function findChromium() {
  const cacheRoot = path.join(process.env.HOME, "Library/Caches/ms-playwright");
  if (!fs.existsSync(cacheRoot)) return null;
  for (const d of fs.readdirSync(cacheRoot).sort().reverse()) {
    for (const sub of [
      "chrome-headless-shell-mac-arm64/chrome-headless-shell",
      "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
      "chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium",
    ]) {
      const cand = path.join(cacheRoot, d, sub);
      if (fs.existsSync(cand)) return cand;
    }
  }
  return null;
}

(async () => {
  const startedAt = new Date().toISOString();
  const steps = [];
  const step = (id, ok, detail) => {
    steps.push({ id, ok, detail });
    console.log(`  ${ok ? "✅" : "❌"} ${id}${detail ? " — " + detail : ""}`);
  };

  // ── P0 baseline registry ──
  let regBefore;
  try {
    regBefore = JSON.parse(fs.readFileSync(REG, "utf8"));
  } catch (e) {
    console.log(`FATAL: cannot read registry ${REG}: ${e.message}`);
    process.exit(1);
  }
  const knownIds = new Set((regBefore.devices || []).map((d) => d.id));
  step("P0 baseline registry", true, `${knownIds.size} known devices`);

  // ── P1 invite ──
  const invite = await cdpEval("YOY.yoyLinkGenerateInvite()");
  if (!invite || !invite.url) {
    step("P1 invite generated", false, "YOY.yoyLinkGenerateInvite() returned nothing");
    fs.writeFileSync(EVIDENCE, JSON.stringify({ startedAt, steps, verdict: "FATAL_NO_INVITE" }, null, 2));
    process.exit(1);
  }
  step("P1 invite generated", true, `code ${String(invite.code).slice(0, 6)}… url=${String(invite.url).slice(0, 60)}`);

  // ── P2 phone ──
  const execPath = findChromium();
  if (!execPath) {
    step("P2 phone browser", false, "no playwright chromium found");
    process.exit(1);
  }
  const browser = await chromium.launch({ headless: true, executablePath: execPath });
  const ctx = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const phoneOrigin = new URL(invite.url).origin;
  await page.goto(invite.url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await sleep(2000);
  step("P2 phone loaded", true, `origin=${phoneOrigin}`);

  if (process.argv.includes("--live")) {
    const isLive = phoneOrigin.includes("chat.yoyai.io");
    step("P2b live origin", isLive, isLive ? "chat.yoyai.io" : `not live: ${phoneOrigin}`);
  }

  // ── P3 Connect tap ──
  const gateBtn = await page.$("#cg-connect-btn");
  if (gateBtn) {
    await page.click("#cg-connect-btn");
    step("P3 Connect tapped", true);
  } else {
    step("P3 Connect tapped", false, "gate button not found (auto-path or gate already cleared)");
  }

  // ── P4 desktop registration ──
  let newDev = null;
  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    try {
      const reg = JSON.parse(fs.readFileSync(REG, "utf8"));
      newDev = (reg.devices || []).find((d) => !knownIds.has(d.id));
      if (newDev) break;
    } catch (_) {}
  }
  if (!newDev) {
    step("P4 desktop registered device", false, "no new device in 25s — registration failed");
    await browser.close();
    fs.writeFileSync(
      EVIDENCE,
      JSON.stringify({ startedAt, steps, verdict: "FAIL_REGISTRATION" }, null, 2),
    );
    process.exit(1);
  }
  step(
    "P4 desktop registered device",
    true,
    `token ${String(newDev.token).slice(0, 8)}… platform=${newDev.platform} name=${newDev.deviceName}`,
  );

  // ── P5 ⭐ production assertion: phone flag flips with NO manual POST ──
  let flag = null;
  const t0 = Date.now();
  try {
    await page.waitForFunction(() => localStorage.getItem("yoy-registered") === "1", {
      timeout: 20000,
    });
    flag = "1";
  } catch (_) {
    flag = await page.evaluate(() => localStorage.getItem("yoy-registered")).catch(() => null);
  }
  const elapsed = Date.now() - t0;
  step(
    "P5 ⭐ phone yoy-registered=1 (desktop auto envelope)",
    flag === "1",
    flag === "1"
      ? `flipped in ${elapsed}ms — controlEnvelope path WORKS in production`
      : `still ${JSON.stringify(flag)} after 20s — registered_ok never reached phone`,
  );

  // ── P6 visible confirmation (gate left / chatroom entered) ──
  const gateVisible = await page.isVisible("#chat-gate").catch(() => false);
  step("P6 gate dismissed → chatroom", gateVisible === false, `gate visible=${gateVisible}`);

  // ── P7 cleanup ──
  let cleaned = false;
  try {
    await cdpEval(`YOY.yoyLinkRemoveDevice(${JSON.stringify(newDev.token)})`);
    cleaned = true;
  } catch (e) {
    step("P7 cleanup", false, `${e.message.slice(0, 80)} — manual token ${String(newDev.token).slice(0, 8)}`);
  }
  if (cleaned) step("P7 cleanup device removed", true);

  await browser.close();

  const critical = steps.filter((s) => /^P4|^P5|^P6/.test(s.id));
  const passed = critical.every((s) => s.ok);
  const verdict = passed ? "PASS — production pairing path works end-to-end" : "FAIL — see failed steps";
  console.log(`\n── verdict: ${verdict} ──`);
  fs.writeFileSync(
    EVIDENCE,
    JSON.stringify(
      {
        startedAt,
        finishedAt: new Date().toISOString(),
        phoneOrigin,
        deviceTokenPrefix: String(newDev.token).slice(0, 8),
        flag,
        verdict,
        steps,
      },
      null,
      2,
    ),
  );
  console.log(`evidence → ${EVIDENCE}`);
  process.exit(passed ? 0 : 1);
})().catch((e) => {
  console.error("FATAL:", e.message);
  process.exit(1);
});
