"use strict";
/**
 * T2-T cold-wake measurement (2026-11-15, DavidParker) — frozen sample
 * t2-samples-v1.json first id per category (DERIVED from the frozen file —
 * [queue 5.4 fix 2026-11-15] no literal ids, no hardcoded dataset path;
 * --data / $YOY_BENCHMARK_DATA override supported via scripts/lib/t2-samples.js).
 *
 * Measures the debt item "semantic lane cost = embedder CHILD LIFECYCLE":
 *   A) COLD WAKE — fork(local-embedder-child.js) -> "init" -> ready handshake
 *      (ms). Run TWICE: wake#1 (model maybe in page cache), kill, wake#2.
 *   B) WARM EMBED — per frozen question x3 rounds: median / p95 (ms).
 *   C) COLD-PATH SEARCH BLOCK — derived worst case: a memory_search whose
 *      semantic lane hits a cold child blocks Promise.all for (cold wake +
 *      embed) ms, because tools.js:445 waits for ALL lanes.
 *
 * Forks the child DIRECTLY (no local-embedder.js parent => no lobby, no
 * interference with the production embedders). Read-only: nothing writes
 * outside /tmp. HF_HUB_OFFLINE mirrors the production spawn env.
 *
 * Usage: node scripts/t2t-cold-wake-measure.js [--rounds 3]
 */
const path = require("path");
const fs = require("fs");
const { fork } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const CHILD = path.join(ROOT, "src", "memory", "local-embedder-child.js");
// queue 5.4: dataset path resolved from --data / $YOY_BENCHMARK_DATA via the
// single owner loader (was a hardcoded foreign-user absolute path).
const { loadFrozenSamples, fail } = require("./lib/t2-samples.js");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i > -1 && process.argv[i + 1] ? Number(process.argv[i + 1]) : dflt;
}
const ROUNDS = arg("rounds", 3);

function questions() {
  const frozen = loadFrozenSamples(process.argv);
  const byCat = new Map();
  for (const q of frozen.questions) {
    const c = String(q.category);
    if (!byCat.has(c)) byCat.set(c, q);
  }
  const cats = ["1", "2", "3", "4", "5"];
  const missing = cats.filter((c) => !byCat.has(c));
  if (missing.length) {
    fail(`t2t-cold-wake-measure: frozen samples ${frozen.dataPath} missing category ${missing.join(",")} — wrong file?`);
  }
  return cats.map((c) => {
    const q = byCat.get(c);
    return { id: q.id, q: q.question };
  });
}

function spawnChild() {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1" };
    delete env.NODE_OPTIONS;
    const t0 = Date.now();
    const child = fork(CHILD, [], { execArgv: [], silent: false, env });
    let settled = false;
    const to = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        reject(new Error("init timeout 120s"));
      }
    }, 120000);
    child.on("message", (msg) => {
      if ((msg.type === "ready" && !msg.id) || (msg.id === "ready" && msg.ok)) {
        if (!settled) {
          settled = true;
          clearTimeout(to);
          resolve({ child, wakeMs: Date.now() - t0 });
        }
      }
    });
    child.on("exit", (c, s) => {
      if (!settled) {
        settled = true;
        clearTimeout(to);
        reject(new Error("child exited during init code=" + c + " signal=" + s));
      }
    });
    // kick the init handshake like the parent does
    child.send({ id: "init1", type: "init", cacheDir: null });
  });
}

function killChild(child) {
  return new Promise((r) => {
    try {
      child.kill("SIGKILL");
    } catch (_) {}
    child.once("exit", () => r());
    setTimeout(r, 3000);
  });
}

function rpc(child, type, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = type + ":" + Date.now() + ":" + Math.random().toString(36).slice(2);
    const to = setTimeout(() => {
      child.removeListener("message", onMsg);
      reject(new Error("rpc timeout " + type));
    }, timeoutMs || 15000);
    function onMsg(msg) {
      if (msg && msg.id === id) {
        clearTimeout(to);
        child.removeListener("message", onMsg);
        msg.ok ? resolve(msg.data) : reject(new Error(msg.error || "rpc fail"));
      }
    }
    child.on("message", onMsg);
    child.send({ id, type, ...payload });
  });
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function p95(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)];
}

async function main() {
  const qs = questions();
  const out = { frozen_ids: qs.map((x) => x.id), wakes: [], warm: {}, spawned_children: 0 };

  // ── A) cold wake x2 ─────────────────────────────────────────────────────
  for (let w = 1; w <= 2; w++) {
    const { child, wakeMs } = await spawnChild();
    out.wakes.push(wakeMs);
    out.spawned_children++;

    // ── B) warm embeds on frozen questions ───────────────────────────────
    if (w === 2) {
      // measure warm latency on the SECOND (final) child only
      for (const { id, q } of qs) {
        const times = [];
        for (let r = 0; r < ROUNDS; r++) {
          const t0 = Date.now();
          const v = await rpc(child, "embed", { text: q });
          times.push(Date.now() - t0);
          if (!v || v.length !== 1024) throw new Error("bad vector for " + id);
        }
        out.warm[id] = { times, median: median(times), p95: p95(times) };
      }
    }
    await killChild(child);
    if (w === 1) await new Promise((r) => setTimeout(r, 2000)); // let OS reap
  }

  const warmAll = Object.values(out.warm).flatMap((x) => x.times);
  out.warm_median_all = median(warmAll);
  out.warm_p95_all = p95(warmAll);
  out.cold_path_search_block_worst = Math.max(...out.wakes) + out.warm_p95_all;

  console.log(JSON.stringify(out, null, 2));
  console.error(
    `[T2-T] cold wake #1=${out.wakes[0]}ms #2=${out.wakes[1]}ms | warm embed median=${out.warm_median_all}ms p95=${out.warm_p95_all}ms | cold-path memory_search block (worst) = cold_wake + warm_p95 = ${out.cold_path_search_block_worst}ms`,
  );
}

main().catch((e) => {
  console.error("[T2-T] FAILED:", e.message);
  process.exit(1);
});
