# [images] CJK text in generated images renders as empty boxes — verify pixels, not exit codes

## Task
Produce an image or chart containing Chinese, Japanese or Korean text (a roadmap, a diagram, a poster, a PNG export) and deliver it.

## Solution
- **Do not trust exit code 0 as "the image is fine".** CJK text can turn into empty boxes (□□□) with no error reported at all.
- **Never hardcode a Western-only font stack** (Helvetica and Arial have no CJK glyphs). On macOS use PingFang SC / Hiragino Sans GB; on Windows Microsoft YaHei. Choose by OS when the output must work on both.
- **Changing `font-family` in an SVG is often not enough**: the rendering engine (cairosvg and similar) uses its own fontconfig. Verify in the actual rendering environment — do not assume a source edit takes effect.
- **Verify at pixel level before delivery**: sample two or three text regions and compare hashes. Empty boxes make every region identical; real glyphs differ in shape, anti-aliasing and stroke density.
- **Render a small sample with the real target text first** (not the word "test"), confirm it, and only then produce the final image.
