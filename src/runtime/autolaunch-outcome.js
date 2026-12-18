// autolaunch-outcome.js — "start with the computer" must not promise what the OS refused.
//
// WHY (code review 2026-11-23 10:55). save-startup-setting enables the OS auto-launch registration inside a try/catch that
// warns and then FALLS THROUGH to `return { success: true }`. The renderer's toggleAutoStart then shows
// "YOY will start with Windows!" regardless. So when the OS registration fails — module absent, unsigned build, policy
// block, missing permission — the user is told it worked, and finds out at the next boot when YOY is not there. That is a
// promise the app cannot keep, made in a green toast.
//
// This module turns the raw outcome into one sentence the UI can show, so "saved" and "the OS accepted it" are two
// different facts the user can tell apart.
"use strict";

/**
 * @param {{osError?: string|null, enabled: boolean}} input
 * @returns {{level:"success"|"warning", message:string, osApplied:boolean}}
 */
function describeAutoLaunchOutcome({ osError = null, enabled }) {
  const on = !!enabled;
  if (!osError) {
    return {
      level: "success",
      osApplied: true,
      message: on ? "YOY will start with your computer." : "YOY will no longer start with your computer.",
    };
  }
  // Persisted but not applied: say both halves. A user who reads only "saved" will be surprised at next boot; a user who
  // reads only "failed" will think the toggle did nothing.
  return {
    level: "warning",
    osApplied: false,
    message: on
      ? "Saved in YOY, but your system refused to register it — YOY will NOT start automatically until this is fixed."
      : "Saved in YOY, but your system kept the old startup entry — YOY may still start automatically.",
  };
}

module.exports = { describeAutoLaunchOutcome };
