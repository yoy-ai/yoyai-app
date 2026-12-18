/**
 * w200-pages-deploy-lineage.test.js — W200
 *
 * The fifth deploy gate asks a question none of the other four ask:
 * "your deployment record claims commit X — do the bytes you served equal the
 * bytes of commit X?"
 *
 * These tests pin the parts that must not drift:
 *   1. the sha256 recipe and the classification of one asset
 *   2. that classification KEEPS every measured number (W199's reducer dropped
 *      the blob id and the report printed `bytes undefined` / `sha256 '-'`)
 *   3. absence-of-evidence can never score as a pass (missing commit, failed
 *      controls, empty deployment set, unreadable asset ⇒ UNMEASURABLE)
 *   4. label collisions are decisive on their own, with no git access at all
 *
 * Fixtures are real measurements taken 2026-10-27 from project yoy-chat:
 *   recorded commit 0bc2010  sw.js 77a8722d35b0 (6,274 B)  chat.js b6f1fee6403c (191,449 B)
 *                             strings.js ae02fabba4ac (15,033 B)
 *   live served              sw.js 182ed32f155e (17,097 B) chat.js 9bd0a8d6e845 (235,104 B)
 *                             strings.js ae02fabba4ac (15,033 B)   ← identical: the control
 *   deployments 4c2611cb / b3ff069d (both labelled 0bc2010) served 182ed32f155e
 *   deployments 0c5141c0 / 888e0480 (also labelled 0bc2010) served c508ad224515
 */
import { describe, it, expect } from "vitest";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const rig = require(path.resolve(process.cwd(), "scripts/chat-link-rig/pages-deploy-lineage.js"));

const {
  STATUS,
  VERDICT,
  EXIT,
  sha256,
  classifyAsset,
  detectLabelCollisions,
  evaluateDeployment,
  evaluateAll,
  makeControls,
} = rig;

const OK = makeControls({ repoOk: true, shaOk: true, negativeOk: true });

// ── real measured values ────────────────────────────────────────────────────
const COMMIT = "0bc2010";
const C = { sw: "77a8722d35b0", chat: "b6f1fee6403c", strings: "ae02fabba4ac" };
const S = { sw: "182ed32f155e", chat: "9bd0a8d6e845", strings: "ae02fabba4ac" };

const asset = (over) => ({
  name: "sw.js",
  required: true,
  committedOk: true,
  ...over,
});

const realDeployment = () => ({
  id: "4c2611cb-d235-415e-8105-de54aafaa8f6",
  sourceCommit: COMMIT,
  createdAt: "2026-10-26T22:51:09Z",
  controls: OK,
  assets: [
    asset({ name: "sw.js", servedSha: S.sw, servedBytes: 17097, committedSha: C.sw, committedBytes: 6274 }),
    asset({ name: "chat.js", servedSha: S.chat, servedBytes: 235104, committedSha: C.chat, committedBytes: 191449 }),
    asset({
      name: "strings.js",
      servedSha: S.strings,
      servedBytes: 15033,
      committedSha: C.strings,
      committedBytes: 15033,
    }),
  ].map(classifyAsset),
});

describe("W200 sha256 recipe", () => {
  it("T1: empty buffer is e3b0c442…", () => {
    expect(sha256(Buffer.alloc(0))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it('T2: "hello\\n" is 5891b5b5… (fixed forever, feeds the positive control)', () => {
    expect(sha256(Buffer.from("hello\n"))).toBe("5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03");
  });
});

describe("W200 classifyAsset", () => {
  it("T3: identical bytes are IDENTICAL (real strings.js case)", () => {
    const r = classifyAsset(asset({ name: "strings.js", servedSha: S.strings, committedSha: C.strings }));
    expect(r.status).toBe(STATUS.IDENTICAL);
  });

  it("T4: differing bytes are DIFFERS and BOTH hashes plus BOTH sizes survive", () => {
    const r = classifyAsset(asset({ servedSha: S.sw, servedBytes: 17097, committedSha: C.sw, committedBytes: 6274 }));
    expect(r.status).toBe(STATUS.DIFFERS);
    // the W199 regression: evidence must not be dropped by the reducer
    expect(r.servedSha).toBe(S.sw);
    expect(r.committedSha).toBe(C.sw);
    expect(r.servedBytes).toBe(17097);
    expect(r.committedBytes).toBe(6274);
  });

  it("T5: an asset absent from an existing commit is ABSENT_FROM_COMMIT (a real measurement)", () => {
    const r = classifyAsset(asset({ servedSha: S.sw, committedOk: true, committedSha: null }));
    expect(r.status).toBe(STATUS.ABSENT_FROM_COMMIT);
  });

  it("T6: a served asset we could not fetch is UNMEASURABLE, not a difference", () => {
    const r = classifyAsset(asset({ servedSha: null, servedNote: "http 503" }));
    expect(r.status).toBe(STATUS.UNMEASURABLE);
    expect(r.note).toContain("503");
  });

  it("T7: an unreadable commit cannot manufacture 'absent' — it is UNMEASURABLE", () => {
    const r = classifyAsset(
      asset({
        servedSha: S.sw,
        committedOk: false,
        committedNote: "recorded source commit does not exist in this repo",
      }),
    );
    expect(r.status).toBe(STATUS.UNMEASURABLE);
    expect(r.note).toMatch(/does not exist/);
  });
});

describe("W200 evaluateDeployment", () => {
  it("T8: all assets identical ⇒ REPRODUCIBLE", () => {
    const d = evaluateDeployment({
      id: "x",
      sourceCommit: COMMIT,
      controls: OK,
      assets: [
        classifyAsset(asset({ name: "strings.js", servedSha: S.strings, committedSha: C.strings })),
        classifyAsset(asset({ name: "manifest.json", required: false, servedSha: "aaa", committedSha: "aaa" })),
      ],
    });
    expect(d.verdict).toBe(VERDICT.REPRODUCIBLE);
  });

  it("T9: the real 4c2611cb deployment is SOURCE_LABEL_NOT_PROVENANCE (strings matches, sw/chat do not)", () => {
    const d = evaluateDeployment(realDeployment());
    expect(d.verdict).toBe(VERDICT.LABEL_NOT_PROVENANCE);
    expect(d.differ.sort()).toEqual(["chat.js", "sw.js"]);
    expect(d.identical).toEqual(["strings.js"]);
    expect(d.sourceCommit).toBe(COMMIT);
  });

  it("T10: an unlabelled deployment is NO_SOURCE_LABEL, never a pass", () => {
    const d = evaluateDeployment({
      id: "22a0b831",
      sourceCommit: null,
      controls: OK,
      assets: [classifyAsset(asset({ servedSha: S.sw, committedSha: S.sw }))],
    });
    expect(d.verdict).toBe(VERDICT.NO_SOURCE_LABEL);
    expect(EXIT[d.verdict]).not.toBe(0);
  });

  it("T11: failed controls ⇒ UNMEASURABLE even when every asset matches", () => {
    const d = evaluateDeployment({
      id: "x",
      sourceCommit: COMMIT,
      controls: makeControls({ repoOk: false, shaOk: true, negativeOk: true }),
      assets: [classifyAsset(asset({ servedSha: S.sw, committedSha: S.sw }))],
    });
    expect(d.verdict).toBe(VERDICT.UNMEASURABLE);
    expect(d.reason).toMatch(/controls failed/);
  });

  it("T12: no scored assets ⇒ UNMEASURABLE (an empty measurement is not agreement)", () => {
    const d = evaluateDeployment({ id: "x", sourceCommit: COMMIT, controls: OK, assets: [] });
    expect(d.verdict).toBe(VERDICT.UNMEASURABLE);
  });

  it("T13: an optional asset may differ without failing the deployment", () => {
    const d = evaluateDeployment({
      id: "x",
      sourceCommit: COMMIT,
      controls: OK,
      assets: [
        classifyAsset(asset({ name: "sw.js", servedSha: S.sw, committedSha: S.sw })),
        classifyAsset(
          asset({ name: "buildid.txt", required: false, servedSha: "bid-served", committedSha: "bid-commit" }),
        ),
      ],
    });
    expect(d.verdict).toBe(VERDICT.REPRODUCIBLE);
  });
});

describe("W200 label collisions (no git required)", () => {
  const FOUR = [
    { id: "4c2611cb", sourceCommit: COMMIT, served: { "sw.js": S.sw } },
    { id: "b3ff069d", sourceCommit: COMMIT, served: { "sw.js": S.sw } },
    { id: "0c5141c0", sourceCommit: COMMIT, served: { "sw.js": "c508ad224515" } },
    { id: "888e0480", sourceCommit: COMMIT, served: { "sw.js": "c508ad224515" } },
  ];

  it("T14: one commit label serving two different sw.js hashes is a collision", () => {
    const c = detectLabelCollisions(FOUR);
    expect(c).toHaveLength(1);
    expect(c[0].sourceCommit).toBe(COMMIT);
    expect(c[0].asset).toBe("sw.js");
    expect(c[0].distinct).toBe(2);
    expect(c[0].hashes.sort()).toEqual(["182ed32f155e", "c508ad224515"]);
    expect(c[0].deployments).toHaveLength(4);
  });

  it("T15: the same hash repeated under one label is NOT a collision (real 22cbe5e case)", () => {
    const c = detectLabelCollisions([
      { id: "256bab5e", sourceCommit: "22cbe5e", served: { "sw.js": "073bd771efd5" } },
      { id: "d95bb3cb", sourceCommit: "22cbe5e", served: { "sw.js": "073bd771efd5" } },
    ]);
    expect(c).toEqual([]);
  });

  it("T16: a collision forces LABEL_NOT_PROVENANCE even if every deployment scores REPRODUCIBLE", () => {
    const clean = [
      {
        id: "a",
        sourceCommit: COMMIT,
        controls: OK,
        assets: [classifyAsset(asset({ servedSha: "s", committedSha: "s" }))],
      },
    ];
    const r = evaluateAll({
      deployments: clean,
      collisions: [{ sourceCommit: COMMIT, asset: "sw.js", distinct: 2, hashes: ["s", "t"], deployments: ["a", "b"] }],
    });
    expect(r.deployments[0].verdict).toBe(VERDICT.REPRODUCIBLE);
    expect(r.verdict).toBe(VERDICT.LABEL_NOT_PROVENANCE);
    expect(r.exitCode).toBe(1);
  });
});

describe("W200 evaluateAll — worst wins, nothing measured is a pass", () => {
  it("T17: zero deployments ⇒ UNMEASURABLE exit 2", () => {
    const r = evaluateAll({ deployments: [], collisions: [] });
    expect(r.verdict).toBe(VERDICT.UNMEASURABLE);
    expect(r.exitCode).toBe(2);
  });

  it("T18: UNMEASURABLE outranks LABEL_NOT_PROVENANCE", () => {
    const r = evaluateAll({
      deployments: [
        realDeployment(),
        { id: "z", sourceCommit: COMMIT, controls: makeControls({ repoOk: false }), assets: [] },
      ],
      collisions: [],
    });
    expect(r.verdict).toBe(VERDICT.UNMEASURABLE);
    expect(r.exitCode).toBe(2);
  });

  it("T19: an all-clean set exits 0 and reports the stats", () => {
    const r = evaluateAll({
      deployments: [
        {
          id: "clean",
          sourceCommit: COMMIT,
          controls: OK,
          assets: [classifyAsset(asset({ servedSha: S.strings, committedSha: C.strings }))],
        },
      ],
      collisions: [],
    });
    expect(r.verdict).toBe(VERDICT.REPRODUCIBLE);
    expect(r.exitCode).toBe(0);
    expect(r.stats.reproducible).toBe(1);
    expect(r.stats.collisions).toBe(0);
  });

  it("T20: exit codes are 0 / 1 / 1 / 2 — only REPRODUCIBLE may be zero", () => {
    expect(EXIT[VERDICT.REPRODUCIBLE]).toBe(0);
    expect(EXIT[VERDICT.LABEL_NOT_PROVENANCE]).toBe(1);
    expect(EXIT[VERDICT.NO_SOURCE_LABEL]).toBe(1);
    expect(EXIT[VERDICT.UNMEASURABLE]).toBe(2);
    const zeros = Object.entries(EXIT)
      .filter(([, v]) => v === 0)
      .map(([k]) => k);
    expect(zeros).toEqual([VERDICT.REPRODUCIBLE]);
  });
});
