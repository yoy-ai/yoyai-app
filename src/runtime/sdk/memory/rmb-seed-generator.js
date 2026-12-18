/**
 * RmbSeedGenerator.js — m9 (2026-10-23)
 * ─────────────────────────────────────────────────────────────────────────────
 * Backfills rmb/v1 sidecars (<key>.rmb.json) for EXISTING lessons (.md) that
 * were written before the Reusable Method Block existed (44/3535 have one).
 *
 * Target corpus (mission m9): liteco / marble / hospitality project lessons.
 *
 * RED LINES (enforced in code, not just promised):
 *   1. The .md file is NEVER written, renamed or deleted. Byte-hash is taken
 *      before AND after the sidecar write and asserted identical — a violation
 *      throws loudly, because that is the "never touch lesson text" guarantee.
 *   2. Sidecar writes are atomic (tmp + rename). No partial JSON on crash.
 *   3. Idempotent: an existing sidecar is never overwritten by default. With
 *      overwrite:true, ONLY sidecars we generated ourselves (meta.generator
 *      === "rmb-seed") may be replaced. Extractor-written RMBs are protected.
 *   4. A seed must pass validateSeed() before it touches disk — 5 fields,
 *      size cap 4096, secret scrub. Bad candidate → skipped, never thrown.
 *
 * Seeds are honest about provenance: reuse.verified === false (narrative
 * inference, not a runtime-verified tool sequence) + meta.generator = "rmb-seed".
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { writeFileAtomicSync } = require("../../util/atomic-write");

const SCHEMA = "rmb/v1";
const SIZE_CAP = 4096;

// Lane B silent-catch surfacing (2026-11-09): a corrupt sidecar parsed as null
// and masqueraded as "not authored by rmb-seed" → protected + skipped, zero
// visibility. Protection is kept (fail-open) — now counted + warned once.
const laneBSeedIssues = { sidecarParseFailed: 0 };
const _laneBSeedWarned = {};
function _laneBSeedWarnOnce(msg) {
  if (_laneBSeedWarned.sidecarParseFailed) return;
  _laneBSeedWarned.sidecarParseFailed = true;
  console.warn(`[rmb-seed] ${msg}`);
}
const MAX_STEPS = 15;

// Sequence markers — Cantonese/English narrative step starts (m9 corpus style).
const STEP_MARKER = /(而家|即刻|然後|最後|下一步|跟住|再|First|Then|Next|Finally|After that|Step\s*\d+|[①②③④⑤⑥⑦⑧⑨⑩])/;

// Plain terms for scoring — NEVER rebuild a RegExp from STEP_MARKER.source
// (the first split fragment carries an unterminated "(" group → SyntaxError).
const STEP_MARKER_TERMS = [
  "而家",
  "即刻",
  "然後",
  "最後",
  "下一步",
  "跟住",
  "First",
  "Then",
  "Next",
  "Finally",
  "Step",
  "①",
  "②",
  "③",
];

// Evidence markers — proof lines in this corpus.
const EVIDENCE_MARKER = /(實錘|實證|commit\s+[0-9a-f]{7,40}|passed|failed|搞掂|完成|verified|✅|✔|tests?\s+\d+)/i;

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+/gi,
  /Bearer\s+[A-Za-z0-9_.-]{10,}/g,
];

const PROJECT_KEYWORDS = {
  liteco: /\bliteco\b|joinery/i,
  marble: /\bmarble\b/i,
  hospitality: /\bkaraoke\b|\bmaze\b|hospitality|venue/i,
};

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function scrub(text) {
  if (typeof text !== "string") return "";
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[REDACTED]");
  return out;
}

function truncate(text, n) {
  const s = typeof text === "string" ? text : String(text ?? "");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

class RmbSeedGenerator {
  /**
   * @param {string} learningDir  explicit lessons directory (injected — this
   *                             class NEVER resolves the production hub itself)
   */
  constructor(learningDir) {
    if (!learningDir || typeof learningDir !== "string") {
      throw new Error("[rmb-seed] learningDir is required (explicit injection, no implicit hub)");
    }
    this.learningDir = learningDir;
  }

  sidecarPathFor(mdPath) {
    const base = path.basename(mdPath);
    if (!base.endsWith(".md")) {
      throw new Error(`[rmb-seed] not a .md file: ${base}`);
    }
    return path.join(path.dirname(mdPath), base.slice(0, -3) + ".rmb.json");
  }

  /**
   * Extract the five rmb/v1 fields from narrative lesson content (pure).
   */
  buildSeedFromContent(content, fileName) {
    if (!content || content.trim().length < 80) return null;

    const lines = content
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const titleLine = lines.find((l) => l.startsWith("#")) || lines[0] || fileName;
    const title = truncate(scrub(titleLine.replace(/^#+\s*/, "")), 120);

    // trigger — the title IS the recall hook for this corpus (auto-generated
    // "Failure: error" style titles carry no hook → reject, no noise seeds).
    if (/^failure:\s*(error|blocker)/i.test(title) && lines.length < 6) return null;
    const trigger = title;

    // project
    let project = null;
    for (const [name, re] of Object.entries(PROJECT_KEYWORDS)) {
      if (re.test(content)) {
        project = name;
        break;
      }
    }

    // method — narrative step segments (split on markers, keep order).
    const method = [];
    const flat = content.replace(/\n+/g, "\n");
    const segments = flat.split(
      /(?=(?:而家|即刻|然後|最後|下一步|跟住|First|Then|Next|Finally|Step\s*\d+|[①②③④⑤⑥⑦⑧⑨⑩]))/i,
    );
    for (const seg of segments) {
      const s = seg.trim();
      if (!s || !STEP_MARKER.test(s)) continue;
      const action = truncate(scrub(s.replace(/\s+/g, " ")), 160);
      if (action.length < 8) continue;
      method.push({ step: method.length + 1, action });
      if (method.length >= MAX_STEPS) break;
    }
    if (method.length === 0) return null; // a seed with no method is noise

    // evidence — proof lines (commits, test counts, 實錘 statements).
    const evidence = [];
    for (const line of lines) {
      if (EVIDENCE_MARKER.test(line)) {
        evidence.push(truncate(scrub(line), 120));
        if (evidence.length >= 3) break;
      }
    }
    if (evidence.length === 0) evidence.push("narrative lesson (pre-RMB era); no machine evidence captured");

    // context
    const context = {
      domain: project || "general",
      tags: project ? [project] : [],
      note: "seeded from narrative lesson",
    };

    // reuse — honest: seeds are inferred, not runtime-verified.
    const reuse = {
      when: truncate(trigger, 120),
      priority: "normal",
      verified: false,
    };

    const seed = {
      schema: SCHEMA,
      trigger,
      context,
      method,
      evidence,
      reuse,
      meta: {
        created: new Date().toISOString(),
        author: "rmb_seed_generator",
        generator: "rmb-seed",
        sourceFile: path.basename(fileName || ""),
      },
    };

    // size guard (mirror buildRmb trimming strategy)
    let serialized = JSON.stringify(seed);
    if (serialized.length > SIZE_CAP) {
      seed.evidence = seed.evidence.slice(0, 2).map((e) => truncate(e, 80));
      seed.method = seed.method.slice(0, 8);
      serialized = JSON.stringify(seed);
    }
    if (serialized.length > SIZE_CAP) {
      seed.method = seed.method.slice(0, 4).map((m) => ({ ...m, action: truncate(m.action, 80) }));
      serialized = JSON.stringify(seed);
    }
    return serialized.length <= SIZE_CAP ? seed : null;
  }

  /**
   * Validate a seed before it may touch disk. Returns violation list.
   */
  validateSeed(seed) {
    const v = [];
    if (!seed || typeof seed !== "object") return ["seed is not an object"];
    if (seed.schema !== SCHEMA) v.push(`schema must be ${SCHEMA}`);
    if (!seed.trigger || seed.trigger.length < 8) v.push("trigger missing/too short");
    if (!seed.context || !seed.context.domain) v.push("context.domain missing");
    if (!Array.isArray(seed.method) || seed.method.length === 0) v.push("method empty");
    if (!Array.isArray(seed.evidence) || seed.evidence.length === 0) v.push("evidence empty");
    if (!seed.reuse || seed.reuse.verified !== false) v.push("seed reuse.verified must be false (honesty)");
    if (!seed.meta || seed.meta.generator !== "rmb-seed") v.push("meta.generator must be rmb-seed");
    if (JSON.stringify(seed).length > SIZE_CAP) v.push(`size > ${SIZE_CAP}`);
    if (JSON.stringify(seed).includes("sk-")) v.push("unscrubbed secret");
    return v;
  }

  /**
   * Seed one .md file. Idempotent + red-line guarded + atomic.
   * Returns { file, status, reason? } — never throws for content problems.
   */
  seedFile(mdPath, opts = {}) {
    const base = path.basename(mdPath);
    if (!base.endsWith(".md")) return { file: base, status: "skipped", reason: "not .md" };

    const sidecar = this.sidecarPathFor(mdPath);
    const beforeBytes = fs.readFileSync(mdPath); // may throw on missing file → caller handles
    const beforeHash = sha256(beforeBytes);

    if (fs.existsSync(sidecar) && !opts.overwrite) {
      return { file: base, status: "exists" };
    }
    if (fs.existsSync(sidecar) && opts.overwrite) {
      let existing = null;
      try {
        existing = JSON.parse(fs.readFileSync(sidecar, "utf8"));
      } catch (err) {
        // existing stays null → still protected (fail-open, zero change).
        laneBSeedIssues.sidecarParseFailed += 1;
        _laneBSeedWarnOnce(`corrupt sidecar treated as foreign → protected, not overwritten (${base})`);
      }
      const ours = existing && existing.meta && existing.meta.generator === "rmb-seed";
      if (!ours) {
        return { file: base, status: "protected", reason: "existing sidecar not authored by rmb-seed" };
      }
    }

    const seed = this.buildSeedFromContent(beforeBytes.toString("utf8"), base);
    if (!seed) return { file: base, status: "skipped", reason: "no extractable method" };
    const violations = this.validateSeed(seed);
    if (violations.length > 0) {
      return { file: base, status: "skipped", reason: `validation: ${violations.join("; ")}` };
    }

    // atomic write: delegated to the shared atomic-write owner
    writeFileAtomicSync(sidecar, JSON.stringify(seed, null, 2), "utf8");

    // RED LINE: the .md must be byte-identical after we ran.
    const afterHash = sha256(fs.readFileSync(mdPath));
    if (afterHash !== beforeHash) {
      throw new Error(`[rmb-seed] RED LINE VIOLATION: ${base} changed during seeding (${beforeHash} → ${afterHash})`);
    }
    return { file: base, status: "seeded", sidecar: path.basename(sidecar) };
  }

  /**
   * Pure selection: rank candidate entries, cap per project.
   * entries: [{ file, content }]  opts: { projects: {liteco: 20, marble: 10, ...}, minLen }
   */
  static selectSeedTargets(entries, opts = {}) {
    const minLen = opts.minLen || 300;
    const caps = opts.projects || {};
    const scored = [];
    for (const e of entries) {
      if (!e || !e.file || !e.file.endsWith(".md")) continue;
      if (!e.content || e.content.length < minLen) continue;
      let project = null;
      for (const [name, re] of Object.entries(PROJECT_KEYWORDS)) {
        if (re.test(e.content)) {
          project = name;
          break;
        }
      }
      if (!project || !(project in caps)) continue;
      const hasResolution = /resolution|solution|搞掂|完成/i.test(e.content);
      const hasSteps = STEP_MARKER.test(e.content);
      if (!hasSteps) continue; // seeds are method cards — no steps, no seed
      const markerHits = STEP_MARKER_TERMS.filter((t) => e.content.includes(t)).length;
      const score = (hasResolution ? 2 : 0) + (hasSteps ? 2 : 0) + (markerHits >= 3 ? 1 : 0);
      scored.push({ file: e.file, project, score });
    }
    scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
    const counts = {};
    const picked = [];
    for (const s of scored) {
      counts[s.project] = counts[s.project] || 0;
      if (counts[s.project] >= caps[s.project]) continue;
      counts[s.project]++;
      picked.push({ file: s.file, project: s.project, score: s.score });
    }
    return picked;
  }

  /**
   * Batch seed. Never throws — one bad file must not stop the rest.
   */
  seedBatch(mdPaths, opts = {}) {
    const summary = { seeded: 0, exists: 0, protected: 0, skipped: 0, failed: 0, details: [] };
    for (const p of mdPaths) {
      try {
        const r = this.seedFile(p, opts);
        summary[r.status] = (summary[r.status] || 0) + 1;
        summary.details.push(r);
      } catch (err) {
        summary.failed++;
        summary.details.push({ file: path.basename(String(p)), status: "failed", reason: String(err.message || err) });
      }
    }
    return summary;
  }
}

function __laneBResetForTests() {
  laneBSeedIssues.sidecarParseFailed = 0;
  _laneBSeedWarned.sidecarParseFailed = false;
}

module.exports = { RmbSeedGenerator, SCHEMA, SIZE_CAP, __laneBCounters: laneBSeedIssues, __laneBResetForTests };
