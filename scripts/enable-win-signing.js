#!/usr/bin/env node
/**
 * enable-win-signing.js — activate (or revert) Windows code signing.
 *
 * Windows signing cannot be switched on in package.json ahead of time:
 * electron-builder FAILS the build if `win.certificateSubjectName` names a
 * certificate that is not present. That would break today's working
 * unsigned build. So this script flips the config only once the
 * certificate actually exists.
 *
 * Usage:
 *   node scripts/enable-win-signing.js --subject "YOY AI Limited"
 *   node scripts/enable-win-signing.js --pfx              # use CSC_LINK/CSC_KEY_PASSWORD env
 *   node scripts/enable-win-signing.js --status
 *   node scripts/enable-win-signing.js --revert
 */
const fs = require('fs');
const path = require('path');

const PKG = path.join(__dirname, '..', 'package.json');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };

const pkg = JSON.parse(fs.readFileSync(PKG, 'utf8'));
const win = pkg.build.win;

function save() {
  fs.writeFileSync(PKG, JSON.stringify(pkg, null, 2) + '\n');
}

if (flag('--status')) {
  console.log('Windows signing config:');
  console.log('  certificateSubjectName  :', win.certificateSubjectName || '(not set — unsigned builds)');
  console.log('  rfc3161TimeStampServer  :', win.rfc3161TimeStampServer || '(not set)');
  console.log('  signingHashAlgorithms   :', JSON.stringify(win.signingHashAlgorithms || []));
  console.log('  CSC_LINK env            :', process.env.CSC_LINK ? 'set' : 'not set');
  console.log('  CSC_NAME env            :', process.env.CSC_NAME || 'not set');
  process.exit(0);
}

if (flag('--revert')) {
  delete win.certificateSubjectName;
  delete win.rfc3161TimeStampServer;
  delete win.signingHashAlgorithms;
  save();
  console.log('Windows signing reverted — builds are unsigned again.');
  process.exit(0);
}

const subject = val('--subject');
if (!subject && !flag('--pfx')) {
  console.error('Specify --subject "<cert subject>" or --pfx (uses CSC_LINK + CSC_KEY_PASSWORD).');
  process.exit(1);
}

if (subject) {
  // Fail loudly rather than shipping a broken build config.
  const { execSync } = require('child_process');
  let found = '';
  try {
    if (process.platform === 'win32') {
      found = execSync(`certutil -store My "${subject}"`, { encoding: 'utf8' });
    } else {
      found = execSync(`security find-identity -v -p codesigning | grep -i "${subject}" || true`, { encoding: 'utf8' });
    }
  } catch { /* not found */ }
  if (!found.trim()) {
    console.error(`✗ No signing certificate matching "${subject}" found on this machine.`);
    console.error('  Install the Certum EV certificate first (SimplySign Desktop), then re-run.');
    process.exit(1);
  }
  win.certificateSubjectName = subject;
}

// Certum's RFC-3161 timestamp authority (SHA-256 only — SHA-1 is dead).
win.rfc3161TimeStampServer = win.rfc3161TimeStampServer || 'http://time.certum.pl';
win.signingHashAlgorithms = ['sha256'];

save();
console.log('✓ Windows signing enabled.');
console.log('  certificateSubjectName :', win.certificateSubjectName || '(via CSC_LINK)');
console.log('  rfc3161TimeStampServer :', win.rfc3161TimeStampServer);
console.log('\nNext: npm run release:win   (then npm run verify:signing)');
