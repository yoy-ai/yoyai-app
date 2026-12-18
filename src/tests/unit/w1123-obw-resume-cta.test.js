// Regression: after "Skip for now" the main screen must keep a visible one-click
// road back into the setup wizard. Measured live (UAT 9302, 2026-11-23): after
// obwDismiss() there were ZERO visible re-entry points — banner gone, hint gone,
// no candidates; the only path back was Settings → API, two layers deep.
// Red on parent: parent had no resume CTA at all (element + gating logic absent).
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const html = readFileSync(path.join(root, "src", "renderer", "index.html"), "utf8");
const wizard = readFileSync(path.join(root, "src", "renderer", "js", "onboarding-wizard.js"), "utf8");

test("top bar keeps a persistent resume CTA that reopens the wizard", () => {
  const m = html.match(/<span[^>]*id="obw-resume-cta"[\s\S]*?<\/span\s*>/);
  assert.ok(m, "obw-resume-cta element must exist in index.html");
  const el = m[0];
  assert.match(el, /display\s*:\s*none/, "CTA must start hidden (gate decides)");
  assert.match(el, /onclick="obwOpenWizard\(\)"/, "CTA click must reopen the wizard");
});

test("resume CTA visibility is gated on dismissed-flag AND no working key", () => {
  assert.match(wizard, /async function obwResumeCta\(\)/, "gating function must exist");
  const fn = wizard.match(/async function obwResumeCta\(\)[\s\S]*?\n\}/);
  assert.ok(fn, "obwResumeCta body extractable");
  const body = fn[0];
  assert.match(body, /YOY-onboarding-dismissed/, "must check the dismissal flag");
  assert.match(body, /loadApiKeys/, "must ask the real key store");
  assert.match(body, /k\.key/, "must treat only keys with a secret as working");
});

test("CTA is re-evaluated on dismiss, finish and boot (never stale)", () => {
  const dismiss = wizard.match(/function obwDismiss\(\)[\s\S]*?\n\}/);
  assert.ok(dismiss, "obwDismiss found");
  assert.match(dismiss[0], /obwResumeCta\(\)/, "obwDismiss re-evaluates CTA");
  const finish = wizard.match(/async function obwFinish\(\)[\s\S]*?\n\}\s*\n[\s\S]*?function /);
  assert.ok(finish, "obwFinish block found");
  assert.match(finish[0], /obwResumeCta\(\)/, "obwFinish re-evaluates CTA (hides after key saved)");
  const boot = wizard.match(/\(function obwBoot\(\)[\s\S]*?\}\)\(\);/);
  assert.ok(boot, "obwBoot found");
  assert.match(boot[0], /obwResumeCta\(\)/, "boot evaluates CTA on every launch");
  assert.match(wizard, /window\.obwResumeCta = obwResumeCta/, "exported like obwOpenWizard");
});
