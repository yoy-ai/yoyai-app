# [automation] Multi-step UI chains multiply their failure rate — stop and redesign

## Task
Automate a multi-step UI flow (open panel → pick item → tick checkbox → press Done), where every step needs a click, a render wait or a state read, and it succeeds only some of the time.

## Solution
- **Compute the compound success rate before deciding how to proceed**: six steps at ~50% each is ~1.5% end to end. That number says "retry" is a lottery, not engineering.
- **Watch for the fake-progress trap**: each round a couple of steps pass and others fail at random, which looks like movement but is pure chance. Log the per-step historical success rate so you can tell which step is stable and which is the coin flip.
- **After two or three failures of the same chain, stop.** Do not re-run the same recipe — change the strategy: reduce the number of steps (one script instead of six UI actions), change the channel (API, CLI, direct request), or drive it at a lower layer.
- **Report the conclusion, not the play-by-play**: "this six-step chain is roughly half-successful per step, so I am switching to channel X" beats ten lines of "this time it missed one step".
- **Review afterwards**: the step with the most variance is where the product is weak — record it as a future fix.
