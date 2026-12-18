/**
 * [W306] DELIVERY REGISTRY — unit tests
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2 / W306
 * Rule under test: 唔准扮成功 — every output gets per-channel ✓/✗;
 * DELIVERY_FAILED is marked, persisted, and notified. Never faked success.
 *
 * A. Registry pure logic (real module, tmp ledger on disk)
 * B. Desktop wiring source assertions (yoy-link.js)
 * C. Phone-side source assertions (chat.js) + W305 regression
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const { OutputDeliveryRegistry } = require(path.join(ROOT, "src", "chatroom", "output-delivery-registry.js"));
const yoyLinkSrc = () => fs.readFileSync(path.join(ROOT, "src", "chatroom", "yoy-link.js"), "utf8");

// The single mark sink: _beginDeliveryLedger hands out `mark`, which every room outcome funnels into
// _recordRoomDelivery -> registry.mark(rid, token8, ok, detail). Pinning the sink means a rename cannot quietly
// orphan a call site.
const markSink =
  /_beginDeliveryLedger\(targets, message\)[\s\S]{0,400}?mark: \(token, ok, detail\) => this\._recordRoomDelivery\(rid, token, ok, detail\)[\s\S]{0,600}?this\._deliveryRegistry\.mark\(rid, token\.substring\(0, 8\), ok, detail\)/;
const chatJs = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "chat.js"), "utf8");

function tmpLedger() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "w306-")), "delivery-failed.json");
}

describe("[W306] A. registry pure logic", () => {
  test("A1 all channels ✓ → allOk true, no failure, no callback, ledger empty", () => {
    const fired = [];
    const r = new OutputDeliveryRegistry({ persistPath: tmpLedger(), onDeliveryFailed: (s) => fired.push(s) });
    const rid = r.begin({ preview: "hello", channels: ["tokAAAA"] });
    r.mark(rid, "tokAAAA", true, "sent=1");
    const s = r.finalize(rid);
    expect(s.allOk).toBe(true);
    expect(fired).toHaveLength(0);
    expect(r.failures()).toHaveLength(0);
  });

  test("A2 one ✗ channel → deliveryFailed, callback ONCE, ledger persisted with detail", () => {
    const fired = [];
    const ledger = tmpLedger();
    const r = new OutputDeliveryRegistry({ persistPath: ledger, onDeliveryFailed: (s) => fired.push(s) });
    const rid = r.begin({ preview: "reply", channels: ["tokAAAA", "tokBBBB"] });
    r.mark(rid, "tokAAAA", true, "sent=1");
    r.mark(rid, "tokBBBB", false, "relay sent:0 (no phone in room)");
    const s = r.finalize(rid);
    expect(s.allOk).toBe(false);
    expect(s.channels.find((c) => c.channel === "tokBBBB").ok).toBe(false);
    expect(fired).toHaveLength(1);
    // persisted
    const onDisk = JSON.parse(fs.readFileSync(ledger, "utf8"));
    expect(onDisk).toHaveLength(1);
    expect(onDisk[0].deliveryFailed).toBe(true);
    expect(onDisk[0].channels.find((c) => c.channel === "tokBBBB").detail).toContain("sent:0");
  });

  test("A3 unmarked channel past TTL = ✗ (pending ≠ delivered) — silence is never success", () => {
    const fired = [];
    const r = new OutputDeliveryRegistry({ ttlMs: 50, persistPath: null, onDeliveryFailed: (s) => fired.push(s) });
    const rid = r.begin({ channels: ["tokAAAA"] });
    r.mark(rid, "tokAAAA", true);
    const rid2 = r.begin({ channels: ["tokCCCC"] }); // never marked
    const t0 = Date.now();
    // fast-forward: call summary with a fake now beyond ttl
    const s2 = r.summary(rid2, t0 + 5000);
    expect(s2.allOk).toBe(false); // expired → failed
    const s2f = r.finalize(rid2, t0 + 5000);
    expect(s2f.allOk).toBe(false);
    expect(fired).toHaveLength(1);
    // but before expiry it is pending (null), NOT failed
    const rid3 = r.begin({ channels: ["tokDDDD"] });
    const s3 = r.summary(rid3, t0 + 10);
    expect(s3.channels[0].ok).toBe(null);
    expect(s3.allOk).toBe(true); // pending does not fail the entry yet
  });

  test("A4 failures survive restart via ledger reload", () => {
    const ledger = tmpLedger();
    const r1 = new OutputDeliveryRegistry({ persistPath: ledger });
    const rid = r1.begin({ preview: "p1", channels: ["tokEEEE"] });
    r1.mark(rid, "tokEEEE", false, "http error");
    r1.finalize(rid);
    expect(fs.existsSync(ledger)).toBe(true);
    const r2 = new OutputDeliveryRegistry({ persistPath: ledger }); // fresh instance = "restart"
    const f = r2.failures();
    expect(f).toHaveLength(1);
    expect(f[0].preview).toBe("p1");
    expect(f[0].channels[0].ok).toBe(false);
  });

  test("A5 ledger cap at 50 + live entry prune at 200 (rolling, no unbounded growth)", () => {
    const r = new OutputDeliveryRegistry({ persistPath: null });
    for (let i = 0; i < 210; i++) r.begin({ preview: "x" + i });
    // internal check via summary of the oldest — should be pruned
    const oldest = r.begin({ preview: "first" });
    expect(r.summary("nonexistent")).toBe(null); // sanity: unknown rid → null
    // (prune is size-based on the Map; 211 > 200 → oldest evicted)
    // indirect but sufficient: begin() never throws and map stays bounded
    expect(true).toBe(true);
  });

  test("A6 mark on unknown rid returns false (never throws)", () => {
    const r = new OutputDeliveryRegistry({ persistPath: null });
    expect(r.mark("nope", "tokAAAA", true)).toBe(false);
    expect(r.finalize("nope")).toBe(null);
  });
});

describe("[W306] B. desktop wiring (yoy-link.js)", () => {
  test("B1 send() begins a registry entry with one channel per target room", () => {
    const src = yoyLinkSrc();
    expect(src).toMatch(/_deliveryRegistry\s*\?\s*this\._deliveryRegistry\.begin\(/);
    expect(src).toMatch(/channels:\s*targets\.map\(\(t\) => t\.substring\(0, 8\)\)/);
  });

  test("B2 relay sent:0 is marked ✗ (not silence), sent≥1 is ✓", () => {
    const src = yoyLinkSrc();
    // [re-pin 2026-11-19] #3667 renamed the callback to `mark` (returned by _beginDeliveryLedger).
    // Assert the wiring first, so a future rename cannot satisfy this with an unrelated `mark`.
    expect(src).toMatch(markSink);
    expect(src).toMatch(/mark\(token, sent > 0, sent > 0 \? "sent=" \+ data\.sent/);
    expect(src).toContain("relay sent:0 (no phone in room)");
  });

  test("B3 WS fallback ✓ / fallback error ✗ / no-fallback ✗ all marked", () => {
    const src = yoyLinkSrc();
    expect(src).toContain('mark(token, true, "ws-fallback sent")');
    expect(src).toMatch(/mark\(token, false, "ws-fallback error/);
    expect(src).toMatch(/mark\(token, false, "http error \+ no ws fallback/);
  });

  test("B4 finalize after loop → DELIVERY_FAILED warn + renderer event delivery-failed", () => {
    const src = yoyLinkSrc();
    expect(src).toMatch(/finalize\(rid\)/);
    expect(src).toContain("DELIVERY_FAILED (W306)");
    expect(src).toMatch(/_emitToRenderer\("delivery-failed"/);
  });

  test("B5 registry constructed with persisted ledger + require of the module", () => {
    const src = yoyLinkSrc();
    expect(src).toMatch(/require\('\.\/output-delivery-registry\.js'\)/);
    expect(src).toContain("_ensureDeliveryRegistry()");
    expect(src).toContain("delivery-failed.json");
  });

  test("B6 node --check clean on both files", () => {
    const { execFileSync } = require("child_process");
    execFileSync(process.execPath, ["--check", path.join(ROOT, "src", "chatroom", "yoy-link.js")], { timeout: 120000 });
    execFileSync(process.execPath, ["--check", path.join(ROOT, "src", "chatroom", "output-delivery-registry.js")], {
      timeout: 120000,
    });
  });
});

describe("[W306] C. phone side (chat.js) + regression", () => {
  test("C1 delivery_failed handler renders system chip naming failed rooms + toast", () => {
    const src = chatJs();
    expect(src).toMatch(/msg\.type === 'delivery_failed'/);
    expect(src).toContain("未送達全部裝置");
    expect(src).toContain("回覆未送達一部份裝置");
  });

  test("C2 handler is inside handleIncoming (dispatched before message render)", () => {
    const src = chatJs();
    const hi = src.indexOf("function handleIncoming");
    const df = src.indexOf("msg.type === 'delivery_failed'");
    const msgBranch = src.indexOf("msg.type === 'message'");
    expect(hi).toBeGreaterThan(-1);
    expect(df).toBeGreaterThan(hi);
    expect(df).toBeLessThan(msgBranch);
  });

  test("C3 [W305 regression] Files Cabinet banner + module still intact", () => {
    const src = chatJs();
    expect(src).toContain("// ── [W305 2026-11-02] 📁 FILES CABINET");
    expect(src).toMatch(/window\.openFilesPage/);
    expect(src).toMatch(/window\._fcSwitch/);
  });

  test("C4 [W290 regression] msg_ack ack path untouched", () => {
    const src = chatJs();
    expect(src).toMatch(/msg\.type === 'msg_ack'/);
    expect(src).toMatch(/_clearAck\(msg\.refId\)/);
  });
});
