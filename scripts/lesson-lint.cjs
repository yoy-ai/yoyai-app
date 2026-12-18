#!/usr/bin/env node
/**
 * lesson-lint.cjs — DNA lesson quality grader (dry-run by default)
 *
 * Grades every lesson in resources/yoy-dna/lessons/*.md against measurable
 * criteria and emits a per-lesson verdict + whole-pack histogram.
 *
 * DEFAULT IS READ-ONLY. It never writes, moves, or deletes a lesson unless
 * --apply-quarantine is passed AND --out-dir is given.
 *
 * Usage:
 *   node scripts/lesson-lint.cjs                     # dry-run, summary only
 *   node scripts/lesson-lint.cjs --json out.json     # dry-run + machine data
 *   node scripts/lesson-lint.cjs --verbose           # per-lesson lines
 *   node scripts/lesson-lint.cjs --sample 30         # show worst 30
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const hygiene = require("./release-hygiene-rules.cjs"); // 2026-12-07 Alex->Mac R1: nothing private ships

const REPO = path.resolve(__dirname, "..");
const LESSONS = path.join(REPO, "resources/yoy-dna/lessons");

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

// ── Signal sets ──────────────────────────────────────────────────────────────
// Placeholder names injected by anonymisation — destroys referent, unreadable.
const ANON_NOISE = [
  /the agent/gi,
  /the user/gi,
  /\bBoss\b/g,
  /收到[，,]\s*(the agent|the user|Boss)?/g,
  /\bDone,\s*(Boss|the agent|the user)/gi,
];
// Pure chat debris — not knowledge.
const CHAT_DEBRIS = [
  /^(ok|okay|sure|yes|no|please continue|continoue|continue)\b/gi,
  /^I'?ll\s+(start|check|look|verify|do)\b/gi,
  /^Let me\s+\w+/gi,
  /^\s*>/,
  /\b(plesae|pleesae|contoniue|continoue)\b/gi,
];
// mojibake / encoding corruption
const MOJIBAKE = [/Ã[\u0080-\u00BF]/, /â€/, /\uFFFD/, /[\u0080-\u009F]{2,}/];
// Executable specificity: paths, flags, commands, code fences, quoted identifiers
const SPECIFIC = [
  /`[^`\n]{2,60}`/g,
  /(?:^|\s)--?[a-zA-Z][\w-]{1,}/g,
  /\b[\w.-]+\/[\w./-]+\.(?:js|cjs|mjs|ts|json|md|py|yml|yaml|sh)\b/g,
  /\b(?:npm|node|git|grep|find|curl|rg|pnpm|yarn)\s+[a-z]/g,
  /\b[A-Z][A-Z0-9_]{3,}\b/g,
];
// Structural section headings that mark a real lesson
const GOOD_SECTIONS = [
  /^##+\s*(root cause|成因|cause)/im,
  /^##+\s*(fix|solution|解決|修法|方法)/im,
  /^##+\s*(verify|verification|驗證|確認)/im,
  /^##+\s*(rule|do not|avoid|唔好|鐵律)/im,
];

function countMatches(text, patterns) {
  let n = 0;
  for (const re of patterns) {
    const m = text.match(re);
    if (m) n += m.length;
  }
  return n;
}

function hashBody(body) {
  return crypto
    .createHash("sha256")
    .update(body.replace(/\s+/g, " ").trim().toLowerCase())
    .digest("hex")
    .slice(0, 16);
}

// 5-word shingles for near-duplicate detection
function shingles(text, k = 5) {
  const w = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const s = new Set();
  for (let i = 0; i + k <= w.length; i++) s.add(w.slice(i, i + k).join(" "));
  return s;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function grade(f) {
  const raw = fs.readFileSync(f, "utf8");
  const name = path.basename(f);
  const bytes = Buffer.byteLength(raw, "utf8");
  const body = raw.replace(/^#[^\n]*\n/, "").trim();

  const reasons = [];
  let score = 100;

  // 1. Size gate — too short = no knowledge; too long = transcript dump
  if (bytes < 220) {
    score -= 45;
    reasons.push("too_short(<220B)");
  } else if (bytes > 2600) {
    score -= 15;
    reasons.push("too_long(>2600B)");
  }

  // 2. Anonymisation damage
  const anon = countMatches(body, ANON_NOISE);
  if (anon >= 3) {
    score -= 30;
    reasons.push(`anon_damage(${anon})`);
  } else if (anon >= 1) {
    score -= 8;
    reasons.push(`anon(${anon})`);
  }

  // 3. Chat debris
  const debris = countMatches(body, CHAT_DEBRIS);
  if (debris >= 2) {
    score -= 30;
    reasons.push(`chat_debris(${debris})`);
  } else if (debris === 1) {
    score -= 10;
    reasons.push("chat_debris(1)");
  }

  // 4. Encoding corruption
  const moji = countMatches(body, MOJIBAKE);
  if (moji >= 2) {
    score -= 25;
    reasons.push(`mojibake(${moji})`);
  }

  // 5. Truncation — ends mid-sentence, or unbalanced delimiters
  const tail = body.slice(-40).trimEnd();
  const endsClean = /[。.!?！？」』)`*：:）)]$/.test(tail);
  if (!endsClean) {
    score -= 12;
    reasons.push("truncated_end");
  }
  const ticks = (body.match(/`/g) || []).length;
  if (ticks % 2 === 1) {
    score -= 6;
    reasons.push("unbalanced_backticks");
  }

  // 6. Executable specificity — must contain something a model can DO
  const spec = countMatches(body, SPECIFIC);
  if (spec === 0) {
    score -= 30;
    reasons.push("no_specifics");
  } else if (spec < 3) {
    score -= 10;
    reasons.push(`low_specifics(${spec})`);
  }

  // 7. Structural sections — at least one root-cause/fix/verify/rule block
  const secs = GOOD_SECTIONS.filter((re) => re.test(body)).length;
  if (secs === 0) {
    score -= 12;
    reasons.push("no_structure");
  }

  // 8. Repetition — repeated sentence runs = copy-paste accident
  const sents = body.split(/[.。!?！？]\s*/).filter((s) => s.trim().length > 25);
  const dupSents = sents.length - new Set(sents).size;
  if (dupSents >= 2) {
    score -= 18;
    reasons.push(`repeated_sentences(${dupSents})`);
  }

  score = Math.max(0, Math.min(100, score));
  const letter = score >= 75 ? "A" : score >= 50 ? "B" : score >= 28 ? "C" : "D";

  return {
    name,
    bytes,
    score,
    letter,
    reasons,
    hash: hashBody(body),
    shingle: shingles(body),
    head: body.replace(/\s+/g, " ").slice(0, 110),
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────
function main() {
  if (!fs.existsSync(LESSONS)) {
    console.error(`FATAL: lessons dir not found: ${LESSONS}`);
    process.exit(1);
  }
  const files = fs
    .readdirSync(LESSONS)
    .filter((f) => f.endsWith(".md"))
    .map((f) => path.join(LESSONS, f));

  const rows = files.map(grade);

  // Exact duplicate groups
  const byHash = new Map();
  for (const r of rows) {
    if (!byHash.has(r.hash)) byHash.set(r.hash, []);
    byHash.get(r.hash).push(r.name);
  }
  const exactDupes = [...byHash.entries()].filter(([, v]) => v.length > 1);

  // Near-dup (Jaccard >= 0.85) — bounded to keep it linear-ish
  const nearDupes = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i].shingle;
      const b = rows[j].shingle;
      if (Math.abs(a.size - b.size) > Math.max(a.size, b.size) * 0.5) continue;
      const J = jaccard(a, b);
      if (J >= 0.85) nearDupes.push({ a: rows[i].name, b: rows[j].name, j: +J.toFixed(3) });
    }
  }

  const hist = { A: 0, B: 0, C: 0, D: 0 };
  for (const r of rows) hist[r.letter]++;

  const reasonTally = {};
  for (const r of rows) for (const why of r.reasons) {
    const key = why.replace(/\(.*\)/, "");
    reasonTally[key] = (reasonTally[key] || 0) + 1;
  }

  const totalBytes = rows.reduce((s, r) => s + r.bytes, 0);
  const published = rows.filter((r) => r.letter === "A" || r.letter === "B");

  console.log("═".repeat(64));
  console.log("DNA LESSON LINT — DRY RUN (no files modified)");
  console.log("═".repeat(64));
  console.log(`Pack:      ${LESSONS}`);
  console.log(`Lessons:   ${rows.length}`);
  console.log(`Total size:${(totalBytes / 1024).toFixed(1)} KB`);
  console.log("");
  console.log("GRADE DISTRIBUTION");
  console.log(`  A  publish-ready   ${String(hist.A).padStart(4)}  ${pct(hist.A, rows.length)}`);
  console.log(`  B  usable w/ fix   ${String(hist.B).padStart(4)}  ${pct(hist.B, rows.length)}`);
  console.log(`  C  merge/rewrite   ${String(hist.C).padStart(4)}  ${pct(hist.C, rows.length)}`);
  console.log(`  D  quarantine      ${String(hist.D).padStart(4)}  ${pct(hist.D, rows.length)}`);
  console.log("");
  console.log(`Ship-eligible (A+B): ${published.length} / ${rows.length} = ${pct(published.length, rows.length)}`);
  console.log(`Quarantine (D):      ${hist.D} files = ${(rows.filter(r => r.letter === "D").reduce((s, r) => s + r.bytes, 0) / 1024).toFixed(1)} KB context saved`);
  console.log("");
  console.log("TOP FAILURE REASONS");
  Object.entries(reasonTally)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .forEach(([k, v]) => console.log(`  ${k.padEnd(26)} ${String(v).padStart(4)}  (${pct(v, rows.length)})`));
  console.log("");
  console.log(`DUPLICATES — exact groups: ${exactDupes.length} (${exactDupes.reduce((s, [, v]) => s + v.length - 1, 0)} redundant files)`);
  exactDupes.slice(0, 5).forEach(([h, v]) => console.log(`  ${h}: ${v.length}× → ${v[0]}`));
  console.log(`DUPLICATES — near-dup pairs (J>=0.85): ${nearDupes.length}`);
  nearDupes.slice(0, 5).forEach((d) => console.log(`  ${d.j}  ${d.a}  ≈  ${d.b}`));

  const sampleN = parseInt(opt("sample", "0"), 10);
  if (sampleN > 0 || flag("verbose")) {
    const worst = [...rows].sort((a, b) => a.score - b.score).slice(0, sampleN || 25);
    console.log("");
    console.log("WORST LESSONS");
    for (const r of worst) {
      console.log(`\n  [${r.letter} ${r.score}] ${r.name}  (${r.bytes}B)`);
      console.log(`      why: ${r.reasons.join(", ")}`);
      console.log(`      head: ${r.head}`);
    }
  }

  const jsonOut = opt("json");
  if (jsonOut) {
    fs.writeFileSync(
      jsonOut,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          pack: LESSONS,
          total: rows.length,
          histogram: hist,
          reasonTally,
          exactDupes,
          nearDupes,
          lessons: rows.map(({ shingle, ...rest }) => rest),
        },
        null,
        2,
      ),
    );
    console.log(`\nJSON written: ${jsonOut}`);
  }

  // ── RELEASE HYGIENE GATE (Alex->Mac R1, Boss 2026-12-07 22:42) ──────────────────────────────
  // Grading a lesson does not stop it shipping; this does. A pack that carries our-domain emails,
  // IPv4s, HQ lane/machine names, release-process vocabulary or Cantonese chat dialogue FAILS.
  // --no-gate exists for local experiments; the pack build never passes it.
  if (!flag("no-gate")) {
    const violations = [];
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      const g = hygiene.gateLesson(path.basename(f), text);
      if (!g.ok) violations.push(...hygiene.formatViolations(path.basename(f), g.violations));
    }
    console.log("");
    if (violations.length) {
      console.error(`HYGIENE GATE: FAIL — ${violations.length} violation line(s) in shipped lessons:`);
      for (const line of violations.slice(0, 40)) console.error(line);
      if (violations.length > 40) console.error(`  … and ${violations.length - 40} more`);
      console.error("Distil the lesson (HQ hold-back queue: ~/YOY/hq/dna-holdback) before it ships; the pack cannot ship like this.");
      process.exit(1);
    }
    console.log("HYGIENE GATE: PASS — no private residue in the shipped lessons.");
  }

  console.log("");
  console.log("═".repeat(64));
  console.log("DRY RUN COMPLETE — zero files touched.");
  console.log("═".repeat(64));
}

const pct = (n, d) => `${((n / d) * 100).toFixed(1)}%`;

main();
