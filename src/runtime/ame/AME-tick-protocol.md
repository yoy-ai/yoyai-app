# AME Tick Protocol

**Status:** ACTIVE (Wave 4.1, 2026-11-01)
**Owner:** Eric (built on the 2026-11-01 eight-agent AME retrospective)
**Entry point:** `src/runtime/ame/ame-tick-entry.js` → `runTick()`
**Location note:** colocated with the code because `docs/` is gitignored — a doc other agents cannot `git pull` is not a contract.
**Referenced by:** `src/runtime/ame/step0-preflight.js`, `src/runtime/ame/ame-tick-entry.js`

---

## 1. Why this document exists

Waves 0–3 shipped a real engine — STEP 0 preflight, zero-token work scan,
deterministic-failure fence, learning recorder, ledger audit — and every one of
those APIs had **zero production call sites**. Only the vitest suites imported
them. Prompt-driven ticks (the actual workforce) kept running on hand-written
instructions with no preflight, no budget floor, no convergence detection and no
learning artifact.

This document is the **contract** between the engine and any tick, scheduled or
manual. If a tick does not follow it, the tick is not an AME tick.

The failure it prevents, stated plainly: *a green test suite that never fires.*

---

## 2. The one-line contract

> A tick spends **zero tokens before STEP 0 passes** and **zero tokens** if
> there is no runnable work. Every tick that does work leaves **one honest
> learning** behind.

---

## 3. The tick pipeline (in order, non-negotiable)

| # | Step | Function | On failure |
|---|------|----------|------------|
| 1 | STEP 0 preflight | `runStep0Preflight()` | **ABORT** — no LLM session, exit `3` |
| 2 | Zero-token work scan (dir level) | `scanRunnableWork()` | **STAND DOWN** — exit `2` |
| 3 | Decision + instruction packet | `runTick()` | — |
| 4 | Learning (one sentence) | `recordLearning()` | warn only, never fatal |
| 5 | Pattern recall for next beat | `getRelevantPatterns()` | empty list, never fatal |
| 6 | Ledger audit (opt-in) | `auditLedger()` | report the error, never fatal |
| 7 | Metrics append | `recordTick()` | warn only, never fatal |

Steps 1–2 are **fail-closed**: an unreadable answer is never a licence to run.

### 3.1 STEP 0 checks (all must pass)

| Check | Catches | Real incident |
|-------|---------|---------------|
| `stop-gate` | `AME-STOP` present in missions dir | ticks ran through a stop order |
| `ledger-parseable` | BOM / torn JSON in any `mission.json` | a tick reasoned about ghost units |
| `lock-hygiene` | dead-PID locks swept, live locks untouched | two ticks raced on one ledger |
| `env-paths` | `homeDir` / `repoDir` do not exist | hardcoded `C:/Users/user` class |
| `watchdog-alive` | no monitor detected | watchdog disabled two days unnoticed |
| `budget` | remaining actions < floor | a session died mid-unit |

The watchdog check is a **failure, not a skip**: *Boss must never be the only
monitor.* If the watchdog is deliberately disabled, that disable must be logged.

### 3.2 Zero-token work scan

Scans **every** mission ledger in the missions dir — not one instance. A profile
with 5 missions must never report "idle" because the tick only looked at the
first one.

Ranking rule when several missions have runnable units:

1. Fewest `attempts` first (cheapest to flip).
2. Then most recently updated mission (continuity over randomness).

### 3.3 Fenced units

A unit marked `deterministicFailure` is **forbidden** to run. Identical reruns of
a deterministic failure are mathematically incapable of flipping — the 2026-11-01
finding was four near-miss tasks scoring *identically* across runs while a dozen
hours of tokens burned.

The only exit is `MissionStore.reportNewEvidence(unitId, note)` — R&D mode,
where the root cause is found in `runtime.log` / evaluator output first.

---

## 4. Exit codes

| Code | Meaning | Caller must |
|------|---------|-------------|
| `0` | Work available — packet emitted | execute exactly ONE unit |
| `2` | Stand down — no runnable work | **not** open an LLM session |
| `3` | Preflight failed | fix the named checks; do not run |
| `1` | Error (unresolved paths, crash) | inspect stderr |

A caller that ignores `2` and opens a session anyway is burning tokens to
rediscover a disk fact — the exact waste this protocol exists to stop.

---

## 5. Running a tick

```bash
# Minimal — derive the missions dir from the instance data dir
node src/runtime/ame/ame-tick-entry.js --data-dir "$HOME/YOY/Eric"

# Full — bounded window, budget floor, one learning artefact
node src/runtime/ame/ame-tick-entry.js \
  --data-dir "$HOME/YOY/Eric" \
  --repo-dir "$HOME/YOY/source" \
  --budget 40 --min-budget 5 --window-min 25 \
  --learn "near-miss 778efd0a fails the same sub-check on every rerun" \
  --dimension osworld --severity high

# Machine-readable (schedulers / supervisors)
node src/runtime/ame/ame-tick-entry.js --data-dir "$HOME/YOY/Eric" --json

# Audit a cure ledger with the three mechanical probes
node src/runtime/ame/ame-tick-entry.js --data-dir "$HOME/YOY/Eric" \
  --audit-ledger docs/upstream-candidates.md --json
```

Programmatic:

```js
const { runTick } = require("./src/runtime/ame/ame-tick-entry");
const r = await runTick({ dataDir, budgetRemaining: 40 });
if (r.exitCode === 0) { /* run r.work.next — one unit */ }
```

---

## 6. Where the state lives

| Artifact | Path |
|----------|------|
| Mission ledger | `<missionsDir>/<missionId>/mission.json` |
| Mission journal | `<missionsDir>/<missionId>/journal.jsonl` |
| Single-runner lock | `<missionsDir>/<missionId>/.lock` |
| STOP order | `<missionsDir>/AME-STOP` |
| Tick metrics | `<missionsDir>/ame-metrics.jsonl` |
| Pattern hub (per instance) | resolved by `loop-engine/pattern-hub` from `dataDir` |

`missionsDir` for a profile is derived by `missionsDirFor(dataDir)`; pass
`--missions-dir` to override. Never hardcode an absolute path — the
`C:/Users/user` class of failure is the reason STEP 0 checks env paths.

---

## 7. Hard rules for scheduled prompts

Any `manage_schedule` prompt that drives AME work must:

1. **Call the tick entry first** (`--json`), and obey the exit code.
2. On `2` (stand down): report and stop. Do not "look around for something to do".
3. On `3` (blocked): report the failing checks verbatim; do not start a session.
4. On `0`: run the ONE named unit, verify with evidence, then record the result.
5. Emit **one** learning via `--learn` — a sentence that would help the next tick.
6. Never re-run a fenced unit without `reportNewEvidence()`.

A prompt that reimplements STEP 0 in prose instead of calling the entry point is
off-protocol and will be treated as a defect.

---

## 8. Evidence bar

A tick may only claim:

- **work done** when the unit's verification passed AND the artifact exists in
  the region the verifier reads (grep the file, run the smoke, show the log line);
- **learning recorded** when `recordLearning()` returned `ok: true` and the hub
  file shows the signature;
- **stand down** when the tick entry returned exit `2` with a reason string.

Reporting "done" from a prompt's own belief — without a tool result — is the
`C6` defect this protocol exists to kill.

---

## 9. Known gaps (honest list, 2026-11-01)

- Pattern hub is per-instance: two agents on one machine do not share learnings
  unless they share a `dataDir`.
- `hasRunnableWork` is a disk read; it cannot know a remote worker is mid-unit.
- No scheduler harness calls `runTick()` yet at boot — wiring the scheduled
  prompt to shell out to the CLI is the remaining P0 item.
- `auditLedger` P2 still matches on basename, so a row that names the right
  filename at the wrong path passes P2 (P3 catches it).

---

## 10. Changelog

| Date | Change |
|------|--------|
| 2026-11-01 | Wave 0–3 landed (preflight, work scan, fence, learning, audit) — **no call sites** |
| 2026-11-01 | PR #1007: B1 argv crash, B2 `judge()` hidden ReferenceError, B3 P3 never fired, B4 Promise probes read as false, H2/H3/H4 concurrency |
| 2026-11-01 | **Wave 4.1 (this doc + `ame-tick-entry.js`)**: the ignition wire — first production consumer of every Wave 0–3 API |
