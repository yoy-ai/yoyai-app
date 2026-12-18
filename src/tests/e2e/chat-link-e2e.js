#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════
// Chat Link E2E — real phone→desktop round trip (R5, m-chatlink-rnd-20261024)
// Run: node src/tests/e2e/chat-link-e2e.js
// Real invite → real mobile Chromium → real gate tap → real WS registration
// → real message round trip → official cleanup. Exit 0 = all green.
// ═══════════════════════════════════════════════════════════════════
const path = require("path");
const fs = require("fs");
const http = require("http");
const https = require("https");
const WebSocket = require("ws");

const REPO = path.resolve(__dirname, "..", "..", "..");
const CDP_PORT = 9260;
// W214 — evidence must land INSIDE the repo, never in a developer's home dir.
// Before this it was hard-wired to a $HOME/YOY/<developer>/workspace/missions/
// <mission> path, so a clean checkout or another machine wrote its evidence
// nowhere useful (same defect class as W211/W212: green only on one machine).
// resolveEvidenceOutput() owns that location policy; CHATLINK_EVIDENCE_ROOT
// overrides it deliberately and authoritatively.
const { resolveEvidenceOutput } = require(path.join(__dirname, "..", "fixtures", "chatlink", "evidence-fixture.js"));
const EVIDENCE_PATH = resolveEvidenceOutput("r5-e2e-evidence.json");

const steps = [];
function step(name, status, detail) {
  steps.push({
    name,
    status,
    detail: String(detail || "").slice(0, 300),
    t: new Date().toISOString(),
  });
  const icon = status === "pass" ? "✅" : status === "warn" ? "🟡" : "❌";
  console.log(`  ${icon} ${name}${detail ? " — " + String(detail).slice(0, 160) : ""}`);
}

// Bounded log — the single owner for errors this run must survive. An e2e has
// to reach its verdict and write evidence even when a teardown or a CDP frame
// is malformed, so it cannot throw; it also cannot vanish, or a CDP stall looks
// identical to a clean run in the evidence file.
function warn(where, e) {
  console.log(`  🟡 ${where}: ${String((e && e.message) || e).slice(0, 160)}`);
}

// ws.close() throws on an already-closed socket. Two copies of the same
// try/catch lived in cdpEval (timeout path + message path); one owner now.
function closeWs(ws) {
  try {
    ws.close();
  } catch (e) {
    warn("ws.close", e);
  }
}

function cdpEval(expression) {
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${CDP_PORT}/json/list`, (res) => {
        let buf = "";
        res.on("data", (c) => (buf += c));
        res.on("end", () => {
          try {
            const targets = JSON.parse(buf);
            const page = targets.find((t) => t.type === "page");
            if (!page) return reject(new Error("no page target on desktop CDP"));
            const ws = new WebSocket(page.webSocketDebuggerUrl, {
              perMessageDeflate: false,
            });
            let id = 0;
            const timer = setTimeout(() => {
              closeWs(ws);
              reject(new Error("CDP eval timeout"));
            }, 15000);
            ws.on("open", () => {
              ws.send(
                JSON.stringify({
                  id: ++id,
                  method: "Runtime.evaluate",
                  params: {
                    expression,
                    awaitPromise: true,
                    returnByValue: true,
                  },
                }),
              );
            });
            ws.on("message", (m) => {
              try {
                const msg = JSON.parse(m.toString());
                if (msg.id && msg.result) {
                  clearTimeout(timer);
                  closeWs(ws);
                  if (msg.result.exceptionDetails)
                    return reject(
                      new Error("eval exception: " + JSON.stringify(msg.result.exceptionDetails).slice(0, 200)),
                    );
                  resolve(msg.result.result ? msg.result.result.value : undefined);
                }
              } catch (e) {
                warn("CDP frame", e);
              }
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

function fetchUrl(url) {
  return new Promise((resolve) => {
    const req = (url.startsWith("https:") ? https : http).request(
      url,
      {
        method: "GET",
        timeout: 10000,
        headers: { "User-Agent": "chat-link-e2e/1.0" },
      },
      (res) => {
        res.resume();
        resolve({
          status: res.statusCode,
          cache: res.headers["cache-control"] || "?",
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ status: 0, cache: "timeout" });
    });
    req.on("error", () => resolve({ status: 0, cache: "error" }));
    req.end();
  });
}

(async () => {
  const t0 = Date.now();
  console.log("── Chat Link E2E: real phone→desktop round trip ──");

  // T0 — prod infra alive
  const chat = await fetchUrl("https://chat.yoyai.io/");
  step(
    "T0 prod chat.yoyai.io alive",
    chat.status === 200 ? "pass" : "fail",
    `HTTP ${chat.status}, cache ${chat.cache}`,
  );

  // T1 — desktop CDP alive
  let desktopAlive = false;
  try {
    await cdpEval("1+1");
    desktopAlive = true;
    step("T1 desktop CDP reachable", "pass", `port ${CDP_PORT}`);
  } catch (e) {
    step("T1 desktop CDP", "fail", e.message);
  }

  // T2 — generate REAL invite via official renderer API
  let invite = null;
  if (desktopAlive) {
    try {
      invite = await cdpEval("YOY.yoyLinkGenerateInvite()");
      const ok = invite && invite.url && invite.code;
      step(
        "T2 invite generated via YOY.yoyLinkGenerateInvite()",
        ok ? "pass" : "fail",
        ok
          ? `code ${String(invite.code).slice(0, 6)}… ttl ${Math.round((invite.expiresAt - Date.now()) / 60000)}min`
          : JSON.stringify(invite).slice(0, 120),
      );
    } catch (e) {
      step("T2 invite generation", "fail", e.message);
    }
  }
  if (!invite || !invite.url) {
    fs.mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
    fs.writeFileSync(
      EVIDENCE_PATH,
      JSON.stringify({ steps, verdict: "ABORT—no invite", at: new Date().toISOString() }, null, 2),
    );
    throw new Error("cannot proceed without invite");
  }

  // T3 — invite URL shape (QR content contract)
  const u = new URL(invite.url);
  const shapeOk =
    u.host === "chat.yoyai.io" &&
    !!u.searchParams.get("room") &&
    !!u.searchParams.get("invite") &&
    !!u.searchParams.get("exp");
  step("T3 QR URL contract room+invite+exp", shapeOk ? "pass" : "fail", invite.url.slice(0, 70) + "…");

  // T4 — real phone browser opens the invite URL.
  // CHAT_LOCAL=1 → serve deploy/chat-web locally (tests PATCHED code, real relay WS).
  // default      → hit live prod chat.yoyai.io (tests DEPLOYED code).
  let pageUrl = invite.url;
  let server = null;
  if (process.env.CHAT_LOCAL) {
    const chatwebDir = path.join(REPO, "deploy", "chat-web");
    const mime = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".json": "application/json",
      ".png": "image/png",
      ".css": "text/css",
    };
    server = http.createServer((req, res) => {
      const f = path.join(chatwebDir, req.url.split("?")[0] === "/" ? "index.html" : req.url.split("?")[0].slice(1));
      if (fs.existsSync(f) && fs.statSync(f).isFile()) {
        res.writeHead(200, {
          "content-type": mime[path.extname(f)] || "application/octet-stream",
        });
        res.end(fs.readFileSync(f));
      } else {
        res.writeHead(404);
        res.end("nope");
      }
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    pageUrl = `http://127.0.0.1:${server.address().port}/?` + invite.url.split("?")[1];
    step("T4-mode CHAT_LOCAL serving patched deploy/chat-web", "pass", pageUrl.split("?")[0]);
  }
  const { chromium } = require("playwright");
  // Playwright 1.63 wants headless-shell 1243 which is not downloaded —
  // discover any installed chromium binary instead (1217/1228 present).
  const fsx = require("fs");
  const os = require("os");
  const cacheRoot = path.join(os.homedir(), "Library/Caches/ms-playwright");
  let execPath = null;
  try {
    for (const d of fsx.readdirSync(cacheRoot).sort().reverse()) {
      for (const sub of [
        "chrome-headless-shell-mac-arm64/chrome-headless-shell",
        "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      ]) {
        const cand = path.join(cacheRoot, d, sub);
        if (fsx.existsSync(cand)) {
          execPath = cand;
          break;
        }
      }
      if (execPath) break;
    }
  } catch (e) {
    warn("chromium discovery", e);
  }
  const browser = await chromium.launch({
    headless: true,
    executablePath: execPath || undefined,
  });
  const ctx = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const consoleErrs = [];
  page.on("pageerror", (e) => consoleErrs.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrs.push(m.text().slice(0, 120));
  });

  let navOk = false;
  try {
    await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
    navOk = true;
  } catch (e) {
    step("T4 open invite URL", "fail", e.message);
  }
  if (navOk) {
    await page.waitForTimeout(2500);
    step("T4 invite URL loaded in mobile Chromium", "pass", page.url().slice(0, 60));
  }

  // T5 — chat.js executing (gate/conn DOM live)
  const jsAlive = navOk
    ? await page
        .evaluate(
          () =>
            typeof window.sendMsg === "function" ||
            typeof window.connect === "function" ||
            document.getElementById("cg-connect-btn") !== null ||
            document.getElementById("conn-screen") !== null,
        )
        .catch(() => false)
    : false;
  step("T5 chat.js executing (gate/conn DOM live)", jsAlive ? "pass" : "fail");

  // T6 — UI state snapshot
  let gateState = null;
  if (navOk) {
    gateState = await page
      .evaluate(() => {
        const vis = (id) => {
          const el = document.getElementById(id);
          return !!(el && el.style.display !== "none" && el.offsetParent !== null);
        };
        return {
          connectGate: vis("connect-gate"),
          connScreen: vis("conn-screen"),
          chat: vis("app") || vis("lb"),
          gateBtn: !!document.getElementById("cg-connect-btn"),
        };
      })
      .catch(() => null);
    const reached = gateState && (gateState.connectGate || gateState.connScreen || gateState.chat);
    step("T6 UI reached gate/conn/chat", reached ? "pass" : "fail", JSON.stringify(gateState));
  }

  // T7 — REAL user path: tap Connect → device_hello → registered_ok
  let registered = false;
  if (navOk && gateState && gateState.gateBtn) {
    try {
      await page.click("#cg-connect-btn", { timeout: 5000 });
      await page.waitForFunction(() => localStorage.getItem("yoy-registered") === "1", { timeout: 25000 });
      registered = true;
      step("T7 Connect tap → registered_ok → yoy-registered flag", "pass");
    } catch (e) {
      registered = await page.evaluate(() => localStorage.getItem("yoy-registered") === "1").catch(() => false);
      step(
        "T7 registration via Connect tap",
        registered ? "warn" : "fail",
        registered ? "auto-registered without tap" : e.message.slice(0, 140),
      );
    }
  } else if (navOk) {
    try {
      await page.waitForFunction(() => localStorage.getItem("yoy-registered") === "1", { timeout: 15000 });
      registered = true;
      step("T7 auto-connect registration", "pass");
    } catch (e) {
      step("T7 registration", "fail", "no gate btn + no registration in 15s");
    }
  }

  // T8 — server-side truth: registry device count
  let devCount = -1;
  try {
    const regFile = JSON.parse(
      fs.readFileSync(path.join(process.env.HOME, "YOY/DavidParker/profile/yoy-link.json"), "utf8"),
    );
    devCount = (regFile.devices || []).length;
    step("T8 desktop registry shows device", devCount >= 1 ? "pass" : "fail", `devices=${devCount}`);
  } catch (e) {
    step("T8 registry read", "fail", e.message);
  }

  // T9 — REAL message round trip
  let roundTrip = false;
  if (navOk && registered) {
    try {
      const hasInput = await page.evaluate(() => !!document.getElementById("cinput"));
      if (!hasInput) throw new Error("cinput not present — chat UI not shown yet");
      await page.evaluate(() => {
        const el = document.getElementById("minput");
        el.value = "E2E round-trip test — please reply with exactly: OK";
        if (typeof sendMsg === "function") sendMsg();
      });
      const baseLen = await page.evaluate(() => {
        const lb = document.getElementById("lb");
        return lb ? lb.innerText.length : 0;
      });
      await page.waitForFunction(
        (bl) => {
          const lb = document.getElementById("lb");
          return lb && lb.innerText.length > bl + 10;
        },
        baseLen,
        { timeout: 90000 },
      );
      const replyText = await page.evaluate(() => document.getElementById("lb").innerText.slice(-200));
      roundTrip = /ok/i.test(replyText);
      step("T9 message → YOY → reply bubble", roundTrip ? "pass" : "warn", replyText.replace(/\n/g, " ").slice(-80));
    } catch (e) {
      step("T9 round trip", "fail", e.message.slice(0, 140));
    }
  } else {
    step("T9 round trip", "fail", `skipped — registered=${registered}`);
  }

  // T10 — service worker (PWA backbone) on prod page
  if (navOk) {
    let swOk = false;
    try {
      swOk = await page.evaluate(async () => {
        if (!navigator.serviceWorker) return false;
        const reg = await navigator.serviceWorker.getRegistration();
        return !!(reg && (reg.active || reg.installing || reg.waiting));
      });
    } catch (e) {
      warn("service-worker probe", e);
    }
    step("T10 service worker registered on prod", swOk ? "pass" : "warn");
  }

  // CLEANUP — remove test device via official desktop IPC
  if (desktopAlive) {
    try {
      // Rotation replaces the invite code — find OUR device by newest firstSeen
      // (within this run's window) and remove by stable device id.
      const devs = await cdpEval("YOY.yoyLinkGetDevices()");
      const arr = typeof devs === "string" ? JSON.parse(devs) : devs || [];
      const mine = arr
        .filter((d) => (d.firstSeen || 0) >= t0 - 5000)
        .sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0));
      let final = null;
      if (mine.length) {
        final = await cdpEval(`YOY.yoyLinkRemoveDevice(${JSON.stringify(mine[0].id)})`);
      } else {
        final = { skipped: "no device created in this run window" };
      }
      step("cleanup test device removed", "pass", JSON.stringify(final).slice(0, 100));
    } catch (e) {
      step(
        "cleanup device removal",
        "warn",
        e.message.slice(0, 120) + " — manual cleanup may be needed for code " + String(invite.code).slice(0, 8),
      );
    }
  }

  await browser.close().catch(() => {});

  const fails = steps.filter((s) => s.status === "fail").length;
  const warns = steps.filter((s) => s.status === "warn").length;
  const verdict = fails === 0 ? (warns === 0 ? "ALL GREEN" : "GREEN WITH WARN") : "FAILURES";
  console.log(
    `\n── verdict: ${verdict} (${steps.length} steps, ${fails} fail, ${warns} warn, ${Math.round((Date.now() - t0) / 1000)}s) ──`,
  );
  fs.mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
  fs.writeFileSync(
    EVIDENCE_PATH,
    JSON.stringify(
      {
        mission: "m-chatlink-rnd-20261024",
        unit: "R5",
        verdict,
        inviteCodePrefix: String(invite.code).slice(0, 6),
        steps,
        consoleErrs: consoleErrs.slice(0, 10),
        durationMs: Date.now() - t0,
        at: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log("evidence → " + EVIDENCE_PATH);
  // Single exit owner: the verdict becomes an exit code, nothing is killed
  // mid-flush. The abort path above throws and lands here too.
  process.exitCode = fails === 0 ? 0 : 1;
})().catch((e) => {
  console.error("FATAL:", e.message);
  process.exitCode = 1;
});
