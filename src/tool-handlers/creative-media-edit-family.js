/**
 * MEDIA EDIT family - _editMedia (video/audio transcription & editing). Split provenance + W50 module-deps pin: r117-media-split.test.js
 */
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console;
  console.warn("[tool-handlers:creative-media-edit-family] logger unavailable, falling back to console", e);
}

// [W1109 §5] Bounded, redacted failure trail for _editMedia degradations.
// Probes (ffmpeg filters, whisper layout, temp cleanup) are allowed to fail —
// that is normal on machines without libass or a packaged resources dir. What
// was NOT acceptable: all eight of them failed invisibly, so a "subtitles
// missing" or "drawtext unsupported" report had zero trail behind it.
// One line per code per process (cap 10), identity only — never err.message,
// which can carry the user's file paths.
const _EDIT_FAIL_SEEN = new Set();
let _editFailNotes = 0;

function _mediaTimecodeSec(t) { // [T2-BC] single owner (trim+fade); regex-free => no ReDoS surface
  const raw = String(t ?? "").trim();
  const p = raw ? raw.split(":").map(Number) : [];
  if (p.length < 1 || p.length > 3 || p.some(Number.isNaN)) return NaN;
  return (p.length > 2 ? p[0] * 3600 : 0) + (p.length > 1 ? p[p.length - 2] * 60 : 0) + p[p.length - 1];
}
const _EDIT_FAIL_MAX = 10;
function logError(code, err) {
  if (_EDIT_FAIL_SEEN.has(code)) return;
  if (_editFailNotes >= _EDIT_FAIL_MAX) return;
  _EDIT_FAIL_SEEN.add(code);
  _editFailNotes += 1;
  try {
    const id = (err && (err.code || err.name)) || "unknown";
    const sink = logger && typeof logger.warn === "function" ? logger : console;
    sink.warn(`[edit_media] degraded: ${code} (${id})`);
  } catch (_logErr) {
    _editFailNotes += 1; // honest counter: a failing logger must never kill the edit
  }
}

// [W1113] Two probe mechanisms had been copy-pasted across the operation switch.
// One owner each: an ffmpeg filter-availability check and a media-metadata read.
const _FFMPEG_FILTERS = new Map();
function ffmpegHasFilter(ffmpeg, name) {
  if (!_FFMPEG_FILTERS.has(ffmpeg)) {
    const opts = { windowsHide: true, encoding: "utf8", timeout: 5000 };
    let list = null;
    try {
      list = require("child_process").execSync(`"${ffmpeg}" -hide_banner -filters 2>&1`, opts);
    } catch (_) {
      logError("ffmpeg_filter_probe", _);
    }
    _FFMPEG_FILTERS.set(ffmpeg, list);
  }
  const list = _FFMPEG_FILTERS.get(ffmpeg);
  return list !== null && list.includes(name);
}

function probeMedia(ffmpeg, inputPath) {
  const opts = { windowsHide: true, encoding: "utf8", timeout: 5000 };
  try {
    return require("child_process").execFileSync(ffmpeg, ["-i", inputPath], opts);
  } catch (e) {
    logError("media_probe", e);
    return e.stderr || e.message || "";
  }
}

function applyMediaEditFamily(ToolExecutor) {
  ToolExecutor.prototype._editMedia = async function (args) { // eslint-disable-line sonarjs/cognitive-complexity -- documented 16-op single-handler orchestrator; op-map redesign out of mechanical scope
    const { operation, input_path, input_path_2, output_path, start_time, end_time, format, speed, volume } =
      args || {};
    if (!operation) return { success: false, error: "operation is required." };
    if (!input_path) return { success: false, error: "input_path is required." };
    // [DEEP-235] The values below are interpolated into double-quoted ffmpeg
    // command strings (see execSync(cmd) further down). Reject anything able to
    // escape that quoting: a quote/backtick/$() runs a subshell on sh, a trailing
    // backslash escapes the closing quote, and %NAME% is expanded by cmd.exe.
    // Windows forbids these characters in filenames; macOS/Linux allow them, so this reject - not existsSync() - is the shell-escape defence.
    const _unsafeArgs = [
      ["input_path", input_path],
      ["input_path_2", input_path_2],
      ["output_path", output_path],
      ["start_time", start_time],
      ["end_time", end_time],
    ];
    for (const [_argName, _argVal] of _unsafeArgs) {
      if (typeof _argVal !== "string" || !_argVal) continue;
      if (/["`$\r\n\0]/.test(_argVal) || _argVal.endsWith("\\") || /%[A-Za-z_][A-Za-z0-9_]*%/.test(_argVal)) {
        return {
          success: false,
          error: _argName + " contains a character that is unsafe in a shell command (quote, backtick, dollar, newline, trailing backslash or percent-NAME).",
        };
      }
    }

    const boundary = require("../runtime/util/boundary-fs");
    const p = require("path");
    const { execSync, execFileSync } = require("child_process");
    const _noNul = (v, op) => { if (typeof v !== "string" || !v || v.includes("\0")) throw new Error(`${op}: unsafe path`); return v; }; // [T2-BC] fs single owner
    const _fsExists = (v) => boundary.exists(_noNul(v, "exists"));
    const _fsWrite = (v, d) => boundary.write(_noNul(v, "write"), d);
    const _fsUnlink = (v) => boundary.remove(_noNul(v, "unlink"));

    if (!_fsExists(input_path)) return { success: false, error: `Input not found: ${input_path}` };

    // Check ffmpeg availability
    let ffmpeg;
    try {
      const probeCmd = process.platform === "win32" ? "where ffmpeg" : "which ffmpeg";
      ffmpeg = execSync(probeCmd, { encoding: "utf8", timeout: 5000, windowsHide: true }).trim().split(/\r?\n/)[0] || "ffmpeg";
    } catch (_) {
      logError("ffmpeg_probe", _);
      ffmpeg = "ffmpeg"; // let the actual exec surface a clear error if truly missing
    }

    const outDir = this._outputDir("media");
    const ext = p.extname(input_path).toLowerCase().replace(".", "");
    const baseName = p.basename(input_path, p.extname(input_path));

    try {
      let cmd = "";
      let outFile = output_path || "";
      let outType = "file";

      switch (operation) {
        case "trim": {
          if (!start_time || !end_time) return { success: false, error: "start_time and end_time required for trim." };
          outFile = outFile || p.join(outDir, `${baseName}_trimmed.${ext}`);
          // -ss before -i resets the timeline: emit -t <duration> (input-seek safe), never -to on the reset clock.
          const _s0 = _mediaTimecodeSec(start_time), _s1 = _mediaTimecodeSec(end_time);
          cmd =
            Number.isFinite(_s0) && Number.isFinite(_s1) && _s1 > _s0
              ? `"${ffmpeg}" -y -ss "${start_time}" -i "${input_path}" -t ${(_s1 - _s0).toFixed(3)} -c copy "${outFile}"`
              : `"${ffmpeg}" -y -ss "${start_time}" -i "${input_path}" -to "${end_time}" -c copy "${outFile}"`;
          // [TOOLHA-01b] the pre-fix dead overwrite of the -t ternary is removed - regression-locked by toolfamily-editmedia-trim-deadstore.test.js
          break;
        }
        case "convert": {
          if (!format) return { success: false, error: "format is required for convert." };
          outFile = outFile || p.join(outDir, `${baseName}_converted.${format}`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" "${outFile}"`;
          break;
        }
        case "extract_audio": {
          outFile = outFile || p.join(outDir, `${baseName}_audio.mp3`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -vn -acodec libmp3lame -q:a 2 "${outFile}"`;
          outType = "audio";
          break;
        }
        case "merge": {
          if (!input_path_2)
            return {
              success: false,
              error: "input_path_2 required for merge.",
            };
          if (!_fsExists(input_path_2)) return { success: false, error: `Second file not found: ${input_path_2}` };
          outFile = outFile || p.join(outDir, `merged_${Date.now()}.${ext}`);
          const listFile = p.join(outDir, `merge_list_${Date.now()}.txt`);
          _fsWrite(listFile, `file '${input_path}'\nfile '${input_path_2}'`);
          cmd = `"${ffmpeg}" -y -f concat -safe 0 -i "${listFile}" -c copy "${outFile}"`;
          break;
        }
        case "speed": {
          if (!speed) return { success: false, error: "speed multiplier required (0.5-4.0)." };
          outFile = outFile || p.join(outDir, `${baseName}_speed.${ext}`);
          const pts = (1.0 / parseFloat(speed)).toFixed(4);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -filter:v "setpts=${pts}*PTS" -filter:a "atempo=${parseFloat(speed)}" "${outFile}"`;
          break;
        }
        case "volume": {
          if (!volume) return { success: false, error: "volume multiplier required (0.0-5.0)." };
          outFile = outFile || p.join(outDir, `${baseName}_vol.${ext}`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -af "volume=${parseFloat(volume)}" "${outFile}"`;
          break;
        }
        case "compress": {
          outFile = outFile || p.join(outDir, `${baseName}_compressed.mp4`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -crf 28 -preset medium "${outFile}"`;
          break;
        }
        case "thumbnail": {
          outFile = outFile || p.join(outDir, `${baseName}_thumb.jpg`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -ss 00:00:01 -vframes 1 -q:v 2 "${outFile}"`;
          outType = "image";
          break;
        }
        // ── Wave 1: New media editing operations ──────────────────────
        case "remove_audio": {
          outFile = outFile || p.join(outDir, `${baseName}_noaudio.${ext}`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -c copy -an "${outFile}"`;
          break;
        }
        case "replace_audio": {
          if (!input_path_2)
            return { success: false, error: "input_path_2 (new audio file) required for replace_audio." };
          if (!_fsExists(input_path_2)) return { success: false, error: `Audio file not found: ${input_path_2}` };
          outFile = outFile || p.join(outDir, `${baseName}_newaudio.mp4`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -i "${input_path_2}" -c:v copy -c:a aac -map 0:v:0 -map 1:a:0 -shortest "${outFile}"`;
          break;
        }
        case "fade": {
          const fadeDur = parseFloat(args.fade_duration) || 1.0;
          const fadeType = args.fade_type || "both";
          outFile = outFile || p.join(outDir, `${baseName}_fade.${ext}`);
          const probe = probeMedia(ffmpeg, input_path);
          const dm = probe.match(/Duration:\s+(\d+):(\d+):(\d+\.\d+)/), totalSec = dm ? _mediaTimecodeSec(`${dm[1]}:${dm[2]}:${dm[3]}`) : 10;
          let vf = "";
          if (fadeType === "in" || fadeType === "both") vf += `fade=t=in:st=0:d=${fadeDur}`;
          if (fadeType === "out" || fadeType === "both")
            vf += (vf ? "," : "") + `fade=t=out:st=${(totalSec - fadeDur).toFixed(2)}:d=${fadeDur}`;
          cmd = `"${ffmpeg}" -y -i "${input_path}" -vf "${vf}" -c:a copy "${outFile}"`;
          break;
        }
        case "reverse": {
          outFile = outFile || p.join(outDir, `${baseName}_reverse.${ext}`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -vf reverse -af areverse "${outFile}"`;
          break;
        }
        case "rotate": {
          const deg = parseInt(args.degrees, 10) || 90;
          outFile = outFile || p.join(outDir, `${baseName}_rot${deg}.${ext}`);
          const tv = deg === 90 ? 1 : deg === 270 ? 2 : deg === 180 ? "0,hflip,vflip" : 1;
          cmd = `"${ffmpeg}" -y -i "${input_path}" -vf "transpose=${tv}" "${outFile}"`;
          break;
        }
        case "extract_frame": {
          const ts = args.timestamp || "00:00:01";
          outFile = outFile || p.join(outDir, `${baseName}_frame.png`);
          cmd = `"${ffmpeg}" -y -ss "${ts}" -i "${input_path}" -frames:v 1 "${outFile}"`;
          outType = "image";
          break;
        }
        case "info": {
          const raw = probeMedia(ffmpeg, input_path);
          return { success: true, info: raw, message: `Media info for: ${p.basename(input_path)}`, toolType: "info" };
        }
        case "add_text": {
          const text = args.text || args.overlay_text;
          if (!text) return { success: false, error: "text required for add_text overlay." };
          const position = args.position || "bottom";
          const fontSize = args.font_size || 24;
          const fontColor = args.font_color || "white";
          const posX = "(w-text_w)/2";
          const posY = position === "top" ? "10" : position === "center" ? "(h-text_h)/2" : "h-text_h-10";
          const hasDrawtext = ffmpegHasFilter(ffmpeg, "drawtext");
          if (!hasDrawtext) {
            return {
              success: false,
              error: "add_text requires ffmpeg compiled with libfreetype (--enable-libfreetype). Install full ffmpeg: brew install ffmpeg",
            };
          }
          const escaped = text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/:/g, "\\:");
          outFile = outFile || p.join(outDir, `${baseName}_text.${ext}`);
          cmd = `"${ffmpeg}" -y -i "${input_path}" -vf "drawtext=text='${escaped}':x=${posX}:y=${posY}:fontsize=${fontSize}:fontcolor=${fontColor}" -c:a copy "${outFile}"`;
          break;
        }
        case "add_subtitle": {
          // Uses EXISTING bundled Whisper — same binary + model as STT. Zero duplication.
          const platform = process.platform === "win32" ? "win-x64" : process.arch === "arm64" ? "mac-arm64" : "mac-x64";
          const binName = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
          const _devResources = () => p.join(__dirname, "..", "..", "resources");
          let root;
          try {
            const { app } = require("electron");
            root = app?.isPackaged ? process.resourcesPath : _devResources();
          } catch (_) {
            logError("whisper_resources_dir", _);
            root = _devResources();
          }
          const whisperDir = p.join(root, "whisper", platform);
          const modelsDir = p.join(root, "whisper", "models");
          const whisperBin = p.join(whisperDir, binName);
          // [SLOW-STT 2026-11-06] q5_0-first: same accuracy, ~2x faster.
          const { resolveWhisperModel } = require("../runtime/whisper-model-resolver");
          const modelPath = resolveWhisperModel(modelsDir);
          if (!_fsExists(whisperBin)) return { success: false, error: `Whisper binary not found: ${whisperBin}` };
          if (!_fsExists(modelPath)) return { success: false, error: `Whisper model not found: ${modelPath}` };

          // Language routing keeps the original BCP-47 (zh-HK stays Cantonese for prompt pick); _subMapper maps it to the whisper code separately.
          let _subMapper = null;
          try {
            _subMapper = new (require("../runtime/sdk/stttts/STTLanguageMapper"))();
          } catch (_) {
            logError("stt_language_mapper", _);
          }
          const _subOrigLang = args.language || "auto";
          let langCode =
            _subOrigLang === "auto"
              ? "auto"
              : _subMapper
                ? _subMapper.mapToWhisper(_subOrigLang)
                : _subOrigLang.replace(/[-_].+/, "").toLowerCase();
          // small/medium whisper-cli models have no "yue" token: map yue->zh and let _subMapper supply the Cantonese prompt (only large-v3 is native-yue).
          let subExtraArgs = [];
          if (langCode === "yue") {
            langCode = "zh";
          }
          // Shared engine prompt: Cantonese (yue/zh-HK) → Cantonese prompt,
          // zh-TW/zh-Hant → Traditional prompt, others → code-switch prompt.
          if (_subMapper) {
            const _subPrompt = _subMapper.getSttPrompt(_subOrigLang);
            if (_subPrompt) subExtraArgs = ["--prompt", _subPrompt];
          } else if (langCode === "zh" && _subOrigLang === "yue") {
            subExtraArgs = ["--prompt", "你哋嘅啲咗唔係冇乜嘢喇而家噉嗰"];
          }

          // Step 1: Extract audio as 16kHz mono WAV
          const wavPath = p.join(outDir, `${baseName}_sub.wav`);
          execFileSync(ffmpeg, ["-y", "-i", input_path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wavPath], {
            windowsHide: true,
            timeout: 120000,
            stdio: "ignore",
          });

          // Step 2: Whisper transcribe to SRT
          const srtBase = p.join(outDir, baseName);
          execFileSync(
            whisperBin,
            ["-m", modelPath, "-f", wavPath, "-osrt", "-of", srtBase, "-l", langCode, ...subExtraArgs],
            { windowsHide: true, timeout: 600000, stdio: "ignore" },
          );
          try {
            _fsUnlink(wavPath);
          } catch (_) {
            logError("wav_cleanup", _);
          }
          const srtPath = srtBase + ".srt";
          if (!_fsExists(srtPath)) return { success: false, error: "Subtitle generation failed — Whisper did not produce SRT." };

          // One owner for the SRT-only result shape: burn_in === false and
          // "libass missing" returned the same object with only the message
          // differing, so the two copies drifted. Message is the only variable.
          const srtResult = (message) => ({
            success: true,
            path: srtPath,
            message,
            toolType: "subtitle",
            attachments: [{ type: "subtitle", path: srtPath, name: p.basename(srtPath), mimeType: "text/plain" }],
          });
          // Return SRT only if user doesn't want burn-in
          if (args.burn_in === false) {
            await this._notifyFileSaved(srtPath, p.basename(srtPath));
            return srtResult(`Subtitles generated: ${p.basename(srtPath)}`);
          }

          // Step 3: Burn subtitles into video
          outFile = outFile || p.join(outDir, `${baseName}_subtitled.${ext}`);
          const srtEscaped = srtPath.replace(/'/g, "\\'").replace(/\\/g, "/");
          const hasSubsFilter = ffmpegHasFilter(ffmpeg, "subtitles");
          if (!hasSubsFilter) {
            await this._notifyFileSaved(srtPath, p.basename(srtPath));
            return srtResult(
              "Subtitles generated as SRT file (burn-in requires ffmpeg with libass). User can load SRT in any video player.",
            );
          }
          cmd = `"${ffmpeg}" -y -i "${input_path}" -vf "subtitles='${srtEscaped}'" -c:a copy "${outFile}"`;
          break;
        }

        default:
          return { success: false, error: `Unknown operation: ${operation}` };
      }

      logger.debug(`[edit_media] Running: ${cmd}`);
      execSync(cmd, { windowsHide: true, encoding: "utf8", timeout: 120000 });

      if (!_fsExists(outFile)) return { success: false, error: "ffmpeg did not produce output file." };
      await this._notifyFileSaved(outFile, p.basename(outFile));

      const mimeMap = {
        mp4: "video/mp4",
        webm: "video/webm",
        avi: "video/x-msvideo",
        mp3: "audio/mpeg",
        wav: "audio/wav",
        ogg: "audio/ogg",
        gif: "image/gif",
        jpg: "image/jpeg",
        png: "image/png",
      };
      const outExt = p.extname(outFile).toLowerCase().replace(".", "");
      const mimeType = mimeMap[outExt] || "application/octet-stream";

      return {
        success: true,
        path: outFile,
        message: `\u2702\ufe0f ${operation} complete: ${p.basename(outFile)}`,
        attachments: [{ type: outType, path: outFile, name: p.basename(outFile), mimeType }],
      };
    } catch (e) {
      return { success: false, error: `edit_media error: ${e.message}` };
    }
  };
}

module.exports = { applyMediaEditFamily };
