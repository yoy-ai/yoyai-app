#!/usr/bin/env node
/**
 * backfill-facts.cjs — Retroactive fact extraction for ALL HQ agents.
 *
 * WHY: The fact-extraction pipeline was broken from Jul 20 (string vs turns
 * interface mismatch) until the 2026-08-30 fix (commit 06682a7b). Worse,
 * Brian never had ANY facts extracted, and DavidParker only has Jul 5-6.
 * This script replays every historical conversation day through the fixed
 * SessionSummarizer so every HQ agent gets complete memory coverage.
 *
 * HOW IT WORKS:
 *   1. Scans {dataDir}/dci-corpus/*.jsonl (active + dated archives + heritage)
 *   2. Groups records by (channel, date) — record format {date, user, assistant}
 *      is already the exact turn shape the summarizer expects
 *   3. Skips days where {channel}-{date}.topic.json already exists
 *      → idempotent, resume-safe, never overwrites existing facts
 *   4. Calls SessionSummarizer.summarize() which writes
 *      {channel}-{date}.topic.json + {channel}-{date}.facts.json
 *   5. FactIndex picks everything up automatically on next app boot
 *
 * USAGE:
 *   node scripts/backfill-facts.cjs                    # DRY RUN (default, zero API calls)
 *   npx electron scripts/backfill-facts.cjs --execute  # real run (needs Electron for safeStorage key decrypt)
 *   node scripts/backfill-facts.cjs --execute --agents=Brian --limit=5
 *   npx electron scripts/backfill-facts.cjs --execute --force  # re-extract even existing days
 *
 * Provider selection mirrors production (internal-provider-router):
 * cheapest LLM first (glm-4-flash is FREE on z.ai standard API).
 */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const HOME = os.homedir();

// ─── HQ agents to backfill ────────────────────────────────────────────────
const ALL_AGENTS = {
  DavidParker: path.join(HOME, 'YOY', 'DavidParker'),
  Brian: path.join(HOME, 'YOY', 'Brian'),
};

// Channel prefixes found in corpus filenames (heritage archives included)
const KNOWN_CHANNELS = ['desktop', 'telegram', 'yoy-link', 'brian_archive', 'benchmark'];

const MAX_TURNS_PER_DAY = 40;   // cap prompt size; summarizer truncates to 600 chars/field anyway
const RATE_LIMIT_MS = 600;      // be polite to the API
const MAX_RETRIES = 2;

// ─── CLI args ─────────────────────────────────────────────────────────────
function parseArgs() {
  const args = { execute: false, force: false, limit: 0, agents: null, channels: null, model: null };
  for (const a of process.argv.slice(2)) {
    const [k, v] = a.replace(/^--/, '').split('=');
    if (k === 'execute') args.execute = true;
    else if (k === 'force') args.force = true;
    else if (k === 'limit') args.limit = parseInt(v, 10) || 0;
    else if (k === 'agents') args.agents = v.split(',').map(s => s.trim());
    else if (k === 'channels') args.channels = v.split(',').map(s => s.trim());
    else if (k === 'model') args.model = v;
  }
  return args;
}

// ─── Corpus scanning ──────────────────────────────────────────────────────
function channelFromFilename(filename) {
  // desktop.jsonl → "desktop"; desktop_2026-04-19.jsonl → "desktop";
  // brian_archive_2026-03-28.jsonl → "brian_archive"; telegram.jsonl → "telegram"
  for (const ch of KNOWN_CHANNELS) {
    if (filename === `${ch}.jsonl` || filename.startsWith(`${ch}_2`) || filename.startsWith(`${ch}.`)) return ch;
  }
  return null;
}

function recordDate(rec) {
  return rec.date || (rec.timestamp || '').slice(0, 10) || null;
}

function recordHash(rec) {
  return `${rec.timestamp || ''}|${(rec.user || '').slice(0, 120)}`;
}

/**
 * Scan an agent's corpus and group every record by (channel, date).
 * Dedupes identical records appearing in both archive and active files.
 */
async function collectDays(agentDir) {
  const corpusDir = path.join(agentDir, 'dci-corpus');
  let files = [];
  try { files = await fsp.readdir(corpusDir); } catch { return []; }

  // channel → date → { records: Map(hash→rec) }
  const grouped = new Map();

  for (const f of files) {
    if (!f.endsWith('.jsonl') || f.includes('.bak')) continue;
    const channel = channelFromFilename(f);
    if (!channel) continue;

    const content = await fsp.readFile(path.join(corpusDir, f), 'utf8').catch(() => '');
    for (const line of content.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let rec;
      try { rec = JSON.parse(t); } catch { continue; }
      const date = recordDate(rec);
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      if (!rec.user && !rec.assistant) continue;

      if (!grouped.has(channel)) grouped.set(channel, new Map());
      const days = grouped.get(channel);
      if (!days.has(date)) days.set(date, new Map());
      days.get(date).set(recordHash(rec), rec);
    }
  }

  // Flatten to day list with existence check for prior coverage
  const days = [];
  for (const [channel, dayMap] of grouped) {
    for (const [date, recMap] of dayMap) {
      const sessionId = `${channel}-${date}`;
      const cardPath = path.join(corpusDir, `${sessionId}.topic.json`);
      const hasCard = fs.existsSync(cardPath);
      days.push({
        channel, date, sessionId,
        records: Array.from(recMap.values()),
        existing: hasCard,
      });
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  return days;
}

// ─── Provider resolution (mirrors internal-provider-router precedence) ────
async function resolveProvider(agentDir, overrideModel) {
  const cfgPath = path.join(agentDir, 'system', 'config.json');
  let apiKeys = [];
  try {
    const cfg = JSON.parse(await fsp.readFile(cfgPath, 'utf8'));
    apiKeys = cfg.apiKeys || [];
  } catch { /* no config */ }

  // Decrypt if needed — only possible under Electron with matching Keychain identity.
  // (Agent configs were encrypted by the packaged app; npx-electron runs cannot decrypt.)
  let electronSafeStorage = null;
  try { electronSafeStorage = require('electron').safeStorage; } catch { /* plain node */ }
  if (electronSafeStorage?.isEncryptionAvailable?.()) {
    apiKeys = apiKeys.map(k => {
      if (k._encrypted && k.key) {
        try { k.key = electronSafeStorage.decryptString(Buffer.from(k.key, 'base64')); }
        catch { /* leave encrypted — will be skipped */ }
      }
      return k;
    });
  }

  // Fallback: Benchmark config keeps a PLAINTEXT openai key (never encrypted)
  // Used only for offline jobs like this backfill.
  if (!apiKeys.some(k => k.key && !k.key.startsWith('djEw'))) {
    try {
      const bench = JSON.parse(await fsp.readFile(path.join(HOME, 'YOY', 'Benchmark', 'config.json'), 'utf8'));
      const plain = (bench.apiKeys || []).filter(k => k.key && !k._encrypted);
      if (plain.length) apiKeys = apiKeys.concat(plain);
    } catch { /* no benchmark config */ }
  }

  // Find first usable OpenAI-compatible key. Preference order mirrors production:
  // primary (first key) first, then rest.
  const ENDPOINTS = {
    'zai': { baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4-flash', coding: { baseUrl: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.1' } },
    'zai-coding': { baseUrl: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.1' },
    'deepseek': { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    'openai': { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    'groq': { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant' },
    'mistral': { baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
    'google': { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
    'qwen': { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-turbo' },
  };

  for (const entry of apiKeys) {
    const key = typeof entry.key === 'string' ? entry.key : '';
    const prov = String(entry.provider || '').toLowerCase().trim();
    const def = ENDPOINTS[prov];
    if (!def || !key || key.startsWith('djEw')) continue; // djEw… = still encrypted
    return {
      apiKey: key,
      baseUrl: def.baseUrl,
      model: overrideModel || def.model,
      provider: prov,
    };
  }
  return null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ─── Main ─────────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs();
  const agents = {};
  for (const [name, dir] of Object.entries(ALL_AGENTS)) {
    if (args.agents && !args.agents.includes(name)) continue;
    agents[name] = dir;
  }

  console.log(`\n${'═'.repeat(72)}`);
  console.log(`  YOY FACT BACKFILL — ${args.execute ? 'EXECUTE' : 'DRY RUN (no API calls)'}${args.force ? ' + FORCE' : ''}`);
  console.log(`${'═'.repeat(72)}\n`);

  // Phase 1: collect plan
  const plan = [];
  for (const [name, dir] of Object.entries(agents)) {
    if (!fs.existsSync(dir)) { console.log(`  [skip] ${name}: no data dir`); continue; }
    const days = await collectDays(dir);
    plan.push({ agent: name, dir, days });
  }

  // Phase 2: print plan
  let totalNew = 0, totalExisting = 0, totalRecords = 0;
  for (const p of plan) {
    const pending = p.days.filter(d => !d.existing || args.force);
    const existing = p.days.filter(d => d.existing && !args.force).length;
    totalNew += pending.length; totalExisting += existing;
    totalRecords += p.days.reduce((s, d) => s + d.records.length, 0);
    console.log(`  ${p.agent}:`);
    console.log(`    corpus days: ${p.days.length}  (records: ${p.days.reduce((s, d) => s + d.records.length, 0)})`);
    console.log(`    already extracted: ${existing}  →  TO ${args.force ? 'RE-EXTRACT' : 'EXTRACT'}: ${pending.length}`);
    if (p.days.length) {
      console.log(`    date range: ${p.days[0].date} → ${p.days[p.days.length - 1].date}`);
      const byCh = {};
      for (const d of pending) { byCh[d.channel] = (byCh[d.channel] || 0) + 1; }
      console.log(`    pending by channel: ${Object.entries(byCh).map(([c, n]) => `${c}=${n}`).join(', ')}`);
    }
    console.log('');
  }
  console.log(`  TOTAL: ${totalNew} days to extract, ${totalExisting} already done, ${totalRecords} records scanned\n`);

  if (!args.execute) {
    console.log(`  DRY RUN complete. To execute:\n`);
    console.log(`    cd ~/YOY/source && npx electron scripts/backfill-facts.cjs --execute\n`);
    return;
  }

  // Phase 3: execute
  const { SessionSummarizer } = require(path.join(__dirname, '..', 'src', 'memory-dci-pure', 'summarizer.js'));

  const results = [];
  let processed = 0;

  for (const p of plan) {
    // Provider per agent (each agent has its own keys)
    const provider = await resolveProvider(p.dir, args.model);
    if (!provider) {
      console.log(`  [ERROR] ${p.agent}: no decryptable API key found. Run under Electron (npx electron …) or add a plaintext key.`);
      results.push({ agent: p.agent, ok: 0, fail: p.days.length, error: 'no provider' });
      continue;
    }
    console.log(`  ${p.agent} using ${provider.provider} / ${provider.model}`);

    const summarizer = new SessionSummarizer({
      dataDir: p.dir,
      apiKey: provider.apiKey,
      model: provider.model,
      baseUrl: provider.baseUrl,
    });
    await summarizer.loadCache();

    const pending = p.days.filter(d => !d.existing || args.force);
    let ok = 0, fail = 0;

    for (const day of pending) {
      if (args.limit && processed >= args.limit) break;
      // summarizer cache check is our idempotency gate — force mode clears it
      if (args.force) { try { summarizer._cache.delete(day.sessionId); } catch {} }

      const turns = day.records.slice(0, MAX_TURNS_PER_DAY)
        .map(r => ({ user: r.user || '', assistant: r.assistant || '', date: r.date }));

      let card = null;
      for (let attempt = 0; attempt <= MAX_RETRIES && !card; attempt++) {
        if (attempt) await sleep(1500 * attempt);
        try { card = await summarizer.summarize(day.sessionId, turns); }
        catch (e) { console.log(`    [retry ${attempt}] ${day.sessionId}: ${e.message}`); }
      }

      processed++;
      if (card) {
        ok++;
        console.log(`    ✓ ${day.sessionId} — "${(card.topic || '').slice(0, 48)}" | ${card.facts?.length || 0} facts`);
      } else {
        fail++;
        console.log(`    ✗ ${day.sessionId} — FAILED after ${MAX_RETRIES + 1} attempts`);
      }
      await sleep(RATE_LIMIT_MS);
    }
    results.push({ agent: p.agent, ok, fail, error: null });
    console.log('');
    if (args.limit && processed >= args.limit) { console.log(`  --limit=${args.limit} reached — stopping.\n`); break; }
  }

  // Phase 4: summary
  console.log(`${'═'.repeat(72)}`);
  console.log(`  BACKFILL SUMMARY`);
  console.log(`${'═'.repeat(72)}`);
  for (const r of results) {
    console.log(`  ${r.agent}: ${r.ok} extracted, ${r.fail} failed${r.error ? ' (' + r.error + ')' : ''}`);
  }
  console.log(`\n  Facts files are live on disk. Agents index everything on next app boot.\n`);

  if (process.versions?.electron) { try { require('electron').app.quit(); } catch {} }
}

// Under Electron: safeStorage requires app ready — gate main() on whenReady.
// Plain node: run immediately.
if (process.versions?.electron) {
  try {
    const { app } = require('electron');
    if (app.isReady()) {
      main().catch(e => { console.error('FATAL:', e); try { app.quit(); } catch {} process.exit(1); });
    } else {
      app.whenReady().then(() => main()).catch(e => {
        console.error('FATAL (electron):', e);
        try { app.quit(); } catch {}
        process.exit(1);
      });
    }
  } catch (e) { console.error('FATAL:', e); process.exit(1); }
} else {
  main().catch(e => { console.error('FATAL:', e); process.exit(1); });
}
