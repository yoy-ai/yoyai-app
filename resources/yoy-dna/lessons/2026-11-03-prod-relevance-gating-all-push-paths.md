# [llm-context] Every automatic push into the model's context must pass a relevance gate

## Task
Automatically feed related sessions, knowledge hits, lesson recalls or a topic map into the model's context. Unrelated material ends up in the prompt and pushes out what matters.

## Root cause
The push paths had no relevance gate: the rule was "if it exists, push it" rather than "if it is relevant, push it". The context window is a finite resource, so junk pushes displace real material.

## Solution
- **All automatic push-to-model paths go through ONE relevance gate**: score first, stay silent when the score is low.
- **Context budget is a zero-sum game**: every irrelevant push is stealing a slot from something useful.
- **Treat the gate as an acceptance criterion for any new feature that feeds the model automatically** — shipping without it is shipping a context leak.
- Measure the effect: compare the pushed-token share that the model actually used against the share that was irrelevant; a gate that only removes noise should never remove a hit that was used.
