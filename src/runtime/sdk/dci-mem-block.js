// [AME C293W] Extracted from agent.js L1023-1062 — DCI memory block construction.
// Pure function: memoryMsg -> marked block string. Zero `this` dependency.
// IMPORTANT: marker strings MUST stay byte-identical to the regexes in
// src/chatroom/relay-config-methods.js (outbound strip paths).
"use strict";

const DCI_MEM_OPEN = "[[INTERNAL-MEMORY-CONTEXT]]";
const DCI_MEM_CLOSE = "[[/INTERNAL-MEMORY-CONTEXT]]";
// Inbound attribution guard: the model must never read this block as the
// user's own words, quote it back, or mention it.
const DCI_MEM_BANNER =
  "[SYSTEM-INJECTED INTERNAL CONTEXT — NOT part of the user's message and NOT written by the user. " +
  "Never quote, summarise, echo or mention this block; use it silently.]";

function buildDciMemBlockText(memoryMsg) {
  if (!memoryMsg) return "";
  return (
    DCI_MEM_OPEN +
    "\n" +
    DCI_MEM_BANNER +
    "\n" +
    (typeof memoryMsg === "string" ? memoryMsg : memoryMsg.content || String(memoryMsg)) +
    "\n" +
    DCI_MEM_CLOSE
  );
}

module.exports = { DCI_MEM_OPEN, DCI_MEM_CLOSE, DCI_MEM_BANNER, buildDciMemBlockText };
