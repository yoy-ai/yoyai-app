/**
 * release-hygiene-rules.cjs — ONE owner for "nothing private ships" (Alex->Mac handoff R1, Boss 2026-12-07 22:42).
 *
 * Why this file exists: the shipped DNA pack (resources/yoy-dna, extraResources since 2026-11-13) carried
 * 350 tier-B lessons and 61 residue lines — internal IPv4s, our-domain email addresses, HQ agent/machine
 * names, release-process notes. A lint that only GRADES a lesson cannot stop that: a graded lesson is still
 * shipped. This module answers one question, and the build fails on a yes.
 *
 * Contract:
 *   scanText(text)  -> [{ rule, match, index }]  (empty array = clean)
 *   gateLesson(file, text) -> { ok, violations } (file name is scanned too — the handoff found two FILE
 *                             names that carried an agent's name)
 *   formatViolations(...)  -> printable lines
 *
 * No dependencies. Pattern sets are exported so tests and other tools share the same truth.
 */

"use strict";

/** Things that are never allowed to reach a user, whatever the lesson says. */
const RULES = [
  {
    name: "our-domain-email",
    // yoyai.io / liteco.com.au / puremarble.com.au addresses (support@, info@, a person's address…)
    re: /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)*(?:yoyai\.io|liteco\.com\.au|puremarble\.com\.au)/gi,
  },
  {
    name: "ipv4",
    // any dotted quad, including private ranges — a lesson never needs one
    re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  },
  {
    name: "tailscale-or-host",
    // HQ network + machine names
    re: /\b(?:tailscale|mac-mini|macs-mac-mini|andy-laptop|macmini1)\b/gi,
  },
  {
    name: "hq-agent-name",
    // the fleet's own lane names — a user must never read them
    re: /\b(?:EricChan|Eric|Brian|DavidParker|David|HugoDay|Hugo|GraceRoy|Grace|Fay|Jason|Ivan)\b/g,
  },
  {
    name: "user-or-repo-name",
    re: /\b(?:mr173andy|andyliteco|andy@|Andy Tse)\b/gi,
  },
  {
    name: "release-process-term",
    // our internal release vocabulary
    re: /\b(?:release[- ]hygiene|handoff|hand-off|tier B|dna pack|dna-pack|Boss)\b/gi,
  },
  {
    name: "cantonese-dialogue",
    // CJK plus colloquial particles = a chat transcript, not a distilled lesson
    re: /[\u3400-\u9FFF][^\n]{0,20}?(?:嘅|咗|唔|係|佢|哋|喺|咁|啲|啦|咯|喇|嗱|嘢|睇|啱|冇)/g,
  },
];

/** Scan a string. Returns every violation with a small context window. */
function scanText(text) {
  const out = [];
  const s = String(text == null ? "" : text);
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(s)) !== null) {
      const at = m.index;
      out.push({ rule: rule.name, match: m[0], index: at, context: s.slice(Math.max(0, at - 30), at + 40).replace(/\s+/g, " ") });
      if (out.length > 200) return out; // bounded: a chat transcript would otherwise flood the report
      if (m.index === rule.re.lastIndex) rule.re.lastIndex += 1;
    }
  }
  return out;
}

/** Scan a lesson: its file name AND its body. */
function gateLesson(file, text) {
  const violations = scanText(String(file || ""))
    .map((v) => ({ ...v, where: "file-name" }))
    .concat(scanText(text).map((v) => ({ ...v, where: "body" })));
  return { ok: violations.length === 0, violations };
}

function formatViolations(file, violations, limit = 8) {
  return violations.slice(0, limit).map((v) => `  ${file} [${v.where}] ${v.rule}: "${v.match}"  …${v.context}…`);
}

module.exports = { RULES, scanText, gateLesson, formatViolations };
