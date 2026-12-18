# [image-editing] Never distort an image's aspect ratio — measure the ratio before any resize, composite or paste

**Date:** 2026-11-03
**Status:** VERIFIED (pixel-level measurement)

## Task
Place images into fixed-size cells — a contact sheet, a thumbnail grid, a card
with a square image slot. One of them is a wide or tall asset.

## Root cause
`resize((cell_w, cell_h))` forces the image into the destination box, so a wide
asset comes out squeezed sideways and a tall one comes out flattened. Nothing
throws: the file is produced, the picture is simply wrong, and no error
signature can catch it. Measuring the source files is what settles it — the
assets were fine, 100% of the distortion came from the render code.

## Rule

> **For any resize, thumbnail, composite or paste: compute
> `scale = min(target_w/w, target_h/h)` and scale proportionally. Never call
> `resize((target_w, target_h))` with a fixed destination box.**

```python
# CORRECT: keep the ratio, then centre it
scale = min(cell_w / w, cell_h / h)
new = img.resize((round(w*scale), round(h*scale)), Image.LANCZOS)
canvas.paste(new, (x + (cell_w-new.width)//2, y + (cell_h-new.height)//2), new)

# WRONG: force the image into the cell — guaranteed distortion
new = img.resize((cell_w, cell_h))
```

Shrink the image to fit the cell; never stretch the cell to fit the image. If a
non-square asset does not belong in a square cell, change the cell, not the
image.

The same bug exists in CSS: `img { width:100%; height:100% }` distorts exactly
the same way. Use `max-width:100%; height:auto` or `object-fit: contain`.

## Gate before delivery (every image, no exceptions)

1. **Source is read-only** — original photos and brand assets are never written
   to. Scale proportionally; if you crop, save a new file and say what was cut.
2. **Ratio assertion** — `abs(out_ratio - src_ratio)/src_ratio < 0.03`; failing
   the number blocks delivery.
3. **Right canvas** — do not force a non-square asset into a square cell. The
   cell follows the image, not the other way round.
4. **CSS check** — `object-fit: contain` or `max-width:100%; height:auto`; treat
   `width:100%;height:100%` as a bug.
5. **State the numbers on delivery** — original size and true ratio, so the
   result can be checked without trusting an eye.

Anything that touches `PIL.resize`, `ffmpeg scale`, CSS sizing or canvas
`drawImage` can hit this. It is a correctness rule, not a matter of taste.
