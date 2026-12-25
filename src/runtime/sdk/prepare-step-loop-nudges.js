/**
 * prepare-step-loop-nudges.js — [AME C347] extracted VERBATIM from agent.js
 * prepareStep() L1331-1397 (4,044B / 67L). Zero behaviour change.
 *
 * Two PURE loop-guard detectors. Each takes (steps, stepNumber) and returns the
 * nudge message TEXT, or null when the guard does not trigger.
 *
 * The caller keeps ownership of the wrapping: prepareStep's _tailNudge() builds
 *   { messages: [...stepMsgs, { role: "system", content }] }
 * so the nudge still APPENDS to the incoming step messages (head-prefix byte
 * cache preserved) and the returned object shape is identical to pre-cut.
 *
 * No closure state is read or written — that is why this block is safe to move.
 *
 * [LaneB b22 2026-11-09] §5 observability addendum: two module-level counters
 * were added for silent-catch visibility (fingerprint serialize failures).
 * Read-only telemetry — no behaviour coupling, return values unchanged.
 */

// Text passthrough: this module owns the message TEXT only; the caller owns the
// {messages:[...]} wrapper. Keeps the moved code shape byte-identical (the only
// token that differs from the original is the callee name _tailNudge->_nudgeText).
const { toolCallArgs } = require("./stuck-loop-detector");

const _nudgeText = (text) => text;

function detectTrueRepeatNudge(steps, stepNumber) {
  // ── Tunnel vision — TRUE repetition only (2026-09-16 root-cause fix) ──
  // BUG (reported across David / Brian / Fay): the old check counted tool
  // NAMES only — `sameToolCount >= 16` over the last 8 steps. Normal work
  // (e.g. 10 different shell_exec greps) tripped it every few steps, and the
  // injected note literally said "stop and respond to the user". The model
  // complied and ended the turn mid-task — the "agent stops mid-work /
  // stops at a colon, type continue" symptom.
  //
  // Two fixes:
  //  1. Detect a REAL loop by fingerprint (tool + identical args), not by
  //     tool-name frequency. Different args = different work = not a loop.
  //  2. NEVER invite a stop. A nudge that says "stop" mid-progress is the
  //     defect; the loop guards must only redirect the APPROACH.
  if (stepNumber > 8) {
    const _fpRecent = steps.slice(-8).flatMap((s) =>
      (s.toolCalls || []).map((tc) => {
        const _inp = toolCallArgs(tc) ?? {};
        let _brief = "";
        try {
          _brief = JSON.stringify(_inp).slice(0, 160);
        } catch {
          _laneBFingerprintSerializeFailures += 1;
          if (!_laneBWarnedFingerprintSerialize) {
            _laneBWarnedFingerprintSerialize = true;
            console.warn(
              "[laneB] detectTrueRepeatNudge: tool input not serializable — fingerprint brief empty (repeat detection may over-match)",
            );
          }
          _brief = "";
        }
        return `${tc.toolName}::${_brief}`;
      }),
    );
    const _sameFpCount = _fpRecent.length ? _fpRecent.filter((f) => f === _fpRecent[0]).length : 0;
    if (_sameFpCount >= 5) {
      console.warn(`[SDK:Agent] 🔧 True repeat detected — identical tool+args ${_sameFpCount}x`);
      return _nudgeText(
        `\n\n[🔧 Note: your last ${_sameFpCount} calls were the IDENTICAL command.\n` +
          `If it keeps failing, change the command or use a different tool — do not repeat it.\n` +
          `You are still expected to COMPLETE the user's original task. Keep working.]`,
      );
    }
  }

  return null;
}

function detectReadOnlyStagnationNudge(steps, stepNumber) {
  // ── Intelligence stagnation — reads/searches but never acts ──
  // (2026-09-19 anti-stall pass, v6 architecture)
  // Symptom: long tool chains that are ALL read-class (read/search/list/
  // research) with zero productive action — the model keeps "gathering
  // info" forever (Boss: "一路 count 緊但完全冇 progress"). Not a stop:
  // a soft redirect to START ACTING. shell_exec excluded from read-only
  // (it can mutate state — a turn running builds/tests is real work).
  if (stepNumber > 12) {
    const _w10 = steps.slice(-10);
    const _READ_ONLY =
      /^(read_file|search_code|list_directory|query_project|module_map|impact_analysis|analyze_project|web_search|open_url|research_topic|query_knowledge|recall_context|memory_query|memory_read|memory_search|list_knowledge|read_document|read_spreadsheet|read_offloaded_result|git_log|git_status|git_diff|clipboard_read)$/i;
    const _allReads =
      _w10.length >= 10 &&
      _w10.every(
        (s) =>
          (s.toolCalls?.length || 0) > 0 &&
          (s.text?.trim().length || 0) < 20 &&
          (s.toolCalls || []).every((tc) => _READ_ONLY.test(tc.toolName || "")),
      );
    if (_allReads) {
      console.warn(
        `[SDK:Agent] 📚 Intelligence stagnation at step ${stepNumber} — 10 read-only steps, zero productive action`,
      );
      return _nudgeText(
        `\n\n[📚 Note: your last 10 steps were ALL information-gathering (read/search/list/research) with no productive action.\n` +
          `You almost certainly have ENOUGH information by now. START ACTING: write the file, make the edit, run the build, or deliver the answer.\n` +
          `Do not reply with another summary — produce the actual deliverable now.]`,
      );
    }
  }
  return null;
}

// ── BLIND-RETRY guard v2 (2026-10-25, rescued from archive 8e821e8de) ──
// Measured: 19 of 46 steps (41%) wasted on OSWorld multi_apps 778efd0a
// repeating the same click/type with zero state change. The true-repeat guard
// above compares raw args, so sleep(2)→sleep(3), a comment edit, or 2px
// coordinate drift made a dead retry look like new work — it never fired.
// v2 decomposes each step into ATOMIC operations (click coords snapped to a
// 40px grid, hotkeys, key presses, typed text) and counts repeats over a
// 6-step window. Redirects the approach; never says stop.
function detectBlindRetryNudge(steps, stepNumber) {
  if (stepNumber <= 4) return null;
  const _atomsOf = (rawInp) => {
    const out = [];
    try {
      let t = typeof rawInp === "string" ? rawInp : JSON.stringify(rawInp ?? {});
      t = String(t).replace(/\\n/g, "\n").replace(/\\"/g, '"');
      const re =
        /(click|doubleClick|rightClick|tripleClick|moveTo)\s*\(\s*(\d{1,4})\s*,\s*(\d{1,4})|hotkey\s*\(\s*([^)]*)\)|press\s*\(\s*['"]([^'"]+)['"]|(?:typewrite|write)\s*\(\s*['"]([^'"]{0,60})/g;
      let m;
      while ((m = re.exec(t)) !== null) {
        if (m[1]) {
          out.push("click@" + Math.round(Number(m[2]) / 40) * 40 + "," + Math.round(Number(m[3]) / 40) * 40);
        } else if (m[4]) {
          out.push("hotkey:" + m[4].replace(/['"\s]/g, "").toLowerCase());
        } else if (m[5]) {
          out.push("press:" + m[5].toLowerCase());
        } else if (m[6] !== undefined) {
          out.push("type:" + m[6].slice(0, 60));
        }
      }
      if (out.length === 0) {
        const flat = t
          .replace(/#[^\n]*/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (flat) out.push("raw:" + flat.slice(0, 120));
      }
    } catch (_e) {
      console.warn("[BlindRetry] atom parse fallback: " + (_e && _e.message ? _e.message : String(_e)));
      out.push("raw:?");
    }
    return out;
  };
  const _windowAtoms = steps
    .slice(-6)
    .flatMap((st) => (st.toolCalls || []).flatMap((tc) => _atomsOf(toolCallArgs(tc) ?? {})));
  if (_windowAtoms.length >= 3) {
    const _counts = new Map();
    for (const a of _windowAtoms) _counts.set(a, (_counts.get(a) || 0) + 1);
    let _topAtom = null;
    let _topN = 0;
    for (const [a, n] of _counts) {
      if (n > _topN) {
        _topN = n;
        _topAtom = a;
      }
    }
    if (_topN >= 3 && _topAtom && !_topAtom.startsWith("raw:?")) {
      return (
        "\n\n[\uD83D\uDD01 Note: you have performed the SAME action " +
        _topN +
        " times in your last " +
        _windowAtoms.length +
        " operations (" +
        _topAtom +
        ").\n" +
        "Another identical attempt will NOT change the screen — that click/keystroke is landing nowhere useful.\n" +
        "MANDATORY STRATEGY CHANGE before your next action:\n" +
        "  1. perceive() or a11y_snapshot() and READ the actual current screen.\n" +
        "  2. Say what is really blocking you (a dialog? the wrong window? a field that is not focused?).\n" +
        "  3. Use a DIFFERENT mechanism: a11y_find + a11y_click instead of blind coordinates, " +
        "keyboard navigation (Tab/Enter/Escape), or do the step through shell/CLI rather than the GUI.\n" +
        "You are still expected to COMPLETE the user's original task — keep working, do not stop.]"
      );
    }
  }
  return null;
}

let _laneBFingerprintSerializeFailures = 0;
let _laneBWarnedFingerprintSerialize = false;
module.exports = {
  detectTrueRepeatNudge,
  detectReadOnlyStagnationNudge,
  detectBlindRetryNudge,
  __laneBNudgeStats: () => ({
    fingerprintSerializeFailures: _laneBFingerprintSerializeFailures,
    warnedFingerprintSerialize: _laneBWarnedFingerprintSerialize,
  }),
};
