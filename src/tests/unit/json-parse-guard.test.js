/**
 * json-parse-guard.test.js — W51
 *
 * Permanent control for the UNPROTECTED JSON.parse class.
 *
 * Why a ratchet: there are legitimately bare JSON.parse calls in the tree
 * (deep-clone idiom `JSON.parse(JSON.stringify(x))`, and call sites whose ONLY
 * caller is already inside try/catch). Mass-"fixing" those is pure regression
 * risk. What must never happen is the number going UP.
 *
 * Two independent assertions:
 *   1. RATCHET  — audit total must not exceed the frozen baseline.
 *   2. PINS     — the three sites fixed in W51 must keep their guard.
 *      A ratchet alone would silently accept a re-broken site as long as some
 *      other site got fixed in the same commit, so the pins are not redundant.
 *
 * Plus one hand-triaged exemption (TRIAGE below): a site the audit reports as
 * UNPROTECTED although every caller catches the throw. It is exempted by exact
 * position, it is counted, and its runtime behaviour is pinned by a real run.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");

// Frozen 2026-10-18 (W51) after fixing 3 sites: 28 -> 25.
// W58 re-froze: 25 -> 10 (15 external-input sites hardened onto safe-json.js).
// C925 re-froze: 10 -> 0 (50a22341b classified the last 10 deep-clone idioms
// as protected INSIDE the audit; main() now legitimately returns 0 sites.
// The audit's own detection floor is still proven by parsed>400 + parseErrors
// and by the non-clone assertion below: any real unprotected site that
// reappears is non-clone, so it MUST trip the non-clone list, and the ratchet
// headroom stays for a hypothetical future protected-class change).
const BASELINE = 10;

/**
 * Hand-triaged exemptions — "known-protected", never "known-broken".
 *
 * The audit decides protection by walking the ancestor chain of the call, so it
 * can see a try/catch in the SAME function and nothing else (its own note, rule
 * 4: "NOT resolvable statically, so we do NOT guess: reported as UNPROTECTED
 * and triaged by hand"). A private helper whose every caller wraps it in
 * try/catch is therefore reported forever. Leaving that red teaches the fleet
 * to ignore this file, and a permanently-red guard cannot flag a real site.
 *
 * Rules for an entry (same contract as timer-async-callback-guard's ALLOWLIST):
 *   - file + line are matched EXACTLY. If the line moves the entry goes stale,
 *     the test goes red, and the site is triaged again by hand. No wildcards.
 *   - snippet must still be found on that line, so a line number cannot be
 *     reused for a different call.
 *   - reason must name the runtime proof that the throw is caught.
 *   - every entry is exercised by a real run in the TRIAGE RUNTIME PINS block
 *     below. An exemption whose proof disappears is not exempt any more.
 */
const TRIAGE = [
  {
    file: "src/config-store.js",
    line: 232,
    snippet: "JSON.parse(txt)",
    fn: "_readRawDiskConfig",
    // Introduced by #4985 (a086729b3). Exactly two callers, both catch:
    //   _snapshotOnLoad()       -> try { … } catch (_snapErr)  — no snapshot, merge is skipped
    //   _applyExternalEditMerge -> try { … } catch (_mergeErr) — console.warn, save continues
    // Contract (#221, Charles 2026-12-07): the merge must never block a save.
    // Runtime proof: TRIAGE RUNTIME PINS below + config-external-edit-merge G3.
  },
];

function readLine(file, line) {
  return fs.readFileSync(path.join(ROOT, file), "utf8").split(/\r?\n/)[line - 1] ?? "";
}

/**
 * Split the audit's raw sites into (still-triaged, unexpected).
 * An entry only absorbs a site when file, line AND the call text on that line
 * all match; anything else is unexpected and fails the guard.
 */
function partitionTriaged(sites) {
  const used = new Set();
  const unexpected = [];
  for (const s of sites) {
    const idx = TRIAGE.findIndex(
      (t, i) => !used.has(i) && t.file === s.file && t.line === s.line && readLine(t.file, t.line).includes(t.snippet),
    );
    if (idx === -1) unexpected.push(s);
    else used.add(idx);
  }
  const stale = TRIAGE.filter((_t, i) => !used.has(i));
  return { unexpected, stale };
}

function runAudit() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(path.join(ROOT, "scripts/audit-json-parse.cjs"));
  const log = console.log;
  console.log = () => {}; // main() prints a report; keep test output clean
  try {
    return mod.main();
  } finally {
    console.log = log;
  }
}

describe("unprotected JSON.parse ratchet", () => {
  const result = runAudit();

  it("scans the real production tree (audit cannot lie by scanning nothing)", () => {
    expect(result.parsed).toBeGreaterThan(400);
    expect(result.parseErrors).toEqual([]);
    // floor: the audit must never go blind. A raw count floor rotted when the
    // baseline legitimately shrank to 10, so the floor is CONTENT-based.
    // C925 (2026-11-12): 50a22341b moved the deep-clone classification INTO the
    // audit AST walker, so a fully-clean tree now returns sites.length === 0 —
    // a count floor would force us to plant a bug. Detection liveness is proven
    // three ways instead: parsed>400 real files, parseErrors empty, AND the
    // non-clone filter below which trips on ANY real unprotected site that
    // reappears (deep-clone never reaches `sites` at all anymore).
    // Liveness probe (documented, cheap): a synthetic unprotected JSON.parse
    // planted under src/ is detected within the same run (verified in
    // C925 diagnosis: probe src/tmp-probe/probe-unprotected.js:3 -> total 1).
    expect(Array.isArray(result.sites)).toBe(true);
    const { unexpected } = partitionTriaged(result.sites);
    const nonClone = unexpected.filter((s) => !/JSON\.parse\(JSON\.stringify\(/.test(s.snippet));
    expect(
      nonClone.map((s) => `${s.file}:${s.line} ${s.snippet.slice(0, 90)}`),
      "unprotected non-clone JSON.parse reappeared — wrap it with safe-json",
    ).toEqual([]);
  });

  it("never exceeds the frozen baseline", () => {
    const over = result.sites.map((s) => `${s.file}:${s.line}  ${s.snippet.slice(0, 80)}`).join("\n");
    expect(
      result.total,
      `Unprotected JSON.parse grew by ${result.total - BASELINE} (baseline ${BASELINE}). ` +
        `Wrap the new call in try/catch or use a safe wrapper:\n${over}`,
    ).toBeLessThanOrEqual(BASELINE);
  });
});

describe("hand-triaged exemptions — exact positions only, nothing else gets through", () => {
  const result = runAudit();
  const { unexpected, stale } = partitionTriaged(result.sites);

  it("the triage list is exactly the sites the audit still reports", () => {
    expect(
      stale.map((t) => `${t.file}:${t.line}`),
      "stale triage entry — the site moved, changed or was fixed. Re-triage it by hand, then update or remove the entry.",
    ).toEqual([]);
    expect(
      unexpected.map((s) => `${s.file}:${s.line} ${s.snippet.slice(0, 90)}`),
      "unprotected non-clone JSON.parse reappeared — wrap it with safe-json",
    ).toEqual([]);
  });

  it("every entry still names the call on its line (a line number cannot be recycled)", () => {
    for (const t of TRIAGE) {
      expect(readLine(t.file, t.line), `${t.file}:${t.line} no longer contains ${t.snippet}`).toContain(t.snippet);
    }
  });

  it("the triage list cannot grow silently — adding an entry is a reviewed decision", () => {
    expect(TRIAGE.length).toBe(1);
  });

  it("an entry only absorbs ONE site, and only by exact file + line + call text", () => {
    // Same file, wrong line: not absorbed.
    expect(
      partitionTriaged([{ file: "src/config-store.js", line: 231, snippet: "JSON.parse(txt)" }]).unexpected,
    ).toHaveLength(1);
    // Same line, wrong file: not absorbed.
    expect(partitionTriaged([{ file: "src/other.js", line: 232, snippet: "JSON.parse(txt)" }]).unexpected).toHaveLength(
      1,
    );
    // Exact match: absorbed, nothing unexpected.
    expect(
      partitionTriaged([{ file: "src/config-store.js", line: 232, snippet: "JSON.parse(txt)" }]).unexpected,
    ).toHaveLength(0);
  });
});

describe("TRIAGE RUNTIME PINS — each exemption is proven caught by a real run", () => {
  const nodeFs = require("node:fs");
  const nodePath = require("node:path");
  const os = require("node:os");
  const SRC = path.join(ROOT, "src");
  const configStoreFactory = require(nodePath.join(SRC, "config-store.js"));
  const fileKeyring = require(nodePath.join(SRC, "runtime/file-keyring.js"));

  const CONFIG_REL = nodePath.join("system", "config.json");
  const seedConfig = () => ({
    models: [{ id: "gpt-4o-mini", provider: "openai" }],
    settings: { theme: "dark", fontSize: 14 },
    channels: {},
    voice: { enabled: true, id: "kokoro::af_bella", lang: "en" },
    personality: { userCallMe: "Boss", aiName: "Hugo", mode: "normal", voice: "piper::en" },
    security: { microphone: true, camera: false },
    apiKeys: [{ provider: "openai", key: "sk-plain-openai" }],
    approvedTools: [],
    advanced: {},
    proactive: {},
    routing: { mode: "auto", priorityList: ["openai:0"] },
    skills: {},
    context: {},
  });

  function mkRoot() {
    const root = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "yoy-jsonparse-triage-"));
    nodeFs.mkdirSync(nodePath.join(root, "system"), { recursive: true });
    nodeFs.writeFileSync(nodePath.join(root, CONFIG_REL), JSON.stringify(seedConfig(), null, 2), "utf8");
    return root;
  }

  function mkStore(root) {
    return configStoreFactory({
      DATA_DIR: root,
      CONFIG_FILE: nodePath.join(root, CONFIG_REL),
      fs: nodeFs,
      safeStorage: {
        isEncryptionAvailable: () => false,
        decryptString: () => {
          throw new Error("no-keychain");
        },
        encryptString: (s) => Buffer.from(String(s), "utf8"),
        getSelectedStorageBackend: () => "basic_text",
      },
      fileKeyring,
    });
  }

  it("config-store.js _readRawDiskConfig: a config.json corrupted AFTER load never blocks the save", () => {
    const entry = TRIAGE.find((t) => t.fn === "_readRawDiskConfig");
    expect(entry, "this pin belongs to a triage entry that no longer exists").toBeDefined();

    const cases = [
      ["truncated (torn write)", '{"models": [{"id": "gpt-4o-mini", "prov'],
      ["empty (0 bytes)", ""],
      ["garbage", "not json at all {{{"],
    ];
    for (const [name, corrupt] of cases) {
      const root = mkRoot();
      try {
        const store = mkStore(root);
        const warnings = [];
        const origWarn = console.warn;
        const origLog = console.log;
        console.warn = (...a) => warnings.push(a.join(" "));
        console.log = (...a) => warnings.push(a.join(" "));
        let res;
        try {
          store.loadConfig(); // takes the load-time snapshot from a healthy file
          nodeFs.writeFileSync(nodePath.join(root, CONFIG_REL), corrupt, "utf8"); // external actor corrupts it
          const payload = seedConfig();
          payload.settings.theme = "light";
          res = store.saveConfig(payload);
        } finally {
          console.warn = origWarn;
          console.log = origLog;
        }
        // The save is NOT blocked, the user's change lands, and the file is valid again.
        expect(res, name).toEqual({ success: true });
        const disk = JSON.parse(nodeFs.readFileSync(nodePath.join(root, CONFIG_REL), "utf8"));
        expect(disk.settings.theme, name).toBe("light");
        // And the throw was caught by the documented owner, not swallowed elsewhere.
        expect(warnings.join("\n"), name).toMatch(/external-edit merge skipped:/);
      } finally {
        nodeFs.rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

describe("W51 regression pins — the three fixed sites stay guarded", () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

  it("firebase.js: token endpoint body is parsed inside try/catch", () => {
    const src = read("src/integrations/connectors/firebase.js");
    // the throw-inside-event-callback hang
    expect(src).toMatch(/try\s*\{\s*json = JSON\.parse\(data\);\s*\}\s*catch/);
    expect(src).toContain("Token endpoint returned non-JSON");
  });

  it("archicad.js: model-supplied tool args are parsed inside try/catch", () => {
    const src = read("src/integrations/connectors/archicad.js");
    expect(src).toMatch(/try\s*\{\s*params = JSON\.parse\(parametersJson\);/);
    expect(src).toContain("Invalid parameters JSON");
  });

  it("case-file/index.js: corrupt index.json returns an error, does not throw", () => {
    const src = read("src/case-file/index.js");
    expect(src).toMatch(/try\s*\{\s*index = JSON\.parse\(fs\.readFileSync\(indexPath/);
    expect(src).toContain("index is corrupt");
  });
});
