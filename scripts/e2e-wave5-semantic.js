/**
 * Wave 5 E2E — semantic search + VIP instant push
 * Real modules, mock embedder (deterministic vectors), temp archive.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = "/Users/macmini1/YOY/source";
const { EmailSemantic } = require(SRC + "/src/email/email-semantic.js");
const { DigestEngine } = require(SRC + "/src/email/digest-engine.js");

// ── Deterministic mock embedder: hash-based 16-dim vectors ──
function mockVec(text) {
  const v = new Float32Array(16);
  const words = String(text).toLowerCase().split(/\s+/);
  for (const w of words) {
    let h = 0;
    for (let i = 0; i < w.length; i++) h = (h * 31 + w.charCodeAt(i)) >>> 0;
    v[h % 16] += 1;
  }
  let norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  for (let i = 0; i < 16; i++) v[i] /= norm;
  return v;
}
const mockEmbedder = {
  initialized: false,
  async initialize() { this.initialized = true; },
  async embedBatch(texts) { return texts.map(mockVec); },
};

// ── Fixture archive ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wave5-"));
const archiveDir = path.join(tmp, "archive");
fs.mkdirSync(archiveDir, { recursive: true });
const cacheDir = path.join(tmp, "semcache");
fs.mkdirSync(cacheDir, { recursive: true });

const EMAILS = [
  { id: "e1", subject: "Airport lounge T2 fitout milestone", from: "theo@ppg.com", to: ["andy@liteco.com.au"], snippet: "scaffolding removal scheduled airside escort", date: "2026-10-11T09:00:00Z", direction: "received" },
  { id: "e2", subject: "Invoice payment confirmation", from: "accounts@supplier.com", to: ["andy@liteco.com.au"], snippet: "payment received thank you", date: "2026-10-11T10:00:00Z", direction: "received" },
  { id: "e3", subject: "Kitchen equipment quote request", from: "jone.li@ecoflow.com", to: ["info@litecojoinery.com.au"], snippet: "Sydney office fitout refurbishment quote needed", date: "2026-10-10T08:00:00Z", direction: "received" },
  { id: "e4", subject: "Re: Airport project questions", from: "andy@liteco.com.au", to: ["theo@ppg.com"], snippet: "thanks confirmed", date: "2026-10-11T11:00:00Z", direction: "sent" },
  { id: "e5", subject: "Weekly newsletter specials", from: "news@marble-supply.com", to: ["andy@liteco.com.au"], snippet: "20 percent off stone this week", date: "2026-10-10T12:00:00Z", direction: "received" },
];
// multi-account subdir
const accDir = path.join(archiveDir, "joinery");
fs.mkdirSync(accDir, { recursive: true });
EMAILS.slice(0, 3).forEach((e, i) =>
  fs.writeFileSync(path.join(archiveDir, `msg${i}.json`), JSON.stringify(e)));
EMAILS.slice(3).forEach((e, i) =>
  fs.writeFileSync(path.join(accDir, `msg${i}.json`), JSON.stringify(e)));

// mock intelligence
const intel = { _emailArchiveDir: archiveDir };

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name); } };

(async () => {
  const sem = new EmailSemantic({ intelligence: intel, log: { info(){}, warn(){}, error(){} } });
  sem.setEmbedder(mockEmbedder);
  sem.setCacheDir(cacheDir);

  // T1: semantic search finds airport emails for airport query
  let r = await sem.search("airport lounge project");
  ok("T1 semantic returns results", r && r.success && r.emails.length > 0);
  ok("T1b airport email in top-3", r.emails.slice(0, 3).some(e => /airport|lounge|ppg/i.test(e.subject + e.from)));

  // T2: hybrid boost — exact keyword in subject outranks pure semantic
  r = await sem.search("kitchen equipment quote");
  ok("T2 keyword subject ranked first", r.emails[0] && /kitchen equipment/i.test(r.emails[0].subject || ""));

  // T3: account filter
  r = await sem.search("quote", { account: "joinery" });
  ok("T3 account filter — only joinery", r && r.emails.every(e => e.account === "joinery" || !e.account));

  // T4: short query → null (keyword path)
  r = await sem.search("a");
  ok("T4 short query returns null", r === null);

  // T5: cache persisted
  const cacheFile = path.join(cacheDir, "email-vectors.json");
  ok("T5 vector cache persisted", fs.existsSync(cacheFile));

  // T6: new instance loads from cache (fast path)
  const sem2 = new EmailSemantic({ intelligence: intel, log: { info(){}, warn(){}, error(){} } });
  sem2.setEmbedder(mockEmbedder);
  sem2.setCacheDir(cacheDir);
  r = await sem2.search("airport");
  ok("T6 cache reload works", r && r.emails.length > 0);

  // T7: circuit breaker — failing embedder
  const badSem = new EmailSemantic({ intelligence: intel, log: { info(){}, warn(){}, error(){} } });
  badSem.setEmbedder({ async initialize(){}, async embedBatch(){ throw new Error("boom"); } });
  badSem.setCacheDir(path.join(tmp, "cache2"));
  fs.mkdirSync(path.join(tmp, "cache2"), { recursive: true });
  await badSem.search("anything");
  await badSem.search("anything");
  await badSem.search("anything");
  r = await badSem.search("anything");
  ok("T7 circuit breaker returns null after 3 fails", r === null);

  // T8: VIP filter
  const vipHits = sem.filterVip(EMAILS, ["theo@ppg.com"]);
  ok("T8 VIP filter", vipHits.length === 1 && vipHits[0].from === "theo@ppg.com");

  // T9: VIP watcher — instant push on arrival
  let pushed = [];
  const cfgFile = path.join(tmp, "digest-cfg.json");
  let cfgStore = null;
  const de = new DigestEngine({
    emailIntelligence: { async getSmartSummary() { return { success: true, emails: EMAILS }; } },
    logger: { info(){}, warn(){}, error(){} },
    loadConfig: () => (cfgStore ? JSON.parse(JSON.stringify(cfgStore)) : {}),
    saveConfig: (s) => { cfgStore = s; fs.writeFileSync(cfgFile, JSON.stringify(s)); },
  });
  de.setVipWatcher(sem);
  de.setVipPush((txt) => pushed.push(txt));
  // configure settings with VIP + enabled
  const s = de.getSettings();
  s.enabled = true;
  s.vipSenders = ["theo@ppg.com"];
  de.saveSettings(s);
  await de._checkVipArrivals();
  ok("T9 VIP push fired", pushed.length === 1 && /theo/i.test(pushed[0]));
  ok("T9b sent VIP not pushed (direction=sent filtered)", !pushed.some(p => /andy@liteco/i.test(p)));
  // T10: dedup — second tick no re-push
  await de._checkVipArrivals();
  ok("T10 VIP dedup — no re-push", pushed.length === 1);

  // T11: semantic-first integration in email-intelligence
  const inst = require(SRC + "/src/email/email-intelligence.js"); // singleton export
  inst._emailArchiveDir = archiveDir;
  inst._ensureInit = () => {};
  inst.setSemanticSearchFn(async (q, o) => sem.search(q, o));
  r = await inst.searchEmails("airport lounge");
  ok("T11 searchEmails semantic-first", r && r.source === "semantic" && r.emails.length > 0);

  console.log(`\nRESULT: ${pass}/${pass + fail} ${fail === 0 ? "ALL-PASS" : "HAS-FAILURES"}`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error("E2E crash:", e); process.exit(1); });
