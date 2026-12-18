#!/usr/bin/env node
/**
 * W203 / R1 — Do the 19 files / 540K in deploy/chat-web/.wrangler/ get uploaded to Cloudflare Pages?
 *
 * Faithful replay of wrangler 4.152.0's Pages asset-selection code path, extracted verbatim
 * from /opt/homebrew/lib/node_modules/wrangler/wrangler-dist/cli.js:
 *
 *   const files = await fs.readdir(dir, { recursive: true });              // @7035305
 *   const { assetsIgnoreFunction } = await createAssetsIgnoreFunction(dir); // @7005531
 *   files.map(async (relativeFilepath) => {
 *     if (assetsIgnoreFunction(relativeFilepath)) { logger.debug("Ignoring asset:", ...); return; }
 *     ... // stat, size check, hash, upload
 *   })
 *
 *   function createAssetsIgnoreFunction(dir) {
 *     const cfAssetIgnorePath = path.resolve(dir, CF_ASSETS_IGNORE_FILENAME); // ".assetsignore"
 *     const ignorePatterns = [`/.assetsignore`, `/_redirects`, `/_headers`];
 *     const assetsIgnore = maybeGetFile(cfAssetIgnorePath);
 *     if (assetsIgnore !== undefined) ignorePatterns.push(...assetsIgnore.split("\n"));
 *     return { assetsIgnoreFunction: createPatternMatcher(ignorePatterns, true), ... };
 *   }
 *
 *   function createPatternMatcher(patterns, exclude) {
 *     const ignorer = ignore().add(patterns);
 *     return (filePath) => ignorer.test(filePath).ignored;
 *   }
 *
 * NOTE: there is NO .gitignore consultation anywhere on this path. (Verified: all 12
 * "gitignore" hits in the 14M bundle are unrelated — auto-appending `.wrangler` to
 * .gitignore, the deprecated Workers-Sites `site-include`/`site-exclude` help text,
 * and comments inside the bundled `ignore` lib.)
 *
 * Usage: node verify-assets-ignore.js [deployDir]
 *   exit 0 = no internal-state files would be uploaded   (SAFE)
 *   exit 1 = internal-state files WOULD be uploaded      (R1 CONFIRMED RISK)
 *   exit 2 = could not measure                           (UNMEASURABLE — never a pass)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const CF_ASSETS_IGNORE_FILENAME = '.assetsignore';
const REDIRECTS_FILENAME = '_redirects';
const HEADERS_FILENAME = '_headers';

// ignore@5.3.2 (local) vs ignore@5.3.1 (bundled in wrangler 4.152.0) — patch-level delta only.
const IGNORE_CANDIDATES = [
  '/Users/andyliteco.com.au/YOY/source/node_modules/eslint/node_modules/ignore',
  '/Users/andyliteco.com.au/YOY/source/node_modules/eslint-plugin-n/node_modules/ignore',
  '/opt/homebrew/lib/node_modules/npm-check/node_modules/ignore',
];

function loadIgnore() {
  for (const p of IGNORE_CANDIDATES) {
    try {
      return { ignore: require(p), from: p };
    } catch (_) {
      /* try next */
    }
  }
  return null;
}

// --- verbatim ports of wrangler's helpers -----------------------------------
function maybeGetFile(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return undefined;
    throw e;
  }
}

function createPatternMatcher(ignoreLib, patterns) {
  if (patterns.length === 0) return () => false;
  const ignorer = ignoreLib().add(patterns);
  return (filePath) => {
    try {
      return ignorer.test(filePath).ignored;
    } catch (_) {
      // the `ignore` lib throws on absolute / ".." paths — wrangler never feeds it those
      return false;
    }
  };
}

function createAssetsIgnoreFunction(ignoreLib, dir) {
  const cfAssetIgnorePath = path.resolve(dir, CF_ASSETS_IGNORE_FILENAME);
  const ignorePatterns = [
    `/${CF_ASSETS_IGNORE_FILENAME}`,
    `/${REDIRECTS_FILENAME}`,
    `/${HEADERS_FILENAME}`,
  ];
  let assetsIgnoreFilePresent = false;
  const assetsIgnore = maybeGetFile(cfAssetIgnorePath);
  if (assetsIgnore !== undefined) {
    assetsIgnoreFilePresent = true;
    ignorePatterns.push(...assetsIgnore.split('\n'));
  }
  return {
    assetsIgnoreFunction: createPatternMatcher(ignoreLib, ignorePatterns),
    assetsIgnoreFilePresent,
    ignorePatterns,
  };
}

// --- main -------------------------------------------------------------------
function main() {
  const dir = path.resolve(process.argv[2] || '/Users/andyliteco.com.au/YOY/source/deploy/chat-web');
  const loaded = loadIgnore();
  if (!loaded) {
    console.error('UNMEASURABLE: no loadable `ignore` package');
    return 2;
  }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`UNMEASURABLE: not a directory: ${dir}`);
    return 2;
  }

  let files;
  try {
    files = fs.readdirSync(dir, { recursive: true }); // same call wrangler makes
  } catch (e) {
    console.error('UNMEASURABLE: readdir failed:', e.message);
    return 2;
  }

  const { assetsIgnoreFunction, assetsIgnoreFilePresent, ignorePatterns } =
    createAssetsIgnoreFunction(loaded.ignore, dir);

  const uploaded = [];
  const ignored = [];
  for (const rel of files) {
    const abs = path.join(dir, rel);
    let st;
    try {
      st = fs.statSync(abs);
    } catch (_) {
      ignored.push({ rel, reason: 'stat-failed' });
      continue;
    }
    if (st.isDirectory() || st.isSymbolicLink()) {
      ignored.push({ rel, reason: 'dir-or-symlink' });
      continue;
    }
    if (assetsIgnoreFunction(rel)) {
      ignored.push({ rel, reason: 'assetsignore', size: st.size });
      continue;
    }
    uploaded.push({ rel, size: st.size });
  }

  const uploadedBytes = uploaded.reduce((a, f) => a + f.size, 0);
  const wranglerFiles = uploaded.filter((f) => /(^|\/)\.wrangler\//.test(f.rel));
  const wranglerBytes = wranglerFiles.reduce((a, f) => a + f.size, 0);

  // Sanity: the real assets MUST survive — an over-broad pattern would break the PWA.
  const mustKeep = [
    'index.html',
    'sw.js',
    'chat.js',
    'strings.js',
    'manifest.json',
    'icon-192.png',
    'icon-512.png',
    '_worker.js',
    'buildid.txt',
  ];
  const uploadedSet = new Set(uploaded.map((f) => f.rel));
  const missingRequired = mustKeep.filter((f) => !uploadedSet.has(f));

  const out = {
    at: new Date().toISOString(),
    dir,
    ignoreLib: loaded.from,
    ignoreLibVersion: (() => {
      try {
        return require(path.join(loaded.from, 'package.json')).version;
      } catch (_) {
        return 'unknown';
      }
    })(),
    assetsIgnoreFilePresent,
    ignorePatterns,
    filesSeen: files.length,
    uploadedCount: uploaded.length,
    uploadedBytes,
    ignoredCount: ignored.length,
    internalStateUploaded: {
      count: wranglerFiles.length,
      bytes: wranglerBytes,
      sample: wranglerFiles.slice(0, 25).map((f) => f.rel),
    },
    requiredAssetsStillUploaded: missingRequired.length === 0,
    missingRequired,
    uploadedList: uploaded.map((f) => `${f.rel} (${f.size}B)`),
  };

  console.log(JSON.stringify(out, null, 2));

  if (missingRequired.length > 0) {
    console.error(`\n❌ OVER-BLOCK: ${missingRequired.length} required asset(s) would NOT be uploaded: ${missingRequired.join(', ')}`);
    return 2;
  }
  if (wranglerFiles.length > 0) {
    console.error(
      `\n❌ R1 CONFIRMED RISK: ${wranglerFiles.length} file(s) / ${wranglerBytes}B of .wrangler/ internal state WOULD be uploaded to Pages.`
    );
    return 1;
  }
  console.error('✅ SAFE: zero .wrangler/ internal-state files would be uploaded; all required assets retained.');
  return 0;
}

process.exit(main());
