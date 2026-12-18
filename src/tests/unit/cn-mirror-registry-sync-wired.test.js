/**
 * CN mirror ↔ registry sync wiring lock (Fay, 2026-12-13 launch cycle).
 *
 * WHY THIS EXISTS (live defect measured 2026-12-13 05:2x AEDT):
 *   https://nindeai.cn/registry/ai-model-registry.json  => 200, version 5.9.3, 35 providers, 316 models
 *   bundled src/ai/ai-model-registry.json               => v5.9.18, 38 providers, 378 models
 *   https://nindeai.cn/updates/latest-mac.yml           => 404
 *
 * Chinese installs fall back to the nindeai.cn mirror because GitHub Releases and
 * *.pages.dev are unreliable behind the GFW (see RegistryClient.js CN fallback and
 * the dual-updater China branch). scripts/sync-cn-mirror.js exists precisely to
 * publish the ONLY-TRUTH registry to that bucket — but NO workflow ever invoked
 * it, so the mirror silently froze 62 models behind the app.
 *
 * These gates pin the WIRING, not the network: CI must never depend on nindeai.cn
 * being reachable. They assert that the publish path is automated and that the
 * places which must agree on the object key still do.
 *
 *   G1  a GitHub workflow invokes scripts/sync-cn-mirror.js
 *   G2  that workflow is triggered by registry changes / schedule / dispatch
 *   G3  sync-cn-mirror.js default key == the path in RegistryClient's CN URL
 *   G4  sync-cn-mirror.js publishes the SAME file the app bundles as only-truth
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..", "..");
const WORKFLOW_DIR = path.join(ROOT, ".github", "workflows");
const SYNC_SCRIPT = path.join(ROOT, "scripts", "sync-cn-mirror.js");
const REGISTRY_CLIENT = path.join(ROOT, "src", "runtime", "registry", "RegistryClient.js");
const BUNDLED_REGISTRY = path.join(ROOT, "src", "ai", "ai-model-registry.json");

function readWorkflows() {
  if (!fs.existsSync(WORKFLOW_DIR)) return [];
  return fs
    .readdirSync(WORKFLOW_DIR)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ name: f, text: fs.readFileSync(path.join(WORKFLOW_DIR, f), "utf8") }));
}

function workflowsCallingSync() {
  return readWorkflows().filter((w) => /sync-cn-mirror(\.js)?/.test(w.text));
}

describe("CN registry mirror sync is wired into CI", () => {
  it("G1 — at least one workflow invokes scripts/sync-cn-mirror.js", () => {
    const callers = workflowsCallingSync();
    expect(
      callers.map((w) => w.name),
      "nindeai.cn/registry/ai-model-registry.json is published ONLY by scripts/sync-cn-mirror.js. " +
        "With no workflow invoking it the mirror freezes behind the app (measured: 316 models on the " +
        "mirror vs 378 bundled). Add .github/workflows/cn-mirror-sync.yml.",
    ).not.toHaveLength(0);
  });

  it("G2 — the sync workflow is triggered by registry changes, schedule or dispatch", () => {
    const callers = workflowsCallingSync();
    // G1 already reports the missing-wiring case precisely; don't double-fail.
    if (callers.length === 0) return;

    const wired = callers.some(
      (w) =>
        /ai-model-registry\.json/.test(w.text) || // push paths include the registry
        /schedule\s*:/.test(w.text) || // cron
        /workflow_dispatch\s*:/.test(w.text), // manual re-sync
    );
    expect(
      wired,
      "The CN sync workflow must run when the registry changes (paths: src/ai/ai-model-registry.json), " +
        "on a schedule, or be manually dispatchable — otherwise it drifts again.",
    ).toBe(true);
  });

  it("G3 — sync key matches the object path used by RegistryClient's CN fallback URL", () => {
    const syncSrc = fs.readFileSync(SYNC_SCRIPT, "utf8");
    const clientSrc = fs.readFileSync(REGISTRY_CLIENT, "utf8");

    const keyMatch = syncSrc.match(/key\s*:\s*["']([^"']*ai-model-registry\.json)["']/);
    expect(keyMatch, "sync-cn-mirror.js must declare a default key ending in ai-model-registry.json").toBeTruthy();
    const syncKey = keyMatch[1];

    const urlMatch = clientSrc.match(/nindeai\.cn\/([^"'\s]*ai-model-registry\.json)/);
    expect(urlMatch, "RegistryClient.js must declare the nindeai.cn CN registry fallback URL").toBeTruthy();
    const urlPath = urlMatch[1];

    expect(
      syncKey,
      `sync publishes to "${syncKey}" but the app fetches "${urlPath}" — the mirror would never be read.`,
    ).toBe(urlPath);
  });

  it("G4 — sync publishes the same registry the app bundles as only-truth", () => {
    const syncSrc = fs.readFileSync(SYNC_SCRIPT, "utf8");
    expect(
      /src["']\s*,\s*["']ai["']\s*,\s*["']ai-model-registry\.json/.test(syncSrc),
      "sync-cn-mirror.js must publish src/ai/ai-model-registry.json (the ONLY-TRUTH file the app bundles).",
    ).toBe(true);

    const reg = JSON.parse(fs.readFileSync(BUNDLED_REGISTRY, "utf8"));
    expect(reg.version, "bundled registry must carry a version so mirror staleness is detectable").toBeTruthy();
  });
});

/**
 * G5/G6 — the sync must FAIL HONESTLY when it cannot publish.
 *
 * Livemeasured 2026-12-13: cn-mirror-sync.yml ran on push 8b35ca6f6 (PR #5146 merge)
 * and concluded SUCCESS while uploading nothing, because OSS_ACCESS_KEY_ID was absent
 * (`gh secret list` shows only STORE_IDENTITY_NAME + STORE_PUBLISHER). The credential
 * probe emitted ::warning:: and the upload step was gated off, so the job went green
 * and nindeai.cn stayed frozen at v5.9.3 / 316 models (69 models behind the bundle).
 *
 * A publish pipeline that always passes while never publishing is false assurance.
 * Fork/PR runs legitimately have no secrets and MUST keep skipping cleanly, so the
 * hard failure is scoped to the events that are actually supposed to publish.
 */
describe("CN registry mirror sync fails honestly when it cannot publish", () => {
  // Isolate the step that owns the credential decision.
  function credStep() {
    const callers = workflowsCallingSync();
    if (callers.length === 0) return "";
    const steps = callers[0].text.split(/\n\s{6}- name:/);
    // Select the step BY NAME. The workflow header comment also mentions
    // OSS_ACCESS_KEY_ID in prose, so a bare substring match picks up the comment
    // block instead of the executable step and the gates assert against prose.
    return steps.find((s) => /^\s*Probe OSS credentials/.test(s)) || "";
  }

  it("G5 — publishing runs hard-fail when the OSS credential is missing", () => {
    const step = credStep();
    expect(step, "cn-mirror-sync.yml must have a step that inspects OSS_ACCESS_KEY_ID").not.toBe("");

    expect(
      /exit\s+1/.test(step),
      "The credential probe must exit 1 when OSS_ACCESS_KEY_ID is absent on a publishing run. " +
        "Warning-only means the mirror freezes and CI still shows green (measured: 316 models on the " +
        "mirror vs 378 bundled, job concluded success on 8b35ca6f6).",
    ).toBe(true);

    expect(
      /::error::/.test(step),
      "The failure must surface as a GitHub ::error:: annotation so it is visible on the run summary.",
    ).toBe(true);
  });

  it("G6 — the failure is scoped to publishing events, so fork/PR runs still skip cleanly", () => {
    const step = credStep();
    if (step === "") return; // G5 reports the missing-probe case.

    expect(
      /github\.event_name/.test(step),
      "The probe must branch on github.event_name to distinguish publishing events from pull_request runs.",
    ).toBe(true);

    expect(
      /pull_request/.test(step),
      "pull_request runs (and forks, which never receive secrets) must be explicitly exempt or they will " +
        "red every external PR.",
    ).toBe(true);

    expect(
      /push/.test(step) && /schedule/.test(step),
      "push and schedule are the events that actually publish the mirror and must be treated as publishing runs.",
    ).toBe(true);

    expect(
      /::warning::/.test(step),
      "Non-publishing runs must still record a ::warning:: (clean skip, never red by construction for forks).",
    ).toBe(true);
  });
});
