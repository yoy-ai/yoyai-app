/**
 * _amendment-hygiene-qa-names.js — r28 G5 declared amendments (2026-12-08)
 *
 * Boss order 2026-12-07: the shipped product must not carry internal information.
 * Four Memory-QA prompts in qa-behavioral-packs.js named customer companies; they now use
 * fictional "Acme ..." companies. Prompt text only — no runner, helper or checker logic changed.
 *
 * Declared here so the r28 G5 head pin stays hard: any future UNDECLARED head edit still fails G5.
 * The anchors below necessarily quote the retired prompt text — a declared amendment has to match
 * the pinned original (44fc07639e57). This file is a test fixture under src/tests; it is not part
 * of the installer.
 */
const AMENDMENTS = [
  {
    id: "HYGIENE-QA-PROMPT-1",
    from: '    await ask("That PDF is the tender draft for Liteco Projects.");',
    to: '    await ask("That PDF is the tender draft for Acme Projects.");',
    why: "Boss order 2026-12-07: shipped QA prompts must not name customer companies -> fictional company (prompt text only)",
  },
  {
    id: "HYGIENE-QA-PROMPT-2",
    from: '    await ask("Pure Marble quote follow-up is about customer stone pricing.");\n    const s3a = await ask("What is the Pure Marble task about?");',
    to: '    await ask("Acme Stone quote follow-up is about customer stone pricing.");\n    const s3a = await ask("What is the Acme Stone task about?");',
    why: "Boss order 2026-12-07: shipped QA prompts must not name customer companies -> fictional company (prompt text only)",
  },
  {
    id: "HYGIENE-QA-PROMPT-3",
    from: '    await ask("Pure Marble quote follow-up is about customer stone pricing.");',
    to: '    await ask("Acme Stone quote follow-up is about customer stone pricing.");',
    why: "Boss order 2026-12-07: shipped QA prompts must not name customer companies -> fictional company (prompt text only)",
  },
];
module.exports = { AMENDMENTS };
