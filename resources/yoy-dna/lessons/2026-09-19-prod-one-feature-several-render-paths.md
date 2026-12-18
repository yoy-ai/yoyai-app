# [desktop-automation] One feature, several render paths: fixing one path does not fix the feature

## Task
A QR code shown in the desktop pairing panel should have encoded an invite URL with room, token and expiry. It encoded only the room identifier, so phones opened a dead room.

## Solution
The invite-generation handler was correct and always produced the full `room + invite + exp` URL. The defect lived in a separate display path: `_renderQRInSection` and the initial card render took the bare room token and rendered that as the QR instead. The first render does not even draw a QR, because the QR element is a hidden input until the card is opened.

The fix was to make every code path that draws the QR call the one generator, `yoyLinkGenerateInvite()`, so there is a single source for the QR payload.

The rule: when one feature has more than one path to the screen, confirm which path actually produced the screen that was seen before declaring it fixed. Grep for every call site that writes the on-screen element, not only the obvious one. `grep -n "yoyLinkGenerateInvite" src/` is the whole check. A green test on the first path proves nothing about the second.

## Why it bites
Each path can be individually correct in review while the feature is broken, because the defect is the existence of a second path rather than the content of either.
