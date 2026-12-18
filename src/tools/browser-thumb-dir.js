"use strict";

/**
 * Default directory for throwaway browser-sensor thumbnails.
 *
 * One owner for the whole app: the IPC panel handler and enrichReport must
 * resolve the SAME directory, or a screenshot saved by one side is looked for
 * by the other under a different path. Keep this module dependency-free so
 * neither side has to require the other (that would be a require cycle).
 *
 * Priority: $YOY_DATA_ROOT (set by main.js on HQ builds — per-instance
 * isolation) → the OS temp dir. Never a hard-coded workstation path and never
 * a named home directory: every user's install lands somewhere it owns.
 */

const os = require("os");
const path = require("path");

function defaultThumbDir() {
  const root = process.env.YOY_DATA_ROOT || os.tmpdir();
  return path.join(root, "browser-sensor", "thumbs");
}

module.exports = { defaultThumbDir };
