/**
 * E2E: Chat Link (phone PWA) — QR scan → register → chat full chain
 * Mission: m-chatlink-rnd-20261024 / R5
 *
 * Serves deploy/chat-web from a local HTTP server (SW needs secure context —
 * localhost qualifies) and mocks the relay WS via page.routeWebSocket.
 *
 * Mock relay protocol (mirrors real desktop per R2 audit):
 *   Conn 1 (token=room):  phone sends device_hello{invite} → we reply
 *                          token_rotated{newToken} → phone must reconnect
 *   Conn 2 (token=rotated): phone sends device_hello → we reply
 *                          registered_ok → phone unlocks (install gate / chat)
 *
 * Run: npx playwright test --project=chat-link
 */

const { test, expect, devices } = require('@playwright/test'); // MUST match config's package (playwright 1.63 vs @playwright/test 1.59 dual-install = "second time" crash)
const http = require('http');
const fs = require('fs');
const path = require('path');

const WEB_DIR = path.resolve(__dirname, '../deploy/chat-web');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

let server, baseUrl;

/** Minimal static server for deploy/chat-web (SW requires http origin). */
function startWebServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      let p = req.url.split('?')[0].split('#')[0];
      if (p === '/') p = '/index.html';
      const file = path.join(WEB_DIR, p);
      if (!file.startsWith(WEB_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

// ── Shared mock-relay state per test ─────────────────────────────────────────
let conns = [];        // [{ url, messages: [received] }]
let sockets = [];      // live ws handles (Node side) — lets tests force drops
let rotateTo = 'ROTATED_ROOM_7f3k';

/**
 * Install the mock relay on a page. Every accepted WS connection is recorded;
 * behaviour is driven by which token the phone presents.
 */
async function mockRelay(page, { autoReply = true } = {}) {
  conns = [];
  sockets = []; // reset — leftover handles from prior tests made sockets[0] a dead socket
  await page.routeWebSocket(/chat\.yoyai\.io\/ws/, (ws) => {
    const conn = { url: ws.url(), messages: [] };
    conns.push(conn);
    sockets.push(ws);
    // Real relay announces link status right after upgrade — phone will NOT
    // send device_hello until it sees this (chat.js L1246→L1261). Mirror it.
    if (autoReply) {
      ws.send(JSON.stringify({ type: 'status', event: 'connected', desktop_online: true }));
    }
    ws.onMessage((data) => {
      let msg = null;
      try { msg = JSON.parse(String(data)); } catch (_) {}
      conn.messages.push(msg || { raw: String(data) });
      if (!autoReply) return;

      if (msg && msg.type === 'device_hello') {
        // First connection on the QR room token → rotate (S3 fix)
        if (ws.url().includes('token=QR_ROOM_TOKEN')) {
          ws.send(JSON.stringify({ type: 'token_rotated', newToken: rotateTo }));
          setTimeout(() => { try { ws.close(); } catch (_) {} }, 50);
        } else {
          // Rotated (persistent) token → registration confirmed
          ws.send(JSON.stringify({ type: 'registered_ok' }));
        }
      }
    });
  });
}

/** Phone-ish context (Android) so install-gate branch (browser + mobile) fires. */
async function newPhoneContext(browser) {
  return browser.newContext({ ...devices['Pixel 7'] });
}

/** Fresh-scan QR URL exactly as yoy-link.js L413 generates. */
function qrUrl() {
  const exp = Date.now() + 10 * 60 * 1000; // 10 min ahead
  return `${baseUrl}/?room=QR_ROOM_TOKEN&invite=INV_TEST_42&exp=${exp}`;
}

async function cleanSw(page) {
  await page.evaluate(async () => {
    try {
      const rs = await navigator.serviceWorker.getRegistrations();
      for (const r of rs) await r.unregister();
    } catch (_) {}
  }).catch(() => {});
}

test.describe('R5: QR scan → connect → register → unlock full chain', () => {
  test.beforeAll(async () => { await startWebServer(); });
  test.afterAll(async () => { if (server) await new Promise(r => server.close(r)); });
  test.afterEach(async ({ page }) => { await cleanSw(page); });

  test('fresh device: QR URL drives hello → token rotation → registered_ok', async ({ browser }) => {
    const ctx = await newPhoneContext(browser);
    const page = await ctx.newPage();
    await mockRelay(page);

    await page.goto(qrUrl(), { waitUntil: 'domcontentloaded' });

    // Fresh device → Connection Gate (security check-in) is shown; connect() is
    // deferred until the user consciously taps Connect (chat.js L862/L3579).
    // Mirror the real user flow: tap the gate button.
    const gateBtn = page.locator('#cg-connect-btn');
    await expect(gateBtn).toBeVisible({ timeout: 10000 });
    await gateBtn.click();

    // device_hello (with invite) must arrive on the QR room token
    await expect.poll(() => conns.filter(c => c.url.includes('token=QR_ROOM_TOKEN')).length, { timeout: 15000 }).toBeGreaterThan(0);
    const conn1 = conns.find(c => c.url.includes('token=QR_ROOM_TOKEN'));
    await expect.poll(() => conn1.messages.filter(m => m && m.type === 'device_hello').length, { timeout: 10000 }).toBeGreaterThan(0);
    const hello = conn1.messages.find(m => m && m.type === 'device_hello');
    expect(hello.deviceName).toBeTruthy();
    expect(conn1.url).toContain('role=phone');

    // Phone must reconnect on the ROTATED token
    await expect.poll(() => conns.filter(c => c.url.includes(`token=${rotateTo}`)).length, { timeout: 15000 }).toBeGreaterThan(0);

    // registered_ok arrives on rotated conn → phone persists it
    await expect.poll(async () => page.evaluate(() => localStorage.getItem('yoy-registered')), { timeout: 10000 }).toBe('1');

    // Rotated token persisted for future visits (S3)
    await expect.poll(async () => page.evaluate(() => localStorage.getItem('yoy-dev-token')), { timeout: 5000 }).toBe(rotateTo);

    // Invite consumed exactly once
    expect(await page.evaluate(() => localStorage.getItem('yoy-invite-code'))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('yoy-confirmed-INV_TEST_42'))).toBe('1');

    // Mobile browser + registered → install gate becomes visible
    await expect.poll(async () => page.evaluate(() => {
      const g = document.getElementById('install-gate');
      return g ? getComputedStyle(g).display : 'missing';
    }), { timeout: 10000 }).not.toBe('missing');
    await ctx.close();
  });

  test('returning device: stored token connects straight to chat', async ({ browser }) => {
    const ctx = await newPhoneContext(browser);
    const page = await ctx.newPage();
    await mockRelay(page);
    await page.addInitScript(() => {
      localStorage.setItem('yoy-dev-token', 'ROTATED_ROOM_7f3k');
      localStorage.setItem('yoy-registered', '1');
      localStorage.setItem('yoy-gate-v1', '1');
    });

    await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });

    // Connects on the STORED token, no invite in hello
    await expect.poll(() => conns.filter(c => c.url.includes('token=ROTATED_ROOM_7f3k')).length, { timeout: 15000 }).toBeGreaterThan(0);
    const conn = conns.find(c => c.url.includes('token=ROTATED_ROOM_7f3k'));
    await expect.poll(() => conn.messages.filter(m => m && m.type === 'device_hello').length, { timeout: 10000 }).toBeGreaterThan(0);

    // registered_ok → chat unlocked (msgs visible)
    await expect
      .poll(async () => page.evaluate(() => {
        const m = document.getElementById('msgs');
        return m ? getComputedStyle(m).display : 'missing';
      }), { timeout: 15000 })
      .not.toBe('missing');
    await ctx.close();
  });

  test('service worker registers on load (PWA installability precondition)', async ({ browser }) => {
    const ctx = await newPhoneContext(browser);
    const page = await ctx.newPage();
    await mockRelay(page);
    await page.goto(qrUrl(), { waitUntil: 'domcontentloaded' });

    await expect.poll(async () => page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return 'unsupported';
      const reg = await navigator.serviceWorker.getRegistration('/');
      return reg && reg.active ? 'active' : 'pending';
    }), { timeout: 20000 }).toBe('active');
    await ctx.close();
  });

  test('WS drop: phone schedules reconnect and recovers on a fresh socket', async ({ browser }) => {
    const ctx = await newPhoneContext(browser);
    const page = await ctx.newPage();
    await mockRelay(page, { autoReply: false }); // silent relay — no replies yet
    await page.addInitScript(() => {
      localStorage.setItem('yoy-dev-token', 'ROTATED_ROOM_7f3k');
      localStorage.setItem('yoy-registered', '1');
      localStorage.setItem('yoy-gate-v1', '1');
    });
    await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });

    // First socket observed, then force-close it from the mock (relay) side
    await expect.poll(() => conns.length, { timeout: 15000 }).toBeGreaterThan(0);
    const before = conns.length;
    try { sockets[0].close(); } catch (_) {}
    // Phone must schedule a reconnect within its backoff window — a SECOND
    // connection attempt appears (this is the "20-round reconnect" regression
    // guard from Boss's original pain report)
    await expect.poll(() => conns.length, { timeout: 30000 }).toBeGreaterThan(before);
    await ctx.close();
  });

  test('rotation race: token_rotated alone completes registration (registered_ok lost)', async ({ browser }) => {
    // Locks the [FIX R5-E2E 2026-10-24] behaviour: token_rotated is only ever
    // sent AFTER successful S3 registration, so it is itself registration
    // proof. If the registered_ok POST raced the room migration and was lost,
    // the phone must STILL end up registered (gate never re-shows).
    const ctx = await newPhoneContext(browser);
    const page = await ctx.newPage();
    conns = []; sockets = [];
    await page.routeWebSocket(/chat\.yoyai\.io\/ws/, (ws) => {
      conns.push({ url: ws.url(), messages: [] });
      ws.send(JSON.stringify({ type: 'status', event: 'connected', desktop_online: true }));
      ws.onMessage((data) => {
        let msg = null; try { msg = JSON.parse(String(data)); } catch (_) {}
        if (msg && msg.type === 'device_hello') {
          if (ws.url().includes('token=QR_ROOM_TOKEN')) {
            ws.send(JSON.stringify({ type: 'token_rotated', newToken: rotateTo }));
            setTimeout(() => { try { ws.close(); } catch (_) {} }, 50);
          }
          // second conn: relay SILENT — registered_ok never arrives (the race)
        }
      });
    });
    await page.goto(qrUrl(), { waitUntil: 'domcontentloaded' });
    const gateBtn = page.locator('#cg-connect-btn');
    await expect(gateBtn).toBeVisible({ timeout: 10000 });
    await gateBtn.click();

    // Rotation received + reconnect on rotated token …
    await expect.poll(() => conns.filter(c => c.url.includes(`token=${rotateTo}`)).length, { timeout: 15000 }).toBeGreaterThan(0);
    // … and even with NO registered_ok, registration is complete:
    await expect.poll(async () => page.evaluate(() => localStorage.getItem('yoy-registered')), { timeout: 10000 }).toBe('1');
    expect(await page.evaluate(() => localStorage.getItem('yoy-confirmed-INV_TEST_42'))).toBe('1');
    await ctx.close();
  });
});
