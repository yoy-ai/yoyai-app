# [i18n-localization] Machine-translate a batch only behind a protected glossary

## Task
Translate a website, document or marketing material into another language at scale (i18n, multi-language launch, localisation).

## Solution
- **Before translating anything, write a "do not touch" glossary**: brand names, product names, trademarks, model numbers, URLs and code snippets, locked to stay exactly as they are. Machine translation does not respect them on its own.
- **Lock case, full-width/half-width forms and spacing along with the words**, then verify afterwards with grep/bulk search that every glossary item survives unchanged. Only then is the translation acceptable.
- **Machine translation damages HTML and navigation structure.** After translating, open the rendered page and check it (navigation intact, no broken tags) — not just the text file diff.
- **Sample one file first**: run the whole pipeline on a single file, review it by hand, and only then roll the process out to the rest.
- **Ask which variant is required** (Simplified vs Traditional, for example both exist for Chinese). Translating into the wrong variant means redoing the whole batch.
