#include "../src/CaptureTiming.h"
#include <cstdlib>
#include <iostream>
using namespace framewright::capture::timing;
static bool Check(bool v, const char* n) { if (!v) std::cerr << "FAILED: " << n << '\n'; return v; }
int main() {
 std::int64_t p=0; bool ok=true;
 ok &= Check(ShouldWriteSample(true,false,false),"active writer accepts sample");
 ok &= Check(!ShouldWriteSample(true,true,false),"paused writer rejects sample");
 ok &= Check(!ShouldWriteSample(true,false,true),"stopping writer rejects sample");
 ok &= Check(!ShouldWriteSample(false,false,false),"missing writer rejects sample");
 ok &= Check(QpcTicksToHns(25'000'000,10'000'000)==25'000'000,"QPC conversion");
 ok &= Check(QpcTicksToHns(1,0)==0,"invalid frequency");
 ok &= Check(ComputeVideoSamplePts(1'000'000,-1,166'667)==1'000'000,"first video sample keeps capture PTS");
 ok &= Check(ComputeVideoSamplePts(1'100'000,1'000'000,166'667)==1'166'667,"video PTS enforces minimum frame interval");
 ok &= Check(ComputeVideoSamplePts(2'000'000,1'000'000,166'667)==2'000'000,"video PTS preserves dropped-frame time gap");
 ok &= Check(ComputeVideoSamplePts(2'000'000,2'000'000,0)==2'000'000,"invalid frame duration does not shift PTS");
 ok &= Check(QpcElapsedHns(15'000'000,10'000'000,10'000'000)==5'000'000,"elapsed QPC conversion");
 ok &= Check(QpcElapsedHns(9,10,10)==0,"counter before session origin");
 // Four-hour synthetic session at a non-round QPC frequency: absolute epoch
 // conversion must stay within one 100 ns tick instead of accumulating per-frame rounding.
 constexpr std::uint64_t longFrequency = 10'000'003;
 constexpr std::uint64_t longStart = 123'456'789;
 constexpr std::uint64_t longElapsedTicks = longFrequency * 4ULL * 60ULL * 60ULL;
 constexpr std::int64_t fourHoursHns = 4LL * 60LL * 60LL * kHnsPerSecond;
 constexpr auto longElapsedHns = QpcElapsedHns(longStart + longElapsedTicks, longStart, static_cast<std::int64_t>(longFrequency));
 ok &= Check(longElapsedHns >= fourHoursHns - 1 && longElapsedHns <= fourHoursHns + 1,"four-hour QPC session has no cumulative conversion drift");
 ok &= Check(ComputeSessionPts(160'000'000,100'000'000,10'000'000,20'000'000)==40'000'000,"video session PTS after pause");
 // Two pause/resume cycles: 3 s + 2 s removed from the active timeline.
 constexpr std::int64_t firstPause = QpcElapsedHns(150'000'000,100'000'000,10'000'000) - QpcElapsedHns(120'000'000,100'000'000,10'000'000);
 constexpr std::int64_t secondPause = QpcElapsedHns(200'000'000,100'000'000,10'000'000) - QpcElapsedHns(180'000'000,100'000'000,10'000'000);
 constexpr std::int64_t totalPause = firstPause + secondPause;
 ok &= Check(totalPause==50'000'000,"repeated pause accumulation");
 ok &= Check(ComputeSessionPts(210'000'000,100'000'000,10'000'000,totalPause)==60'000'000,"timeline continuity after repeated resume");
 // At a pause edge, the paused wall-clock interval is removed from the media
 // timeline: the first resumed video sample must follow the last pre-pause PTS
 // by exactly one frame, with no duplicate or missing boundary sample.
 constexpr auto lastPrePausePts = ComputeSessionPts(130'000'000,100'000'000,10'000'000,0);
 constexpr auto firstPostPausePts = ComputeSessionPts(150'333'333,100'000'000,10'000'000,20'000'000);
 ok &= Check(firstPostPausePts-lastPrePausePts==333'333,"resume video PTS is continuous across pause boundary");
 ok &= Check(ComputeVideoSamplePts(firstPostPausePts,lastPrePausePts,333'333)==firstPostPausePts,"resume boundary does not duplicate or skip video PTS");
 ok &= Check(ShouldWriteSample(true,false,false),"resumed writer accepts first post-pause sample");
 ok &= Check(ComputeAudioPacketPts(150'100'000,false,100'000'000,20'000'000,30'000'000,p)&&p==30'100'000,"first resumed audio packet uses pause-adjusted timestamp");
 ok &= Check(ShouldDiscardAudioPacket(149'999'999,false,150'000'000,false),"pre-resume audio packet is discarded");
 ok &= Check(!ShouldDiscardAudioPacket(150'000'000,false,150'000'000,false),"packet at resume boundary is accepted");
 ok &= Check(ShouldDiscardAudioPacket(0,true,150'000'000,true),"first uncertain audio packet after resume is discarded");
 ok &= Check(!ShouldDiscardAudioPacket(0,true,150'000'000,false),"later uncertain audio packet continues after first discard");
 // Stress the same pause-offset accumulation used by Resume() over 1,000 cycles.
 // A 10 MHz QPC frequency keeps each synthetic tick exactly representable in HNS.
 constexpr std::uint64_t stressFrequency = 10'000'000;
 std::uint64_t stressCursor = 500'000'000;
 std::int64_t stressPauseOffset = 0;
 std::int64_t expectedStressPause = 0;
 for (std::uint64_t cycle = 0; cycle < 1'000; ++cycle) {
     const std::uint64_t pauseTicks = 10'000 + (cycle % 7) * 1'000;
     const auto pauseHns = QpcElapsedHns(stressCursor + pauseTicks, stressCursor, static_cast<std::int64_t>(stressFrequency));
     stressPauseOffset += pauseHns;
     expectedStressPause += static_cast<std::int64_t>(pauseTicks);
     stressCursor += pauseTicks + 25'000; // include active recording between pauses
 }
 ok &= Check(stressPauseOffset == expectedStressPause, "1,000 pause/resume cycles accumulate without loss");
 const auto stressSessionPts = ComputeSessionPts(stressCursor, 500'000'000, static_cast<std::int64_t>(stressFrequency), stressPauseOffset);
 ok &= Check(stressSessionPts == 25'000'000, "1,000 pause/resume cycles preserve active recording duration");
 ok &= Check(ComputeAudioPacketPts(105'000'000,false,100'000'000,2'000'000,0,p)&&p==3'000'000,"pause offset");
 ok &= Check(ComputeAudioPacketPts(130'000'000,false,100'000'000,20'000'000,5'000'000,p)&&p==10'000'000,"post-pause packet");
 // A valid packet after a WASAPI discontinuity retains its measured gap.
 ok &= Check(ComputeAudioPacketPts(150'000'000,false,100'000'000,20'000'000,10'000'000,p)&&p==30'000'000,"audio discontinuity preserves measured QPC gap");
 // If the discontinuity packet has an unreliable timestamp, continue from the
 // previous end rather than inventing a gap or moving the audio timeline backward.
 ok &= Check(ComputeAudioPacketPts(150'000'000,true,100'000'000,20'000'000,10'000'000,p)&&p==10'000'000,"uncertain discontinuity packet resumes at previous audio end");
 ok &= Check(ComputeAudioPacketPts(105'000'000,true,100'000'000,20'000'000,700'000,p)&&p==700'000,"uncertain timestamp");
 ok &= Check(!ComputeAudioPacketPts(99'000'000,false,100'000'000,0,0,p),"pre-session packet");
 ok &= Check(ComputeAudioPacketPts(101'000'000,false,100'000'000,0,2'000'000,p)&&p==2'000'000,"monotonic clamp");
 ok &= Check(ComputeAudioPacketPts(0,false,100'000'000,0,900'000,p)&&p==900'000,"missing timestamp");
 return ok?EXIT_SUCCESS:EXIT_FAILURE;
}
