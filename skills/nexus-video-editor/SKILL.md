---
name: nexus-video-editor
description: Run the local-first gameplay clip factory — ffmpeg scene detection, highlight scoring, timeline editing, local transcription/imported captions, and vertical export — with no paid AI services.
---

## Purpose

Turn raw gameplay footage into short-form exports (TikTok/Shorts/Reels)
using only local tooling: ffmpeg/ffprobe plus optional local transcription.

## Trigger conditions

- Importing footage, detecting scenes, or building the timeline.
- Preparing captions (transcribe or import SRT).
- Exporting a vertical cut with zooms and captions.

## Required tools

- `apps/desktop/electron/video/ffmpeg.ts` — probe, scene detection
  (scene-change scores), RMS loudness windows, export filter graph.
- Model: `packages/shared/src/video.ts` (`VideoProject`, `validateTimeline`).
- Local binaries: `ffmpeg`, `ffprobe` on PATH; transcription via a local
  faster-whisper setup or imported `.srt` (never a paid API).

## Execution steps

1. Probe each asset (duration/fps/size/audio) on import; store as
   `VideoAsset` rows inside the project JSON.
2. Detect scenes (`select=gt(scene,threshold)`); score highlights from
   scene density + audio RMS peaks; mark clips keep/cut/highlight.
3. Validate every edit with `validateTimeline` (ordered, non-overlapping,
   in-range) before export.
4. Captions: import SRT or run the local transcription bridge when
   installed; cues are editable `CaptionCue` rows.
5. Export: filter graph renders vertical 9:16 (scale+crop), punch-in zooms
   per clip, styled caption burn-in; write to the chosen path and record
   duration/cost metadata.

## Safety limits

- All processing local; never upload footage to third-party services.
- Fail loudly when ffmpeg/ffprobe are missing (capability-gated UI), and
   mark transcription unavailable when no local engine is configured.
- Keep source assets read-only; renders go to new files.

## Verification criteria

- ffmpeg module vitest suite green (synthetic testsrc fixtures: boundary
  detection on a known cut, export produces a playable file of expected
  duration) on machines with ffmpeg.
- Exported file exists, plays, and matches the timeline length.

## Expected output

A saved `VideoProject` (scenes/clips/captions) and a rendered export with
its metadata.
