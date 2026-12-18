#!/usr/bin/env node
/**
 * check-store-identity.js
 *
 * Pre-flight guard for the Microsoft Store (appx) build.
 *
 * WHY THIS EXISTS
 * ---------------
 * electron-builder's `appx` target requires three values that can ONLY come
 * from Partner Center, and they must match the identity Microsoft issued for
 * the YOY AI Limited account:
 *
 *   1. identityName       -> Partner Center > Product > Product identity > Package/Identity/Name
 *   2. publisher          -> Partner Center > Product identity > Package/Identity/Publisher
 *                            (must EXACTLY equal the subject of the signing certificate,
 *                             e.g. "CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX")
 *   3. publisherDisplayName -> human-readable company name
 *
 * If any of these are still the shipped placeholders, the resulting package is
 * silently useless: Partner Center rejects the upload, or (worse) it is accepted
 * but the publisher never matches the cert and users cannot install it.
 *
 * This guard fails LOUD and EARLY instead of shipping a dead artifact.
 * It only gates `npm run release:store`; nsis/dmg builds are untouched.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const PKG_PATH = path.join(__dirname, "..", "package.json");
const PLACEHOLDER_MARKER = "PLACEHOLDER_FROM_PARTNER_CENTER";

function fail(msg) {
  console.error("\n\u274c  STORE BUILD BLOCKED\n");
  console.error(msg);
  console.error("\nTo fix: open Partner Center > your YOY AI AGENT product > Product identity,");
  console.error("copy the three values into package.json build.appx, then re-run.\n");
  console.error("Reference: workspace/projects/signing/MICROSOFT-STORE-HANDOVER.md\n");
  process.exit(1);
}

let pkg;
try {
  pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
} catch (e) {
  fail("Could not read/parse package.json: " + e.message);
}

const appx = pkg.build && pkg.build.appx;
if (!appx) {
  fail("package.json build.appx block is missing.");
}

const missing = [];
if (!appx.identityName || appx.identityName.includes(PLACEHOLDER_MARKER)) {
  missing.push("identityName");
}
if (!appx.publisher || appx.publisher.includes(PLACEHOLDER_MARKER)) {
  missing.push("publisher");
}
if (!appx.publisherDisplayName) {
  missing.push("publisherDisplayName");
}
if (!Array.isArray(appx.languages) || appx.languages.length === 0) {
  missing.push("languages");
}

if (missing.length > 0) {
  fail("Still using placeholder / missing values for: " + missing.join(", "));
}

// Partner Center publisher values are always "CN=<guid>" (or "CN=<name>").
if (!/^CN=.+/.test(appx.publisher)) {
  fail(
    'publisher must start with "CN=" — got: ' +
      JSON.stringify(appx.publisher) +
      "\n(copy it verbatim from Partner Center; it must match the signing certificate subject)"
  );
}

console.log("\u2705 Store identity looks real:");
console.log("   identityName:        " + appx.identityName);
console.log("   publisher:           " + appx.publisher);
console.log("   publisherDisplayName:" + appx.publisherDisplayName);
console.log("   languages:           " + appx.languages.join(", "));
console.log("\nProceeding to build the .appx package...\n");
process.exit(0);
