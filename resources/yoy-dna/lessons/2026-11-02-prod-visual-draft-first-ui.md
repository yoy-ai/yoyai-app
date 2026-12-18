# [communication] Anything visual should be shown, not described

## Task
A user asks for a UI, layout or graphic change — something that is only right once they see it — and describing the plan in words leaves them confused and asks again.

## Solution
- **Recognise the pattern**: any proposal about visuals, space or layout (a UI change, a page layout, a chart design, a banner) cannot be conveyed in prose. Words do not deliver "how it looks" and every round trip costs the user time.
- **A single-file HTML draft is the lowest-friction visual**: inline CSS and placeholder data is enough for the user to open it in a browser and judge. Faster than producing an image, quick to revise, zero dependencies.
- **Offer variants side by side**: two or three options (A/B/C), each with a one-line summary, so the user picks a direction instead of answering yes/no.
- **Charts and graphics are the same**: produce a mermaid, SVG or drawio sketch instead of describing in bullets what the diagram will look like.
- **Label the draft clearly** ("DRAFT — placeholder data") so the user knows it is a proposal and does not think it is already implemented.
- **When prose is enough**: pure logic, data and process decisions. The moment the answer becomes "a screen", produce the screen.
