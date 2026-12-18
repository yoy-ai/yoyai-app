#!/usr/bin/env node
/**
 * t2ax-regrade.js — my binary judge was too strict; regrade the SAME predictions 3-way.
 *
 * Inspecting failures showed the binary rubric mislabels:
 *   c3q59 gold "Hangs them on a corkboard, writes them in a notebook" vs prediction
 *         "She writes them down."                -> half the answer, graded WRONG
 *   c3q82 gold "coconut milk icecream, chocolate and vanilla swirl" vs
 *         "Coconut milk ice cream, dairy-free chocolate cake with berries, vegan ice cream."
 *                                                 -> superset containing gold, graded WRONG
 * So the absolute accuracy number from t2aw is understated by the judge, not (only) by the
 * system. The A/B comparison remains valid because both arms shared the same rubric; the
 * absolute level does not.
 *
 * Regrades the stored predictions with a 3-way rubric: CORRECT / PARTIAL / WRONG.
 * No new answer calls — same predictions, better grader.
 *
 *   node scripts/t2ax-regrade.js <results.json>
 */
"use strict";
const fs = require("fs");
const path = require("path");

const FILE = process.argv[2];
if (!FILE) {
  console.error("usage: node t2ax-regrade.js <results.json>");
  process.exit(2);
}
const BASE = process.env.LLM_BASE || "https://api.deepseek.com";
const KEY = process.env.LLM_KEY || "";
const MODEL = process.env.LLM_MODEL || "deepseek-chat";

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

const RUBRIC =
  "Grade a predicted answer against the gold answer for a question about a conversation.\n" +
  "Reply with exactly one word:\n" +
  "CORRECT  — prediction conveys the full gold answer (extra accurate detail is fine; wording may differ).\n" +
  "PARTIAL  — prediction conveys SOME of the gold answer, or the main point without all listed items.\n" +
  "WRONG    — prediction contradicts, answers a different question, or says the information is unavailable.\n" +
  "Grade on meaning only, not phrasing. A superset that contains the gold answer is CORRECT.";

(async () => {
  if (!KEY) {
    console.error("No LLM key (LLM_KEY).");
    process.exit(2);
  }
  const data = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const arms = Object.keys(data.results[0].arms);
  const tally = {};
  for (const k of arms) tally[k] = { CORRECT: 0, PARTIAL: 0, WRONG: 0, n: 0 };

  for (const row of data.results) {
    for (const k of arms) {
      const a = row.arms[k];
      if (!a || !a.prediction || /^ERROR:/.test(a.prediction)) continue;
      let g = "WRONG";
      try {
        const out = await chat(
          [
            { role: "system", content: RUBRIC },
            { role: "user", content: `QUESTION: ${row.question}\nGOLD: ${row.gold}\nPREDICTION: ${a.prediction}` },
          ],
          8,
        );
        if (/^correct/i.test(out)) g = "CORRECT";
        else if (/^partial/i.test(out)) g = "PARTIAL";
        else g = "WRONG";
      } catch (e) {
        g = "ERR";
      }
      a.verdict3 = g;
      if (tally[k][g] !== undefined) {
        tally[k][g]++;
        tally[k].n++;
      }
      process.stderr.write(`  ${row.id} @${k}: ${a.verdict} -> ${g}\n`);
    }
  }

  data.regrade = { rubric: "3-way CORRECT/PARTIAL/WRONG", model: MODEL, tally };
  fs.writeFileSync(FILE.replace(/\.json$/, "-regraded.json"), JSON.stringify(data, null, 2));

  console.log(`\n=== 3-way regrade (cat-${data.cat}, n=${data.results.length}) ===`);
  for (const k of arms) {
    const t = tally[k];
    const credited = t.CORRECT + 0.5 * t.PARTIAL;
    console.log(
      `  k=${k}: CORRECT ${t.CORRECT}  PARTIAL ${t.PARTIAL}  WRONG ${t.WRONG}  ` +
        `| strict ${((100 * t.CORRECT) / t.n).toFixed(0)}%  | credit-weighted ${((100 * credited) / t.n).toFixed(0)}%`,
    );
  }
  console.log(`  saved: ${FILE.replace(/\.json$/, "-regraded.json")}`);
})().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
