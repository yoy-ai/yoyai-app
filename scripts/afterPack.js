// ============================================================
// afterPack.js — electron-builder hook (macOS)
// ------------------------------------------------------------
// Runs after the .app bundle is packed, BEFORE DMG creation
// and BEFORE electron-builder's own code-signing step.
//
// Purpose (two production permission bugs):
//   1. Helper bundled via extraResources has default identity
//      -> seed a stable identifier com.yoyai.app.a11y-tree
//   2. .app signature identifier says "Electron" while
//      Info.plist says com.yoyai.app -> TCC grants bind to the
//      wrong identity and silently stop working.
// Seeding the identifier keeps cdhash stable across rebuilds,
// so existing user TCC grants are preserved.
//
// SIGNING IDENTITY (upgraded 2026-09-15)
// ------------------------------------------------------------
// Previously this hook ALWAYS used ad-hoc signing (`-s -`). That
// is fine for internal dev builds but WRONG for release builds:
// an ad-hoc signature passes `codesign --verify` locally yet is
// REJECTED by Gatekeeper on every other Mac. Worse, it can mask
// a mis-configured release pipeline, so a build that looks
// "signed" silently fails for every user.
//
// Now: the hook resolves the REAL "Developer ID Application"
// identity when one is available (env CSC_NAME / CSC_IDENTITY,
// else macOS keychain auto-detect) and signs with it — including
// hardened runtime + secure timestamp, which notarization
// requires. Only when NO identity exists does it fall back to
// ad-hoc and print a loud NOT-DISTRIBUTABLE warning.
//
// electron-builder re-signs the bundle afterwards, and
// @electron/osx-sign preserves the identifiers seeded here.
// ============================================================
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const APP_ID = 'com.yoyai.app';
const HELPER_ID = 'com.yoyai.app.a11y-tree';
const ROOT = path.join(__dirname, '..');
const ENTITLEMENTS = path.join(ROOT, 'build', 'entitlements.mac.plist');
const ENTITLEMENTS_INHERIT = path.join(ROOT, 'build', 'entitlements.mac.inherit.plist');

function run(cmd, opts = {}) {
  try {
    execSync(cmd, { stdio: 'pipe', ...opts });
    return true;
  } catch (e) {
    console.warn(`  WARN: ${cmd}\n  ${String(e.stderr || e.message).split('\n').slice(0, 3).join('\n  ')}`);
    return false;
  }
}

/**
 * Resolve the real signing identity.
 * Priority: explicit env -> keychain auto-detect -> null (ad-hoc).
 */
function resolveIdentity() {
  const explicit = (process.env.CSC_NAME || process.env.CSC_IDENTITY || '').trim();
  if (explicit) return explicit;
  try {
    const out = execSync('security find-identity -v -p codesigning', { encoding: 'utf8' });
    const m = out.match(/"(Developer ID Application:[^"]+)"/);
    if (m) return m[1];
  } catch {
    /* keychain unavailable — fall through to ad-hoc */
  }
  return null;
}

/** Build codesign flags for the given identity (null = ad-hoc). */
function signFlags(identity, { entitlements, hardened }) {
  const parts = [`--force`, `--sign ${identity ? `"${identity}"` : '-'}`];
  if (identity) {
    // Secure timestamp is REQUIRED for notarization to succeed.
    parts.push('--timestamp');
  }
  if (hardened) parts.push('--options runtime');
  if (entitlements && fs.existsSync(entitlements)) {
    parts.push(`--entitlements "${entitlements}"`);
  }
  return parts.join(' ');
}

exports.default = async function afterPack(context) {
  if (process.platform !== 'darwin') return;

  const appPath = context.appOutDir;
  const appName = fs.readdirSync(appPath).find((f) => f.endsWith('.app'));
  if (!appName) {
    console.log('afterPack: no .app found (dir build), skip');
    return;
  }
  const app = path.join(appPath, appName);
  const helper = path.join(app, 'Contents', 'Resources', 'a11y-helper', 'a11y-tree');
  const plist = path.join(app, 'Contents', 'Info.plist');
  const iconSource = path.join(ROOT, 'src', 'renderer', 'icon.icns');
  const iconName = 'yoy';

  // electron-builder starts from Electron's stock bundle metadata. Patch the
  // user-visible identity before signing, otherwise macOS Dock hover/Force
  // Quit/permission surfaces can still display "Electron".
  if (fs.existsSync(plist)) {
    // [2026-12-02 10:40 Charles] CFBundleName MUST equal the product name.
    // Electron resolves its helper bundles as `<CFBundleName> Helper.app` under Contents/Frameworks.
    // Hardcoding the short brand here while the product/executable stayed "YOY AI AGENT" produced a
    // bundle that could not start at all:
    //   FATAL:electron_main_delegate_mac.mm(65) Unable to find helper app   (SIGTRAP/EXC_BREAKPOINT)
    // That is exactly what the first 1.7.0 DMG did — it built, signed and verified, and died on launch.
    // CFBundleDisplayName is what Dock/Finder/permission dialogs show, so the branding lives there.
    const productName = require(path.join(ROOT, 'package.json')).build?.productName || path.basename(app, '.app');
    run(`/usr/libexec/PlistBuddy -c "Set :CFBundleName ${productName}" "${plist}"`);
    run(`/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName YOY AI" "${plist}"`);
    if (fs.existsSync(iconSource)) {
      const iconDest = path.join(app, 'Contents', 'Resources', `${iconName}.icns`);
      fs.copyFileSync(iconSource, iconDest);
      run(`/usr/libexec/PlistBuddy -c \"Set :CFBundleIconFile ${iconName}\" \"${plist}\"`);
    }
    console.log('  brand   : YOY AI');
  }

  const identity = resolveIdentity();
  const distributable = Boolean(identity);

  console.log(`\nafterPack: fixing identities in ${appName}`);
  console.log(`  identity: ${identity || 'AD-HOC (no Developer ID found)'}`);

  // Ad-hoc flags stay minimal; real signing uses hardened runtime
  // + entitlements so the sealed bundle can be notarized.
  const appFlags = signFlags(identity, { entitlements: ENTITLEMENTS, hardened: true });
  const nestedFlags = signFlags(identity, { entitlements: ENTITLEMENTS_INHERIT, hardened: false });

  // 1. Helper bundled via extraResources: stable identifier.
  if (fs.existsSync(helper)) {
    const ok = run(`codesign ${signFlags(identity, { entitlements: ENTITLEMENTS_INHERIT, hardened: false })} --identifier "${HELPER_ID}" "${helper}"`);
    console.log(`  helper  : ${ok ? `signed as ${HELPER_ID}` : 'SIGN FAILED'}`);
  } else {
    console.warn('  helper  : MISSING — extraResources did not bundle a11y-helper!');
  }

  // 2. Fix .app signature identifier mismatch (Electron -> com.yoyai.app).
  //    Deep re-sign: frameworks/helpers first, then the outer app.
  const contents = path.join(app, 'Contents');
  const frameworks = path.join(contents, 'Frameworks');
  if (fs.existsSync(frameworks)) {
    for (const f of fs.readdirSync(frameworks)) {
      if (f.endsWith('.framework') || f.endsWith('.app')) {
        const id = `${APP_ID}.${f.replace(/\.(framework|app)$/, '')}`;
        run(`codesign ${nestedFlags} --identifier "${id}" "${path.join(frameworks, f)}"`);
      }
    }
  }
  // Nested helpers (Electron Helper.app etc.)
  const libexecHelpers = path.join(contents, 'Frameworks', 'Electron Helper.app');
  if (fs.existsSync(libexecHelpers)) {
    run(`codesign ${nestedFlags} --identifier "${APP_ID}.helper" "${libexecHelpers}"`);
  }

  const ok = run(`codesign ${appFlags} --identifier "${APP_ID}" "${app}"`);
  console.log(ok ? `  app     : signed as ${APP_ID}` : '  app     : re-sign FAILED (check warnings)');

  // 3. Verify seal
  const verified = run(`codesign --verify --deep --strict "${app}"`);
  console.log(verified ? '  seal    : verified ✓' : '  seal    : verify FAILED');

  // 4. Make the release state unmistakable in build logs.
  if (distributable) {
    console.log('  release : identity present -> electron-builder will finalise + notarize\n');
  } else {
    console.log('  release : ⚠️  NOT DISTRIBUTABLE — ad-hoc signature only.');
    console.log('            Install a "Developer ID Application" certificate (YOY AI Limited)');
    console.log('            to produce a build users can launch without Gatekeeper blocking.');
    console.log('            See: workspace/projects/signing/APPLE-SIGNING-HANDOVER.md\n');
  }
  console.log('afterPack: done\n');
};
