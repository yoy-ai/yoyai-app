/**
 * capability-matrix-fallback.js — Bundled capability matrices (zero external deps)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (Roadmap W1 — app-control review 2026-09-25):
 *   capability-router.js + template-registry.js resolved their data exclusively
 *   from the external binary `~/.local/bin/cli-hub`. On any machine where
 *   cli-hub is NOT installed (every fresh user install), `matrix list --json`
 *   fails → router returned [] → capability-based use_app silently did nothing.
 *
 *   This module is the bundled fallback: the same 5 capability matrices, kept
 *   in-repo, so the router works with ZERO external dependencies. cli-hub is
 *   still preferred when present (richer, updatable); this is the safety net.
 *
 * CONTRACT: same shape as `cli-hub matrix list --json`:
 *   [{ name, display_name, clis: [...], capabilities: [{ id, intent, providers }] }]
 * The capability `id`s are the SAME ids referenced by INTENT_KEYWORDS in
 * capability-router.js — keep them in sync if either changes.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const FALLBACK_MATRICES = [
  {
    name: "video-creation",
    display_name: "Video Creation",
    clis: ["ffmpeg", "kdenlive", "shotcut", "obs", "whisper", "espeak", "piper"],
    capabilities: [
      { id: "visual.generate", intent: "generate video clips and b-roll", providers: [] },
      { id: "visual.capture", intent: "screen and webcam recording", providers: [] },
      { id: "audio.capture", intent: "microphone and system audio recording", providers: [] },
      { id: "composite.assemble", intent: "edit and assemble a video timeline", providers: [] },
      { id: "script.storyboard", intent: "write a script and storyboard", providers: [] },
      { id: "package.encode", intent: "encode and export the final video", providers: [] },
      { id: "package.thumbnail", intent: "create a cover thumbnail", providers: [] },
      { id: "text.transcribe", intent: "transcribe audio to text", providers: [] },
      { id: "text.caption", intent: "generate captions and subtitles", providers: [] },
      { id: "audio.synthesize", intent: "text to speech voiceover", providers: [] },
      { id: "music.generate", intent: "generate background music", providers: [] },
      { id: "music.search", intent: "find royalty-free music", providers: [] },
    ],
  },
  {
    name: "image-design",
    display_name: "Image & Design",
    clis: ["gimp", "imagemagick", "inkscape", "krita", "figma"],
    capabilities: [
      { id: "visual.generate", intent: "generate an image from a prompt", providers: [] },
      { id: "visual.edit.raster", intent: "edit a photo or raster image", providers: [] },
      { id: "visual.edit.vector", intent: "design a logo, icon or svg vector", providers: [] },
      { id: "visual.mockup", intent: "create a ui mockup or wireframe", providers: [] },
      { id: "visual.diagram", intent: "draw a diagram or flowchart", providers: [] },
      { id: "visual.upscale", intent: "upscale or enhance image resolution", providers: [] },
    ],
  },
  {
    name: "3d-cad",
    display_name: "3D & CAD",
    clis: ["blender", "freecad", "openscad", "prusa-slicer", "cura"],
    capabilities: [
      { id: "model.mesh", intent: "create or edit a 3d mesh model", providers: [] },
      { id: "model.parametric", intent: "parametric cad modelling", providers: [] },
      { id: "model.sculpt", intent: "sculpt organic 3d forms", providers: [] },
      { id: "material.texture", intent: "author materials and textures", providers: [] },
      { id: "render.offline", intent: "offline 3d render", providers: [] },
      { id: "render.preview", intent: "fast preview render", providers: [] },
      { id: "export.engine", intent: "export to a game engine", providers: [] },
      { id: "fabricate.slice", intent: "slice for 3d printing", providers: [] },
    ],
  },
  {
    name: "game-development",
    display_name: "Game Development",
    clis: ["godot", "unity", "unreal"],
    capabilities: [
      { id: "game.engine", intent: "build a game in a game engine", providers: [] },
      { id: "asset.2d", intent: "create 2d sprite assets", providers: [] },
      { id: "asset.3d", intent: "create 3d game assets", providers: [] },
    ],
  },
  {
    name: "knowledge-research",
    display_name: "Knowledge & Research",
    clis: ["zotero", "obsidian", "pandoc"],
    capabilities: [
      { id: "research.search", intent: "search for sources and references", providers: [] },
      { id: "research.retrieve", intent: "retrieve and read source material", providers: [] },
      { id: "knowledge.note", intent: "take structured notes", providers: [] },
      { id: "research.reference", intent: "build citations and a bibliography", providers: [] },
    ],
  },
];

/** Deep clone (callers may mutate; keep the constant pristine). */
function getFallbackMatrices() {
  return JSON.parse(JSON.stringify(FALLBACK_MATRICES));
}

module.exports = { FALLBACK_MATRICES, getFallbackMatrices };
