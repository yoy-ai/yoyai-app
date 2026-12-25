"use strict";
/**
 * P3-175 (2026-11-02 fleet audit) — the "Safari has no window" answer was not
 * something an agent could act on.
 *
 * Live rows (1,200-row sample, 2026-10-27T14:30Z..2026-11-01T20:59Z): 6×
 * `safari_control | browser-not-running`, 2 agents. Two layers answered with
 * the same dead end:
 *   src/tool-executor.js  → error: "… no open window — open one (⌘N) and retry."
 *   SAFARI_GUIDE          → message: "… Open one first (open -a Safari <url> or Cmd+N), then retry."
 * ⌘N/Cmd+N is a menu shortcut: an agent has no keyboard into the GUI, so the
 * only instruction it can follow is the shell one — and it was buried behind a
 * keystroke it cannot press. The result was a retry loop inside 40 seconds:
 *   Fay 2026-11-01T12:37:51.734Z get_state  (no window)
 *       2026-11-01T12:37:58.382Z navigate   (no window, +6.6s)
 *       2026-11-01T12:38:33.068Z get_state  (no window, +34.7s)
 * GraceRoy hit the same wall three more times (09:27, 13:27, 15:15Z).
 *
 * Contract: one canonical string, required by BOTH surfaces, so they cannot
 * drift apart again. `code` (`no-window`) and the `safari_control failed
 * (no-window). ` prefix stay byte-identical — telemetry, repeat-guard and the
 * failure-log signature all key off them.
 */
// [2026-12-24 LANE-WORKFLOW] The old remedy told the agent to run
// `open -a Safari <url>` from shell_exec. That is what launched Safari with a
// website nobody asked to see (and a blank window when the URL was omitted).
// Safari is a USER-lane surface: the answer is the backend lane instead.
const SAFARI_NO_WINDOW_GUIDE =
  "Safari is running but has no window, so there is nothing to read or drive — and Cmd+N is a " +
  "menu shortcut you cannot press, so calling this again cannot succeed. Do NOT launch Safari " +
  "from the shell. For any web reading / research use the YOY backend browser: automate_browser " +
  "then web_navigate / web_get_text (the Chrome lane — browser_tab_arbitrate + web_* tools — " +
  "needs no window at all). If you truly need the user's own Safari, call control_user_browser " +
  "first (user lane) — then this call has a window to drive.";

module.exports = { SAFARI_NO_WINDOW_GUIDE };
