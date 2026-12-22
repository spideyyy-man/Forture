# ADR: Crash-resilient Windows recording container

- **Status:** Production integration landed and passed its initial Windows/native and application checks; expanded stress and hardware validation remain open
- **Date:** 2026-12-21
- **Scope:** Windows screen/audio capture written by Media Foundation

## Context

The Windows capture engine currently creates its output through MFCreateSinkWriterFromURL using the .mp4 extension. The sink writer receives H.264 video and optional AAC audio. Normal shutdown calls IMFSinkWriter::Finalize(). The current stop path has an eight-second watchdog and exits the process if finalization does not complete. The Electron recovery path can remux an incomplete file, but cannot reconstruct MP4 sample tables that were never written.

This means recovery is fundamentally limited when the process or machine terminates before a conventional MP4 is finalized. Moving the moov atom to the front is not, by itself, a crash-recovery solution.

## Evidence

1. The baseline implementation used the default container inferred from the .mp4 extension. The production integration now explicitly sets `MF_TRANSCODE_CONTAINERTYPE` to `MFTranscodeContainerType_FMPEG4`.
2. Microsoft documents MF_TRANSCODE_CONTAINERTYPE as a sink-writer initialization attribute and lists both MFTranscodeContainerType_MPEG4 and MFTranscodeContainerType_FMPEG4 as supported container values. FMPEG4 is the fragmented-MP4 container value. See [MF_TRANSCODE_CONTAINERTYPE](https://learn.microsoft.com/en-us/windows/win32/medfound/mf-transcode-containertype) and [Sink Writer Attributes](https://learn.microsoft.com/en-us/windows/win32/medfound/sink-writer-attributes).
3. Microsoft also exposes MFCreateFMPEG4MediaSink, explicitly documented as creating a media sink for fragmented MP4. Its byte stream must be writable and seekable. See [MFCreateFMPEG4MediaSink](https://learn.microsoft.com/en-us/windows/win32/api/mfidl/nf-mfidl-mfcreatefmpeg4mediasink).
4. MF_MPEG4SINK_MOOV_BEFORE_MDAT only changes the placement of moov before mdat; Microsoft describes an additional copy/remux. It does not document periodic fragment commits. Do not treat it as a crash-safe substitute. See [MF_MPEG4SINK_MOOV_BEFORE_MDAT](https://learn.microsoft.com/en-us/windows/win32/medfound/mf-mpeg4sink-moov-before-mdat).
5. FFmpeg documents that fragmented MP4 stores packet metadata alongside media fragments and can remain decodable after interrupted writing, with some compatibility trade-offs. See [FFmpeg MOV/MP4 fragmentation](https://ffmpeg.org/ffmpeg-formats.html#Fragmentation).
6. Windows CI run [50863857707](https://github.com/spideyyy-man/ScreenForge/actions/runs/50863857707) passed forced termination with synthetic H.264/AAC and Media Foundation decode. Run [50867234737](https://github.com/spideyyy-man/ScreenForge/actions/runs/50867234737) passed the expanded probe: forced termination, FFmpeg interrupted-file recovery remux, fast-start remux of a normally finalized fragmented MP4, and a conventional MP4 baseline. Both remuxed outputs were decoded and checked for A/V start and duration alignment.
7. Windows CI run [50869774853](https://github.com/spideyyy-man/ScreenForge/actions/runs/50869774853) waited for three committed fragments before killing the writer. Media Foundation decoded 181 video and 285 audio samples from the interrupted file; FFmpeg recovery remux decoded the same 181 video and 285 audio samples. A/V start delta was about 33 ms and duration delta about 58.7 ms.
8. Windows CI run [50871340495](https://github.com/spideyyy-man/ScreenForge/actions/runs/50871340495) passed the expanded probe, including the three-fragment crash/recovery case and a one-second finalized fragmented MP4 followed by the production fast-start remux. The short output decoded 30 video and 47 audio samples. ESLint and application unit tests both passed in that run; export integration was still running at this checkpoint. This remains synthetic CI evidence, not hardware capture validation.

## Chosen implementation

Keep the existing Media Foundation Sink Writer, H.264/AAC encoders, sample timestamps, and capture callbacks. Configure its container as `MFTranscodeContainerType_FMPEG4` and set `MF_MPEG4SINK_MIN_FRAGMENT_DURATION` to two seconds. This creates independently committed fragments without changing the capture/encoding architecture.

On normal stop, Electron runs its existing `faststartMp4()` path to remux the finalized fragmented file into a conventional fast-start MP4. On abnormal exit, `tryRecoverIncompleteCapture()` runs the recovery remux with `-fflags +igndts+discardcorrupt`, then checks for a readable video frame and verifies whether audio was preserved when the input probe identifies an audio stream. If audio is missing, it warns but still salvages readable video.

Do not set `MF_MPEG4SINK_MOOV_BEFORE_MDAT` as a crash-recovery substitute. The production integration is being validated behind CI before treating it as complete.

## Implementation checkpoint

The Windows-only child-process probe writes synthetic H.264/AAC through the same fragmented sink-writer attributes as production. Its parent waits for three committed fragments, kills the writer without `Finalize()`, decodes the surviving file, remuxes it with the exact Electron recovery flags, and validates the recovered A/V streams. In run `50869774853`, the interrupted input and recovered output both decoded 181 video and 285 audio samples. Run `50871340495` additionally passed a one-second finalized fragmented MP4 and the production `+faststart` remux, decoding 30 video and 47 audio samples. Normal fragmented-MP4 finalization and a conventional MP4 baseline are also covered. The probe also exercises a synthetic three-second pause/resume crash, audio-disabled and missing-device crash recovery, and (commit `fb0e4d6`) a crash before the first sample/fragment; the new case requires zero committed `moof` boxes and rejects a recovery output with no decodable video. CI for `fb0e4d6` is pending.

Production integration is applied in `CaptureEngine::InitSinkWriter()` and the Electron stop/recovery path. Commit `4221418` passed Windows native compilation/tests, ESLint, and application unit tests in run `50868397994`. Latest commit `ea1a6a2` also passed Windows native compilation, all native probe cases, ESLint, and application unit tests in run `50871340495`; export integration remains in progress. No physical capture test has been performed.

## Remaining validation

1. Finish the export integration suite for the latest commit and resolve any compatibility regressions.
2. The synthetic probe now covers pause/resume timestamp continuity, audio-disabled and missing-device recovery, and rejection of a crash before the first committed fragment. Still test abrupt termination at additional points within a fragment and validate the same behavior against actual Windows capture hardware. Normal one-second finalization is covered; sub-two-second abrupt-crash recovery remains unproven.
3. Measure the last readable timestamp before and after recovery to quantify actual lost media; the two-second minimum fragment duration is not yet a proven upper bound on loss because encoder/muxer buffering also matters.
4. Exercise actual Windows hardware capture, including screen + WASAPI audio, long sessions, pause/resume, and abrupt process termination.
5. Validate the resulting conventional MP4 in Framewright preview, export, upload, and representative external players.

## Adoption criteria and risks

- Existing Electron export, preview, upload, and third-party playback paths must accept the finalized fragmented output or receive a deterministic remux to conventional MP4.
- Recovery must preserve audio/video timestamps and must never report success for a file that only exposes a container header but no decodable frames.
- Verify Windows 10 1803+ compatibility against the project's current minimum SDK/OS assumptions; the fragment-duration attribute itself is documented for Windows 10 version 1709+.
- Measure fragment cadence, file size overhead, encoder queueing, disk I/O, finalization time, and crash-loss window.
- Fragmented MP4 is not universally supported by all consumers. Keep the production change behind a deliberate compatibility decision until tested against the app's actual playback/export paths.

## Decision

Use fragmented MP4 as the Windows capture staging container, then remux to conventional fast-start MP4 on normal stop or recovery. The synthetic Windows proof validates committed-fragment decode and both FFmpeg remux paths. Production integration is pending CI and real-device validation; do not claim hardware-level crash recovery or a bounded data-loss window until those tests pass.
