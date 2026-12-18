#!/usr/bin/env node
/** T2-AQ decomposition: raw rg subprocess timing (no store wrapper) on the 3 variants. */
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const SAMPLES = "/Users/andyliteco.com.au/YOY/Benchmark/data/t2-samples-v1.json";
const scratch = path.join(process.env.HOME, "YOY/DavidParker/workspace/tmp/beat1631-t2aq");
const RG = "/opt/homebrew/bin/rg";

const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8")).samples;
const qs = [];
for (let i = 0; qs.length < 12; i++)
  for (const k of Object.keys(samples).sort()) {
    const a = samples[k][i];
    if (a && qs.length < 12) qs.push(a.question);
  }

function rgOnce(dir, q) {
  return new Promise((resolve) => {
    const args = ["-i", "-N", "--json", "-e", q, "-g", "*.jsonl", "-g", "*.json", dir];
    const t0 = process.hrtime.bigint();
    const p = spawn(RG, args);
    let lines = 0;
    p.stdout.on("data", (d) => (lines += d.toString().split("\n").length));
    p.on("close", () => resolve(Number(process.hrtime.bigint() - t0) / 1e6));
    p.on("error", () => resolve(-1));
  });
}
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];

(async () => {
  const out = {};
  for (const [name, dir] of [
    ["a_current_678f", path.join(scratch, "a", "dci-corpus")],
    ["b_monthly_10f", path.join(scratch, "b", "dci-corpus")],
    ["c_single_1f", path.join(scratch, "c", "dci-corpus")],
  ]) {
    for (const q of qs) await rgOnce(dir, q); // warm
    const ms = [];
    for (const q of qs) ms.push(+(await rgOnce(dir, q)).toFixed(1));
    out[name] = { p50_ms: +pct(ms, 50).toFixed(1), mean_ms: +(ms.reduce((x, y) => x + y) / ms.length).toFixed(1), raw: ms };
  }
  fs.writeFileSync(path.join(scratch, "t2aq-rawrg.json"), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
})();
