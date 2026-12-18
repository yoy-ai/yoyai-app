# [tts-stt] Speech-to-text output contains ghosts — filter the known hallucination signatures

## Task
Transcribe audio or video for a user with Whisper or a similar STT engine, or use the transcript for a follow-up task (translation, summary, subtitles, a post).

## Solution
- **Know the classic STT hallucinations**: silent or music-only stretches commonly emit "Thanks for watching", "Subtitles by …" and similar lines from the subtitle-heavy training data. They are the model's output, not something anyone said.
- **"Foreign Language" appearing in a transcript is a language-detection fallback**, not a spoken line. Rerun with the language specified explicitly (`language: "zh"`, `-l zh`).
- **Never trigger a translation pipeline while language detection is uncertain**: confirm the transcript is in the right language first, or the whole translation is wasted work.
- **The blocklist must cover every script variant**: a real case had the guard carrying one spelling of "thanks for watching" while a second common spelling slipped straight through. Every new hallucination found gets added immediately.
- **Spot-check the first and last passage against the audio before delivery** — a whole invented paragraph or a language mismatch is visible there in ten seconds.
