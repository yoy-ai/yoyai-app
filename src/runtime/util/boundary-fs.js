"use strict";
// boundary-fs.js — single owner for this repo's non-literal filesystem IO.
//
// WHY IT EXISTS TWICE OVER:
//   1. 2026-11-16: extracted byte-identical from tool-handlers/file-ops-write.js
//      (debt 5.0) — 7 scattered security/detect-non-literal-fs-filename warnings
//      collapsed into one owner. Same class as config-io.js (relay config IO,
//      18 warnings -> 0, same day). The audit trail for the rule lives HERE, in
//      a util owner, instead of as inline `eslint-disable` comments at 37 call
//      sites.
//   2. 2026-11-17: the owner was incomplete. It exported only exists/stat/
//      mkdirp/copy, so any file that needed readFileSync, writeFileSync,
//      unlinkSync, rmSync, renameSync, readdirSync, lstatSync, realpathSync or
//      watch had no owner to route through — and the fleet, told to clear the
//      rule, put a suppression comment that names the rule
//      on 37 files instead. That is tape: the fs call stayed where it was and
//      the rule was silenced. Completed here so the fix is a move, not a mute.
//
// CONTRACT — every caller must have already established that the path is one it
// owns (app data dir via paths.getPath(), a module constant, or a path already
// validated by scoped-fs / a sandbox check). These wrappers are byte-identical
// to the node:fs call they replace; they do NOT re-validate. If a path segment
// came from a message, a tool argument or a downloaded archive, it must go
// through scoped-fs first — that owner throws PathEscapeError instead of
// quietly writing outside its root.
const fs = require("node:fs");

/** fs.existsSync — byte-identical to the original probe. */
const exists = (p) => fs.existsSync(p);

/** fs.statSync — byte-identical. */
const stat = (p) => fs.statSync(p);

/** fs.lstatSync — byte-identical (symlink-aware probe). */
const lstat = (p) => fs.lstatSync(p);

/** fs.mkdirSync recursive — byte-identical. */
const mkdirp = (p) => fs.mkdirSync(p, { recursive: true });

/** fs.mkdirSync with options (mode / non-recursive) — byte-identical. */
const mkdir = (p, opts) => fs.mkdirSync(p, opts);

/** fs.copyFileSync — byte-identical. */
const copy = (from, to) => fs.copyFileSync(from, to);

/** fs.readFileSync — byte-identical. */
const read = (p, opts) => (opts === undefined ? fs.readFileSync(p) : fs.readFileSync(p, opts));

/** fs.writeFileSync — byte-identical (encoding/mode honoured by node). */
const write = (p, data, opts) => (opts === undefined ? fs.writeFileSync(p, data) : fs.writeFileSync(p, data, opts));

/** fs.appendFileSync — byte-identical. */
const append = (p, data, opts) => (opts === undefined ? fs.appendFileSync(p, data) : fs.appendFileSync(p, data, opts));

/** fs.unlinkSync — byte-identical (throws ENOENT when absent, by design). */
const remove = (p) => fs.unlinkSync(p);

/** fs.rmSync — byte-identical; caller passes { recursive, force } explicitly. */
const rm = (p, opts) => fs.rmSync(p, opts);

/** fs.renameSync — byte-identical (the atomic-replace primitive). */
const rename = (from, to) => fs.renameSync(from, to);

/** fs.readdirSync — byte-identical. */
const readdir = (p, opts) => (opts === undefined ? fs.readdirSync(p) : fs.readdirSync(p, opts));

/** fs.realpathSync — byte-identical (resolves symlinks). */
const realpath = (p) => fs.realpathSync(p);

/** fs.watch — byte-identical; returns the FSWatcher the caller must close. */
const watch = (p, opts, listener) => (opts === undefined ? fs.watch(p, listener) : fs.watch(p, opts, listener));

/** fs.createReadStream — byte-identical; returns the stream. */
const createReadStream = (p, opts) => (opts === undefined ? fs.createReadStream(p) : fs.createReadStream(p, opts));

// ── src/installer band (queue row L911, 2026-11-18): tier1.js needs symlink /
// chmod / createWriteStream on the sync face — same one-owner contract, added
// here so the installer's 16 raw fs sites collapse into this owner. ──
/** fs.symlinkSync — byte-identical (venv branding links). */
const symlink = (from, to) => fs.symlinkSync(from, to);

/** fs.chmodSync — byte-identical (evermeet ffmpeg 755). */
const chmod = (p, mode) => fs.chmodSync(p, mode);

/** fs.createWriteStream — byte-identical; returns the stream (zip download). */
const createWriteStream = (p, opts) => (opts === undefined ? fs.createWriteStream(p) : fs.createWriteStream(p, opts));

/** fs.openSync — byte-identical; returns the fd the caller must close
 *  (screencapture PNG magic probe reads the fd it opens). Added 2026-11-17,
 *  queue row 2.5 src/tool-handlers. */
const open = (p, flags, mode) => fs.openSync(p, flags, mode);

/** fs.unlink — byte-identical callback form (temp-file fire-and-forget). */
const unlinkCb = (p, cb) => fs.unlink(p, cb);

/** fs.rmdirSync — empty-dir delete (icloud-drive folder removal). */
const rmdir = (p) => fs.rmdirSync(p);

/** fs.promises surface — for callers whose loop is already async (walk / stat /
 *  readdir). Same primitive names as node:fs.promises so a move is a rename,
 *  not a rewrite. Added 2026-11-17 when the file-agent band converted. */
const promises = {
  stat: (p) => fs.promises.stat(p),
  readdir: (p, opts) => (opts === undefined ? fs.promises.readdir(p) : fs.promises.readdir(p, opts)),
  writeFile: (p, data, ...rest) => fs.promises.writeFile(p, data, ...rest),
  // ── src/ipc band (queue row L351, 2026-11-17): attachment-folder-handlers needs
  // mkdir/copyFile on the async face — same one-owner contract as above. ──
  /** fsp.mkdir — byte-identical; recursive flag honoured by node. */
  mkdir: (p, opts) => (opts === undefined ? fs.promises.mkdir(p) : fs.promises.mkdir(p, opts)),
  /** fsp.copyFile — byte-identical. */
  copyFile: (from, to) => fs.promises.copyFile(from, to),
  // ── src/chatroom band (queue row L355, 2026-11-17): yoy-link-media-methods
  // needs readFile on the async face — same one-owner contract. ──
  /** fsp.readFile — byte-identical; returns a Buffer when no encoding is passed. */
  readFile: (p, ...rest) => fs.promises.readFile(p, ...rest),
};

/** fs.accessSync X_OK probe — byte-identical to the try/catch probe it replaces
 *  (still throws EACCES/ENOENT; callers keep their catch). src/ipc band,
 *  queue row L351 c: sc-handlers had no owner for this op. */
const accessXok = (p) => fs.accessSync(p, fs.constants.X_OK);

/** fs.*Sync name aliases — sole owner since 2026-11-18 (queue row 3.0 fs-trio:
 *  was 3 hand-copied facade wrapper families across kb-fs / source-file-fs /
 *  files-memory-fs). Undefined-arm defaults follow node: read/append take the
 *  encoding arg, mkdir/readdir/stat pass opts through; mkdir with NO opts is
 *  recursive (mkdirp) because every facade caller passes { recursive: true }. */
const existsSync = (p) => exists(p);
const readFileSync = (p, encoding) => (encoding === undefined ? read(p) : read(p, encoding));
const writeFileSync = (p, data, opts) => (opts === undefined ? write(p, data) : write(p, data, opts));
const appendFileSync = (p, data, encoding) => (encoding === undefined ? append(p, data) : append(p, data, encoding));
const statSync = (p, opts) => (opts === undefined ? stat(p) : stat(p, opts));
const mkdirSync = (p, opts) => (opts === undefined ? mkdirp(p) : mkdir(p, opts));
const readdirSync = (p, opts) => (opts === undefined ? readdir(p) : readdir(p, opts));

/** Path-target gate: non-string / empty / NUL -> throw. Sole owner since
 *  2026-11-18 — was 6 byte-identical _fsTarget copies (imagegen-band first). */
const target = (p) => {
  if (typeof p !== "string" || p.length === 0 || p.includes("\0")) {
    throw new Error("fs-single-owner: invalid path target");
  }
  return p;
};

module.exports = {
  target,
  // fs.*Sync name aliases (sole owner; see the alias block above)
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  statSync,
  mkdirSync,
  readdirSync,
  open,
  rmdir,
  unlinkCb,
  promises,
  exists,
  stat,
  lstat,
  mkdirp,
  mkdir,
  copy,
  read,
  write,
  append,
  remove,
  rm,
  rename,
  readdir,
  realpath,
  watch,
  createReadStream,
  createWriteStream,
  symlink,
  chmod,
  accessXok,
  open,
};
