# ADR: Crash-resilient Windows recording container

- **Status:** Experimental proof validated for interrupted H.264/AAC decoding; production adoption pending compatibility and recovery-window tests
- **Date:** 2026-12-21
- **Scope:** Windows screen/audio capture written by Media Foundation

## Context

The Windows capture engine currently creates its output through MFCreateSinkWriterFromURL using the .mp4 extension. The sink writer receives H.264 video and optional AAC audio. Normal shutdown calls IMFSinkWriter::Finalize(). The current stop path has an eight-second watchdog and exits the process if finalization does not complete. The Electron recovery path can remux an incomplete file, but cannot reconstruct MP4 sample tables that were never written.

This means recovery is fundamentally limited when the process or machine terminates before a conventional MP4 is finalized. Moving the moov atom to the front is not, by itself, a crash-recovery solution.

## Evidence

1. The current implementation uses the default container inferred from the .mp4 extension and does not set MF_TRANSCODE_CONTAINERTYPE.
2. Microsoft documents MF_TRANSCODE_CONTAINERTYPE as a sink-writer initialization attribute and lists both MFTranscodeContainerType_MPEG4 and MFTranscodeContainerType_FMPEG4 as supported container values. FMPEG4 is the fragmented-MP4 container value. See [MF_TRANSCODE_CONTAINERTYPE](https://learn.microsoft.com/en-us/windows/win32/medfound/mf-transcode-containertype) and [Sink Writer Attributes](https://learn.microsoft.com/en-us/windows/win32/medfound/sink-writer-attributes).
3. Microsoft also exposes MFCreateFMPEG4MediaSink, explicitly documented as creating a media sink for fragmented MP4. Its byte stream must be writable and seekable. See [MFCreateFMPEG4MediaSink](https://learn.microsoft.com/en-us/windows/win32/api/mfidl/nf-mfidl-mfcreatefmpeg4mediasink).
4. MF_MPEG4SINK_MOOV_BEFORE_MDAT only changes the placement of moov before mdat; Microsoft describes an additional copy/remux. It does not document periodic fragment commits. Do not treat it as a crash-safe substitute. See [MF_MPEG4SINK_MOOV_BEFORE_MDAT](https://learn.microsoft.com/en-us/windows/win32/medfound/mf-mpeg4sink-moov-before-mdat).
5. FFmpeg documents that fragmented MP4 stores packet metadata alongside media fragments and can remain decodable after interrupted writing, with some compatibility trade-offs. See [FFmpeg MOV/MP4 fragmentation](https://ffmpeg.org/ffmpeg-formats.html#Fragmentation).
6. Windows CI run [50863857707](https://github.com/spideyyy-man/ScreenForge/actions/runs/50863857707) compiled and passed the forced-termination probe using synthetic H.264 video and AAC audio. The parent killed the child without `Finalize()` after a committed fragment; Media Foundation Source Reader decoded samples from both streams and verified their first-sample timestamps were within 100 ms. This is synthetic CI evidence, not hardware capture validation.

## Candidate direction

Prototype fragmented MP4 while retaining the existing capture and encode path. First evaluate setting MF_TRANSCODE_CONTAINERTYPE to MFTranscodeContainerType_FMPEG4 on the existing sink-writer attributes. If the sink-writer path does not actually emit independently committed fragments, evaluate explicitly creating MFCreateFMPEG4MediaSink and wrapping it with MFCreateSinkWriterFromMediaSink so the existing sample-writing/encoding architecture can remain intact.

Do not add MF_MPEG4SINK_MOOV_BEFORE_MDAT as a presumed recovery fix. Do not change the production output format until the proof passes.

## Implementation checkpoint

The Windows-only child-process probe now writes synthetic H.264 video and AAC audio through the sink-writer API with `MFTranscodeContainerType_FMPEG4` and a two-second minimum fragment duration. Its parent waits for a committed `moof` fragment, forcibly terminates the writer without calling `Finalize()`, then opens the surviving artifact with Media Foundation Source Reader and verifies both streams decode with their first-sample timestamps aligned within 100 ms. The probe passed on GitHub's Windows runner in run `50863857707`. A follow-up strengthens this to compare the full readable stream durations. Normal-finalize comparison, compatibility with ScreenForge's export/playback pipeline, and crash-window measurements remain open. The production capture engine is still unchanged.

## Required proof before production adoption

Remaining proof work:

1. Compare full decoded video/audio durations and last readable timestamps, not only first-sample alignment.
2. Repeat with normal `Finalize()` and compare the finalized fragmented output with the current conventional MP4 output.
3. Test short recordings, pause/resume timestamp gaps, missing/optional audio, and a crash during an active fragment.
4. Quantify the most recent media lost at the last incomplete fragment and confirm recovery never reports success for a file with no decodable frames.
5. Validate compatibility with ScreenForge's actual preview, export, upload, and playback paths; determine whether a deterministic remux to conventional MP4 is required.

The test must distinguish a file that merely contains moof boxes from one that is actually demuxable and decodable after abrupt process termination. It must also record how much recent media is lost at the last incomplete fragment.

## Adoption criteria and risks

- Existing Electron export, preview, upload, and third-party playback paths must accept the finalized fragmented output or receive a deterministic remux to conventional MP4.
- Recovery must preserve audio/video timestamps and must never report success for a file that only exposes a container header but no decodable frames.
- Verify Windows 10 1803+ compatibility against the project's current minimum SDK/OS assumptions; the fragment-duration attribute itself is documented for Windows 10 version 1709+.
- Measure fragment cadence, file size overhead, encoder queueing, disk I/O, finalization time, and crash-loss window.
- Fragmented MP4 is not universally supported by all consumers. Keep the production change behind a deliberate compatibility decision until tested against the app's actual playback/export paths.

## Decision

No production capture code changes in this step. The synthetic H.264/AAC crash test demonstrates that the Windows fragmented sink can preserve and decode committed fragments after forced process termination. Production adoption remains blocked on full-duration A/V checks, normal-finalize comparison, downstream compatibility, and recovery-window measurements.
