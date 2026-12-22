# Framewright Product Requirements Audit

Last updated: 2026-12-12

This document reconciles the creator/streamer recording-and-editing product direction with the current repository. It is an implementation audit, not a promise that README claims have been hardware-verified.

## Product direction

Framewright should be a capable creator recording and editing studio with a low-friction default workflow. Advanced controls should be discoverable through progressive disclosure rather than forced into the recording flow. Recording must work with native OS capabilities and bundled dependencies; users must not need WSL or manually install developer infrastructure.

## Locked technical decisions

- **Capture architecture:** hybrid. Prefer native platform capture; use FFmpeg fallbacks when needed.
- **Platform adapters:** Windows, macOS and Linux capture paths remain isolated behind a common recording contract.
- **Audio intent:** system audio and microphone must remain independently controllable/editable. Do not irreversibly mix source tracks during capture.
- **Capture scope:** full display, individual window, one or more selected regions/windows.
- **Privacy:** support capture-time exclusion as well as editable post-capture masks.
- **Camera:** webcam video overlay is part of the recording/editor workflow.
- **Editing:** trim, split, cut and arrange clips; retain a multi-track model.
- **UX:** simple recording defaults, clear device status, and advanced controls progressively disclosed.
- **Performance:** minimize memory/CPU/GPU overhead; profile before adding heavyweight processing.

## Requirement-to-code audit

| Requirement                                                           | Current repository evidence                                                                                          | Status                                                      |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Full-display capture                                                  | Native Windows/macOS helpers and Linux capture paths                                                                 | Implemented; platform hardware matrix remains               |
| Single-window capture                                                 | Source enumeration and window capture paths                                                                          | Implemented                                                 |
| Single-area capture/crop                                              | AreaSelector and area crop pipeline                                                                                  | Implemented                                                 |
| Multiple simultaneous regions/windows                                 | Area selector confirms one rectangle; no multi-source region composition contract found                              | **Gap**                                                     |
| Capture-time region exclusion                                         | User-selectable window-title exclusions are applied before frames are saved on Windows/macOS display capture; missing targets fail closed. Region exclusions and Linux parity remain open          | **Partial**                                                 |
| Editable post-capture privacy masks                                   | MaskClip, MaskWidget, Canvas/Pixi mask rendering                                                                     | Implemented                                                 |
| Webcam video overlay                                                  | Separate camera MediaRecorder stream and CameraWidget                                                                | Implemented                                                 |
| Webcam audio as a separate source                                     | Camera stream is requested with audio disabled                                                                       | **Not implemented**                                         |
| Microphone capture                                                    | Separate microphone MediaRecorder stream                                                                             | Implemented                                                 |
| System audio capture                                                  | Windows WASAPI; macOS ScreenCaptureKit on macOS 13+; Linux X11 and Wayland monitor capture when available            | Implemented in code; real OS validation remains             |
| Independent system/mic tracks and mute                                | New recordings keep `systemAudioPath` and `microphonePath` separate; editor has separate lanes and export mixes them | Implemented in code; real capture/export validation remains |
| Independent source gain and clip timing                               | Separate source volume controls, editable clip timing, and per-clip fade automation in preview/export                 | Implemented; real-device validation remains                 |
| Timeline editing                                                      | Multi-track clips, trim/split/move, audio waveforms                                                                  | Implemented                                                 |
| Music, text, captions, masks, transitions, speed, cursor/zoom effects | Existing widgets and effect/render pipelines                                                                         | Implemented; individual quality/UX needs testing            |
| Templates/personalization                                             | Style presets and scene-related UI exist; full template coverage needs a separate UX audit                           | Partial / verify                                            |
| Export formats and quality presets                                    | MP4/MOV/WebM/GIF, 720p–4K and 20–60 fps documented                                                                   | Implemented in product surface; packaged matrix remains     |
| Lightweight operation                                                 | Chunked export and power-aware pre-rendering exist; representative RAM/CPU/GPU baselines are incomplete              | **Needs measurement**                                       |
| Simple, approachable UX                                               | Feature-rich editor exists; end-to-end usability has not been audited against beginner workflows                     | **Needs UX audit**                                          |

## Platform audio behavior

### Independent source implementation status

- New recordings extract embedded system audio to a separate FLAC file and preserve the microphone capture as a separate media file.
- `RecordingResult.systemAudioPath` and `RecordingResult.microphonePath` carry the new source identities; legacy `audioPath` remains supported for older mixed recordings and imports.
- The editor creates separate System Audio and Microphone lanes with independent visibility/mute controls and synchronized preview playback.
- Export decodes both sources and mixes them; project persistence stores each source as its own managed asset.
- The timeline exposes independent system-audio and microphone volume controls. Each source has independently editable clip timing and per-clip fade-in/fade-out automation in preview and offline export. Regression tests cover gain/fade scheduling; real recording/export behavior still needs platform validation.

- **Windows:** native capture helper uses WASAPI loopback for the default output. No WSL requirement.
- **macOS 13+:** ScreenCaptureKit captures system audio. Older AVFoundation fallback is video-only.
- **Linux X11:** FFmpeg captures the PulseAudio/PipeWire default-sink monitor when available.
- **Linux Wayland:** the portal supplies video; FFmpeg separately captures the PulseAudio-compatible PipeWire monitor when available. If no monitor can be opened, recording falls back to video-only.
- Linux audio capture still needs real desktop validation. Unit tests do not prove PipeWire/PulseAudio behavior on a user's machine.

## Architectural rules for the next phases

1. Keep source media separate: screen video, system audio, microphone audio, camera video, and any camera audio must have explicit identities and timestamps.
2. Store source gain/mute settings as project state and apply them during preview/export. Do not destructively mix sources at record-stop.
3. Extend capture-time privacy exclusions to selected regions and Linux backends. Windows/macOS display capture now supports user-selected window-title exclusions before frames are persisted and fails closed if a selected title is missing. Editable masks remain a separate editor feature.
4. Model multi-region capture as one composed recording canvas with explicit region geometry, source identity and coordinate mapping. Preserve cursor alignment and monitor/DPI correctness.
5. Keep OS-specific capture and permission logic inside platform adapters. The renderer should consume a stable recording contract.
6. Use FFmpeg for fallback capture, stream extraction/muxing, and post-processing where appropriate—not as a reason to require external user setup.
7. Measure idle, recording, camera+audio recording, editing, preview, and export before optimizing or adding heavyweight effects.

## Recommended implementation order

1. **P0 — Complete audio controls:** add per-source gain controls and independent clip timing; validate the current separate-source implementation without breaking existing project imports.
2. **P0 — Privacy-safe capture:** implement capture-time exclusions alongside the existing editable masks.
3. **P0 — Multi-region capture:** add multiple selected regions/windows and deterministic composition/cursor mapping.
4. **P1 — Cross-platform validation:** test real Windows 10/11 devices, macOS, Linux X11 and Linux Wayland; include output-device changes and long recordings.
5. **P1 — Camera/audio polish:** add explicit camera-source controls and background segmentation only after profiling.
6. **P1 — Beginner UX and performance audit:** simplify the first-recording path, progressively disclose advanced options, and publish reproducible resource benchmarks.

## Open conflicts

No conflicting product requirements have been identified so far. The accepted hybrid capture architecture is compatible with the requested cross-platform, easy-to-use product direction. Continue autonomously unless a genuine product trade-off appears.
