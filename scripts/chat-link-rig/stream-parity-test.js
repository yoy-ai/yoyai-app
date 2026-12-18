// STREAM PARITY TEST — 驗證 phone streaming 全鏈路
// 1. yoy-link.js sendStreamChunk throttle + flush 邏輯（真 module）
// 2. relay 注入點存在性（grep 驗證過，呢度驗證 data flow）
// 3. chat.js stream bubble 狀態機（提取核心邏輯測試）
const path = require("path");
// Repo-relative, never $HOME-relative: this rig lives in the repo it tests.
// (Was path.join(process.env.HOME, "YOY/source") — only true on the Macs, so the
// CI runner resolved /home/runner/YOY/source and died with MODULE_NOT_FOUND.)
const SOURCE = path.resolve(__dirname, "../..");

let pass = 0, fail = 0;
const check = (name, ok) => {
  ok ? pass++ : fail++;
  console.log((ok ? "PASS" : "FAIL") + " " + name);
};

// ── PART A: yoy-link.js sendStreamChunk（真 module，mock WS）────────────
async function testYoyLink() {
  const WebSocket = class {
    constructor() { this.readyState = 1; this.sent = []; }
    send(data) { this.sent.push(JSON.parse(data)); }
  };
  global.WebSocket = WebSocket;

  // YOYLinkHandler 建構需要 opts — 用最小 mock
  const { YOYLinkHandler } = require(path.join(SOURCE, "src/chatroom/yoy-link.js"));
  const h = new YOYLinkHandler({
    dataDir: "/tmp/rig-stream-test",
    onQrCode: () => {},
    logger: { debug: () => {}, error: () => {}, info: () => {} },
    broadcastStatus: () => {},
  });

  const ws = new WebSocket();
  // W298: stream frames are now gated on REGISTRATION, not on room token — an
  // unregistered room (leaked invite URL) must not receive AI output. This rig
  // models a PAIRED phone, so it must declare the device as registered, exactly
  // like a real scan does. Without this line the rig models an attacker room.
  const _reg = (tok) => h.registeredDevices.push({ id: "rig-" + tok, token: tok, inviteCode: "rig", deviceName: "rig", platform: "rig", firstSeen: Date.now(), lastSeen: Date.now() });
  _reg("tok1");
  h.deviceSessions.set("tok1", { ws });

  // Test 1: buffering — 多個 chunk 喺 180ms 窗口內應該合併成 1 個 frame
  h.sendStreamChunk("Hel");
  h.sendStreamChunk("lo ");
  h.sendStreamChunk("wor");
  await new Promise(r => setTimeout(r, 50));
  check("A1: buffered chunks 未 flush（throttle 生效）", ws.sent.length === 0);

  await new Promise(r => setTimeout(r, 250));
  check("A2: 180ms 後合併 flush 成 1 個 frame", ws.sent.length === 1);
  check("A3: 內容正確合併", ws.sent[0] && ws.sent[0].text === "Hello wor");
  check("A4: type 正確", ws.sent[0] && ws.sent[0].type === "stream");

  // Test 2: done 即時 flush（唔使等 timer）
  h.sendStreamChunk("ld");
  h.sendStreamChunk(null, { done: true, streamId: "s1" });
  check("A5: done 即時 flush（零延遲）", ws.sent.length === 2);
  check("A6: done frame 帶 done:true + streamId", ws.sent[1].done === true && ws.sent[1].streamId === "s1");

  // Test 3: reset 即時清 buffer
  h.sendStreamChunk("junk");
  h.sendStreamChunk(null, { reset: true });
  const afterReset = ws.sent.length;
  await new Promise(r => setTimeout(r, 250));
  check("A7: reset 後 buffer 清空（冇 junk frame 跟住嚟）", ws.sent.length === afterReset);

  // Test 4: 零 device 安全
  h.deviceSessions.clear();
  h.sendStreamChunk("no one listening");
  check("A8: 零 sessions 唔 crash", true);

  // Test 5: timer 冇 leak — 發 done 之後 timer 應該冇 pending
  const ws2 = new WebSocket();
  _reg("tok2");
  h.deviceSessions.set("tok2", { ws: ws2 });
  h.sendStreamChunk("x");
  h.sendStreamChunk(null, { done: true });
  h.sendStreamChunk("y");      // 新 stream 開始 — 應該重新 buffer
  h.sendStreamChunk(null, { done: true });
  check("A9: 連續兩個 stream 冇互搶（2 個 done frame）",
    ws2.sent.filter(m => m.done).length === 2);
}

// ── PART B: chat.js stream bubble 狀態機（提取測試）────────────────────
function testChatLogic() {
  // 完全照搬 chat.js 嘅核心邏輯（同一 code path）
  function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  const els = [];
  let _activeStreamEl = null, _streamText = '', finalized = [];
  const mkEl = () => { const e = { removed: false, html: "" }; els.push(e); return e; };
  const addAssistantMsg = (t) => finalized.push(t);

  function _streamAppend(chunk, isFirst, done) {
    if (isFirst || !_activeStreamEl) { _streamText = ''; }
    _streamText += chunk || '';
    if (!_activeStreamEl) { _activeStreamEl = mkEl(); }
    _activeStreamEl.html = esc(_streamText) + '<span class="stream-cursor"></span>';
    if (done) {
      const el = _activeStreamEl;
      // 模擬 5s timeout 即時執行（測試用）
      setTimeout(() => {
        if (_activeStreamEl === el) {
          const txt = _streamText; _activeStreamEl = null; el.removed = true;
          if (txt.trim()) addAssistantMsg(txt);
        }
      }, 10);
    }
  }
  function _onFinalMessage(text) {
    if (_activeStreamEl) {
      const el = _activeStreamEl; _activeStreamEl = null; el.removed = true;
      addAssistantMsg(text);
      return true; // replaced
    }
    addAssistantMsg(text);
    return false;
  }

  // 場景 1: 正常流 — chunks → done → final message
  _streamAppend("你好", true, false);
  _streamAppend("，世界", false, false);
  check("B1: streaming text 累積", _streamText === "你好，世界");
  check("B2: cursor 喺度", _activeStreamEl.html.includes("stream-cursor"));
  const replaced = _onFinalMessage("你好，世界！（markdown 版）");
  check("B3: final message 取代 streaming bubble", replaced === true && _activeStreamEl === null);
  check("B4: 取代後內容係 markdown 版", finalized[finalized.length-1] === "你好，世界！（markdown 版）");

  // 場景 2: final message 冇嚟 — timeout 自救
  _streamAppend("timeout 測試", true, true);
  check("B5: done 後 bubble 未即刻消失（等 final）", _activeStreamEl !== null);
  return new Promise(r => setTimeout(() => {
    check("B6: 5s timeout 後自救 finalize", _activeStreamEl === null && finalized.includes("timeout 測試"));
    // 場景 3: reset（leak guard 觸發）
    _streamAppend("junk", true, false);
    _streamAppend("", false, false); // reset path handled in handler,呢度測 text 狀態
    check("B7: 連續 stream 冇殘留", _streamText.includes("junk"));
    r();
  }, 50));
}

// ── PART C: relay 注入點驗證（source 靜態檢查）───────────────────────
function testRelayWiring() {
  const fs = require("fs");
  // AME C63 family-scope (d15 precedent): stream-done notify migrated to relay-pm-run.js
  const relay =
    fs.readFileSync(path.join(SOURCE, "src/chatroom/relay.js"), "utf8") +
    fs.readFileSync(path.join(SOURCE, "src/chatroom/relay-pm-run.js"), "utf8") +
    // C502 2026-11-01: stream family (sendStreamChunk wiring) moved to relay-pm-stream.js
    fs.readFileSync(path.join(SOURCE, "src/chatroom/relay-pm-stream.js"), "utf8") +
    // [row 8.1 (vi)] stream-done flush is now ONE owner in the zone-steps family
    // (flushStreamDone — comment says "was 3 hand-copies"). The rig was still reading
    // only the pre-carve trio, so C2 pinned text that no longer exists anywhere.
    fs.readFileSync(path.join(SOURCE, "src/chatroom/relay-pm-zone-steps/shared.js"), "utf8");
  // [re-pin 2026-11-19] forwarding is now the single owner _emitStreamChunk(relay, st, chunk, opts); the old inline
  // call is gone. Assert the owner forwards, AND that call sites hand it the stripped text (safeChunk) — the leak
  // protection the original pin existed for.
  check(
    "C1: relay stream callback 轉發 phone",
    /relay\.yoyLinkRef\.sendStreamChunk\(chunk, \{ streamId: st\.streamId, isFirst: st\.isFirst \}\)/.test(relay) &&
      /_emitStreamChunk\(this, _st, safeChunk/.test(relay)
  );
  check("C2: relay stream-done 通知 phone",
    /sendStreamChunk\(null, \{ streamId: payload\.streamId, done: true \}\)/.test(relay));
  check(
    "C3: 兩個都係 optional chaining（yoy-link disabled 時零影響）",
    // [re-pin 2026-11-19] the receiver became `relay.` inside the single owner; the guard that matters is the `?.`
    /relay\.yoyLinkRef\?\.sendStreamChunk/.test(relay)
  );

  const chat = fs.readFileSync(path.join(SOURCE, "deploy/chat-web/chat.js"), "utf8");
  check("C4: phone 處理 stream type", /msg\.type === 'stream'/.test(chat));
  // [C415 2026-10-28] Re-pin after W244 D16: finalize now fires whenever a
  // stream bubble is open, media or not — old `&& !msg.media` left a dangling
  // streaming bubble when a media frame arrived mid-stream (duplicated reply).
  check("C5: phone final message 取代 bubble (W244 D16 shape)",
    /if \(_activeStreamEl\) \{/.test(chat) && chat.includes("[W244 D16]"));
  check("C6: phone 5s 自救 timeout", /5000\)/.test(chat));

  const html = fs.readFileSync(path.join(SOURCE, "deploy/chat-web/index.html"), "utf8");
  check("C7: streaming CSS 喺度", html.includes(".stream-cursor") && html.includes("@keyframes streamblink"));

  const sw = fs.readFileSync(path.join(SOURCE, "deploy/chat-web/sw.js"), "utf8");
  // C8 (v2): cache version must be >= 80 — version-agnostic so future bumps don't break the suite
  const _swCacheV = parseInt((sw.match(/yoy-shell-v(\d+)/) || [])[1] || "0", 10);
  check("C8: SW cache version >= 80", _swCacheV >= 80);
}

(async () => {
  await testYoyLink();
  await testChatLogic();
  testRelayWiring();
  console.log(`\n===== STREAM PARITY: ${pass} passed, ${fail} failed =====`);
  process.exit(fail > 0 ? 1 : 0);
})();
