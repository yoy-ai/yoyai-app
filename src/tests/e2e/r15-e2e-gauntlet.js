#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════
// R15 Pass-4 E2E — real-browser gauntlet against B1-B8 chain.
// Run: node src/tests/e2e/r15-e2e-gauntlet.js
// Uses CDP (chrome-headless-shell) against local fixture pages.
// Exit: 0 all green / 1 any failed check / 2 harness error.
// ═══════════════════════════════════════════════════════════════════
const path = require("path");
const fs = require("fs");
const http = require("http");

const REPO = path.resolve(__dirname, "..", "..", "..");
const cdp = require(path.join(REPO, "src/tools/cdp-browser.js"));

// ── single owners (debt beat 16.8) ──────────────────────────────────────────
// unwrap: CDP replies are {result:<value>} today and {result:{value}} on older
// builds. Three private copies of that branch had already drifted apart.
function rawValue(r) {
  if (!r || r.result === undefined || r.result === null) return null;
  return r.result.value !== undefined ? r.result.value : r.result;
}
// ask: sending an expr and unwrapping the {result} envelope is one step — the
// four executeJS call sites had each hand-copied rawValue(await cdp.executeJS(x)).
async function ask(expr) {
  return rawValue(await cdp.executeJS(expr));
}
// asText: display form of an ALREADY-unwrapped value (textOf used to bundle this
// half with the envelope step, so no site could stringify without re-unwrapping).
function asText(v) {
  return v === null ? "" : String(v);
}
// detail: every failure message is the same 120-char summary.
function brief(v) {
  try {
    return JSON.stringify(v).slice(0, 120);
  } catch (e) {
    return String(e.message).slice(0, 120);
  }
}
// parse: a swallowed JSON error is now logged; the CALLER owns the fallback
// instead of each site inventing null vs raw-string by itself.
function parseOr(raw, fallback) {
  if (raw === null) return fallback;
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.warn("[r15-e2e] reply was not JSON:", String(e.message).slice(0, 120));
    return fallback;
  }
}

let pass = 0,
  fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    failures.push(name);
    console.log(`  ❌ ${name}${extra ? " — " + extra : ""}`);
  }
}

// tiny static server so iframe srcdoc + file:// parity works over http
const FIXDIR = __dirname;
const server = http.createServer((req, res) => {
  const f = path.join(FIXDIR, req.url === "/" ? "r15-fixture.html" : req.url.slice(1));
  if (fs.existsSync(f) && fs.statSync(f).isFile()) {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(fs.readFileSync(f));
  } else {
    res.writeHead(404);
    res.end("nope");
  }
});

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/`;

  console.log("── R15 E2E gauntlet (real Chromium via CDP) ──");

  // T1: baseline navigate + load-wait
  const t1 = await cdp.navigate(base);
  check("T1 baseline navigate ok", t1.ok === true && !t1.loginWall, brief(t1));

  // T2: B4 click verification — delayed content button (verified by click(), no re-read)
  const t2 = await cdp.click("#btn-load");
  check("T2 B4 click → verified change", t2.ok === true && t2.verified === true, brief(t2));

  // T3: B6 self-heal — id changes after click (stale selector recovery by text)
  const t3 = await cdp.click("#btn-move"); // heals? btn renamed AFTER first click; second click must heal
  check("T3a first move-click ok", t3.ok === true);
  const t3b = await cdp.click("#btn-move"); // now stale — must heal via text "Moved"
  check("T3b B6 self-heal after reflow", t3b.ok === true || t3b.healed === true, brief(t3b));

  // T4: B1 login wall — reveal login zone then scan (module-level)
  const { detectLoginWall } = require(path.join(REPO, "src/tools/auth-guard.js"));
  await cdp.executeJS("document.getElementById('login-wall').style='display:block'");
  const wallExpr =
    "(function(){return JSON.stringify({url: location.href, dom: {pwd: !!document.querySelector('input[type=password]'), otp: !!document.querySelector('input[placeholder*=code i]')}})})()";
  const wall = parseOr(await ask(wallExpr), null);
  const auth = await detectLoginWall({
    url: wall ? wall.url : base,
    evaluate: async (expr) => {
      const raw = await ask(expr);
      return parseOr(raw, raw);
    },
  });
  check("T4 B1 login-wall detected (password+OTP visible)", auth.loginWall === true, brief(auth));

  // T5: B3 iframe piercing — executeJS should find text inside same-origin frame
  const t5val = asText(
    await ask(
      "(function(){const f=document.querySelector('iframe');return f && f.contentDocument ? f.contentDocument.body.innerText : 'NO-ACCESS'})()",
    ),
  );
  check("T5 B3 iframe content readable", /IFRAME SECRET/.test(t5val), t5val.slice(0, 80));

  // T6: B8 dangerous gate — checkout page, Place Order must BLOCK
  const t6nav = await cdp.navigate(base + "r15-checkout.html");
  check("T6a checkout nav ok", t6nav.ok === true);
  const t6 = await cdp.click("#btn-place-order");
  check("T6b B8 place-order BLOCKED", t6.ok === false && t6.blocked === "dangerous-action", brief(t6));

  // T7: B8 false-positive check — safe buttons must NOT block
  const t7 = await cdp.click("#btn-safe");
  check("T7 B8 safe click NOT blocked", t7.ok === true, brief(t7));

  // T8: B8 delete-account also blocked
  const t8 = await cdp.click("#btn-del");
  check("T8 B8 delete-account BLOCKED", t8.ok === false && t8.blocked === "dangerous-action", brief(t8));

  // T9: double-click does not double-fire silently — counter reflects real clicks (B4 honesty)
  await cdp.navigate(base);
  await cdp.click("#btn-once");
  await cdp.click("#btn-once");
  const c = asText(await ask("document.getElementById('click-count').textContent")) || "?";
  check("T9 click counter == 2 (no ghost clicks)", c === "2", `counter=${c}`);

  await cdp.closeCDP();
  server.close();

  console.log(`\n══ RESULT: ${pass} pass / ${fail} fail ══`);
  if (fail > 0) {
    const err = new Error(`R15 gauntlet failed: ${failures.join(" | ")}`);
    err.exitCode = 1;
    throw err;
  }
})().catch((e) => {
  // single exit owner: the thrown check failure carries exitCode 1, a harness
  // crash stays 2. No process.exit() anywhere — the process drains on its own.
  console.error("HARNESS ERROR:", e.message, "\nSTACK:", (e.stack || "").split("\n").slice(0, 5).join("\n"));
  server.close();
  process.exitCode = e.exitCode || 2;
});
