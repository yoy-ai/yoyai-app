/**
 * [P3-113 2026-10-30 fleet audit] focus_window matched PROCESS NAMES while the
 * tool contract (and every caller) speaks WINDOW TITLES.
 *
 * Evidence (fleet failure-log, 5 rows / 2 agents, no hint on any of them):
 *   focus_window {title:"Supabase"}                            Brian     10-27T03:00Z
 *   focus_window {title:"URL Configuration"}                   Brian     10-27T08:10Z
 *   focus_window {title:"Translate & Adapt"}                   GraceRoy  10-28T11:44Z
 *   focus_window {title:"Aurora Stone Australia · Translate & Adapt"}
 *                                                              GraceRoy  10-29T06:28Z
 *   focus_window {title:"Aurora Stone Australia · Translate & Adapt"}
 *                                                              GraceRoy  10-30T06:56Z
 * All five produced the same thing:
 *   Command failed: osascript -e tell application "System Events" to set
 *   frontmost of first process whose name contains "Supabase" to true
 *   40:97: execution error: … Can't get process 1 whose name contains
 *   "Supabase". Invalid index. (-1719)
 *
 * `first process whose name contains <window title>` can never resolve: a
 * window title ("Aurora Stone Australia · Translate & Adapt") is not a process
 * name ("Google Chrome"), and macOS raises -1719 (Invalid index) rather than
 * saying so. The agent got zero diagnosis, so it re-sent the same title.
 *
 * This module holds the MEASURED half: one System Events snapshot (app name +
 * every window name per visible app), a deterministic resolver over it, the
 * AXRaise script, and failure text that quotes what is actually on screen.
 * desktop-tools.js keeps the process-name focus call as the app-level action
 * (unchanged behaviour) and as the fallback when the snapshot is unavailable
 * (no Accessibility permission for this process).
 */

// One osascript round-trip: "<app>" or "<app>\t<window>" per line.
// `name of every window` throws for apps that are not scriptable, so it is
// guarded per process — a single hostile app must not blank the whole list.
const SNAPSHOT_SCRIPT = [
  'tell application "System Events"',
  'set out to ""',
  "repeat with p in (every process whose background only is false)",
  "set pn to name of p",
  "set wl to {}",
  "try",
  "set wl to name of every window of p",
  "end try",
  "if (count of wl) is 0 then",
  "set out to out & pn & linefeed",
  "else",
  "repeat with wn in wl",
  "set out to out & pn & tab & (wn as text) & linefeed",
  "end repeat",
  "end if",
  "end repeat",
  "return out",
  "end tell",
].join("\n");

/**
 * Escape a value for use INSIDE an AppleScript double-quoted string literal.
 * Both quote styles plus backslashes are escaped, so a title such as
 * `X" & (do shell script "id") & "` stays inert data.
 */
function applescriptString(value) {
  const s = String(value == null ? "" : value);
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Lowercase, unify apostrophes, collapse whitespace. */
function normalize(value) {
  return String(value == null ? "" : value)
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Parse SNAPSHOT_SCRIPT stdout into `[{ app, title }]` (title = null when the
 * process exposes no window names — the Accessibility-denied signature).
 */
function parseSnapshot(stdout) {
  const entries = [];
  const seen = new Set();
  for (const rawLine of String(stdout == null ? "" : stdout).split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim()) continue;
    const tab = line.indexOf("\t");
    const app = (tab === -1 ? line : line.slice(0, tab)).trim();
    const title = tab === -1 ? "" : line.slice(tab + 1).trim();
    if (!app) continue;
    const key = `${app}\u0000${title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ app, title: title || null });
  }
  return entries;
}

// App names win over window titles at equal specificity: the pre-P3-113
// behaviour (focus_window {title:"Google Chrome"}) must not change meaning.
const APP_EXACT = 1000;
const APP_PREFIX = 900;
const APP_CONTAINS = 800;
const TITLE_EXACT = 780;
const TITLE_PREFIX = 700;
const TITLE_CONTAINS = 600;

/** Score one entry against the query; `via` says which half matched. */
function scoreEntry(query, entry) {
  const q = normalize(query);
  if (!q) return { score: 0, via: null };
  const app = normalize(entry?.app);
  const title = normalize(entry?.title);
  let best = { score: 0, via: null };
  const consider = (score, via, hay) => {
    if (!score) return;
    // Closer length = more specific match; keeps ties deterministic.
    const bonus = Math.max(0, 20 - Math.abs(hay.length - q.length));
    if (score + bonus > best.score) best = { score: score + bonus, via };
  };
  if (app === q) consider(APP_EXACT, "app", app);
  else if (app.startsWith(q)) consider(APP_PREFIX, "app", app);
  else if (app.includes(q)) consider(APP_CONTAINS, "app", app);
  if (title) {
    if (title === q) consider(TITLE_EXACT, "window", title);
    else if (title.startsWith(q)) consider(TITLE_PREFIX, "window", title);
    else if (title.includes(q)) consider(TITLE_CONTAINS, "window", title);
  }
  return best;
}

/**
 * Resolve a caller-supplied title to a focus action.
 * → { mode: "app", app }        bring the app forward (old behaviour)
 * → { mode: "window", app, title }  bring the app forward AND AXRaise that window
 * → { mode: "none" }            measured miss
 */
function resolveFocusTarget(query, entries) {
  const list = Array.isArray(entries) ? entries : [];
  let best = null;
  for (const entry of list) {
    const scored = scoreEntry(query, entry);
    if (!scored.score) continue;
    const candidate = {
      mode: scored.via === "window" ? "window" : "app",
      app: entry.app,
      title: entry.title || null,
      score: scored.score,
    };
    if (!best || candidate.score > best.score) best = candidate;
  }
  if (!best) return { mode: "none", app: null, title: null, score: 0 };
  if (best.mode === "window" && !best.title) best.mode = "app";
  return best;
}

/** AXRaise script for a resolved window (title/app already validated). */
function raiseWindowScript(app, title) {
  return [
    'tell application "System Events"',
    `tell process ${applescriptString(app)}`,
    "set frontmost to true",
    `perform action "AXRaise" of window ${applescriptString(title)}`,
    "end tell",
    "end tell",
  ].join("\n");
}

/**
 * Last meaningful line of osascript stderr (execFile hides it in err.message).
 *
 * [P3-115 2026-10-30] A KILLED osascript prints NOTHING, so "last line" used to
 * be the bare `Command failed: osascript -e tell application "System Events"…`
 * echo — which names no cause at all. Measured here: `osascript -e 'delay 3'`
 * under {timeout:1000} gives message = that echo, stderr = "", killed = true,
 * signal = "SIGTERM". Fleet rows (GraceRoy 2026-10-30T06:56:05.830Z / .18.951Z,
 * elapsedMs 5010 / 5007, 13 s apart) are that shape: a 5 s TIMEOUT reported as
 * nothing, so the model could only re-send and burn another 5 s. Now the err
 * object's own evidence is named, plus what to do instead of re-sending.
 *
 * @param {object} err execFile error
 * @param {string} stderr stderr from the same call
 * @param {{timeoutMs?:number}} [opts] the timeout the call advertised
 */
function cleanOsaError(err, stderr, opts) {
  const text = String(stderr || "").trim() || String(err?.message || "").trim();
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const secs = Math.round((Number(opts?.timeoutMs) || 5000) / 1000);
  // Only the err object decides this — never a guess from the message text.
  const killed = Boolean(err?.killed) || err?.signal === "SIGTERM" || err?.code === "ETIMEDOUT";
  if (killed && !String(stderr || "").trim()) {
    return (
      `System Events did not answer within ${secs}s (osascript was killed on timeout) — a TIMEOUT, ` +
      "not a refusal (a refusal prints an AppleScript error). A modal dialog or a TCC prompt may be " +
      `blocking it, or it is wedged: re-sending the same call burns another ${secs}s — use ` +
      "a11y_snapshot/perceive instead, or retry in a minute."
    ).slice(0, 400);
  }
  return (lines[lines.length - 1] || "osascript failed").slice(0, 300);
}

/** "App — window "…"" list, bounded, for failure text. */
function describeOpenWindows(entries, limit) {
  const max = limit || 6;
  const list = Array.isArray(entries) ? entries : [];
  const parts = [];
  for (const entry of list) {
    if (parts.length >= max) break;
    parts.push(entry.title ? `${entry.app} — window "${entry.title}"` : entry.app);
  }
  const extra = list.length > parts.length ? ` (+${list.length - parts.length} more)` : "";
  return parts.join(" | ") + extra;
}

/**
 * Failure text for a measured miss. Never guesses: every sentence below is
 * either a fact about the snapshot (counts, names) or a property of the tool.
 */
function diagnoseMiss(query, entries, opts) {
  const options = opts || {};
  const list = Array.isArray(entries) ? entries : [];
  const withTitles = list.filter((e) => e.title).length;
  const error = `No app or window matching "${query}" on screen right now.`;
  if (!options.snapshotOk) {
    return {
      error,
      hint:
        `focus_window could not read the window list (System Events said: ${options.snapshotError || "unknown error"}), ` +
        `so it only compared the query against running app names and found nothing. ` +
        `Run get_windows to get real app names, or a11y_snapshot for the frontmost app, then retry once with an app name.`,
    };
  }
  if (!withTitles) {
    return {
      error,
      hint:
        `focus_window matches an APP name or a window title, and this process can only see app names — ` +
        `System Events returned 0 window titles for ${list.length} visible apps (Accessibility permission for this process is missing). ` +
        `Apps on screen: ${describeOpenWindows(list, 8) || "none"}. ` +
        `Re-call with one of those app names; a window/tab title cannot match without Accessibility and retrying it only burns turns.`,
    };
  }
  return {
    error,
    hint:
      `focus_window matches an APP name or the title of a window that exists RIGHT NOW — it does not search, ` +
      `and no wording of the same call can make a window appear. On screen: ${describeOpenWindows(list, 6)}. ` +
      `If you meant a BROWSER TAB: only the tab that is currently active in a window carries its title as a window title — ` +
      `switch tabs with the browser lane (web_* tools or a11y_snapshot + a11y_click), then focus the app by name ` +
      `(e.g. focus_window {title:"Google Chrome"}). Pick a name from the list above; do not retry with another guess.`,
  };
}

module.exports = {
  SNAPSHOT_SCRIPT,
  applescriptString,
  normalize,
  parseSnapshot,
  scoreEntry,
  resolveFocusTarget,
  raiseWindowScript,
  cleanOsaError,
  describeOpenWindows,
  diagnoseMiss,
};
