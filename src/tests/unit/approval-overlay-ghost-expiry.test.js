// approval-overlay-ghost-expiry.test.js
// Pins ONE invariant, learned from a live fleet stall on 2026-11-23:
//   the renderer never removed a tool-approval overlay unless the user answered it, so every request that the
//   main-process gate auto-rejected after its 60s timeout left a dead dialog behind. Two unattended agents were
//   found carrying 5 and 37 stacked dead dialogs; clicking them does nothing, because the request they answer was
//   already rejected — from the user's side the app is frozen.
//
// The invariant: an approval overlay must expire itself, and its expiry must be LATER than the gate timeout, or a
// dialog would vanish while its request is still pending (a user could then never answer it at all).
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const TAIL = path.join(ROOT, "src/renderer/js/connect-tail.js");
const SUBSYS = path.join(ROOT, "src/init-subsystems.js");

const tail = fs.readFileSync(TAIL, "utf8");
const subsys = fs.readFileSync(SUBSYS, "utf8");

function approvalGateTimeoutMs() {
  // the first timeoutMs inside the approvalCallback wiring
  const i = subsys.indexOf("approvalCallback:");
  assert.ok(i > -1, "approvalCallback not found in init-subsystems.js");
  const m = subsys.slice(i, i + 3000).match(/timeoutMs:\s*(\d+)/);
  assert.ok(m, "approval gate timeoutMs not found");
  return Number(m[1]);
}

function overlayExpiryMs() {
  const m = tail.match(/setTimeout\(\(\) => \{[\s\S]{0,600}?\},\s*(\d+)\);/);
  assert.ok(m, "no self-expiry timer found for the approval overlay");
  return Number(m[1]);
}

test("approval overlay expires itself (no ghost dialogs for rejected requests)", () => {
  assert.match(
    tail,
    /setTimeout\(\(\) => \{\s*const el = document\.getElementById\(/,
    "connect-tail.js must schedule removal of its own approval overlay",
  );
});

test("overlay expiry outlives the gate timeout so a live request is never unanswerable", () => {
  const gate = approvalGateTimeoutMs();
  const expiry = overlayExpiryMs();
  assert.ok(
    expiry > gate,
    `overlay expiry ${expiry}ms must exceed gate timeout ${gate}ms`,
  );
  assert.ok(
    expiry <= gate + 60000,
    `overlay expiry ${expiry}ms should not linger far past the gate timeout ${gate}ms`,
  );
});

test("stragglers that outlived their request are swept on the next request", () => {
  assert.match(
    tail,
    /querySelectorAll\("\[id\^=devmode-approval-overlay-\]"\)/,
    "connect-tail.js must sweep expired overlays when a new request arrives",
  );
  assert.match(tail, /dataset\.bornAt/, "overlay must record its creation time");
});
