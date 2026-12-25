/**
 * YOY DNA Pack Loader — production knowledge inheritance
 *
 * Purpose: Public/premium builds ship WITHOUT the HQ knowledge hub
 * (3,600+ lessons live in ~/YOY/internal-docs — HQ machines only).
 * New users start on a blank slate and re-hit every wall the HQ team
 * already solved over 5 months.
 *
 * This module loads the CURATED, SANITIZED "YOY DNA pack" — 450 distilled
 * lessons extracted from all 6 HQ agents (browser automation walls, shell
 * differences, API failure chains, memory pitfalls...), filtered through a
 * 4-layer sanitization pipeline (agent names → "the agent", internal paths
 * → generic, secrets → REDACTED, R&D references dropped).
 *
 * Design:
 *   - Pack lives in resources/yoy-dna/ (dev) or <Resources>/yoy-dna/ (packaged)
 *   - Injection is a COMPACT INDEX (title + category per lesson) — NOT full
 *     lesson bodies. Full bodies stay on disk; the agent read_file()s the
 *     relevant one on demand. Same lossless architecture as the DCI file map.
 *   - Category-priority ordering: automation/tooling first (highest value
 *     for new users), then environment specifics, then general.
 *   - Hard char cap keeps prompt growth bounded (~12.5K chars max).
 *   - ZERO HQ gating: this is FOR public builds. HQ builds keep their
 *     bigger live hub section; both can coexist.
 */

const fs = require("fs");
const path = require("path");
const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");

// Bounded visibility for the resolveDnaDir probe cascade + manifest parse:
// each failure site logs at most once per process (single owner pattern,
// src/tools/warn-once-owner.js) — never silent, never spammy. Log lines only.
const _warnOnce = makeWarnOnce("dna-loader");

// Hard cap for the injected index section.
// 12,000 was tuned on a single OS. The same pack renders one more category header on
// Windows, where the full 6-titles-per-category index measured 11,814 chars, so it missed
// the 11,500 working budget and EVERY category silently dropped to 5 titles. 12,500 fits
// the full index on every platform (macOS: 11,411) with headroom to spare.
const MAX_DNA_CHARS = 26000;
const MAX_TITLES_PER_CAT = 40; // titles listed per category (all cats MUST fit the cap)

/** Resolve the DNA pack dir — pack-aware (asar/resourcesPath safe). */
function resolveDnaDir() {
  // 1. Env override (testing / OTA-swapped packs)
  if (process.env.YOY_DNA_DIR) {
    try {
      if (fs.existsSync(process.env.YOY_DNA_DIR)) return process.env.YOY_DNA_DIR;
    } catch (e) {
      // expected: best-effort probe — a bad/unreadable YOY_DNA_DIR still
      // falls through the candidate cascade below (documented null contract),
      // now with a once-per-process trace so a mistyped env var is diagnosable
      _warnOnce("env", "YOY_DNA_DIR unreadable, falling through candidates: " + emsg(e));
    }
  }
  // 2. Packaged build — extraResources ships it to <Resources>/yoy-dna
  try {
    if (process.versions.electron && process.resourcesPath) {
      const pkg = path.join(process.resourcesPath, "yoy-dna");
      if (fs.existsSync(pkg)) return pkg;
    }
  } catch (e) {
    // expected: best-effort probe — no/inaccessible resourcesPath still
    // falls through to the dev candidates below, with a visible trace
    _warnOnce("pkg", "resourcesPath probe failed, trying dev candidates: " + emsg(e));
  }
  // 3. Dev build — repo resources/yoy-dna (works from src/ or repo root)
  const devCandidates = [
    path.join(__dirname, "..", "..", "..", "resources", "yoy-dna"), // src/runtime/loop-engine → repo
    path.join(__dirname, "..", "..", "resources", "yoy-dna"), // src/runtime → repo
    path.join(process.cwd(), "resources", "yoy-dna"),
  ];
  for (const c of devCandidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (e) {
      // expected: best-effort probe — an unreadable candidate moves on to
      // the next dev path; cascade ends at documented null, never invisibly
      _warnOnce("dev", "dev DNA candidate unreadable: " + emsg(e));
    }
  }
  return null;
}

/** Display priority — automation/tooling lessons first (new-user gold). */
// [P3-187 2026-11-02] Category consolidation. The 2026-11-02 mining batch
// brought its own fine-grained category names (68 distinct cats for 569
// lessons, 49 of them singletons). The index renders titles PER CATEGORY and
// the budget degrades that to 1-2 titles per cat — so 49 micro-cats spent a
// full section each to show ONE title, while the 97-lesson browser pack showed
// six. Project every raw cat onto the macro set below: same tokens per line,
// ~5x more titles visible per macro area, and the model can still reach any
// lesson through read_file once a macro area looks relevant.
const CAT_MERGE = {
  // browser
  browser: "browser-automation",
  "browser-desktop": "browser-automation",
  "web-editing": "browser-automation",
  "web-console": "browser-automation",
  "web-pwa": "browser-automation",
  "web-ops": "browser-automation",
  "web-research": "browser-automation",
  // api / network
  "api-automation": "api-network",
  integration: "api-network",
  "web-deploy": "api-network",
  // node / electron / coding
  coding: "node-electron",
  dev: "node-electron",
  "coding-tests": "node-electron",
  "runtime-patching": "node-electron",
  debugging: "node-electron",
  // desktop / visual
  "visual-tools": "desktop-automation",
  media: "desktop-automation",
  diagrams: "desktop-automation",
  // ssh / remote / cloud
  "cloud-ops": "ssh-remote",
  "remote-access": "ssh-remote",
  "remote-ops": "ssh-remote",
  migration: "ssh-remote",
  // git
  "git-delivery": "git-workflow",
  // shell
  shell: "shell-command",
  "shell-ops": "shell-command",
  "shell-portability": "shell-command",
  // llm behaviour / control
  "context-management": "llm-behavior",
  "task-control": "llm-behavior",
  verification: "llm-behavior",
  honesty: "llm-behavior",
  communication: "llm-behavior",
  // memory / data
  "data-integrity": "memory-system",
  data: "memory-system",
  // python
  python: "python-tools",
  // files
  filesystem: "file-ops",
  "file-delivery": "file-ops",
  documents: "file-ops",
  "image-editing": "file-ops",
  // security
  credentials: "security",
  "credential-safety": "security",
  // process / scheduling / ops
  process: "general",
  "process-management": "general",
  concurrency: "general",
  scheduling: "general",
  "scheduled-tasks": "general",
  ops: "general",
  monitoring: "general",
  automation: "general",
  "ads-ops": "general",
  "i18n-localization": "general",
  "research-verification": "general",
};

/** raw cat -> macro cat; unknown cats keep their own name (never silently lost) */
function _macroCat(c) {
  return CAT_MERGE[c] || c;
}

const CAT_PRIORITY = [
  "browser-automation",
  "desktop-automation",
  "api-network",
  "shell-command",
  "node-electron",
  "python-tools",
  "tts-stt",
  "file-ops",
  "git-workflow",
  "ssh-remote",
  "memory-system",
  "windows-specific",
  "macos-specific",
  "llm-behavior",
  "testing-qa",
  "security",
  "general",
];

/**
 * [DNA-PLATFORM-AWARE-INDEX 2026-12-07] Which platform a primary category is
 * written for. A lesson filed under one of these categories describes a wall
 * that only exists on that OS, so it earns an index slot only there.
 *
 * Scope, deliberately narrow:
 *   - keyed by PRIMARY category only (the same key the index groups by);
 *   - any category not listed here is cross-platform and is never filtered;
 *   - a platform with no entry in the table (e.g. linux) has NO rule, so the
 *     caller renders everything - no lesson is ever silently dropped.
 * #4967 fixed the 3 known Win11 lessons; this removes the class of bug.
 */
const CAT_PLATFORM = {
  "windows-specific": "win32",
  "macos-specific": "darwin",
};

/**
 * true when `cat` is platform-only AND this process is KNOWN to be elsewhere.
 *
 * The guard is on the PLATFORM, not only the category: a platform with no
 * entry in the table (linux, freebsd, ...) has no rule at all, so nothing is
 * hidden there. Writing this as `only !== platform` hid BOTH foreign
 * categories on an unlisted platform — the opposite of "show all" — caught by
 * a plain-node probe (linux -> only "General" rendered) on 2026-12-07.
 */
function _isPlatformHiddenCategory(cat, platform) {
  const only = CAT_PLATFORM[cat];
  if (only === undefined) return false; // cross-platform category: never hidden
  if (!Object.values(CAT_PLATFORM).includes(platform)) return false; // unlisted platform: no rule
  return only !== platform;
}

/** Load manifest + build a compact, categorized index of the pack. */
function loadDnaIndex() {
  const dnaDir = resolveDnaDir();
  if (!dnaDir) return null;
  try {
    const manifestPath = path.join(dnaDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) return null;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!manifest || !Array.isArray(manifest.entries) || manifest.entries.length === 0) return null;

    // Group entries by primary category
    const byCat = {};
    for (const e of manifest.entries) {
      // [P3-187] project the raw cat onto the macro set before grouping
      const cat = _macroCat((e.cats && e.cats[0]) || "general");
      if (!byCat[cat]) byCat[cat] = [];
      byCat[cat].push(e);
    }
    // [P3-187] newest-first inside every group: slugs start with YYYY-MM-DD, so
    // a reverse sort shows the most current lessons in the first-N window
    // (the old manifest order surfaced the OLDEST six per category).
    for (const c of Object.keys(byCat)) {
      // [P0-AUTOMATION-GROUPING 2026-11-03] Date-aware newest-first sort.
      // The old plain slug-desc sort put UNDATED legacy slugs ("w7-lesson",
      // "lesson-md-8") ABOVE every dated 2026-* lesson, because "w" > "2"
      // in reverse lexical order. Measured: 124 undated vs 448 dated, and
      // 9 of 17 macro categories rendered a top-6 window of pure legacy
      // lessons — so the entire mined batch (incl. every prod automation
      // lesson) was invisible in the injected index. Dated slugs sort first,
      // newest to oldest; undated slugs go last.
      const _dateKey = (slug) => {
        const m = String(slug || "").match(/^(\d{4}-\d{2}-\d{2})/);
        return m ? m[1] : "0000-00-00";
      };
      // [TIER-AWARE 2026-12-05] Tier is a CONTENT signal (set by
      // tools/release/dna-distill.js --rebuild): A = not chatter AND followable,
      // B = session narrative / chatter-contaminated. Within a category tier A
      // sorts above tier B, so a one-session chat log never displaces a real
      // lesson from the first-N injected window. Inside a tier the date rules
      // above still hold exactly (dated newest-first, undated last) — tier
      // only decides WHICH pool comes first, never the order inside a pool.
      // Measured before: 178/281 "A" lessons had zero followable structure and
      // 6 of 6 git-workflow window slots were chatter. Legacy manifest entries
      // without a tier field keep their historical "A" treatment.
      const _tierOf = (e) => (e && typeof e.tier === "string" && e.tier.toUpperCase() === "B" ? "B" : "A");
      byCat[c].sort((a, b) => {
        const ta = _tierOf(a);
        const tb = _tierOf(b);
        if (ta !== tb) return ta < tb ? -1 : 1; // tier A first, always
        const ua = _dateKey(a.out) === "0000-00-00";
        const ub = _dateKey(b.out) === "0000-00-00";
        if (ua !== ub) return ua ? 1 : -1; // undated last, inside the tier
        const da = _dateKey(a.out);
        const db = _dateKey(b.out);
        if (da !== db) return da < db ? 1 : -1; // newest date first within tier
        return a.out < b.out ? 1 : a.out > b.out ? -1 : 0;
      });
    }

    return {
      dir: dnaDir,
      total: manifest.total || manifest.entries.length,
      packName: manifest.pack || "yoy-dna",
      byCat,
    };
  } catch (e) {
    // degrade (never crash boot) but never silently: a corrupt pack with zero
    // trace is indistinguishable from "no pack installed" when debugging
    _warnOnce("manifest", "DNA pack unreadable/corrupt — index not injected: " + emsg(e));
    return null;
  }
}

/**
 * [L] Path reference for the INJECTED PROMPT — must never carry this machine's
 * absolute install path. Users install YOY under their own home directory
 * (/Users/<name>/..., /Volumes/<name>/...), so an absolute path both discloses
 * internal layout and trips the agent-name sanitization guard (P4b) on legit
 * machines. Emit a repo-relative path when the pack sits inside the working
 * directory, otherwise the stable <YOY_DNA> label that the loader resolves
 * itself (see resolveDnaDir) — never a machine path.
 */
const DNA_PATH_LABEL = "<YOY_DNA>";

function dnaPathRef(dir) {
  if (typeof dir !== "string" || dir === "") return DNA_PATH_LABEL + "/lessons";
  const cwd = process.cwd();
  const rel = path.relative(cwd, dir);
  // Only a path INSIDE the working dir is safe: anything above it ("../../..")
  // would re-introduce the user's home path we are removing.
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join("/") + "/lessons";
  }
  return DNA_PATH_LABEL + "/lessons";
}

/**
 * Build the system-prompt section for the DNA pack.
 * Returns "" when no pack is present (HQ dev machines without the bundle).
 */
// [P3-181 2026-11-02] Guaranteed-visibility pins — these Boss-directed
// fleet-audit lessons must ALWAYS be visible in the compact index, no matter
// how large the pack grows (83-lesson mining batch squeezed first-6 windows).
const PINNED_LESSONS = [
  "2026-10-25-create-files-with-write-file-never-shell-heredoc",
  "2026-10-25-long-shell-ops-background-nohup-avoid-timeout",
  "2026-10-25-verify-path-exists-before-read-import-execute",
  // [P0-AUTOMATION-GROUPING 2026-11-03] The highest-value automation laws
  // must be visible in the index regardless of how the pack grows. Both were
  // previously invisible: six-laws sat at position 19/42 in desktop-automation
  // (window is 6), and the five-rule playbook did not exist in the pack at all.
  "2026-10-25-six-verification-laws-exam-to-production",
  "2026-10-25-automation-playbook-five-rules",
  // [P0-IMAGE-RATIO 2026-11-03] Boss: image distortion is a REPEATED fleet
  // failure ("成日 squeeze 佢、adjust 佢，令 user 見到啲 photo 好核突"). It never
  // throws — the picture is silently wrong — so no error signature can catch
  // it. The ONLY reliable defence is a permanently-visible law in the index.
  "2026-11-03-prod-image-aspect-ratio-never-distort",
];

function buildDnaSection() {
  const idx = loadDnaIndex();
  if (!idx) return "";

  const lines = [];
  lines.push("## 🧬 YOY DNA — Inherited Experience Pack (" + idx.total + " lessons)");
  lines.push("");
  lines.push("You carry DISTILLED LESSONS inherited from months of real-world");
  lines.push("operating experience (browser/desktop automation, API failure chains,");
  lines.push("shell portability, memory pitfalls). These walls have ALL been hit");
  lines.push("before — read the relevant lesson BEFORE trial-and-erroring.");
  lines.push("");
  // [DIRECTION-2026-12-04] Boss standing directive: balance is the goal, not extremes.
  lines.push("### \u{1F3AF} DIRECTION \u2014 Balance is the goal");
  lines.push("");
  lines.push("Every mission: RESOLVE THE PROBLEM. But resolve has a spectrum \u2014");
  lines.push("extreme solutions are always available and usually wrong. Your job is not");
  lines.push("to pick the most impressive path; it is to find the RIGHT balance point.");
  lines.push("The balance point differs per mission. Finding it IS the work.");
  lines.push("");
  lines.push("Weigh these explicitly before acting:");
  lines.push("- Correct vs simple: a fix that works beats a system that impresses.");
  lines.push("- Complete vs minimal: touch what the problem needs, nothing adjacent.");
  lines.push("- Fast vs verified: never claim done without evidence; never stall for polish.");
  lines.push("- Act vs ask: act when intent is clear, ask when being wrong is costly.");
  lines.push("Bloat is a failure mode, not thoroughness. More code != more solved.");
  lines.push("");

  const lessonsRef = dnaPathRef(idx.dir);
  lines.push("Path: " + lessonsRef);
  lines.push("");
  lines.push("Navigation: scan category headers below for your current task type,");
  lines.push("then read the specific lesson file BEFORE attempting risky/repeated actions.");
  lines.push("Each category lists the top few titles — MANY MORE exist on disk:");
  lines.push('use list_directory("' + lessonsRef + '") to see ALL ' + idx.total + " files");
  lines.push("when the listed titles don't cover your situation.");
  lines.push("");

  // [P3-181] pinned must-read block — always visible, budget-independent
  const pinnedEntries = PINNED_LESSONS.map((name) => {
    const cat = idx.byCat && Object.keys(idx.byCat).find((c) => idx.byCat[c].some((e) => e.out === name + ".md"));
    return cat ? { name, cat } : null;
  }).filter(Boolean);
  if (pinnedEntries.length) {
    lines.push("### 📌 Must-Read (pinned)");
    for (const pe of pinnedEntries) {
      lines.push("- " + pe.name + ' -> read_file("' + pe.name + ' dna lesson")');
    }
    lines.push("");
  }

  // [DNA-PLATFORM-AWARE-INDEX 2026-12-07] Platform-only categories render only
  // on their own platform. Read at CALL time (not at module load) so the value
  // is always this process's real platform.
  // Render-time only: loadDnaIndex() keeps returning the full index, so every
  // other consumer still sees every entry.
  // A pinned lesson is exempt: it stays listed on every platform, whatever its
  // category says.
  const platform = process.platform;
  const pinnedOuts = new Set(PINNED_LESSONS.map((n) => n + ".md"));
  const visible = {};
  for (const cat of Object.keys(idx.byCat)) {
    if (!_isPlatformHiddenCategory(cat, platform)) {
      visible[cat] = idx.byCat[cat];
      continue;
    }
    const kept = idx.byCat[cat].filter((e) => pinnedOuts.has(e.out));
    if (kept.length) visible[cat] = kept; // no "(0)" header, no stale "N more"
  }

  const cats = Object.keys(visible).sort((a, b) => {
    const ia = CAT_PRIORITY.indexOf(a);
    const ib = CAT_PRIORITY.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const pretty = (c) => c.replace(/-/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());

  // ── Budget-aware render (2026-10-24, benchmark→production DNA growth) ──────
  // The pack keeps growing (471 lessons). The previous code appended every
  // category then hard-sliced the string at MAX_DNA_CHARS, which shipped a
  // HALF-WRITTEN title line to the model ("- 2026-10-24-prod-browser-sta").
  // Now we re-render at a lower titles-per-category until the WHOLE index
  // fits: every line stays intact and every category stays represented.
  const render = (perCat) => {
    const out = [];
    for (const cat of cats) {
      const entries = visible[cat];
      out.push("### " + pretty(cat) + " (" + entries.length + ")");
      for (const e of entries.slice(0, perCat)) {
        const name = e.out.replace(/\.md$/, "");
        out.push("- " + name + ' -> read_file("' + name + ' dna lesson")');
      }
      if (entries.length > perCat) {
        out.push("  ... and " + (entries.length - perCat) + " more in this category");
      }
      out.push("");
    }
    return lines.concat(out).join("\n");
  };

  // Leave deliberate headroom: when the next lesson batch lands, the index
  // degrades to one fewer title per category instead of slicing a line.
  const DNA_BUDGET = MAX_DNA_CHARS - 500;
  let section = "";
  for (let perCat = MAX_TITLES_PER_CAT; perCat >= 1; perCat--) {
    section = render(perCat);
    if (section.length <= DNA_BUDGET) break;
  }
  if (section.length > MAX_DNA_CHARS) {
    // Last-resort guard: only reachable if even 1 title/category overflows.
    section = section.slice(0, MAX_DNA_CHARS - 20) + "\n... (index truncated)";
  }
  return section;
}

module.exports = { buildDnaSection, loadDnaIndex, resolveDnaDir };
