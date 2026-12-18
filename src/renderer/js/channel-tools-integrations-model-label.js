// [AME u302] Part file split out of channel-tools-integrations.js (seam-1).
// Loaded BEFORE the host via <script defer> in index.html, so these declarations
// exist as globals exactly as they did when they lived in the host.
// 2026-11-19 debt beat (queue row L153): _formatModelLabel's provider bands
// moved verbatim into the _ml* single-owner helpers below; the thin sequencer
// keeps the original match order (Claude → OpenAI → Gemini/Grok → others →
// base), so the label for any input is unchanged. Labelling contract owner:
// this file (supersedes the old "byte-verbatim" note).

// ── Anthropic Claude — show precise version ───────────────────────────
// claude-sonnet-4-6 → Claude Sonnet 4.6
// claude-sonnet-4-5 → Claude Sonnet 4.5
// claude-opus-4     → Claude Opus 4
function _mlClaude(m) {
  const claudeMatch = m.match(/^claude-(opus|sonnet|haiku)-?(\d+)[-.]?(\d*)[-.]?(\d*)$/);
  if (claudeMatch) {
    const tier = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1);
    const major = claudeMatch[2];
    const minor = claudeMatch[3] || "";
    const patch = claudeMatch[4] || "";
    const version = patch ? `${major}.${minor}.${patch}` : minor ? `${major}.${minor}` : major;
    return `Claude ${tier} ${version}`;
  }
  if (m.includes("claude-opus")) return "Claude Opus";
  if (m.includes("claude-sonnet")) return "Claude Sonnet";
  if (m.includes("claude-haiku")) return "Claude Haiku";
  if (m.includes("claude")) return "Claude";
  return null;
}

// ── OpenAI GPT ────────────────────────────────────────────────────────
function _mlOpenAI(m, base) {
  if (m === "gpt-4o" || m === "gpt-4o-latest") return "GPT-4o";
  if (m === "gpt-4o-mini") return "GPT-4o mini";
  if (m.startsWith("gpt-5.6-luna")) return "GPT-5.6 Luna";
  if (m.startsWith("gpt-5.6-sol")) return "GPT-5.6 Sol";
  if (m.startsWith("gpt-5.6-terra")) return "GPT-5.6 Terra";
  if (m.startsWith("gpt-5.6")) return "GPT-5.6";
  if (m.startsWith("gpt-5.4-nano")) return "GPT-5.4 nano";
  if (m.startsWith("gpt-5.4-mini")) return "GPT-5.4 mini";
  if (m.startsWith("gpt-5.4")) return "GPT-5.4";
  if (m.startsWith("gpt-5")) return "GPT-5";
  if (m.includes("gpt-4")) return "GPT-4";
  if (m.includes("gpt-3.5")) return "GPT-3.5";
  if (m.includes("o1") || m.includes("o3") || m.includes("o4")) return base.toUpperCase();
  return null;
}

// ── Google Gemini ─────────────────────────────────────────────────────
// ── xAI Grok ─────────────────────────────────────────────────────────
function _mlGoogleXAI(m) {
  const geminiMatch = m.match(/gemini-(\d+[.\d]*)/);
  if (geminiMatch) return `Gemini ${geminiMatch[1]}`;
  if (m.includes("gemini")) return "Gemini";
  const grokMatch = m.match(/grok-(\d+[.\d]*(?:-mini)?)/);
  if (grokMatch) return `Grok ${grokMatch[1]}`;
  return null;
}

// ── Others ───────────────────────────────────────────────────────────
function _mlOthers(m, base) {
  if (m.startsWith("step-")) return "Step " + base.replace("step-", "");
  if (m.includes("deepseek")) return "DeepSeek";
  if (m.includes("llama")) return "Llama";
  if (m.includes("mistral")) return "Mistral";
  if (m.includes("qwen")) return "Qwen";
  return null;
}

// Sequencer only: strip provider prefix, then hand off to the provider
// owners in the original if-chain order — first non-null label wins.
function _formatModelLabel(model) {
  if (!model) return "Cloud AI";
  // Strip provider prefix (e.g. "anthropic/claude-sonnet-4-6" → "claude-sonnet-4-6")
  const base = model.split("/").pop().split(":")[0];
  const m = base.toLowerCase();

  // Fallback: return cleaned base name
  return _mlClaude(m) || _mlOpenAI(m, base) || _mlGoogleXAI(m) || _mlOthers(m, base) || base;
}
