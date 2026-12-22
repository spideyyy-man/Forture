#pragma once
#include <cstdint>
namespace framewright::capture::timing {
inline constexpr std::int64_t kHnsPerSecond = 10'000'000;

constexpr bool ShouldWriteSample(bool writerAvailable, bool paused, bool stopping) {
    return writerAvailable && !paused && !stopping;
}

// Preserve real capture-time gaps (dropped callbacks) while preventing duplicate
// or too-close timestamps from violating the encoder's minimum frame interval.
constexpr std::int64_t ComputeVideoSamplePts(std::int64_t capturePts, std::int64_t previousPts, std::int64_t frameDurationHns) {
    if (previousPts < 0 || frameDurationHns <= 0) return capturePts;
    const auto minimumNextPts = previousPts + frameDurationHns;
    return capturePts < minimumNextPts ? minimumNextPts : capturePts;
}
constexpr std::int64_t QpcTicksToHns(std::uint64_t ticks, std::int64_t frequency) {
    if (frequency <= 0) return 0;
    const auto freq = static_cast<std::uint64_t>(frequency);
    const auto wholeSeconds = ticks / freq;
    const auto remainder = ticks % freq;
    return static_cast<std::int64_t>(wholeSeconds * static_cast<std::uint64_t>(kHnsPerSecond) + remainder * static_cast<std::uint64_t>(kHnsPerSecond) / freq);
}

// Use the same absolute QPC epoch conversion as WASAPI packet positions.
constexpr std::int64_t QpcElapsedHns(std::uint64_t currentTicks, std::uint64_t startTicks, std::int64_t frequency) {
    if (frequency <= 0 || currentTicks < startTicks) return 0;
    return QpcTicksToHns(currentTicks, frequency) - QpcTicksToHns(startTicks, frequency);
}

constexpr std::int64_t ComputeSessionPts(std::uint64_t currentTicks, std::uint64_t startTicks, std::int64_t frequency, std::int64_t pauseOffsetHns) {
    return QpcElapsedHns(currentTicks, startTicks, frequency) - pauseOffsetHns;
}
// Reject pre-session timestamps; use the previous packet end for uncertain or overlapping packets.
constexpr bool ComputeAudioPacketPts(std::uint64_t qpcPositionHns, bool timestampError, std::int64_t sessionStartHns, std::int64_t pauseOffsetHns, std::int64_t previousEndPts, std::int64_t& packetPts) {
    packetPts = previousEndPts;
    if (!timestampError && qpcPositionHns != 0) {
        if (qpcPositionHns < static_cast<std::uint64_t>(sessionStartHns)) return false;
        packetPts = static_cast<std::int64_t>(qpcPositionHns - sessionStartHns) - pauseOffsetHns;
    }
    if (packetPts < previousEndPts) packetPts = previousEndPts;
    return true;
}

// Reject timestamped WASAPI packets that still belong to the paused interval.
// After resume, discard only the first packet with an unreliable timestamp;
// subsequent uncertain packets continue from the last accepted audio end.
constexpr bool ShouldDiscardAudioPacket(std::uint64_t qpcPositionHns,
                                        bool timestampUncertain,
                                        std::int64_t resumeBoundaryHns,
                                        bool discardNextUncertainPacket) {
    const bool uncertain = timestampUncertain || qpcPositionHns == 0;
    if (!uncertain && resumeBoundaryHns > 0 &&
        qpcPositionHns < static_cast<std::uint64_t>(resumeBoundaryHns)) {
        return true;
    }
    return uncertain && discardNextUncertainPacket;
}
}
