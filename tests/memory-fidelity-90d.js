#!/usr/bin/env node
/**
 * Wave 2 Task 6 — 90-Day Memory Fidelity Test
 *
 * PART A: PRODUCTION DATA AUDIT — real daily-logs across 90 days for all agents
 *         (continuity, gap detection, format integrity, size sanity, backup)
 * PART B: PIPELINE FIDELITY — FactIndex round-trip in sandbox:
 *         load 90-day corpus, dedup/replace semantics, timeline order,
 *         date-range query, cross-"restart" persistence, search integrity
 * PART C: PRODUCTION FACTS HEALTH — real DavidParker corpus parse + coverage
 *
 * Run: node tests/memory-fidelity-90d.js
 * Exit 0 = all green. Non-zero = failures (report at end).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const { FactIndex } = require(path.join(ROOT, 'src/memory-dci-pure/fact-extractor.js'));
const AGENTS = {
  DavidParker: path.join(os.homedir(), 'YOY/DavidParker'),
  Brian: path.join(os.homedir(), 'YOY/Brian'),
};

let pass = 0, fail = 0, warn = 0;
const results = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; results.push(`✅ ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; results.push(`❌ ${name}${detail ? ' — ' + detail : ''}`); }
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
function warning(name, detail = '') {
  warn++;
  results.push(`⚠️  ${name}${detail ? ' — ' + detail : ''}`);
  console.log(`⚠️  ${name}${detail ? ' — ' + detail : ''}`);
}

// ============================================================
// PART A — 90-DAY DAILY LOG AUDIT (production data)
// ============================================================
function auditDailyLogs() {
  console.log('\n═══ PART A: 90-Day Daily Log Audit (production) ═══');
  const today = new Date('2026-08-30');
  const cutoff = new Date(today.getTime() - 90 * 86400000); // 2026-06-01

  for (const [agent, root] of Object.entries(AGENTS)) {
    console.log(`\n--- ${agent} ---`);
    const dir = path.join(root, 'profile/memories/daily');
    if (!fs.existsSync(dir)) { check(`${agent}: daily dir exists`, false, dir); continue; }
    const files = fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();

    // 1) Coverage in 90-day window
    const inWindow = files.filter(f => {
      const d = new Date(f.replace(/\.md$/, ''));
      return d >= cutoff && d <= today;
    });
    const expected = Math.floor((today - cutoff) / 86400000) + 1;
    const coverage = (inWindow.length / expected * 100).toFixed(1);
    if (inWindow.length === expected) {
      check(`${agent}: 90-day continuity PERFECT`, true, `${inWindow.length}/${expected} days`);
    } else {
      warning(`${agent}: gaps in 90-day window`, `${inWindow.length}/${expected} days (${coverage}%)`);
      const have = new Set(inWindow.map(f => f.replace(/\.md$/, '')));
      const gaps = [];
      for (let i = 0; i < expected; i++) {
        const d = new Date(cutoff.getTime() + i * 86400000).toISOString().slice(0, 10);
        if (!have.has(d)) gaps.push(d);
      }
      console.log(`   gaps: ${gaps.slice(0, 12).join(', ')}${gaps.length > 12 ? ` … (+${gaps.length - 12} more)` : ''}`);
    }
    // First-ever log predates window? (fidelity history)
    if (files.length > 0) {
      console.log(`   history: ${files[0]} → ${files[files.length - 1]} (${files.length} total files)`);
    }

    // 2) Format integrity
    let empty = 0, malformed = 0, tiny = 0;
    for (const f of inWindow) {
      const p = path.join(dir, f);
      const stat = fs.statSync(p);
      if (stat.size === 0) { empty++; continue; }
      if (stat.size < 50) tiny++;
      const body = fs.readFileSync(p, 'utf8');
      if (!/^#/m.test(body) && !/^- /m.test(body) && !/^\*/m.test(body) && !/^\d/m.test(body)) malformed++;
    }
    check(`${agent}: no empty files`, empty === 0, empty ? `${empty} empty` : 'all non-empty');
    check(`${agent}: no malformed files`, malformed === 0, malformed ? `${malformed} lack structure` : 'all structured');
    if (tiny > 0) warning(`${agent}: tiny files (<50B)`, `${tiny} files`);

    // 3) Size sanity
    const sizes = inWindow.map(f => fs.statSync(path.join(dir, f)).size);
    if (sizes.length) {
      const max = Math.max(...sizes);
      const median = sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)];
      check(`${agent}: no runaway size`, max < 5 * 1024 * 1024, `max ${(max / 1024).toFixed(1)}KB / median ${(median / 1024).toFixed(1)}KB`);
    }

    // 4) Backup awareness
    const backupDir = path.join(root, 'profile/memories/backups');
    if (fs.existsSync(backupDir)) {
      const backups = fs.readdirSync(backupDir).sort();
      if (backups.length > 0) {
        const latest = path.join(backupDir, backups[backups.length - 1]);
        const st = fs.statSync(latest);
        console.log(`   backup: latest ${backups[backups.length - 1]} (${(st.size / 1024).toFixed(0)}KB, ${st.mtime.toISOString().slice(0, 10)})`);
      }
    } else {
      warning(`${agent}: no backups dir`, 'daily logs unprotected against corruption');
    }
  }
}

// ============================================================
// PART B — FACT PIPELINE FIDELITY (sandbox round-trip)
// ============================================================
async function auditFactPipeline() {
  console.log('\n═══ PART B: Fact Pipeline Fidelity (sandbox) ═══');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-'));
  const corpus = path.join(tmp, 'dci-corpus');
  fs.mkdirSync(corpus, { recursive: true });

  const DAY = 86400000;
  const base = new Date('2026-06-01').getTime();
  const mkFact = (i) => ({
    subject: 'Andy',
    predicate: 'completed',
    object: `milestone task ${i}`,
    category: 'work_task',
    date: new Date(base + i * DAY).toISOString().slice(0, 10),
  });
  const allFacts = Array.from({ length: 90 }, (_, i) => mkFact(i));
  const desktopFacts = allFacts.filter((_, i) => i % 2 === 0); // 45
  const telegramFacts = allFacts.filter((_, i) => i % 2 === 1); // 45

  const writeSession = (ch, facts) =>
    fs.writeFileSync(path.join(corpus, `${ch}.facts.json`), JSON.stringify({ sessionId: ch, facts }, null, 2));
  writeSession('desktop', desktopFacts);
  writeSession('telegram', telegramFacts);

  // --- Stage 1: fresh boot loads all 90 facts ---
  const fi = new FactIndex(tmp);
  await fi.load();
  check('FactIndex: 90-day corpus loads in full', fi.count() === 90, `${fi.count()}/90 facts`);

  // --- Stage 2: timeline ordering (oldest → newest, no scrambling) ---
  const tl = fi.getTimeline();
  const sortedOk = tl.length === 90 && tl.every((f, i) => i === 0 || f.date >= tl[i - 1].date);
  check('FactIndex: timeline chronologically sorted', sortedOk, `${tl[0].date} → ${tl[tl.length - 1].date}`);

  // --- Stage 3: date-range query fidelity ---
  const june = fi.getDateRangeFacts('2026-06-01', '2026-06-30');
  check('FactIndex: date-range query exact', june.length === 30, `June → ${june.length}/30 facts`);
  const allInRange = june.every(f => f.date >= '2026-06-01' && f.date <= '2026-06-30');
  check('FactIndex: no out-of-range leakage', allInRange);

  // --- Stage 4: session replace semantics (no duplication on re-summarize) ---
  // Re-summarizing telegram with 2 new facts must REPLACE 45, not append → 47
  fi.addFacts('telegram', [mkFact(200), mkFact(201)], '2026-08-15');
  check('FactIndex: session replace (no dup on re-summarize)', fi.count() === 47, `45+45 → replace telegram(45) + 2 = ${fi.count()}`);
  // NOTE: addFacts is in-memory only — persistence is the summarizer's job
  // (writes *.facts.json). Verified below in Stage 5b.

  // --- Stage 5: cross-"restart" persistence (fresh instance, same disk) ---
  // Disk still holds the ORIGINAL 90 (addFacts didn't persist) — index reloads intact.
  const fi2 = new FactIndex(tmp);
  await fi2.load();
  check('FactIndex: second boot sees same facts', fi2.count() === 90, `${fi2.count()}/90 on disk`);
  const tl2 = fi2.getTimeline();
  const stillSorted = tl2.every((f, i) => i === 0 || f.date >= tl2[i - 1].date);
  check('FactIndex: timeline stable across restart', stillSorted, `${tl2.length} facts sorted`);

  // --- Stage 5b: summarizer-style write → fresh boot sees the update ---
  writeSession('telegram', [...telegramFacts, mkFact(200), mkFact(201)]);
  const fi3 = new FactIndex(tmp);
  await fi3.load();
  check('FactIndex: persisted update visible to next boot', fi3.count() === 92, `${fi3.count()}/92 (desktop 45 + telegram 47)`);
  const tgFacts = fi3.getSessionFacts('telegram');
  const dupFacts = tgFacts.filter(f => f.object === 'milestone task 1');
  check('FactIndex: no duplicate facts after rewrite', dupFacts.length === 1, `telegram session: ${tgFacts.length} facts, dup task-1: ${dupFacts.length}`);
  const fiSearch = fi3;

  // --- Stage 6: search integrity across 90-day span ---
  const hits = fiSearch.search('milestone task 45');
  check('FactIndex: search finds late-window fact', hits.length >= 1, `q="milestone task 45" → ${hits.length} hits`);
  const oldHits = fiSearch.search('task 3');
  check('FactIndex: search finds early-window fact', oldHits.length >= 1, `q="task 3" → ${oldHits.length} hits`);

  // --- Stage 7: entity/category indexes survive ---
  const andy = fiSearch.getEntityFacts('Andy');
  check('FactIndex: entity index intact', andy.length === 92, `${andy.length}/92 for entity "Andy"`);
  const work = fiSearch.getCategoryFacts('work_task');
  check('FactIndex: category index intact', work.length === 92, `${work.length}/92 in work_task`);

  // cleanup
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
}

// ============================================================
// PART C — PRODUCTION FACTS HEALTH
// ============================================================
async function auditProductionFacts() {
  console.log('\n═══ PART C: Production Facts Health ═══');

  // DavidParker real corpus
  const dpRoot = AGENTS.DavidParker;
  const fi = new FactIndex(dpRoot);
  await fi.load();
  const n = fi.count();
  if (n > 0) {
    check('prod facts: DavidParker corpus loads', true, `${n} facts`);
    const tl = fi.getTimeline();
    console.log(`   timeline: ${tl[0]?.date} → ${tl[tl.length - 1]?.date}`);
    // fidelity concern: facts date range vs daily-log range (05-08 → 08-29)
    const spanDays = tl.length ? Math.round((new Date(tl[tl.length - 1].date) - new Date(tl[0].date)) / 86400000) : 0;
    if (spanDays < 60) {
      warning('prod facts: coverage narrower than daily logs', `facts span ${spanDays}d vs daily logs 113d — extraction gaps likely`);
    } else {
      check('prod facts: coverage ≥60d', true, `${spanDays}d span`);
    }
  } else {
    warning('prod facts: DavidParker corpus empty', 'fact extraction pipeline may be stalled');
  }

  // Brian — known gap from inventory (no *.facts.json)
  const brianCorpus = path.join(AGENTS.Brian, 'dci-corpus');
  const brianFacts = fs.existsSync(brianCorpus)
    ? fs.readdirSync(brianCorpus).filter(f => f.endsWith('.facts.json'))
    : [];
  if (brianFacts.length === 0) {
    warning('prod facts: Brian has ZERO facts files', '90 daily logs exist but fact extraction never ran for Brian');
  } else {
    check('prod facts: Brian corpus present', true, `${brianFacts.length} session files`);
  }
}

// ============================================================
(async () => {
  auditDailyLogs();
  await auditFactPipeline();
  await auditProductionFacts();

  console.log('\n══════════════════════════════════════');
  console.log(`RESULT: ${pass} pass / ${fail} fail / ${warn} warn`);
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => { console.error('FATAL:', e); process.exit(2); });
