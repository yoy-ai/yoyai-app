/**
 * YOY Artifact Extraction — single source of truth
 *
 * Extracted from desktop-agent.js so that the PRE-DONE verification gate and
 * its unit tests share ONE implementation. Before this, the test carried a
 * stale copy and silently drifted from production (a real regression risk:
 * the test kept passing while production changed behaviour).
 *
 * Why this exists (measured, not assumed):
 *   OSWorld 02ce9a50 — "save the terminal screenshot as 'ls.png'" → agent
 *   declared DONE in 6 steps, file never existed.
 *   OSWorld 778efd0a — "extract audio to planet.wav and use it as slideshow
 *   background music" → agent pressed ctrl+s and claimed DONE without ever
 *   embedding the audio.
 * Both are the same production failure class: a claimed deliverable that does
 * not exist ("Done, Boss — sysinfo.txt was created", seen 1850+ times).
 *
 * The gate can only enforce what it can NAME, so extraction accuracy matters.
 */

/**
 * Pull likely deliverable filenames out of a natural-language task.
 *
 * Handles the four real shapes seen in OSWorld/Boss instructions:
 *   1. quoted      → 'ls.png'  "report.docx"  `data.csv`
 *   2. bare        → /home/user/Desktop/minimalist.pptx  (+ its basename)
 *   3. save-as     → "save it as X" / "named X" / "called X"
 *   4. noisy edge  → trailing punctuation, e.g./i.e./etc. false positives
 *
 * @param {string} task natural-language instruction
 * @returns {string[]} up to 8 candidate artifact names, deduped
 */
function extractArtifacts(task) {
  const found = new Set();
  try {
    const t = String(task ?? "");

    // 1. quoted names: 'ls.png' "report.docx" `data.csv`
    for (const m of t.matchAll(
      /[\'"\u2018\u201c`]([^\'"\u2019\u201d`\n]{1,80}\.[A-Za-z0-9]{1,6})[\'"\u2019\u201d`]/g,
    )) {
      const v = m[1].trim().replace(/[,.;:)]+$/, "");
      if (v.length >= 3) found.add(v);
    }

    // 2. bare filenames with a known extension (+ basename for full paths)
    for (const m of t.matchAll(/\b([\w./~-]{2,80}\.[A-Za-z0-9]{2,6})\b/g)) {
      const v = m[1].replace(/[,.;:)]+$/, "");
      if (!/^[\w./~-]+$/.test(v) || !/\.[A-Za-z0-9]{2,6}$/.test(v)) continue;
      found.add(v);
      if (v.includes("/")) {
        const base = v.split("/").filter(Boolean).pop();
        if (base && base !== v) found.add(base);
      }
    }

    // 3. "save as X" / "named X" / "called X" — strip trailing punctuation
    // [T2-BC wave40 2026-11-16] security/detect-unsafe-regex false positive — provably
    // linear. The only unbounded-looking quantifier `[\w./~-]{2,80}` carries a hard
    // upper bound of 80, so per start position the engine consumes at most 80 chars
    // before failing; total work is O(80*n). Measured (Grace, 64x input 4k->256k):
    // 43x (repeated prefix) wall time, sub-ms throughout. Not quadratic.
    // eslint-disable-next-line security/detect-unsafe-regex
    for (const m of t.matchAll(/(?:save(?:\s+it)?\s+as|named|called)\s+([\w./~-]{2,80})/gi)) {
      const v = m[1]
        .trim()
        .replace(/[,.;:)]+$/, "")
        .replace(/\.+$/, "");
      if (v.length >= 2) found.add(v);
    }
  } catch (_e) {
    // extraction must never break the tool call — but never swallow silently
    // either (W50 / silent-catch ratchet: loud best-effort, C605)
    console.error("[artifact-extract] extraction failed (best-effort kept):", _e && _e.message);
  }

  return Array.from(found)
    .filter((v) => !/^(e\.g\.|i\.e\.|etc\.|vs\.)$/i.test(v))
    .filter((v) => v.replace(/[^A-Za-z0-9]/g, "").length >= 2)
    .slice(0, 8);
}

module.exports = { extractArtifacts };
