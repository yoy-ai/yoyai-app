/**
 * Tool catalog — Diagrams & Visuals
 * [AME u210] byte-verbatim slice of tool-definitions.js L874-1222 (sha eebbbdb4b42c8200)
 */
module.exports = [
  // ── Diagrams & Visuals ──
  {
    type: "function",
    function: {
      name: "create_diagram",
      description: "Generate Mermaid diagram as PNG. Auto-delivers.",
      parameters: {
        type: "object",
        properties: {
          syntax: { type: "string", description: "Mermaid syntax" },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
        },
        required: ["syntax"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_image",
      description: "Edit image: local ops (resize/crop/rotate) or AI ai_edit (needs OpenAI key).",
      parameters: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: [
              "ai_edit",
              "resize",
              "crop",
              "rotate",
              "text_overlay",
              "convert",
              "brightness",
              "contrast",
              "blur",
              "grayscale",
              "composite",
            ],
            description: "Operation type",
          },
          input_path: { type: "string", description: "Source image path" },
          output_path: { type: "string", description: "Output image path" },
          edit_prompt: {
            type: "string",
            description: "For ai_edit: describe the change",
          },
          size: {
            type: "string",
            description: "For ai_edit: output size (1024x1024, 1536x1024, 1024x1536)",
          },
          input_fidelity: {
            type: "string",
            enum: ["high", "low"],
            description:
              "For ai_edit: high preserves input subject identity exactly (use for official characters/brand assets)",
          },
          params: {
            type: "object",
            description: "resize={w,h}, crop={l,t,r,b}, rotate={deg}, etc.",
          },
        },
        required: ["operation", "input_path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_media",
      description:
        "Edit video/audio via ffmpeg: trim, convert, extract_audio, merge, speed, volume, compress, thumbnail, remove_audio, replace_audio, fade, reverse, rotate, extract_frame, info, add_text, add_subtitle.",
      parameters: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: [
              "trim",
              "convert",
              "extract_audio",
              "merge",
              "speed",
              "volume",
              "compress",
              "thumbnail",
              "remove_audio",
              "replace_audio",
              "fade",
              "reverse",
              "rotate",
              "extract_frame",
              "info",
              "add_text",
              "add_subtitle",
            ],
            description: "Operation type",
          },
          input_path: {
            type: "string",
            description: "Source media path (or first file for merge)",
          },
          input_path_2: {
            type: "string",
            description: "Second file for merge operation",
          },
          output_path: { type: "string", description: "Output path" },
          start_time: {
            type: "string",
            description: "Trim start (e.g. 00:00:05 or 5)",
          },
          end_time: {
            type: "string",
            description: "Trim end (e.g. 00:00:30 or 30)",
          },
          format: {
            type: "string",
            description: "Convert target: mp4, mp3, wav, webm, gif, avi",
          },
          speed: {
            type: "number",
            description: "Playback speed multiplier (0.5-4.0)",
          },
          volume: {
            type: "number",
            description: "Volume multiplier (0.0-5.0)",
          },
          degrees: {
            type: "integer",
            description: "Rotation degrees for rotate (90, 180, 270)",
          },
          text: {
            type: "string",
            description: "Text overlay for add_text operation",
          },
          position: {
            type: "string",
            enum: ["top", "center", "bottom"],
            description: "Position for text overlay (default: bottom)",
          },
          font_size: {
            type: "integer",
            description: "Font size for text overlay (default: 24)",
          },
          font_color: {
            type: "string",
            description: "Font color for text overlay (default: white)",
          },
          timestamp: {
            type: "string",
            description: "Timestamp for extract_frame/thumbnail (e.g. 00:00:05)",
          },
          fade_type: {
            type: "string",
            enum: ["in", "out", "both"],
            description: "Fade type for fade operation (default: both)",
          },
          fade_duration: {
            type: "number",
            description: "Fade duration in seconds (default: 1.0)",
          },
          language: {
            type: "string",
            description: "Language for add_subtitle (e.g. en, zh, auto). Default: auto",
          },
          burn_in: {
            type: "boolean",
            description: "For add_subtitle: true = burn into video, false = return SRT only. Default: true",
          },
        },
        required: ["operation", "input_path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "transcribe_audio",
      description:
        "Transcribe audio/video to text using Whisper (99 languages). Returns transcription with timestamps.",
      parameters: {
        type: "object",
        properties: {
          input_path: {
            type: "string",
            description: "Path to audio/video file to transcribe",
          },
          language: {
            type: "string",
            description: "Language hint (e.g. 'en', 'zh', 'ja'). Auto-detect if omitted.",
          },
        },
        required: ["input_path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "watch_video",
      description:
        'Watch a video and actually understand it — both what is SAID (captions first, Whisper fallback) and what is SHOWN (keyframes analysed by a vision model). Works on YouTube URLs/IDs and local video/audio files. Pass `question` to get a question-focused evidence pack: `frameObservations` (what the vision model saw in each frame, with timestamps) + `transcriptFocus` (the transcript lines that matter). Use frameObservations for questions about visuals/counts/on-screen text, transcript for questions about speech. For long videos a run_id is returned to poll. Transcription is single-flight (one Whisper job at a time, ~4 GB RAM): if the result says state="busy" or returns `activeRunId`, poll that run_id first — do NOT re-call with the url, a second job is refused.',
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "YouTube URL, 11-char video ID, or local video file path",
          },
          question: {
            type: "string",
            description:
              "What you need to know about this video. When provided, frames are analysed against the question and matching transcript lines are surfaced.",
          },
          max_frames: {
            type: "number",
            description: "How many keyframes to vision-analyse (default 8, max 24).",
          },
          language: {
            type: "string",
            description: "Language hint for Whisper (en, zh, ja, yue). Omit to auto-detect.",
          },
          want_frames: {
            type: "boolean",
            description: "Also extract keyframe images for visual analysis. Default true.",
          },
          run_id: {
            type: "string",
            description: "Poll a previously started transcription job (from an earlier watch_video call)",
          },
          max_wait_sec: {
            type: "number",
            description: "How long to wait for Whisper before returning a run_id. Default 45.",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "watch_screen",
      description:
        'Watch the LIVE screen and actually understand it — capture a short window of frames, then analyse the distinct moments with a vision model (`frameObservations`), and optionally record + transcribe audio (`transcript`). Use this whenever the answer depends on what is currently RENDERED rather than on page text: charts, dashboards, dialogs, error banners, image/video players, game or app state. Pass `question` to focus the analysis. Frames are captured in-process (no shell screen capture — that is TCC-blocked on macOS), so this works inside the app. Honest limits: microphone audio is supported; system/loopback audio (what the speakers are playing) needs BlackHole installed, otherwise the result says UNAVAILABLE instead of guessing. mode="capabilities" reports exactly what this machine can watch without capturing anything.',
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description:
              "What you need to know about the screen (e.g. 'what error is showing?', 'read the numbers in the chart'). Focuses the vision analysis.",
          },
          duration_sec: {
            type: "number",
            description: "How long to watch, in seconds (default 8, min 2, max 120).",
          },
          fps: {
            type: "number",
            description: "Frames captured per second (default 1, max 4). Higher catches faster changes.",
          },
          max_frames: {
            type: "number",
            description: "How many distinct frames to vision-analyse (default 8, max 24).",
          },
          audio: {
            type: "boolean",
            description: "Also record and transcribe audio (microphone by default). Default false.",
          },
          system_audio: {
            type: "boolean",
            description:
              "With audio=true, use a loopback device to capture system output instead of the microphone. Requires BlackHole; reports UNAVAILABLE if absent.",
          },
          language: {
            type: "string",
            description: "Language hint for audio transcription (en, zh, ja, yue). Omit to auto-detect.",
          },
          mode: {
            type: "string",
            enum: ["capture", "capabilities", "poll", "cleanup"],
            description:
              "capture (default) = watch the screen; capabilities = report available channels/permissions only; poll/cleanup = manage a previous run_id.",
          },
          run_id: {
            type: "string",
            description: "Run id for mode=poll or mode=cleanup.",
          },
          keep_frames: {
            type: "boolean",
            description: "Keep captured frame files on disk instead of cleaning up. Default false.",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "tts",
      description: "Text-to-speech using built-in Kokoro (no API key needed) or override provider. Returns audio file.",
      parameters: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "Text to convert to speech",
          },
          voice: {
            type: "string",
            description: "Voice name (default: af_heart for Kokoro)",
          },
          output_path: {
            type: "string",
            description: "Output audio path (default: ~/Desktop)",
          },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_svg",
      description: "Create SVG vector graphic. Needs Inkscape. Auto-delivers.",
      parameters: {
        type: "object",
        properties: {
          description: { type: "string", description: "What to create" },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
          export_png: {
            type: "boolean",
            description: "Also export PNG (default false)",
          },
        },
        required: ["description"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "record_screen",
      description:
        "Record the LIVE screen to an MP4 file (with optional microphone audio). Use this when motion matters and a still screenshot cannot carry the evidence: demo videos, Google CASA verification recordings, bug reports showing flicker/focus traps/drag-drop, or store-listing walkthroughs. Actions: capabilities (what this machine can record — nothing is captured), start (begins recording, one approval), stop (finalizes the MP4 and returns path/size/duration), status (is anything recording). macOS only; needs Screen Recording permission. One recording at a time, hard-capped at 30 minutes.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["start", "stop", "status", "capabilities"],
            description: "start (default target of a request to record) | stop | status | capabilities",
          },
          output_path: {
            type: "string",
            description: "Where to write the MP4. Default ~/YOY/workspace/recordings/screen-<timestamp>.mp4",
          },
          max_seconds: {
            type: "number",
            description: "Auto-stop ceiling in seconds (default 300, hard cap 1800).",
          },
          fps: { type: "number", description: "Frames per second (default 30, range 5-60)." },
          audio: {
            type: "boolean",
            description: "Also record microphone audio. Default false.",
          },
          system_audio: {
            type: "boolean",
            description:
              "Record system/loopback audio (what the speakers play). Requires BlackHole; returns a clear error when absent.",
          },
          display: {
            type: "number",
            description: "AVFoundation screen device index. Omit to auto-detect 'Capture screen 0'.",
          },
          capture_cursor: { type: "boolean", description: "Draw the mouse cursor (default true)." },
          region: {
            type: "object",
            description:
              "Optional crop. x/y/width/height are CAPTURED PIXELS (Retina is 2x logical), so a 1000px-wide logical region is 2000 here.",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
            },
          },
          run_id: { type: "string", description: "For action=stop/status: which recording." },
        },
        required: [],
      },
    },
  },
];
