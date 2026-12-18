# [browser-automation] A black video card means the poster failed, not the video

## Task
On a marketing site, one of three media cards rendered as a black box with a play button. Its two siblings showed image previews.

## Solution
The `poster` attribute on the video pointed at a file that did not exist, in either the source or the deploy output. A failed poster does not fall back to the video's first frame; the browser shows the CSS background instead, which was `#000`. The sibling cards had no poster attribute at all, which is why they displayed the first frame correctly.

A second defect compounded it: the `src` used an absolute path while the `poster` used a relative one, so on language-prefixed routes such as `/ja/` or `/de/` the poster resolved to the wrong directory.

The rule: extract a real poster with `ffmpeg` from the video's first frame, confirm the extracted frame is not itself near-black, store it next to the video, and reference both `src` and `poster` with the same path style. Verify the live URL returns an image `content-type`, not HTML.
