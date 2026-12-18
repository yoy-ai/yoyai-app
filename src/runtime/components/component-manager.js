/**
 * component-manager.js — user-initiated third-party components
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY (Boss directive 2026-11-29): the installer must STOP bundling third-party
 * binaries. `gh` alone was 122 MB of a 386 MB DMG, and shipping a GPL ffmpeg
 * build inside our package is redistribution exposure — and the installer is the
 * exact package real users receive. Instead the app ASKS the user to install
 * recommended components from the named official publisher, then pulls them in.
 *
 * Contract:
 *   - Nothing is ever written into the app bundle. Installs land in
 *     <dataDir>/components/<id>/<version>/ with a manifest recording the source
 *     URL, sha256, licence and installed-at time.
 *   - No silent network calls and no telemetry: network I/O happens only from an
 *     explicit install()/verify() initiated by the user pressing a button.
 *   - Failure leaves no half-installed state: work happens in <root>/.tmp-…,
 *     then an atomic rename into place; every failure path removes the temp dir.
 *   - A missing component never surfaces as a bare ENOENT: missing() returns a
 *     ComponentError carrying a plain-language userMessage (licence, size,
 *     publisher, where to click).
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");
const crypto = require("crypto");
const https = require("https");
const http = require("http");
const { execFileSync } = require("child_process");
// [RATCHET 2026-11-29] canonical bounded once-log owner (src/runtime/once-log.js):
// first hit per site logs unconditionally (logger.warn), repeats counted,
// MAX_SITES ring-capped. Every catch below routes its swallow through here
// so the silent-catch ratchet sees a real, unconditional trail.
const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");

const _warnOnce = makeWarnOnce("ComponentManager");

// Bounded sink for every swallowed probe error in this module. Never throws and
// never logs from inside a catch (repo ratchet: no silent catches).
const SWALLOW_CAP = 8;
const _swallowed = [];
function _noteSwallowed(site, e) {
  const msg = e && e.message ? e.message : String(e);
  if (_swallowed.length >= SWALLOW_CAP) _swallowed.shift();
  _swallowed.push(`${site}: ${msg.slice(0, 200)}`);
  _warnOnce(`components:${site}`, msg); // unconditional first-hit trail (ratchet-credited)
}
function swallowedErrors() {
  return _swallowed.slice();
}

const DEFAULT_REGISTRY = path.join(__dirname, "registry.json");
const MANIFEST_NAME = "manifest.json";
const REQUIRED_COMPONENT_FIELDS = [
  "id",
  "name",
  "why",
  "license",
  "publisher",
  "required",
  "installTarget",
  "downloads",
];
const SHA256_RE = /^[0-9a-f]{64}$/;

// ─── errors ────────────────────────────────────────────────────────────────
class ComponentError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = "ComponentError";
    this.code = code;
    Object.assign(this, extra || {});
  }
}

// ─── fs single owner ───────────────────────────────────────────────────────
// Every path here is runtime-built (dataDir comes from Electron userData), so a
// real guard beats a lint suppression: reject non-strings, empty paths and any
// traversal segment before touching the filesystem.
function _fsSafe(target, why) {
  if (typeof target !== "string" || !target) throw new TypeError(`fs path must be a non-empty string (${why})`);
  if (target.split(/[\\/]+/).includes("..")) throw new Error(`fs path rejected: traversal segment (${why})`);
  return target;
}
function _exists(p) {
  try {
    return fs.existsSync(_fsSafe(p, "exists"));
  } catch (e) {
    _noteSwallowed("exists", e);
    return false;
  }
}
function _mkdirp(p) {
  fs.mkdirSync(_fsSafe(p, "mkdir"), { recursive: true });
}
function _rmrf(p) {
  try {
    fs.rmSync(_fsSafe(p, "rm"), { recursive: true, force: true });
  } catch (e) {
    _noteSwallowed("rm", e); // caller already failed; temp-dir leaks are reported, not thrown
    return; // best-effort cleanup only — the original failure is what surfaces
  }
}
function _pruneEmptyDir(dir) {
  try {
    if (_exists(dir) && fs.readdirSync(_fsSafe(dir, "readdir")).length === 0) fs.rmdirSync(dir);
    return true;
  } catch (e) {
    _noteSwallowed("prune-empty-parent", e);
    return false; // real signal: the empty parent survived, the component tree did not
  }
}
function _readJson(p) {
  const text = fs.readFileSync(_fsSafe(p, "read"), "utf8");
  try {
    return JSON.parse(text);
  } catch (e) {
    // A corrupt registry/manifest is a named failure, never a bare SyntaxError
    // (json-parse-guard W51: the production tree must stay on zero unprotected sites).
    throw new Error(`component json unreadable at ${p}: ${emsg(e)}`);
  }
}

// ─── registry ──────────────────────────────────────────────────────────────
/**
 * Load and validate the declarative registry.
 * Throws with a field list when a component is under-declared — the Components
 * screen must be able to state licence, size and source BEFORE any download.
 */
function loadRegistry(registryPath) {
  const file = registryPath || DEFAULT_REGISTRY;
  const raw = _readJson(file);
  if (!raw || typeof raw !== "object") throw new Error("registry: not an object");
  if (raw.schemaVersion !== 1) throw new Error(`registry: unsupported schemaVersion ${raw.schemaVersion}`);
  if (!Array.isArray(raw.components) || raw.components.length === 0) throw new Error("registry: components[] missing");

  const seen = new Set();
  for (const c of raw.components) {
    const label = c && c.id ? c.id : "(component without id)";
    const missing = REQUIRED_COMPONENT_FIELDS.filter((f) => c[f] === undefined || c[f] === null);
    if (missing.length)
      throw new Error(`registry: component ${label} missing required field(s): ${missing.join(", ")}`);
    if (seen.has(c.id)) throw new Error(`registry: duplicate component id ${c.id}`);
    seen.add(c.id);
    if (typeof c.required !== "boolean") throw new Error(`registry: component ${label} required must be boolean`);
    if (typeof c.installTarget !== "string" || !c.installTarget.startsWith("components/")) {
      throw new Error(`registry: component ${label} installTarget must start with components/`);
    }
    if (!Array.isArray(c.downloads) || c.downloads.length === 0) {
      throw new Error(`registry: component ${label} downloads must be a non-empty array`);
    }
    for (const d of c.downloads) {
      if (typeof d.url !== "string" || !d.url.startsWith("https://")) {
        throw new Error(`registry: component ${label} download url must be https`);
      }
      if (typeof d.size !== "number" || d.size <= 0)
        throw new Error(`registry: component ${label} download size missing`);
      const pinned = typeof d.sha256 === "string" && SHA256_RE.test(d.sha256);
      const explained = d.sha256 === null && typeof d.sha256Policy === "string" && d.sha256Policy.length > 0;
      if (!pinned && !explained) {
        throw new Error(`registry: component ${label} needs a sha256 or an explicit sha256Policy`);
      }
    }
  }
  return raw;
}

// ─── paths ─────────────────────────────────────────────────────────────────
function componentsRoot(dataDir) {
  return getPath("components", dataDir);
}
function componentDir(dataDir, cmp) {
  return path.join(dataDir, cmp.installTarget);
}
function manifestPath(dir) {
  return path.join(dir, MANIFEST_NAME);
}

// ─── manifest ──────────────────────────────────────────────────────────────
function readManifest(dir) {
  const p = manifestPath(dir);
  if (!_exists(p)) return null;
  try {
    return _readJson(p);
  } catch (e) {
    _noteSwallowed("manifest-read", e);
    return null;
  }
}

/**
 * Write a manifest into a directory. Exported for tests, and used by install()
 * on the staging dir before the atomic rename.
 */
function writeManifestForTest(dir, obj) {
  _mkdirp(dir);
  const files = (obj.files || []).map((f) =>
    typeof f === "string" ? { path: f, sha256: obj.storedSha256 || null } : f,
  );
  const manifest = {
    id: obj.id,
    version: obj.version,
    installedAt: obj.installedAt || new Date().toISOString(),
    sourceUrl: obj.sourceUrl,
    publisher: obj.publisher || null,
    license: obj.license,
    storedSha256: obj.storedSha256 || null,
    sizeBytes: obj.sizeBytes || null,
    // [COMP-ARCH-GATE 2026-12-05] when the binary was last proven executable
    // on THIS machine at install time (null for data-file components).
    execProbeAt: obj.execProbeAt || null,
    files,
  };
  fs.writeFileSync(manifestPath(dir), JSON.stringify(manifest, null, 2));
  return manifest;
}

// ─── helpers ───────────────────────────────────────────────────────────────
function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(_fsSafe(filePath, "hash")));
  return hash.digest("hex");
}

function formatSize(bytes) {
  if (!bytes || bytes <= 0) return "unknown size";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function selectDownload(cmp, platform, arch) {
  const pick = (cmp.downloads || []).find(
    (d) => (d.os === platform || d.os === "any") && (d.arch === arch || d.arch === "any"),
  );
  if (!pick) {
    throw new ComponentError(
      "COMPONENT_NO_BUILD",
      `${cmp.name}: no build published for ${platform}/${arch}. Open Settings → Capabilities → Components to see the supported platforms.`,
      { componentId: cmp.id },
    );
  }
  return pick;
}

function findBinary(dir, binName, depth) {
  const maxDepth = typeof depth === "number" ? depth : 6;
  if (maxDepth < 0 || !_exists(dir)) return null;
  let entries;
  try {
    entries = fs.readdirSync(_fsSafe(dir, "readdir"), { withFileTypes: true });
  } catch (e) {
    _noteSwallowed("readdir", e);
    return null;
  }
  for (const ent of entries) {
    if ((ent.isFile() || ent.isSymbolicLink()) && ent.name === binName) return path.join(dir, ent.name);
  }
  for (const ent of entries) {
    if (ent.isDirectory()) {
      const hit = findBinary(path.join(dir, ent.name), binName, maxDepth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

function _chmodExecutable(filePath) {
  try {
    fs.chmodSync(_fsSafe(filePath, "chmod"), 0o755);
  } catch (e) {
    _noteSwallowed("chmod", e); // non-fatal: extraction may already carry the exec bit
  }
}

// ─── default downloader (https with one redirect hop, streamed to disk) ────
function defaultDownloader({ url, destPath, onProgress }) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    };
    const req = mod.get(url, { timeout: 30000, headers: { "User-Agent": "YOY-ComponentManager" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return defaultDownloader({ url: res.headers.location, destPath, onProgress }).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return fail(new Error(`HTTP ${res.statusCode} from ${url}`));
      }
      const total = Number(res.headers["content-length"] || 0);
      const out = fs.createWriteStream(_fsSafe(destPath, "download"));
      let done = 0;
      res.on("data", (chunk) => {
        done += chunk.length;
        if (typeof onProgress === "function" && total > 0) {
          try {
            onProgress(done, total, Math.floor((done / total) * 100));
          } catch (e) {
            _noteSwallowed("progress-callback", e);
            return; // a broken UI progress hook must never abort the transfer
          }
        }
      });
      out.on("error", fail);
      res.on("error", fail);
      res.pipe(out);
      out.on("finish", () => {
        out.close(() => {
          if (settled) return;
          settled = true;
          resolve();
        });
      });
    });
    req.on("timeout", () => req.destroy(new Error("download timeout: no data for 30s")));
    req.on("error", fail);
  });
}

// ─── zip extraction ────────────────────────────────────────────────────────
function _tryExecAttempt(a) {
  try {
    execFileSync(a.cmd, a.args, { stdio: "pipe", timeout: 120000 });
    return { ok: true, err: null };
  } catch (e) {
    _noteSwallowed(`extract:${a.cmd}`, e);
    return { ok: false, err: e }; // real signal: caller decides whether to try the next tool
  }
}

function extractTarGz(tarPath, destDir) {
  _mkdirp(destDir);
  const attempts = [
    { cmd: "tar", args: ["-xzf", tarPath, "-C", destDir] },
    { cmd: "bsdtar", args: ["-xf", tarPath, "-C", destDir] }, // macOS bsdtar reads gz transparently
  ];
  let lastErr = null;
  for (const a of attempts) {
    const r = _tryExecAttempt(a);
    if (r.ok) return true;
    lastErr = r.err;
  }
  throw new Error(`tar extraction failed for ${path.basename(tarPath)}: ${emsg(lastErr)}`);
}

function extractZip(zipPath, destDir) {
  _mkdirp(destDir);
  const attempts = [
    { cmd: "unzip", args: ["-qq", "-o", zipPath, "-d", destDir] },
    { cmd: "ditto", args: ["-x", "-k", zipPath, destDir] }, // macOS fallback
  ];
  let lastErr = null;
  for (const a of attempts) {
    const r = _tryExecAttempt(a);
    if (r.ok) return true;
    lastErr = r.err;
  }
  throw new Error(`unzip failed for ${path.basename(zipPath)}: ${emsg(lastErr)}`);
}

// ─── manager ───────────────────────────────────────────────────────────────
function createComponentManager(opts) {
  const options = opts || {};
  const dataDir = options.dataDir;
  if (typeof dataDir !== "string" || !dataDir) throw new TypeError("createComponentManager: dataDir required");
  const registry = options.registry || loadRegistry(options.registryPath);
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const downloader = options.downloader || defaultDownloader;
  const logger = options.logger || null;
  // [COMP-ARCH-GATE 2026-12-05] Install-time exec probe. The evermeet x86_64
  // ffmpeg incident: a binary that cannot EXECUTE on this machine was staged,
  // chmod 755, manifest-recorded and published as "installed" — the death was
  // only discovered when the user pressed the mic. Same failure-mode law as
  // CHECKSUM_MISMATCH: a binary that cannot run here never gets published.
  // Injectable for tests; default = one real execFileSync attempt.
  const execProbe = typeof options.execProbe === "function" ? options.execProbe : _defaultExecProbe;

  /**
   * Probe one staged binary for actual executability on THIS machine.
   * TIMEOUT-shaped failures are load signals, never death (resolver doctrine:
   * busy ≠ dead — see classifyFfmpegFailure in ipc/ffmpeg-resolver.js).
   * @param {string} binPath absolute staged binary path
   * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
   */
  async function _defaultExecProbe(binPath) {
    const { execFile } = require("child_process");
    return new Promise((resolve) => {
      execFile(binPath, ["-version"], { timeout: 10000, windowsHide: true }, (err, _stdout, _stderr) => {
        if (!err) return resolve({ ok: true });
        const code = String((err && err.code) || "");
        const msg = String((err && err.message) || "");
        if (err.killed === true || code === "ETIMEDOUT" || /timed out|timeout/i.test(msg)) {
          return resolve({ ok: true, note: "probe timeout treated as load signal" });
        }
        resolve({ ok: false, reason: `${code} ${msg}`.trim().slice(0, 200) });
      });
    });
  }

  function get(id) {
    const cmp = (registry.components || []).find((c) => c.id === id);
    if (!cmp) throw new ComponentError("COMPONENT_UNKNOWN", `Unknown component: ${id}`, { componentId: id });
    return cmp;
  }

  function statusOf(cmp) {
    const dir = componentDir(dataDir, cmp);
    const manifest = readManifest(dir);
    if (!manifest) return { status: "not-installed", dir, manifest: null };
    if (manifest.version !== cmp.version) return { status: "needs-update", dir, manifest };
    return { status: "installed", dir, manifest };
  }

  function list() {
    return (registry.components || []).map((cmp) => {
      const st = statusOf(cmp);
      const dl = selectDownloadSafe(cmp);
      return {
        id: cmp.id,
        name: cmp.name,
        kind: cmp.kind || null,
        why: cmp.why,
        license: cmp.license,
        licenseUrl: cmp.licenseUrl || null,
        publisher: cmp.publisher,
        required: cmp.required,
        version: cmp.version,
        sizeBytes: dl ? dl.size : null,
        sizeLabel: dl ? formatSize(dl.size) : "unknown size",
        sourceUrl: dl ? dl.url : null,
        checksumPolicy: dl ? dl.sha256Policy || "pinned" : null,
        status: st.status,
        installedVersion: st.manifest ? st.manifest.version : null,
        installedAt: st.manifest ? st.manifest.installedAt : null,
        installPath: st.dir,
      };
    });
  }

  function selectDownloadSafe(cmp) {
    try {
      return selectDownload(cmp, platform, arch);
    } catch (e) {
      _noteSwallowed("select-download", e);
      return null;
    }
  }

  /** Plain-language explanation for a component that is not installed. */
  function missing(id) {
    const cmp = get(id);
    const dl = selectDownloadSafe(cmp);
    const size = dl ? formatSize(dl.size) : "unknown size";
    const source = cmp.publisher;
    const userMessage =
      `${cmp.name} is not installed. ${cmp.why} ` +
      `Licence: ${cmp.license}. Download size: ${size}. ` +
      `It is downloaded only when you choose Install in Settings → Capabilities → Components, from the official publisher: ${source}.`;
    return new ComponentError("COMPONENT_MISSING", userMessage, {
      componentId: cmp.id,
      componentName: cmp.name,
      userMessage,
      license: cmp.license,
      sizeLabel: size,
      publisher: source,
      action: "Settings → Capabilities → Components",
    });
  }

  /**
   * Resolve an executable: components dir first, PATH only as a fallback.
   * Returns {ok:true, path, source:'components'|'path'} or {ok:false, error}.
   */
  function resolveBinaryOrExplain(id, binName, resolveOpts) {
    const ro = resolveOpts || {};
    const cmp = get(id);
    const st = statusOf(cmp);
    if (st.manifest) {
      const hit = findBinary(st.dir, binName);
      if (hit) return { ok: true, path: hit, source: "components", componentId: id };
    }
    if (typeof ro.pathLookup === "function") {
      const p = ro.pathLookup(binName);
      if (p && _exists(p)) return { ok: true, path: p, source: "path", componentId: id };
    }
    return { ok: false, error: missing(id), componentId: id };
  }

  /**
   * Download + verify sha256 + unpack + record manifest, atomically.
   * Any failure removes the temp dir: no half-installed state.
   */
  async function install(id, installOpts) {
    const io = installOpts || {};
    const cmp = get(id);
    const dl = selectDownload(cmp, platform, arch);
    const root = componentsRoot(dataDir);
    _mkdirp(root);

    const tmpDir = path.join(root, `.tmp-${id}-${crypto.randomBytes(6).toString("hex")}`);
    _mkdirp(tmpDir);

    const isFile = dl.archive === "file";
    const artifactName = isFile
      ? cmp.artifactName || path.basename(new URL(dl.url).pathname)
      : `download.${dl.archive === "zip" ? "zip" : dl.archive === "targz" ? "tar.gz" : "bin"}`;
    const downloadPath = path.join(tmpDir, artifactName);

    try {
      if (typeof io.onProgress === "function") io.onProgress(0, dl.size, 0);
      await downloader({
        url: dl.url,
        destPath: downloadPath,
        onProgress: io.onProgress,
        expectedSize: dl.size,
        componentId: id,
      });

      // Verify BEFORE unpacking — a corrupt archive must never reach the stage dir.
      const observed = sha256File(downloadPath);
      if (typeof dl.sha256 === "string" && SHA256_RE.test(dl.sha256) && observed !== dl.sha256) {
        throw new ComponentError(
          "CHECKSUM_MISMATCH",
          `Checksum mismatch for ${cmp.name}: expected ${dl.sha256.slice(0, 16)}…, got ${observed.slice(0, 16)}…. Nothing was installed.`,
          { componentId: id, expected: dl.sha256, observed },
        );
      }

      const stageDir = path.join(tmpDir, "stage");
      _mkdirp(stageDir);
      if (isFile) {
        const dest = path.join(stageDir, artifactName);
        fs.copyFileSync(_fsSafe(downloadPath, "copy-src"), _fsSafe(dest, "copy-dst"));
        _chmodExecutable(dest);
      } else if (dl.archive === "zip") {
        extractZip(downloadPath, stageDir);
      } else if (dl.archive === "targz") {
        extractTarGz(downloadPath, stageDir);
      } else {
        throw new Error(`unsupported archive type: ${dl.archive}`);
      }

      // Record what actually landed, with per-file hashes.
      const installedFiles = [];
      const declaredBins = Array.isArray(cmp.binaries) ? cmp.binaries : [];
      for (const bin of declaredBins) {
        const found = findBinary(stageDir, bin);
        if (found) {
          _chmodExecutable(found);
          installedFiles.push({ path: path.relative(stageDir, found), sha256: sha256File(found) });
        }
      }
      if (isFile) {
        installedFiles.push({ path: artifactName, sha256: observed });
      } else if (installedFiles.length === 0) {
        // Archive with no declared binary hit: still record every top-level file
        // so Verify has something concrete to re-check.
        for (const name of fs.readdirSync(stageDir)) {
          const full = path.join(stageDir, name);
          if (fs.statSync(full).isFile()) installedFiles.push({ path: name, sha256: sha256File(full) });
        }
      }

      // [COMP-ARCH-GATE 2026-12-05] Exec probe BEFORE publish — a binary that
      // cannot execute on THIS machine (wrong arch: the evermeet x86_64-on-M4
      // incident; corrupt ELF; missing interpreter) must never reach the
      // components dir. Same atomicity law as CHECKSUM_MISMATCH: refuse + leave
      // nothing behind (the finally block removes the tmp tree).
      // A probe that THROWS is classified here — never allowed to escape raw:
      // TIMEOUT-shaped throw = load signal (resolver doctrine: busy ≠ dead);
      // anything else = death evidence.
      const probedBins = [];
      for (const bin of declaredBins) {
        const found = findBinary(stageDir, bin);
        if (found) {
          let verdict = null;
          try {
            verdict = await execProbe(found);
          } catch (probeErr) {
            if (logger && typeof logger.warn === "function") {
              logger.warn(
                `[components] exec probe threw for ${id}/${bin}: ${probeErr && probeErr.message ? probeErr.message : probeErr}`,
              );
            }
            _noteSwallowed("exec-probe-throw", probeErr); // bounded ring, same as every probe in this module
            const pCode = String((probeErr && probeErr.code) || "");
            const pMsg = String((probeErr && probeErr.message) || "");
            const isLoadSignal =
              !!probeErr &&
              (probeErr.killed === true ||
                pCode === "ETIMEDOUT" ||
                /timed out|timeout/i.test(pMsg) ||
                /^(EAGAIN|EMFILE|ENFILE|ETIMEDOUT)$/.test(pCode));
            verdict = isLoadSignal
              ? { ok: true, note: "probe load signal — busy never condemns" }
              : { ok: false, reason: `${pCode} ${pMsg}`.trim().slice(0, 200) };
          }
          if (!verdict || verdict.ok !== true) {
            throw new ComponentError(
              "COMPONENT_EXEC_PROBE",
              `${cmp.name}: the downloaded binary cannot run on this machine (${bin}: ${verdict && verdict.reason ? verdict.reason : "unknown probe failure"}). Nothing was installed — the publisher's build does not match this system.`,
              { componentId: id, binary: bin, probeReason: verdict && verdict.reason },
            );
          }
          probedBins.push({ path: path.relative(stageDir, found), execProbeOk: true });
        }
      }
      const execProbeAt = probedBins.length > 0 ? new Date().toISOString() : null;

      writeManifestForTest(stageDir, {
        id,
        version: cmp.version,
        sourceUrl: dl.url,
        publisher: cmp.publisher,
        license: cmp.license,
        storedSha256: observed,
        sizeBytes: dl.size,
        files: installedFiles,
        execProbeAt,
      });

      // Atomic publish: parent dir must exist, final name must not be a partial tree.
      const finalDir = componentDir(dataDir, cmp);
      _mkdirp(path.dirname(finalDir));
      if (_exists(finalDir)) _rmrf(finalDir); // replacing an older/partial install
      fs.renameSync(_fsSafe(stageDir, "rename-src"), _fsSafe(finalDir, "rename-dst"));

      return { ok: true, id, version: cmp.version, installPath: finalDir, sha256: observed, files: installedFiles };
    } catch (e) {
      if (logger && typeof logger.warn === "function" && e && e.code !== "CHECKSUM_MISMATCH") {
        logger.warn(`[components] install failed for ${id}: ${emsg(e)}`);
      }
      throw e;
    } finally {
      _rmrf(tmpDir); // success or failure: nothing half-written survives
    }
  }

  /** Re-check installed artifacts against the recorded manifest hashes. */
  function verify(id) {
    const cmp = get(id);
    const st = statusOf(cmp);
    if (!st.manifest) return { ok: false, reason: "not installed", componentId: id };
    const files = st.manifest.files || [];
    if (!files.length) return { ok: false, reason: "manifest records no files to hash", componentId: id };
    for (const f of files) {
      const rel = typeof f === "string" ? f : f.path;
      const expected = typeof f === "string" ? st.manifest.storedSha256 : f.sha256;
      const full = path.join(st.dir, rel);
      if (!_exists(full)) return { ok: false, reason: `missing file: ${rel}`, componentId: id };
      let actual;
      try {
        actual = sha256File(full);
      } catch (e) {
        // An artifact that cannot be read (permissions, disk failure) is a
        // clean named failure — never a bare EACCES/ENOENT throw out of verify().
        return { ok: false, reason: `unreadable file: ${rel} (${emsg(e)})`, componentId: id };
      }
      if (expected && actual !== expected) {
        return {
          ok: false,
          reason: `hash mismatch for ${rel}: expected ${expected.slice(0, 16)}…, got ${actual.slice(0, 16)}…`,
          componentId: id,
          expected,
          actual,
        };
      }
    }
    return { ok: true, componentId: id, version: st.manifest.version, checkedAt: new Date().toISOString() };
  }

  /**
   * One-click repair (Boss dispatch 2026-11-30: "recovery must be one click,
   * not a support ticket"). If verify() reports the install unhealthy — a
   * flipped byte, a deleted tree, a missing manifest — re-download through
   * the SAME install() path (checksum → stage → atomic rename), so repair and
   * a fresh install can never diverge. A healthy component is a strict no-op:
   * no network, no disk churn, mtime untouched.
   */
  async function repair(id) {
    get(id); // throws COMPONENT_UNKNOWN for an id outside the registry
    const v = verify(id);
    if (v.ok) {
      return {
        ok: true,
        repaired: false,
        reason: "healthy: no repair needed",
        componentId: id,
        verifiedAt: v.checkedAt,
      };
    }
    const result = await install(id);
    return {
      ok: true,
      repaired: true,
      componentId: id,
      was: v.reason,
      version: result.version,
      installPath: result.installPath,
    };
  }

  /** Remove one component's install tree. Manifest goes with it. */
  function remove(id) {
    const cmp = get(id);
    const dir = componentDir(dataDir, cmp);
    if (!_exists(dir)) return { ok: true, id, removed: false };
    _rmrf(dir);
    // Prune the now-empty <components>/<id> parent so "removed" really means gone.
    const parent = path.join(componentsRoot(dataDir), id);
    _pruneEmptyDir(parent);
    return { ok: true, id, removed: true };
  }

  return { registry, get, list, install, verify, repair, remove, missing, resolveBinaryOrExplain, statusOf, dataDir };
}

/**
 * Sync helper for runtime resolvers (screen-recorder, ipc/ffmpeg-resolver,
 * whisper paths): the components-dir executable for an id, or null.
 * Cheap by design — no registry validation, no network.
 */
function componentBinFor(dataDir, componentId, binName) {
  if (typeof dataDir !== "string" || !dataDir) return null;
  const dir = path.join(componentsRoot(dataDir), componentId);
  return findBinary(dir, binName);
}

module.exports = {
  loadRegistry,
  createComponentManager,
  componentDir,
  componentsRoot,
  componentBinFor,
  writeManifestForTest,
  readManifest,
  sha256File,
  formatSize,
  swallowedErrors,
  ComponentError,
  DEFAULT_REGISTRY,
};
