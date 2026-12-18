// boot-smoke-buildconfigs-selfheal.test.js — OPS test-infra row
// ===================================================================
// WHY: YOY_BUILD_CONFIG is exported by every HQ launcher as a RELATIVE path
// (./build-configs/yoy-<agent>.config.json). build-configs/ is machine-local
// and gitignored, so a fresh `git worktree add` never has it and every gate
// that boots the graph (boot-smoke, pre-push) died with
//   [HQ] build config file unreadable (./build-configs/yoy-x.config.json): ENOENT
//   — refusing to fall back to the standard data root
// (hit by Brian twice, Grace and Fay in one evening — all false-reds).
//
// The loader refusal itself is a FEATURE (2026-11-01 Felix-Ho incident) and is
// NOT relaxed by this fix. These tests pin only the PRE-FLIGHT self-heal: the
// worktree gets the machine's own build-configs/ mirrored in BEFORE any gate
// boots the graph — plus the deterministic config path handed to the child.
// (vitest globals: describe/it/expect per repo convention)
const fs = require("node:fs");
const path = require("path");
const os = require("os");

const { ensureBuildConfigs, hqConfigForChild } = require("../../../scripts/boot-smoke.js");

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
const tmpDirs = [];
function tmp(prefix) {
  const d = mkTmp(prefix);
  tmpDirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of tmpDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

describe("boot-smoke build-configs self-heal (fresh-worktree false-red)", () => {
  it("mirrors the machine build-configs into a worktree that has none", () => {
    const srcDir = tmp("bcsrc-");
    fs.writeFileSync(path.join(srcDir, "yoy-david.config.json"), '{"displayName":"David"}');
    fs.writeFileSync(path.join(srcDir, "yoy-eric.config.json"), '{"displayName":"Eric"}');
    fs.writeFileSync(path.join(srcDir, "not-a-config.txt"), "ignore me");
    const root = tmp("bcroot-");

    const notes = [];
    ensureBuildConfigs(notes, {
      root,
      srcDir,
      env: { YOY_BUILD_CONFIG: "./build-configs/yoy-david.config.json" },
    });

    const destDir = path.join(root, "build-configs");
    expect(fs.existsSync(path.join(destDir, "yoy-david.config.json"))).toBe(true);
    expect(fs.existsSync(path.join(destDir, "yoy-eric.config.json"))).toBe(true);
    expect(fs.existsSync(path.join(destDir, "not-a-config.txt"))).toBe(false); // only *.json
    const heal = notes.find((n) => n.level === "heal");
    expect(heal).toBeTruthy();
    expect(heal.msg).toContain("mirrored: 2 file(s)");
  });

  it("never overwrites a build-config the worktree already owns", () => {
    const srcDir = tmp("bcsrc-");
    fs.writeFileSync(path.join(srcDir, "yoy-david.config.json"), '{"displayName":"SOURCE"}');
    const root = tmp("bcroot-");
    fs.mkdirSync(path.join(root, "build-configs"), { recursive: true });
    const own = path.join(root, "build-configs", "yoy-david.config.json");
    fs.writeFileSync(own, '{"displayName":"WORKTREE-OWN"}');

    ensureBuildConfigs([], {
      root,
      srcDir,
      env: { YOY_BUILD_CONFIG: "./build-configs/yoy-david.config.json" },
    });

    expect(fs.readFileSync(own, "utf8")).toContain("WORKTREE-OWN");
  });

  it("is a no-op for a standard product build (no YOY_BUILD_CONFIG)", () => {
    const srcDir = tmp("bcsrc-");
    fs.writeFileSync(path.join(srcDir, "yoy-david.config.json"), "{}");
    const root = tmp("bcroot-");

    const notes = [];
    ensureBuildConfigs(notes, { root, srcDir, env: {} });

    expect(fs.existsSync(path.join(root, "build-configs"))).toBe(false);
    expect(notes.some((n) => n.level === "info")).toBe(true);
  });

  it("warns (never throws) when the machine source dir is absent — loader refusal stays honest", () => {
    const root = tmp("bcroot-");
    const notes = [];
    expect(() =>
      ensureBuildConfigs(notes, {
        root,
        srcDir: path.join(root, "does-not-exist"),
        env: { YOY_BUILD_CONFIG: "./build-configs/yoy-david.config.json" },
      }),
    ).not.toThrow();
    expect(notes.find((n) => n.level === "warn")).toBeTruthy();
    expect(fs.existsSync(path.join(root, "build-configs"))).toBe(false);
  });

  it("hands the child an absolute YOY_BUILD_CONFIG resolved against the worktree root", () => {
    const root = "/tmp/fake-worktree";
    expect(hqConfigForChild({ root, env: { YOY_BUILD_CONFIG: "./build-configs/yoy-david.config.json" } })).toBe(
      path.resolve(root, "./build-configs/yoy-david.config.json"),
    );
    // absolute values and empty values pass through untouched
    expect(hqConfigForChild({ root, env: { YOY_BUILD_CONFIG: "/abs/cfg.json" } })).toBe("/abs/cfg.json");
    expect(hqConfigForChild({ root, env: {} })).toBe(undefined);
  });

  it("keeps teeth: an existing build-configs/ missing the required config is NEVER self-healed", () => {
    // Brian's 19:58 gate scenario: build-configs/ exists (18 files) but the
    // required yoy-brian.config.json is absent. Copying it back in would paper
    // over a genuine misconfig — that path must stay RED (RC=1, pass:false,
    // Felix-Ho loader refusal in throws[]), never self-healed.
    const srcDir = tmp("bcsrc-");
    fs.writeFileSync(path.join(srcDir, "yoy-brian.config.json"), '{"displayName":"Brian"}');
    const root = tmp("bcroot-");
    const destDir = path.join(root, "build-configs");
    fs.mkdirSync(destDir, { recursive: true });
    for (let i = 0; i < 18; i++) fs.writeFileSync(path.join(destDir, `other-${i}.config.json`), "{}");

    const notes = [];
    const mirrored = ensureBuildConfigs(notes, {
      root,
      srcDir,
      env: { YOY_BUILD_CONFIG: "./build-configs/yoy-brian.config.json" },
    });

    expect(fs.existsSync(path.join(destDir, "yoy-brian.config.json"))).toBe(false); // NOT copied back
    expect(mirrored).toEqual([]); // no heal happened
    const warn = notes.find((n) => n.level === "warn");
    expect(warn && warn.msg).toContain("required config (yoy-brian.config.json) is missing");
  });

  it("returns mirrored file names so --json can expose a real selfHeal key", () => {
    const srcDir = tmp("bcsrc-");
    fs.writeFileSync(path.join(srcDir, "yoy-david.config.json"), '{"displayName":"David"}');
    fs.writeFileSync(path.join(srcDir, "yoy-eric.config.json"), '{"displayName":"Eric"}');
    fs.writeFileSync(path.join(srcDir, "not-a-config.txt"), "ignore me");
    const root = tmp("bcroot-");

    const mirrored = ensureBuildConfigs([], {
      root,
      srcDir,
      env: { YOY_BUILD_CONFIG: "./build-configs/yoy-david.config.json" },
    });

    expect(mirrored).toContain("yoy-david.config.json");
    expect(mirrored).toContain("yoy-eric.config.json");
    expect(mirrored).not.toContain("not-a-config.txt");
  });

  it("honours YOY_BUILD_CONFIG_SRC as the source-dir override (one env name, code+test agree)", () => {
    const srcDir = tmp("bcsrc-");
    fs.writeFileSync(path.join(srcDir, "envname-probe.config.json"), '{"displayName":"Probe"}');
    const root = tmp("bcroot-");

    ensureBuildConfigs([], {
      root,
      env: {
        YOY_BUILD_CONFIG: "./build-configs/envname-probe.config.json",
        YOY_BUILD_CONFIG_SRC: srcDir,
      },
    });

    expect(fs.existsSync(path.join(root, "build-configs", "envname-probe.config.json"))).toBe(true);
  });
});
