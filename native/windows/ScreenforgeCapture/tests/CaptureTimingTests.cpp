#include "../src/CaptureTiming.h"
#include <cstdlib>
#include <iostream>
using namespace forture::capture::timing;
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
 ok &= Check(ComputeSessionPts(160'000'000,100'000'000,10'000'000,20'000'000)==40'000'000,"video session PTS after pause");
 // Two pause/resume cycles: 3 s + 2 s removed from the active timeline.
 constexpr std::int64_t firstPause = QpcElapsedHns(150'000'000,100'000'000,10'000'000) - QpcElapsedHns(120'000'000,100'000'000,10'000'000);
 constexpr std::int64_t secondPause = QpcElapsedHns(200'000'000,100'000'000,10'000'000) - QpcElapsedHns(180'000'000,100'000'000,10'000'000);
 constexpr std::int64_t totalPause = firstPause + secondPause;
 ok &= Check(totalPause==50'000'000,"repeated pause accumulation");
 ok &= Check(ComputeSessionPts(210'000'000,100'000'000,10'000'000,totalPause)==60'000'000,"timeline continuity after repeated resume");
 ok &= Check(ComputeAudioPacketPts(105'000'000,false,100'000'000,2'000'000,0,p)&&p==3'000'000,"pause offset");
 ok &= Check(ComputeAudioPacketPts(130'000'000,false,100'000'000,20'000'000,5'000'000,p)&&p==10'000'000,"post-pause packet");
 ok &= Check(ComputeAudioPacketPts(105'000'000,true,100'000'000,20'000'000,700'000,p)&&p==700'000,"uncertain timestamp");
 ok &= Check(!ComputeAudioPacketPts(99'000'000,false,100'000'000,0,0,p),"pre-session packet");
 ok &= Check(ComputeAudioPacketPts(101'000'000,false,100'000'000,0,2'000'000,p)&&p==2'000'000,"monotonic clamp");
 ok &= Check(ComputeAudioPacketPts(0,false,100'000'000,0,900'000,p)&&p==900'000,"missing timestamp");
 return ok?EXIT_SUCCESS:EXIT_FAILURE;
}
