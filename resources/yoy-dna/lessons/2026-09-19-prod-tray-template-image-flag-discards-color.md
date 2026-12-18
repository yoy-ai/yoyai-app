# [desktop-automation] A template image flag silently discards a brand logo's colour

## Task
Replace a placeholder tray icon with the official colour logo. The logo looked correct in the asset file, but the tray showed an unrecognisable black-and-white silhouette.

## Solution
The tray code loaded `trayIconTemplate.png` and called `setTemplateImage(true)`. That flag forces macOS to render any image as a monochrome template, so every coloured shape of the logo was discarded before it reached the screen.

The rule: `setTemplateImage(true)` is only for glyphs drawn as black-on-transparent alpha masks. For a brand mark, point the tray at a full-colour asset and leave the flag off. Before blaming the asset, grep the icon-loading code for `setTemplateImage` and compare the loaded file name against the master logo in the repository.

## Why it bites
The failure looks like a broken image because the rendered result is monochrome, which is exactly what a missing-colour-profile bug also produces. Checking the render flag first separates the two causes in one read.
