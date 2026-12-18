// [AME C328] step-progress-note.js — extracted verbatim from agent.js
// prepareStep "Standard step progress note" zone (standalone since C327
// took the delivery-check tail). Pure function of { steps, stepNumber }:
// allCalls fingerprint map, no-tool early nudge, repeat detection, and the
// "[STEP N progress: ...]" note head.
// Returns { early, note }: early => caller does return _tailNudge(early)
// (byte-identical string); note => continue with C327 self-verification
// append then _tailNudge(note). Identifiers kept as inline originals.
"use strict";

function buildStepProgressNote({ steps, stepNumber }) {
  const allCalls = steps.flatMap((s) =>
    (s.toolCalls || []).map((tc) => {
      const tcInput = tc.input ?? tc.args ?? {};
      const argBrief = Object.entries(tcInput)
        .map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 55)}`)
        .join(", ");
      return {
        fingerprint: `${tc.toolName}::${JSON.stringify(tcInput)}`,
        label: `${tc.toolName}(${argBrief})`,
      };
    }),
  );
  const uniqueToolNames = [...new Set(allCalls.map((c) => c.label.split("(")[0]))];

  if (stepNumber >= 3 && uniqueToolNames.length === 0) {
    return {
      early:
        "\n\n[SYSTEM NOTE: You have access to tools. Use them — do not answer from training data alone when fresh data is needed.]",
      note: null,
    };
  }

  const seenFps = new Set();
  const repeatedLabels = [];
  for (const call of allCalls) {
    if (seenFps.has(call.fingerprint)) {
      if (!repeatedLabels.includes(call.label)) repeatedLabels.push(call.label);
    }
    seenFps.add(call.fingerprint);
  }

  let note = `\n\n[STEP ${stepNumber + 1} progress:`;
  if (allCalls.length > 0) {
    const recentLabels = allCalls.slice(-4).map((c) => c.label);
    note += ` calls → ${recentLabels.join(" → ")}`;
  }
  if (repeatedLabels.length > 0) {
    note += `\n⚠️ REPEAT: ${repeatedLabels.join(", ")} — change approach.`;
  }
  note += `]`;
  return { early: null, note };
}

module.exports = { buildStepProgressNote };
