#!/usr/bin/env node
/**
 * t2aw-accuracy-ab.js — does more retrieved evidence actually produce better ANSWERS?
 *
 * The one question today's work never answered. Evidence reach rises 40% -> 75% with depth
 * (canonical spec v1), but T2-R reports cat-1 answer accuracy flat at 5.0% and, separately,
 * 87.5% across Cat1-4 — two uncited claims that cannot both be true. So: run the same
 * question through two arms that differ ONLY in retrieval depth, answer with one model,
 * judge with one rubric, and publish per-question outcomes.
 *
 * HONEST SCOPE: this is a controlled retrieval->answer pipeline (rankFacts + one LLM call),
 * NOT the production agent (no persona, no memory formatting, no tools). It answers exactly
 * one question: "given the evidence we retrieve, does a model answer better with more of it?"
 *
 * SPEC: CANONICAL-EVAL-SPEC v1 labels — accuracy@k means end-to-end answer correctness.
 *
 *   node scripts/t2aw-accuracy-ab.js --cat=1 --arms=15,120 --model=deepseek-chat
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { rankFacts, buildIdf } = require(path.join(REPO, "src/memory-dci-pure/relevance-ranker.js"));
const BENCH = path.join(os.homedir(), "YOY/Benchmark/data");

const argv = process.argv.slice(2);
const argOf = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.split("=")[1] : d;
};
const CAT = argOf("cat", "1");
const ARMS = argOf("arms", "15,120").split(",").map(Number);
const MODEL = argOf("model", "deepseek-chat");
const BASE = process.env.LLM_BASE || "https://api.deepseek.com";
const KEY = process.env.LLM_KEY || "";

async function chat(messages, { temperature = 0, maxTokens = 300 } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`${BASE}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: MODEL, messages, temperature, max_tokens: maxTokens }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      return j.choices?.[0]?.message?.content?.trim() || "";
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((r2) => setTimeout(r2, 800 * (attempt + 1)));
    }
  }
}

function factsOf(conv) {
  const facts = [];
  const cv = conv.conversation || {};
  for (const k of Object.keys(cv)) {
    if (!/^session_\d+$/.test(k) || !Array.isArray(cv[k])) continue;
    const date = (cv[k + "_date_time"] || "").slice(0, 10) || null;
    for (const t of cv[k]) {
      if (!t || !t.text) continue;
      facts.push({ subject: t.speaker || "", predicate: "said", object: String(t.text).trim(), category: "conversation", date, dia_id: t.dia_id || null });
    }
  }
  return facts;
}

const ANSWER_SYS =
  "Answer the question using ONLY the conversation excerpts provided. Be brief — a short phrase, " +
  "a name, a date, or a number. If the excerpts do not contain the answer, reply exactly: INSUFFICIENT.";

async function main() {
  if (!KEY) {
    console.error("No LLM key. Set LLM_KEY.");
    process.exit(2);
  }
  const samples = JSON.parse(fs.readFileSync(path.join(BENCH, "t2-samples-v1.json"), "utf8"));
  const raw = JSON.parse(fs.readFileSync(path.join(BENCH, "locomo10.json"), "utf8"));
  const convs = Array.isArray(raw) ? raw : Object.values(raw);
  const qs = samples.questions.filter((q) => String(q.category) === String(CAT));

  const results = [];
  let calls = 0;

  for (const q of qs) {
    const conv = convs[Number(q.conv ?? q.convIndex)];
    if (!conv) continue;
    const facts = factsOf(conv);
    if (!facts.length) continue;
    const idf = buildIdf(facts);
    const ranked = rankFacts(facts, q.question, { limit: facts.length, idfModel: { ...idf, _rareThreshold: null } });

    const row = { id: q.id, question: q.question, gold: q.answer, arms: {} };
    for (const k of ARMS) {
      const ctx = ranked
        .slice(0, k)
        .map((f, i) => `[${i + 1}] ${f.date ? f.date + " " : ""}${f.subject}: ${f.object}`)
        .join("\n");
      let pred = "";
      try {
        pred = await chat(
          [
            { role: "system", content: ANSWER_SYS },
            { role: "user", content: `Excerpts:\n${ctx}\n\nQuestion: ${q.question}` },
          ],
          { maxTokens: 80 },
        );
        calls++;
      } catch (e) {
        pred = `ERROR:${e.message}`;
      }

      let verdict = "?";
      try {
        const j = await chat(
          [
            {
              role: "system",
              content:
                "You are a strict grader. Compare PREDICTION to GOLD for the QUESTION. Reply with exactly one token: " +
                "CORRECT if the prediction conveys the same answer (numbers/dates equal in meaning, synonyms allowed), " +
                "else WRONG. If prediction is INSUFFICIENT, reply WRONG.",
            },
            { role: "user", content: `QUESTION: ${q.question}\nGOLD: ${q.answer}\nPREDICTION: ${pred}` },
          ],
          { maxTokens: 5 },
        );
        calls++;
        verdict = /CORRECT/i.test(j) && !/WRONG/i.test(j) ? "CORRECT" : "WRONG";
      } catch (e) {
        verdict = `JUDGE_ERR`;
      }
      row.arms[k] = { prediction: pred, verdict };
      process.stderr.write(`  ${q.id} @${k}: ${verdict} — ${pred.slice(0, 60)}\n`);
    }
    results.push(row);
  }

  const summary = {};
  for (const k of ARMS) {
    const judged = results.filter((r) => r.arms[k]?.verdict && !String(r.arms[k].verdict).includes("ERR"));
    const correct = judged.filter((r) => r.arms[k].verdict === "CORRECT").length;
    summary[k] = { n: judged.length, correct, accuracy: judged.length ? correct / judged.length : 0 };
  }

  const out = {
    spec: "CANONICAL-EVAL-SPEC v1",
    metric: "answer_accuracy@k (end-to-end, controlled retrieval->answer pipeline, NOT the production agent)",
    cat: CAT,
    model: MODEL,
    arms: ARMS,
    llm_calls: calls,
    summary,
    results,
  };
  const outPath = path.join(os.homedir(), "YOY/Benchmark/results", `t2aw-accuracy-cat${CAT}-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

  console.log(`\n=== answer_accuracy (cat-${CAT}, n=${results.length}, model=${MODEL}) ===`);
  for (const k of ARMS) {
    const s = summary[k];
    console.log(`  accuracy@${k}: ${s.correct}/${s.n} (${(100 * s.accuracy).toFixed(0)}%)`);
  }
  console.log(`  llm calls: ${calls}`);
  console.log(`  results: ${outPath}`);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
