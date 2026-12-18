# [image-editing] Removing a background by colour deletes the same colour inside the subject

## Task
Remove the background from a logo or image (white to transparent), and the result also punches out same-coloured internal detail — eyes, mouth, highlights — leaving transparent holes.

## Solution
- **"Make this colour transparent" is the wrong operation.** The background white and the white inside the eyes are the same RGB value. Colour cannot tell background from detail; only connectivity can.
- **Flood-fill from the image border**: same-coloured regions connected to the edge are background → transparent. Same-coloured regions enclosed by the subject (not connected to the edge) are detail → keep.
- **Check the source file's structure before starting**: an RGBA file may already carry alpha (the background is transparent and nothing needs doing); an RGB file actually needs the removal. Choosing the wrong source (an RGB master instead of an RGBA icon) is the classic mistake.
- **Verify with pixel statistics when done**: the count of internal same-coloured pixels should be preserved, and border-connected same-coloured pixels should be zero. Then place it on a dark background and look for holes.
- **Resample with a high-quality filter (LANCZOS) for a smaller output.** Never enlarge with Nearest — it produces blocky, blurry steps and text falls apart first.
