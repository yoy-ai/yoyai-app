# [llm-context] A trigger signature that fires on one common word hijacks every lesson match

## Task
Recall the right lesson when a command fails. The matcher is keyword-scored, and it starts returning the wrong lesson for a whole class of failures.

## Root cause
Two unrelated signatures were bundled into one group and given unconditional weight: a `timeout` token and a `background/long` group were scored together, so the single word "timeout" was enough to reach the keyword gate (score ≥ 4) and pull the wrong lesson.

## Solution
- **Split the signatures.** `timeout` carries only its own token; `background` only fires when the text or command really mentions `nohup`, `background`, `disown`, `daemon` or `&`.
- **Test every signature change against real failure samples, in both directions**: a positive control (a sampled failure that *must* match) and a negative control (a similar failure that must *not*). After the split, 10 samples matched the correct lesson in the positive control and none matched in the negative.
- **Never add a keyword from intuition.** A trigger word is a rule about which lesson is relevant; the only proof is the sample set.

## Key insight for all agents
Error-triggered lesson matching is a routing decision with a score threshold. One broad word inside a group can dominate the score and send every failure of that shape to the wrong place — so each trigger vocabulary needs its own group, its own weight, and both controls.
