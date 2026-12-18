// render-apps.js
// ---------------------------------------------------------------------------
// Renders the manifest `apps[]` layer into prompt lines — lane-grouped and
// token-budgeted. Pure function, no side effects, safe to unit-test.
//
// Problem it solves: the original renderer emitted every app inline, so the
// capability section blew the 12k-char prompt budget as soon as the real app
// map grew (31 apps on Windows). Capping with slice(0,12) silently HID 19 apps
// — the model then claims it cannot control them.
//
// Strategy: group by lane, render a detailed row for the HIGH-VALUE apps in
// each lane (priority-ranked, NOT alphabetical — otherwise Excel/Word get
// collapsed behind Acrobat), then collapse the remainder into a compact name
// list. Every app stays VISIBLE; only the guardrail text is trimmed.
// ---------------------------------------------------------------------------
"use strict";

const LANE_ORDER = ["app-control", "browser", "desktop"];
// [P2-17 2026-10-26] 6 -> 4: the macOS map grew to 51 apps and the section
// crossed the 12k prompt budget (12,174). One fewer detailed row per lane keeps
// every app visible (they fall into the compact "also on this lane" list) while
// staying inside budget (the top-4 priority ranks are Excel/Word/PPT/Outlook, so
// the Office rows stay detailed).
const DETAILED_PER_LANE = 4;
const MAX_LINES = 34;

// High-value apps first. Normalised compare so "Microsoft Excel" (macOS map)
// and "Excel" (Windows map) both rank. Order matters: Office > browsers >
// messaging > design/CAD.
const PRIORITY = [
  "excel",
  "word",
  "powerpoint",
  "outlook",
  "chrome",
  "edge",
  "firefox",
  "brave",
  "whatsapp",
  "telegram",
  "discord",
  "revit",
  "autocad",
  "archicad",
  "vs code",
  "file explorer",
  "finder",
  "numbers",
  "pages",
  "keynote",
  "libreoffice",
  "terminal",
  "spotify",
  "vlc",
  "zoom",
  "teams",
];

function norm(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/^microsoft\s+/, "")
    .replace(/^google\s+/, "")
    .trim();
}

function rank(name) {
  const n = norm(name);
  // exact match first, then contains (e.g. "acrobat reader" -> no match)
  let idx = PRIORITY.indexOf(n);
  if (idx === -1) {
    for (let i = 0; i < PRIORITY.length; i++) {
      if (n.indexOf(PRIORITY[i]) !== -1) {
        idx = i;
        break;
      }
    }
  }
  return idx === -1 ? 1000 : idx;
}

function sortByPriority(list) {
  return list.slice().sort((a, b) => {
    const ra = rank(a.app);
    const rb = rank(b.app);
    if (ra !== rb) return ra - rb;
    return String(a.app).localeCompare(String(b.app));
  });
}

function renderAppsSection(apps) {
  if (!Array.isArray(apps) || apps.length === 0) return [];

  const byLane = new Map();
  for (const ap of apps) {
    const lane = LANE_ORDER.indexOf(ap.lane) === -1 ? "app-control" : ap.lane;
    if (!byLane.has(lane)) byLane.set(lane, []);
    byLane.get(lane).push(ap);
  }

  const lines = ["## Which lane per app (do not guess - pick the listed lane)"];

  for (const lane of LANE_ORDER) {
    const group = byLane.get(lane);
    if (!group || group.length === 0) continue;

    const ordered = sortByPriority(group);
    lines.push("### " + lane + " (" + ordered.length + " apps)");
    const detailed = ordered.slice(0, DETAILED_PER_LANE);
    for (const ap of detailed) {
      let row = "- " + ap.app + " -> " + ap.actions;
      if (ap.avoid) row += " | AVOID: " + ap.avoid;
      if (ap.verify) row += " | Verify: " + ap.verify;
      lines.push(row);
    }
    const rest = ordered.slice(DETAILED_PER_LANE);
    if (rest.length) {
      // [P2-17 2026-10-26] compacted label — 51-app macOS map made the section
      // overshoot the 12k prompt budget by 39 chars; "also on this lane" -> "also".
      lines.push("- also: " + rest.map((a) => a.app).join(", "));
    }
    if (lines.length >= MAX_LINES) break;
  }

  lines.push("");
  return lines;
}

module.exports = { renderAppsSection, rank };
