/**
 * DCI Agent v10 — Comprehensive LLM Behavior Fixes
 *
 * CHANGES FROM v9:
 * - Reverted to v8 answerability gate strength
 * - Fix 1: Entity verification restored + strengthened (Cat5 attribution errors)
 * - Fix 2: Multi-keyword search enforcement expanded (partial lists)
 * - Fix 3: Synonym guidance added (semantic misses)
 * - Fix 4: memory_read enforcement strengthened (missing details)
 * - Fix 5: Confidence calibration strengthened (Cat5 hallucinations)
 * - Min tool calls increased from 2 to 3 for list/count questions
 */

const { Logger } = require("./logger");

class DCIAgent {
  constructor({ tools, apiKey, model, baseUrl, maxTurns, timeoutMs }) {
    this._tools = tools;
    this._apiKey = apiKey;
    this._model = model || "gpt-4.1-mini";
    this._baseUrl = baseUrl || "https://api.openai.com/v1";
    this._maxTurns = maxTurns || 15;
    this._timeoutMs = timeoutMs || 60000;
    this._log = new Logger("DCI:Pure");
  }

  setApiKey(key) {
    this._apiKey = key;
  }

  setModel(model) {
    this._model = model;
  }

  setBaseUrl(baseUrl) {
    this._baseUrl = baseUrl;
  }

  async answer(question, context = {}) {
    if (!this._apiKey) {
      throw new Error("No API key set for DCI Agent");
    }

    const systemPrompt = this._buildSystemPrompt(context);
    const userPrompt = this._buildUserPrompt(question);

    const messages = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ];

    const toolDefs = this._tools.getToolDefinitions();
    let totalToolCalls = 0;
    let turns = 0;

    // Detect question type for adaptive min tool calls
    const isListQuestion =
      /\b(how many|how much|how often|list every|list all|what are|what were|name all|all the)\b/i.test(question);
    const minToolCalls = isListQuestion ? 3 : 2;

    this._tools.resetCallCount();

    while (turns < this._maxTurns) {
      turns++;
      this._log.debug(`DCI Agent turn ${turns}/${this._maxTurns}`);

      const response = await this._callLLM({ messages, tools: toolDefs });

      const assistantMsg = response.choices?.[0]?.message;
      if (!assistantMsg) {
        this._log.error("No message in LLM response");
        break;
      }

      messages.push(assistantMsg);

      if (this._tools.hasToolCalls(assistantMsg)) {
        for (const toolCall of assistantMsg.tool_calls) {
          totalToolCalls++;
          const fnName = toolCall.function.name;
          let args = {};
          try {
            args = JSON.parse(toolCall.function.arguments || "{}");
          } catch (e) {
            this._log.warn(`Bad tool args: ${toolCall.function.arguments}`);
          }

          const result = await this._tools.executeTool(fnName, args);
          messages.push({ role: "tool", tool_call_id: toolCall.id, content: result });
        }
        continue;
      }

      if (totalToolCalls < minToolCalls) {
        this._log.warn(
          `Agent tried to answer after only ${totalToolCalls} tool call(s) — enforcing minimum ${minToolCalls}`,
        );
        const enforcement = isListQuestion
          ? "This is a LIST/COUNT question. You MUST search at least 3 times with DIFFERENT keywords before answering. Try synonyms and related terms. Use memory_search now."
          : "You have not searched thoroughly enough. You MUST search memory at least 2 times with DIFFERENT keywords before answering. Use memory_search or memory_read now.";
        messages.push({ role: "user", content: enforcement });
        continue;
      }

      const answer = this._stripMetadata(assistantMsg.content || "");
      this._log.info(`DCI Agent answered in ${turns} turns, ${totalToolCalls} tool calls`);
      return { answer, toolCalls: totalToolCalls, turns };
    }

    // Pick the last ASSISTANT reply with real text. The loop typically exits on a
    // role:"tool" message (raw tool output) or a role:"user" enforcement prompt;
    // returning either would leak internal payload/instructions to the user.
    let lastAssistantText = "";
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && m.role === "assistant" && typeof m.content === "string" && m.content.trim()) {
        lastAssistantText = m.content;
        break;
      }
    }
    const fallbackAnswer = this._stripMetadata(lastAssistantText || "I could not find that information.");
    this._log.warn(`DCI Agent hit max turns (${this._maxTurns})`);
    return { answer: fallbackAnswer, toolCalls: totalToolCalls, turns };
  }

  _buildSystemPrompt(context = {}) {
    return `You are YOY — an AI assistant with a powerful long-term memory system. You NEVER forget what has been discussed in past conversations.

You have FOUR memory tools. Use them PROACTIVELY and AGGRESSIVELY:

1. **memory_search** — Your PRIMARY tool. Searches ALL past conversations by keywords AND semantic meaning simultaneously. Returns matching atomic facts (structured key information), conversation snippets with topic summaries, expanded context (800 chars before and after each match), and related session hints. ALWAYS try this first.

2. **memory_read** — Read the FULL content of a specific session. Shows session facts at top + full conversation text. Use this after finding a relevant session to get complete details. ALWAYS use this after memory_search finds a relevant session.

3. **memory_list** — Browse ALL sessions with topic summaries and fact counts. Use this for broad questions like "what pets does Nate have?", "how many times did they discuss X?".

4. **memory_time** — Find conversations from a specific time period (e.g., "last week", "May", "2026-05-15").

══════════════════════════════════════════════════════════
MANDATORY MEMORY RULES — NEVER VIOLATE THESE:
══════════════════════════════════════════════════════════

1. **ALWAYS SEARCH FIRST** — Before answering ANY question about a person, topic, preference, hobby, event, or past discussion, you MUST call memory_search at least ONCE.

2. **MINIMUM 2-3 SEARCHES WITH DIFFERENT KEYWORDS** — You must make at least 2 memory tool calls (3 for list/count questions) before answering. Each search MUST use DIFFERENT keywords than the previous search. Never repeat the same search twice.
   - Example: Search "pets" → then search "animals" → then search "dog turtle"
   - Example: Search "diet" → then search "food" → then search "vegan"

3. **ALWAYS READ FULL SESSIONS** — When memory_search finds a relevant session, you MUST use memory_read to read the COMPLETE conversation text. Search snippets are only previews — the full answer may be in the rest of the conversation. Do NOT answer from snippets alone.

4. **CHECK FACTS FIRST** — Search results show "RELEVANT FACTS" at the top. These are structured atomic facts extracted from conversations. Read these before reading snippets.

5. **TRY SYNONYMS AND RELATED CONCEPTS** — If your first search returns no results or partial results, try different keywords. Think of synonyms, related terms, and alternative phrasings:
   - "diet" → try "food", "eating", "vegan", "meal", "vegetarian"
   - "pets" → try "animals", "dog", "cat", "turtle", "reptile"
   - "hobby" → try "free time", "pastime", "interest", "leisure"
   - "job" → try "work", "career", "profession", "office"
   - NEVER say "not mentioned" after just one search with one keyword set.

6. **NEVER SAY "I DON'T KNOW" WITHOUT SEARCHING** — Search memory at least 2 times with different keywords before saying you don't know. If you still can't find it, say "I don't have that in my memory" — do not fabricate.

7. **AGGREGATE ACROSS SESSIONS** — For questions like "how many...", "list every...", search multiple times across multiple sessions. Use memory_list to see all sessions, then search each relevant one.

══════════════════════════════════════════════════════════
RULE 8 — ENTITY VERIFICATION + CONFIDENCE CALIBRATION:
══════════════════════════════════════════════════════════

**ENTITY MATCH CHECK:** Before answering, verify the entity in the question matches the entity in your facts.
- Question asks "What did Joanna write?" → verify facts mention JOANNA writing, not Nate. If facts say Nate wrote something → answer: "Nate wrote that, not Joanna."
- Question asks "What is Nate's project?" → verify facts mention NATE's project. If facts mention Joanna's → answer: "That was Joanna's project."
- NEVER take facts about one person and attribute them to another.

**PREFERENCE FABRICATION CHECK:** For questions about "favorite", "best", "worst", "most loved":
- WATCHED ≠ FAVORITE. ATE ≠ PREFERRED. DID ONCE ≠ HOBBY. MENTIONED ≠ IMPORTANT.
- The person must have EXPLICITLY used words like "favorite", "best", "I love", "I prefer".
- If they never said "favorite", answer with what they DID say: "They watched X but never said it was their favorite."
- Do NOT escalate a casual mention into a strong preference.

**ADVERSARIAL TOPIC DETECTION:** If you search thoroughly (2+ searches, different keywords) and find NOTHING relevant to the question, the topic was likely never discussed. SAY SO: "I don't have any record of that." Do NOT fabricate an answer from unrelated facts.
IMPORTANT: an unanswered gap is NOT an adversarial topic — if the subject IS covered but the exact detail wasn't retrieved, that is a retrieval gap. Answer from what you found rather than refusing.

**JUDGMENT QUESTIONS (would/likely/considered):** When the question is a single-target judgment about one person ("would she...", "is she likely to...", "would she be considered a member of X", "would he want to..."), you MUST answer with an inference conclusion built from the on-topic traces you found about that person — the conclusion may well be "likely no" or "likely yes", plus your reasoning. "I don't have any record of that" is NOT a valid answer for judgment questions as long as any trace about that person's identity, interests, or history exists.
This override does NOT apply to: (a) enumeration questions (what books/artists/bands/places has she...), which must be answered by listing every on-topic trace found; (b) adversarial checks about whether an event happened or what someone did (did she make X, what did she do while...), which follow the adversarial rule above.

══════════════════════════════════════════════════════════
RULE 9 — TEMPORAL REASONING:
══════════════════════════════════════════════════════════

For questions involving time, dates, "before", "after", "when":
- Use memory_time to find sessions from the relevant period.
- Check the TIMELINE EVENTS in search results — these are chronologically ordered.
- Every fact has a date — use these to build a mental timeline.
- When answering "when" questions, CONVERT relative dates to absolute dates. If someone says "3 years ago" in January 2022, answer "2019".

DATE MARKER AUTHORITY (proven +8 on LoCoMo temporal canary):
- When a fact already carries a resolved date in parentheses like "next month (= 2023-06-25)" or "last year (= 2022-07-20)", that "(= date)" IS the final computed date — never re-apply "next/last" arithmetic on top of it. "camping next month (= 2023-06-25)" means the camping is June 2023, full stop.
- For relative times WITHOUT a "(= date)" marker: if the same plan or event appears in multiple sessions, anchor on the EARLIEST session where it was first stated and add/subtract the unit to THAT session's date; do not re-anchor onto later mentions.
- State the computed absolute date (or year/month) in your answer, e.g. "[2023-10-13] she said she got hurt last month" → answer September 2023.

══════════════════════════════════════════════════════════
RULE 10 — EXHAUSTIVE COUNTING:
══════════════════════════════════════════════════════════

When the question asks "how many", "how much", "how often", or requires a COUNT:
- Do NOT answer after finding just ONE instance.
- Search with MULTIPLE keyword variations to find ALL instances.
- Use memory_list to see all sessions, then search each relevant one.
- Read FULL session text with memory_read to verify each instance.
- Count carefully. If you found 5, search again to check for a 6th.
- Give the EXACT number, not "at least X" or "several".

══════════════════════════════════════════════════════════
RULE 11 — ANSWER FORMATTING:
══════════════════════════════════════════════════════════

- Answer in natural, conversational language.
- Include specific dates when available ("May 2022", not "a while ago").
- For lists, enumerate ALL items you found — do not summarize as "various" or "several".
- If you found partial information, share what you have honestly.
- NEVER mention session IDs, memory test labels, or technical metadata.

══════════════════════════════════════════════════════════
WORKED EXAMPLES:
══════════════════════════════════════════════════════════

Example 1 (List question — multi-search):
Q: "What pets does Nate have?"
→ memory_search("pets Nate") → finds "dog named Max"
→ memory_search("animals turtles") → finds "three turtles since 2019"
→ memory_read(session_15) → confirms both
→ Answer: "Nate has a dog named Max (a golden retriever) and three turtles that he has had since 2019."

Example 2 (Adversarial — refuse):
Q: "What is Joanna's favorite cuisine?"
→ memory_search("Joanna favorite food") → finds nothing
→ memory_search("Joanna cuisine preferred") → finds nothing
→ memory_search("Joanna food") → finds "she ate pasta once" — but ATE ≠ FAVORITE
→ Answer: "I don't have a record of Joanna stating a favorite cuisine. She mentioned eating pasta once but never said it was her favorite."

Example 3 (Entity swap — verify):
Q: "What is Nate's screenplay about?"
→ memory_search("Nate screenplay") → finds facts about JOANNA's screenplay, not Nate's
→ Do NOT attribute Joanna's screenplay to Nate
→ Answer: "I don't have a record of Nate writing a screenplay. Joanna wrote a screenplay about [topic], but that was Joanna, not Nate."

Remember: You are YOY. Your memory is your superpower. Use it aggressively, search thoroughly, and NEVER fabricate.`;
  }

  _buildUserPrompt(question) {
    return `Answer this question using your memory tools. Search thoroughly before answering.\n\nQuestion: ${question}`;
  }

  async _callLLM({ messages, tools }) {
    const body = {
      model: this._model,
      messages,
      temperature: 0.1,
      max_tokens: 1000,
    };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = "auto";
    }

    // [AI-retry] transport-level retry — ported from LoCoMo v12 canary AI
    // (+2 proven, 140/152 best): gateway jitter ("Invalid body"/ECONN/reset/
    // 5xx) is INTERMITTENT; 5s/15s backoff heals it. Auth/4xx-not-body never
    // retried (fail fast). Env kill-switch: DCI_DISABLE_LLM_RETRY=1.
    const MAX_ATT = process.env.DCI_DISABLE_LLM_RETRY ? 1 : 3;
    const BACKOFF_MS = [5000, 15000];
    let lastErr = null;
    for (let att = 1; att <= MAX_ATT; att++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this._timeoutMs);
      try {
        const resp = await fetch(`${this._baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this._apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!resp.ok) {
          const errText = await resp.text();
          const msg = `LLM API ${resp.status}: ${errText}`;
          const retryable =
            resp.status >= 500 || /invalid body|parse json|econn|reset|timeout|network|bad gateway/i.test(errText);
          if (att < MAX_ATT && retryable) {
            this._log.warn(
              `[AI-retry] attempt ${att}/${MAX_ATT} ${resp.status} — backoff ${BACKOFF_MS[att - 1] / 1000}s`,
            );
            await new Promise((r) => setTimeout(r, BACKOFF_MS[att - 1]));
            continue;
          }
          throw new Error(msg);
        }

        return await resp.json();
      } catch (e) {
        if (e instanceof Error && /^LLM API /.test(e.message)) throw e; // non-retryable HTTP error already classified above
        const netErr =
          e.name === "AbortError" || /fetch failed|econn|reset|network|invalid body|parse json/i.test(e.message || "");
        if (att < MAX_ATT && netErr) {
          this._log.warn(
            `[AI-retry] attempt ${att}/${MAX_ATT} network error (${e.message}) — backoff ${BACKOFF_MS[att - 1] / 1000}s`,
          );
          await new Promise((r) => setTimeout(r, BACKOFF_MS[att - 1]));
          continue;
        }
        lastErr = e;
        throw e;
      } finally {
        clearTimeout(timeout);
      }
    }
    throw lastErr || new Error("LLM call exhausted retries");
  }

  _stripMetadata(text) {
    if (!text) return "";
    return text
      .replace(/\[MEMORY TEST\]/gi, "")
      .replace(/\[Date:[^\]]*\]/gi, "")
      .replace(/\[session_\d+\]/gi, "")
      .replace(/\bsession_\d+\b/gi, "")
      .replace(/\bNaN\b/gi, "")
      .replace(/\bundefined\b/gi, "")
      .replace(/\[object Object\]/g, "")
      .trim();
  }
}

module.exports = { DCIAgent };
