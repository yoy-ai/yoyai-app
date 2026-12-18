#!/usr/bin/env node
/**
 * Pino 10.3.1 Compatibility Patch
 * ================================
 * Fixes: diagChan.tracingChannel is not a function
 * Issue: pino calls tracingChannel unconditionally, but Electron 28
 *        bundles Node 18 which doesn't have this API (requires Node 22+).
 * Scope: Patched at npm postinstall time so the fix survives reinstalls.
 *
 * Called by: npm postinstall hook in package.json
 */
const fs = require('fs');
const path = require('path');

const toolsFile = path.join(__dirname, '..', 'node_modules', 'pino', 'lib', 'tools.js');

if (!fs.existsSync(toolsFile)) {
  // pino not installed (shouldn't happen, but safe)
  console.log('[patch-pino] No pino found — skipping.');
  process.exit(0);
}

let content = fs.readFileSync(toolsFile, 'utf8');

const vulnerable = "const asJsonChan = diagChan.tracingChannel('pino_asJson')";
const patched =
  "const asJsonChan = nodeMajor >= 22 && typeof diagChan.tracingChannel === 'function' ? diagChan.tracingChannel('pino_asJson') : { startPublish: () => {}, endPublish: () => {} }";

if (content.includes(vulnerable)) {
  content = content.replace(vulnerable, patched);
  fs.writeFileSync(toolsFile, content, 'utf8');
  console.log('[patch-pino] ✅ Patched pino for Electron compatibility');
} else if (content.includes('nodeMajor >= 22')) {
  console.log('[patch-pino] ✅ Already patched');
} else {
  console.log('[patch-pino] ⚠️ Unexpected pino code — manual review needed');
}
