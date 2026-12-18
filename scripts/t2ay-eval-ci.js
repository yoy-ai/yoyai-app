#!/usr/bin/env node
/**
 * t2ay-eval-ci.js — what effect size can this sample even detect?
 *
 * Today produced several "improvements" of 5-10pp on n=20 that are inside the judge's own
 * variance. Before anyone spends another day optimising, this quantifies the floor: judge
 * the same predictions twice with two differently-worded rubrics, report agreement, and
 * bootstrap a 95% CI on the accuracy of each arm.
 *
 * Output answers one question: "how big must a change be before this harness can see it?"
 *
 *   node scripts/t2ay-eval-ci.js <results.json>
 */
"use strict";
const fs = require("fs");

const FILE = process.argv[2];
const BASE = process.env.LLM_BASE || "https://api.deepseek.com";
const KEY = process.env.LLM_KEY || "";
const MODEL = process.env.LLM_MODEL || "deepseek-chat";
const REPEATS = 2000;

async function chat(messages, maxTokens = 8) {
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, messages, temperature: 0, max_tokens: maxTokens }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  return j.choices?.[0]?.message?.content?.trim() || "";
}

// Two rubrics that differ in wording, to expose sensitivity rather than hide it.
const RUBRIC_A =
  "Grade a predicted answer against a gold answer. Reply with exactly one word: CORRECT (conveys the full " +
  "gold answer; extra accurate detail fine), PARTIAL (conveys some of it), WRONG (contradicts, answers " +
  "something else, or declines).";
const RUBRIC_B =
  "You are auditing a QA system on a chat-log benchmark. Decide how well the PREDICTION answers the " +
  "QUESTION relative to the GOLD reference. One word only: CORRECT if the gold information is fully " +
  "present, PARTIAL if only part of the gold information is present, WRONG if it is absent or incorrect. " +
  "A longer answer that contains the gold information counts as CORRECT.";

function grade(out) {
  if (/^correct/i.test(out)) return "CORRECT";
  if (/^partial/i.test(out)) return "PARTIAL";
  return "WRONG";
}

function bootstrap(values) {
  // values: array of 1 / 0.5 / 0
  if (!values.length) return [0, 0];
  const means = [];
  for (let i = 0; i < REPEATS; i++) {
    let s = 0;
    for (let j = 0; j < values.length; j++) s += values[Math.floor(Math.random() * values.length)];
    means.push(s / values.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(REPEATS * 0.025)], means[Math.floor(REPEATS * 0.975)]];
}

(async () => {
  if (!KEY || !FILE) {
    console.error("usage: LLM_KEY=... node t2ay-eval-ci.js <results.json>");
    process.exit(2);
  }
  const data = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const arms = Object.keys(data.results[0].arms);
  let calls = 0;

  for (const k of arms) {
    const valsA = [];
    const valsB = [];
    let agree = 0;
    let both = 0;

    for (const row of data.results) {
      const a = row.arms[k];
      if (!a?.prediction || /^ERROR:/.test(a.prediction)) continue;
      const user = `QUESTION: ${row.question}\nGOLD: ${row.gold}\nPREDICTION: ${a.prediction}`;
      let ga = "WRONG";
      let gb = "WRONG";
      try {
        ga = grade(await chat([{ role: "system", content: RUBRIC_A }, { role: "user", content: user }]));
        gb = grade(await chat([{ role: "system", content: RUBRIC_B }, { role: "user", content: user }]));
        calls += 2;
      } catch (e) {
        continue;
      }
      valsA.push(ga === "CORRECT" ? 1 : ga === "PARTIAL" ? 0.5 : 0);
      valsB.push(gb === "CORRECT" ? 1 : gb === "PARTIAL" ? 0.5 : 0);
      both++;
      if (ga === gb) agree++;
    }

    const mean = (v) => (v.length ? v.reduce((x, y) => x + y, 0) / v.length : 0);
    const [loA, hiA] = bootstrap(valsA);
    const [loB, hiB] = bootstrap(valsB);
    console.log(`\nk=${k}  n=${both}`);
    console.log(`  rubric A credit-weighted ${(100 * mean(valsA)).toFixed(0)}%  [95% CI ${(100 * loA).toFixed(0)}–${(100 * hiA).toFixed(0)}%]`);
    console.log(`  rubric B credit-weighted ${(100 * mean(valsB)).toFixed(0)}%  [95% CI ${(100 * loB).toFixed(0)}–${(100 * hiB).toFixed(0)}%]`);
    console.log(`  rubric agreement ${agree}/${both} (${((100 * agree) / both).toFixed(0)}%)`);
  }

  console.log(`\nllm calls: ${calls}`);
  console.log("\nHOW TO READ: if a change is smaller than the width of these CIs, this harness");
  console.log("cannot distinguish it from noise — regardless of how plausible the mechanism is.");
})().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
