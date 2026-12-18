# [diagrams] Choose the diagram tool by the question — auto-layout for relationships, hand-layout for space and icons

## Task
A user asks for a flowchart, org chart or architecture diagram. Choosing the wrong tool produces overlapping nodes, arrows that cut through labels, and an output nobody can read.

## Solution
- **Default to an auto-layout tool for relationship diagrams** (mermaid and similar): flowchart, org chart, architecture, ER, sequence and state diagrams. The layout engine guarantees readable spacing.
- **Reserve hand-layout tools (drawio-style) for what only they do well**: official cloud icons (AWS / Azure / GCP / K8s stencils), precise spatial layout (floor plans, rack diagrams), and anything where position itself carries meaning.
- **Ask one question before choosing**: "is this diagram about relationships, or about space and brand icons?" Relationships → auto-layout. Space / icons → hand-layout.
- **Open the rendered image before delivering**: are the labels large enough relative to the canvas, does any label overlap? Generating the file is not the same as delivering a readable one.
- **Portability**: mermaid is a plain-text definition (a ```mermaid``` code block) and produces the same result on every OS; a drawio file is cross-platform XML too.
