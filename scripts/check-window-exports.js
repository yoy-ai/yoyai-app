#!/usr/bin/env node
/**
 * YOY AI — window.* export RUNTIME cross-check (companion to guard G7)
 * ===================================================================
 * The W7 bug class: a `window.X = X;` export whose identifier only exists in
 * nested/timer/IIFE scope -> throws -> aborts the rest of that file's script ->
 * cascade silently kills every later export (features dead, zero user error).
 *
 * WHY RUNTIME: static scope analysis of this pattern is UNRELIABLE — calibrated
 * false-positive rates were 188/714 (brace-depth) and 507/702 (col-0 rule),
 * because files legitimately wrap code in DOMContentLoaded/IIFE (indent-6 defs
 * are valid). So we ask the LIVE renderer instead.
 *
 * METHOD: statically collect every self-named `window.X = X;`; then via CDP
 * evaluate `typeof window[X]` for each. Anything `undefined` is a candidate;
 * cross-check its source line: `typeof`-guarded or commented = intentional,
 * otherwise it threw.
 *
 * USAGE (app must be running with --remote-debugging-port=9240):
 *   node scripts/qa/check-window-exports.js [port] [rendererDir]
 * EXIT: 0 = all exports resolve (or all undefined are intentional), 1 = suspicious
 */
const fs = require("fs");
const path = require("path");
const http = require("http");

const PORT = process.argv[2] || "9240";
const DIR = process.argv[3] || path.join(__dirname, "..", "..", "src", "renderer", "js");

function getWs() {
  return new Promise((res, rej) => {
    http.get({ host: "127.0.0.1", port: PORT, path: "/json/list" }, (r) => {
      let d = ""; r.on("data", (c) => (d += c));
      r.on("end", () => { try { const t = JSON.parse(d); const p = t.find((x) => x.type === "page"); res(p && p.webSocketDebuggerUrl); } catch (e) { rej(e); } });
    }).on("error", rej);
  });
}

(async () => {
  const names = {};
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(DIR, f), "utf8");
    const re = /window\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;/g;
    let m; while ((m = re.exec(src))) if (m[1] === m[2]) (names[m[2]] = names[m[2]] || []).push(f);
  }
  const list = Object.keys(names);
  console.log(`self-named window exports: ${list.length}`);

  const wsUrl = await getWs();
  if (!wsUrl) { console.error("no live renderer on :" + PORT + " (is the app running with --remote-debugging-port?)"); process.exit(2); }
  const WebSocket = require("ws");
  const ws = new WebSocket(wsUrl);
  let id = 0; const pend = new Map();
  const evaljs = (expr) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true } })); });
  ws.on("message", (d) => { const m = JSON.parse(d); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result && m.result.result ? m.result.result.value : null); pend.delete(m.id); } });
  await new Promise((r) => ws.on("open", r));
  const out = await evaljs("JSON.stringify((" + JSON.stringify(list) + ").reduce((a,n)=>{a[n]=typeof window[n];return a;},{}))");
  ws.close();
  const res = JSON.parse(out || "{}");
  const missing = list.filter((n) => res[n] === "undefined");

  // cross-check each candidate's source line: guarded/commented = intentional
  const dirFiles = {};
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith(".js"))) dirFiles[f] = fs.readFileSync(path.join(DIR, f), "utf8").split("\n");
  const suspicious = [];
  for (const n of missing) {
    let intentional = false;
    for (const f of names[n]) {
      for (const ln of dirFiles[f] || []) {
        if (new RegExp("window\\." + n + "\\b").test(ln) && ln.includes("=")) {
          if (/typeof/.test(ln) || /^\s*\/\//.test(ln.trim()) || ln.trim().startsWith("//")) intentional = true;
        }
      }
    }
    if (!intentional) suspicious.push(`${n}  <- ${names[n].join(",")}`);
  }
  console.log(`undefined exports: ${missing.length}  (intentional: ${missing.length - suspicious.length}, SUSPICIOUS: ${suspicious.length})`);
  for (const s of suspicious) console.log("  ⚠️  " + s);
  process.exit(suspicious.length ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(2); });
