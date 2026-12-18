#!/usr/bin/env node
/**
 * Runtime harness for V7 ⑨ offline-queue.js — real jsdom, real localStorage,
 * real wrapper. Proves behaviour, not just syntax.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require(path.join(__dirname, '../../node_modules/jsdom'));

const WEB = path.join(__dirname, '../../deploy/chat-web');
const SRC = fs.readFileSync(path.join(WEB, 'offline-queue.js'), 'utf8');

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log('PASS | ' + name + (detail ? ' | ' + detail : '')); }
  else { fail++; console.log('FAIL | ' + name + (detail ? ' | ' + detail : '')); }
};

/**
 * Boot a fresh page. Returns { dom, window, sent, origCalls, storage (shared) }
 * storage: pass a Map to simulate the same device surviving a reload.
 */
function boot(opts) {
  opts = opts || {};
  const store = opts.store || new Map();          // shared across "reloads"
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="msgs"></div>
    <textarea id="minput"></textarea>
  </body></html>`, { url: 'https://chat.yoyai.io/', runScripts: 'outside-only' });

  const w = dom.window;

  // ── device storage ──
  // jsdom's Storage ignores property overrides, so share the Map through the
  // SAME accessors production uses (chat.js D5 invariant: all writes via _lsSet).
  w.__store = store;

  // ── chat.js surface the layer depends on ──
  w.eval(`
    var connected = ${opts.connected !== false};
    var desktopOnline = ${opts.desktopOnline !== false};
    var _tdDepth = 0;
    var devToken = 'tok123';
    var pendingMedia = ${opts.pendingMedia ? '{}' : 'null'};
    var _editingMsgEl = ${opts.editing ? '{}' : 'null'};
    var ws = ${opts.wsOpen ? "{ readyState: 1 }" : "{ readyState: 3 }"};
    function _lsGet(k){ try { return window.__store.has(k) ? window.__store.get(k) : null; } catch(e){ return null; } }
    function _lsSet(k,v){ try { window.__store.set(k, String(v)); return true; } catch(e){ return false; } }
    function _lsDel(k){ try { window.__store.delete(k); return true; } catch(e){ return false; } }
    function addUserMsg(text, media, id){
      var d = document.createElement('div');
      d.className = 'msg u';
      d.setAttribute('data-msg-id', id);
      d.innerHTML = '<span class="tx">' + text + '</span><div class="msg-t">22:00</div>';
      document.getElementById('msgs').appendChild(d);
    }
    function showToastChat(){ }
    function showTyping(){ }
    function sendReliable(p){ window.__sent.push(p); }
    window.__sent = [];
    window.__origCalls = 0;
    window.sendMsg = function(){ window.__origCalls++; };
  `);

  // ── load the layer under test ──
  w.eval(SRC);

  return { dom, w, store, sent: () => w.__sent, origCalls: () => w.__origCalls };
}

function type(w, text) {
  w.document.getElementById('minput').value = text;
}
function outboxOf(store) {
  const raw = store.get('yoy_outbox_v1');
  if (!raw) return [];
  try { return JSON.parse(raw); } catch (e) { return 'PARSE_ERROR'; }
}
function chipCount(w) {
  return w.document.querySelectorAll('.oq-chip').length;
}

// ═══════════════════════════════════════════════════════════════════════════
// T1 — offline (not paired): message is QUEUED, not dropped
// ═══════════════════════════════════════════════════════════════════════════
(function T1() {
  const b = boot({ connected: false, desktopOnline: false });
  type(b.w, 'hello offline');
  b.w.sendMsg();
  const ob = outboxOf(b.store);
  check('T1 queued to localStorage', Array.isArray(ob) && ob.length === 1, 'len=' + (ob.length));
  check('T1 payload text correct', ob[0] && ob[0].payload.text === 'hello offline');
  check('T1 payload type=message', ob[0] && ob[0].payload.type === 'message');
  check('T1 payload carries devToken', ob[0] && ob[0].payload.dev === 'tok123');
  check('T1 bubble rendered', b.w.document.querySelectorAll('.msg.u').length === 1);
  check('T1 pending chip visible', chipCount(b.w) === 1);
  check('T1 input cleared', b.w.document.getElementById('minput').value === '');
  check('T1 did NOT call original (no drop path)', b.origCalls() === 0, 'orig=' + b.origCalls());
  check('T1 nothing sent while offline', b.sent().length === 0);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T2 — SURVIVES PAGE RELOAD (the actual bug being fixed)
// ═══════════════════════════════════════════════════════════════════════════
(function T2() {
  const store = new Map();
  const b1 = boot({ connected: false, desktopOnline: false, store });
  type(b1.w, 'survives reload');
  b1.w.sendMsg();

  // …device reloads (fresh DOM, fresh chat.js, SAME storage)
  const b2 = boot({ store, connected: true, desktopOnline: true, wsOpen: true });
  const ob = outboxOf(b2.store);
  check('T2 outbox survives reload', Array.isArray(ob) && ob.length === 1,
        'len=' + (Array.isArray(ob) ? ob.length : ob));
})();

// ═══════════════════════════════════════════════════════════════════════════
// T3 — auto-flush when back online + WS open
// ═══════════════════════════════════════════════════════════════════════════
(function T3() {
  const store = new Map();
  const b1 = boot({ connected: false, desktopOnline: false, store });
  type(b1.w, 'flush me');
  b1.w.sendMsg();

  const b2 = boot({ store, connected: true, desktopOnline: true, wsOpen: true });
  const n = b2.w.__yoyFlushOutbox();
  check('T3 flush sent 1 message', n === 1, 'n=' + n);
  check('T3 sendReliable got payload', b2.sent().length === 1 && b2.sent()[0].text === 'flush me');
  check('T3 outbox emptied', outboxOf(b2.store).length === 0);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T4 — ORDER PRESERVED across 3 queued messages
// ═══════════════════════════════════════════════════════════════════════════
(function T4() {
  const store = new Map();
  const b = boot({ connected: false, desktopOnline: false, store });
  ['one', 'two', 'three'].forEach((t) => { type(b.w, t); b.w.sendMsg(); });
  check('T4 3 items queued in order',
        outboxOf(b.store).map((x) => x.payload.text).join(',') === 'one,two,three',
        outboxOf(b.store).map((x) => x.payload.text).join(','));

  b.w.eval('connected = true; desktopOnline = true; ws = { readyState: 1 };');
  const n = b.w.__yoyFlushOutbox();
  check('T4 all 3 flushed', n === 3, 'n=' + n);
  check('T4 wire order preserved',
        b.sent().map((p) => p.text).join(',') === 'one,two,three',
        b.sent().map((p) => p.text).join(','));
  check('T4 outbox empty after flush', outboxOf(b.store).length === 0);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T5 — flush is a NO-OP while still offline (no accidental send)
// ═══════════════════════════════════════════════════════════════════════════
(function T5() {
  const store = new Map();
  const b = boot({ connected: false, desktopOnline: false, store });
  type(b.w, 'stay queued');
  b.w.sendMsg();
  const n = b.w.__yoyFlushOutbox();
  check('T5 flush blocked offline', n === 0, 'n=' + n);
  check('T5 still queued', outboxOf(b.store).length === 1);
  check('T5 nothing sent', b.sent().length === 0);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T6 — ONLINE happy path is UNTOUCHED (delegates to chat.js)
// ═══════════════════════════════════════════════════════════════════════════
(function T6() {
  const b = boot({ connected: true, desktopOnline: true, wsOpen: true });
  type(b.w, 'normal send');
  b.w.sendMsg();
  check('T6 delegated to original sendMsg', b.origCalls() === 1, 'orig=' + b.origCalls());
  check('T6 no outbox created', outboxOf(b.store).length === 0);
  check('T6 no chip', chipCount(b.w) === 0);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T7 — EDIT MODE never queues (delegates, cosmetic only)
// ═══════════════════════════════════════════════════════════════════════════
(function T7() {
  const b = boot({ connected: false, desktopOnline: false, editing: true });
  type(b.w, 'edited text');
  b.w.sendMsg();
  check('T7 edit delegates to original', b.origCalls() === 1, 'orig=' + b.origCalls());
  check('T7 edit not queued', outboxOf(b.store).length === 0);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T8 — pendingMedia never queues (blobs can't persist)
// ═══════════════════════════════════════════════════════════════════════════
(function T8() {
  const b = boot({ connected: false, desktopOnline: false, pendingMedia: true });
  type(b.w, 'with photo');
  b.w.sendMsg();
  check('T8 media delegates to original', b.origCalls() === 1, 'orig=' + b.origCalls());
  check('T8 media not queued', outboxOf(b.store).length === 0);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T9 — empty input is a no-op (no empty bubbles / phantom queue entries)
// ═══════════════════════════════════════════════════════════════════════════
(function T9() {
  const b = boot({ connected: false, desktopOnline: false });
  type(b.w, '   ');
  b.w.sendMsg();
  check('T9 blank input not queued', outboxOf(b.store).length === 0);
  check('T9 blank input falls through to original', b.origCalls() === 1, 'orig=' + b.origCalls());
})();

// ═══════════════════════════════════════════════════════════════════════════
// T10 — outbox cap enforced (bounded storage growth)
// ═══════════════════════════════════════════════════════════════════════════
(function T10() {
  const b = boot({ connected: false, desktopOnline: false });
  for (let i = 0; i < 55; i++) { type(b.w, 'msg' + i); b.w.sendMsg(); }
  const ob = outboxOf(b.store);
  check('T10 outbox capped at 50', ob.length === 50, 'len=' + ob.length);
  const first = ob[0] && ob[0].payload.text;
  const last = ob[ob.length - 1] && ob[ob.length - 1].payload.text;
  check('T10 oldest dropped, newest kept', last === 'msg54' && first === 'msg5', first + '..' + last);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T11 — reply-quote context preserved in the queued payload
// ═══════════════════════════════════════════════════════════════════════════
(function T11() {
  const b = boot({ connected: false, desktopOnline: false });
  const inp = b.w.document.getElementById('minput');
  inp.value = 'my reply';
  inp.dataset.replyTo = 'the original question';
  b.w.sendMsg();
  const ob = outboxOf(b.store);
  check('T11 reply context included',
        ob.length === 1 && ob[0].payload.text.indexOf('[Replying to: "the original question"]') === 0,
        ob[0] && ob[0].payload.text.slice(0, 40));
  check('T11 replyTo cleared from input', !inp.dataset.replyTo);
})();

// ═══════════════════════════════════════════════════════════════════════════
// T12 — double-load is idempotent (no double-wrapping)
// ═══════════════════════════════════════════════════════════════════════════
(function T12() {
  const b = boot({ connected: true, desktopOnline: true, wsOpen: true });
  b.w.eval(SRC); // second load, same page
  type(b.w, 'double load');
  b.w.sendMsg();
  check('T12 sendMsg wrapped once only', b.origCalls() === 1, 'orig=' + b.origCalls());
})();

console.log('\n──────────────────────────────');
console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
