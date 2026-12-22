#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <codecapi.h>
#include <wrl/client.h>
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
using Microsoft::WRL::ComPtr;
namespace {
constexpr UINT32 W=640,H=360,FPS=30;
constexpr UINT32 AUDIO_RATE=48'000,AUDIO_CHANNELS=2,AUDIO_PACKET_FRAMES=480;
constexpr LONGLONG FRAME_HNS=10'000'000LL/FPS;
constexpr LONGLONG AUDIO_PACKET_HNS=100'000;
void LogHr(const char* s,HRESULT h){std::fprintf(stderr,"%s: 0x%08lx\n",s,(unsigned long)h);}
HRESULT VideoType(REFGUID subtype,ComPtr<IMFMediaType>& t){
 HRESULT h=MFCreateMediaType(&t); if(FAILED(h))return h;
 if(FAILED(h=t->SetGUID(MF_MT_MAJOR_TYPE,MFMediaType_Video)))return h;
 if(FAILED(h=t->SetGUID(MF_MT_SUBTYPE,subtype)))return h;
 if(FAILED(h=MFSetAttributeSize(t.Get(),MF_MT_FRAME_SIZE,W,H)))return h;
 if(FAILED(h=MFSetAttributeRatio(t.Get(),MF_MT_FRAME_RATE,FPS,1)))return h;
 if(FAILED(h=MFSetAttributeRatio(t.Get(),MF_MT_PIXEL_ASPECT_RATIO,1,1)))return h;
 return t->SetUINT32(MF_MT_INTERLACE_MODE,MFVideoInterlace_Progressive);
}
HRESULT AudioType(REFGUID subtype,ComPtr<IMFMediaType>& t){
 HRESULT h=MFCreateMediaType(&t);if(FAILED(h))return h;
 if(FAILED(h=t->SetGUID(MF_MT_MAJOR_TYPE,MFMediaType_Audio)))return h;
 if(FAILED(h=t->SetGUID(MF_MT_SUBTYPE,subtype)))return h;
 if(FAILED(h=t->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND,AUDIO_RATE)))return h;
 if(FAILED(h=t->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS,AUDIO_CHANNELS)))return h;
 if(FAILED(h=t->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE,16)))return h;
 if(IsEqualGUID(subtype,MFAudioFormat_PCM)){
  if(FAILED(h=t->SetUINT32(MF_MT_ALL_SAMPLES_INDEPENDENT,TRUE)))return h;
  if(FAILED(h=t->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT,AUDIO_CHANNELS*2)))return h;
  return t->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND,AUDIO_RATE*AUDIO_CHANNELS*2);
 }
 if(FAILED(h=t->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND,16'000)))return h;
 return t->SetUINT32(MF_MT_AAC_PAYLOAD_TYPE,0);
}
int Writer(const wchar_t* path,bool fragmented,bool finalizeAtEnd,UINT32 frameLimit=180,bool simulatePause=false,bool includeAudio=true,bool submitSamples=true){
 HRESULT h=CoInitializeEx(nullptr, COINIT_MULTITHREADED);
 if (FAILED(h) && h != RPC_E_CHANGED_MODE) { LogHr("CoInitializeEx(writer)", h); return 9; }
 h=MFStartup(MF_VERSION); if(FAILED(h)){LogHr("MFStartup",h);return 10;}
 ComPtr<IMFAttributes>a; h=MFCreateAttributes(&a,3);
 if(SUCCEEDED(h))h=a->SetGUID(MF_TRANSCODE_CONTAINERTYPE,
     fragmented?MFTranscodeContainerType_FMPEG4:MFTranscodeContainerType_MPEG4);
 if(SUCCEEDED(h))h=a->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING,TRUE);
 if(SUCCEEDED(h)&&fragmented)h=a->SetUINT64(MF_MPEG4SINK_MIN_FRAGMENT_DURATION,20'000'000ULL);
 if(FAILED(h)){LogHr("MP4 writer attributes",h);MFShutdown();return 11;}
 ComPtr<IMFSinkWriter>sw; h=MFCreateSinkWriterFromURL(path,nullptr,a.Get(),&sw);
 if(FAILED(h)){LogHr("Create MP4 sink writer",h);MFShutdown();return 12;}
 ComPtr<IMFMediaType>out; h=VideoType(MFVideoFormat_H264,out);
 if(SUCCEEDED(h))h=out->SetUINT32(MF_MT_AVG_BITRATE,2'000'000);
 if(SUCCEEDED(h))h=out->SetUINT32(MF_MT_MPEG2_PROFILE,eAVEncH264VProfile_Main);
 DWORD stream=0;if(SUCCEEDED(h))h=sw->AddStream(out.Get(),&stream);
 ComPtr<IMFMediaType>in;if(SUCCEEDED(h))h=VideoType(MFVideoFormat_RGB32,in);
 if(SUCCEEDED(h))h=sw->SetInputMediaType(stream,in.Get(),nullptr);
 ComPtr<IMFMediaType>audioOut,audioIn;DWORD audioStream=0;
 if(SUCCEEDED(h)&&includeAudio)h=AudioType(MFAudioFormat_AAC,audioOut);
 if(SUCCEEDED(h)&&includeAudio)h=sw->AddStream(audioOut.Get(),&audioStream);
 if(SUCCEEDED(h)&&includeAudio)h=AudioType(MFAudioFormat_PCM,audioIn);
 if(SUCCEEDED(h)&&includeAudio)h=sw->SetInputMediaType(audioStream,audioIn.Get(),nullptr);
 if(SUCCEEDED(h))h=sw->BeginWriting();
 if(FAILED(h)){LogHr("configure writer",h);sw.Reset();MFShutdown();return 13;}
 // A process killed here models a crash before the first committed fragment.
 if(!submitSamples){
  std::wstring readyPath(path);readyPath+=L".ready";
  HANDLE ready=CreateFileW(readyPath.c_str(),GENERIC_WRITE,0,nullptr,CREATE_ALWAYS,FILE_ATTRIBUTE_NORMAL,nullptr);
  if(ready==INVALID_HANDLE_VALUE){std::fprintf(stderr,"pre-fragment ready marker failed: %lu\n",GetLastError());return 17;}
  CloseHandle(ready);
  Sleep(INFINITE);
 }
 const DWORD bytes=W*H*4;std::vector<BYTE>pixels(bytes);
 std::vector<std::int16_t>pcm(AUDIO_PACKET_FRAMES*AUDIO_CHANNELS);
 std::uint64_t n=0,audioPacket=0;
 for(;;){
  // Simulate a three-second user pause after the first half of active samples.
  // No samples are submitted during this wall-clock interval; the media PTS
  // remains on the active-recording timeline and must stay continuous.
  if(simulatePause&&n==frameLimit/2)Sleep(3000);
  BYTE v=(BYTE)((n*3)%220);for(size_t i=0;i<pixels.size();i+=4){pixels[i]=v;pixels[i+1]=(BYTE)((v+70)%255);pixels[i+2]=(BYTE)((v+130)%255);pixels[i+3]=255;}
  ComPtr<IMFMediaBuffer>b;h=MFCreateMemoryBuffer(bytes,&b);BYTE*p=nullptr;
  if(SUCCEEDED(h))h=b->Lock(&p,nullptr,nullptr);
  if(SUCCEEDED(h)){std::memcpy(p,pixels.data(),pixels.size());b->Unlock();h=b->SetCurrentLength(bytes);}
  ComPtr<IMFSample>s;if(SUCCEEDED(h))h=MFCreateSample(&s);
  if(SUCCEEDED(h))h=s->AddBuffer(b.Get());
  if(SUCCEEDED(h))h=s->SetSampleTime((LONGLONG)n*FRAME_HNS);
  if(SUCCEEDED(h))h=s->SetSampleDuration(FRAME_HNS);
  if(SUCCEEDED(h))h=sw->WriteSample(stream,s.Get());
  if(FAILED(h)){LogHr("WriteSample(video)",h);return 14;}
  while(includeAudio&&(audioPacket+1)*AUDIO_PACKET_HNS<=(n+1)*FRAME_HNS){
   for(UINT32 i=0;i<AUDIO_PACKET_FRAMES;i++){
    const std::int16_t value=((audioPacket*AUDIO_PACKET_FRAMES+i)/24)%2?6000:-6000;
    pcm[i*2]=value;pcm[i*2+1]=value;
   }
   ComPtr<IMFMediaBuffer>ab;h=MFCreateMemoryBuffer(static_cast<DWORD>(pcm.size()*sizeof(std::int16_t)),&ab);
   BYTE*ap=nullptr;if(SUCCEEDED(h))h=ab->Lock(&ap,nullptr,nullptr);
   if(SUCCEEDED(h)){std::memcpy(ap,pcm.data(),pcm.size()*sizeof(std::int16_t));ab->Unlock();h=ab->SetCurrentLength(static_cast<DWORD>(pcm.size()*sizeof(std::int16_t)));}
   ComPtr<IMFSample>as;if(SUCCEEDED(h))h=MFCreateSample(&as);
   if(SUCCEEDED(h))h=as->AddBuffer(ab.Get());
   if(SUCCEEDED(h))h=as->SetSampleTime(static_cast<LONGLONG>(audioPacket)*AUDIO_PACKET_HNS);
   if(SUCCEEDED(h))h=as->SetSampleDuration(AUDIO_PACKET_HNS);
   if(SUCCEEDED(h))h=sw->WriteSample(audioStream,as.Get());
   if(FAILED(h)){LogHr("WriteSample(audio)",h);return 15;}
   ++audioPacket;
  }
  ++n;
  if(finalizeAtEnd&&n>=frameLimit)break;
  Sleep(33);
 }
 if(finalizeAtEnd){
  h=sw->Finalize();
  if(FAILED(h)){LogHr("Finalize MP4 writer",h);MFShutdown();return 16;}
  sw.Reset();MFShutdown();CoUninitialize();return 0;
 }
 Sleep(INFINITE);
 return 0;
}
DWORD CountBoxes(const std::wstring&path,const char*name){
 HANDLE f=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
 if(f==INVALID_HANDLE_VALUE)return 0;std::vector<char>b(1024*1024+3);DWORD carry=0,count=0;
 for(;;){DWORD n=0;if(!ReadFile(f,b.data()+carry,1024*1024,&n,nullptr)||!n)break;DWORD total=carry+n;
  for(DWORD i=0;i+4<=total;i++)if(!std::memcmp(b.data()+i,name,4))++count;
  carry=std::min<DWORD>(3,total);std::memmove(b.data(),b.data()+total-carry,carry);
 }CloseHandle(f);return count;
}
bool ReadStream(IMFSourceReader*r,DWORD streamType,DWORD&count,
                LONGLONG&firstTimestamp,LONGLONG&lastTimestamp,
                std::vector<LONGLONG>*timestamps=nullptr){
 count=0;firstTimestamp=lastTimestamp=-1;
 if(timestamps)timestamps->clear();
 for(DWORD i=0;i<2'000;i++){
  DWORD stream=0,flags=0;LONGLONG ts=0;ComPtr<IMFSample>s;
  HRESULT h=r->ReadSample(streamType,0,&stream,&flags,&ts,&s);
  if(FAILED(h)){LogHr("ReadSample interrupted file",h);return false;}
  if(flags&MF_SOURCE_READERF_ERROR)return false;
  if(flags&MF_SOURCE_READERF_ENDOFSTREAM)break;
  if(s){
   if(firstTimestamp<0)firstTimestamp=ts;
   lastTimestamp=ts;
   if(timestamps)timestamps->push_back(ts);
   ++count;
  }
 }
 return count>=5&&firstTimestamp>=0&&lastTimestamp>=firstTimestamp;
}
bool Decode(const std::wstring&path,DWORD&videoCount,DWORD&audioCount,
            LONGLONG&avStartDelta,LONGLONG&avDurationDelta,
            std::vector<LONGLONG>*videoTimestamps=nullptr,
            std::vector<LONGLONG>*audioTimestamps=nullptr,bool expectAudio=true){
 videoCount=audioCount=0;avStartDelta=avDurationDelta=-1;
 ComPtr<IMFSourceReader>r;HRESULT h=MFCreateSourceReaderFromURL(path.c_str(),nullptr,&r);
 if(FAILED(h)){LogHr("SourceReader after forced kill",h);return false;}
 h=r->SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS,FALSE);
 if(SUCCEEDED(h))h=r->SetStreamSelection(MF_SOURCE_READER_FIRST_VIDEO_STREAM,TRUE);
 if(SUCCEEDED(h)&&expectAudio)h=r->SetStreamSelection(MF_SOURCE_READER_FIRST_AUDIO_STREAM,TRUE);
 if(FAILED(h)){LogHr("select A/V streams",h);return false;}
 LONGLONG videoStart=-1,audioStart=-1,videoEnd=-1,audioEnd=-1;
 if(!ReadStream(r.Get(),MF_SOURCE_READER_FIRST_VIDEO_STREAM,videoCount,videoStart,videoEnd,videoTimestamps))return false;
 if(!expectAudio){
  ComPtr<IMFMediaType>unexpectedAudio;
  const HRESULT audioProbe=r->GetNativeMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM,0,&unexpectedAudio);
  const bool absent=audioProbe==MF_E_INVALIDSTREAMNUMBER;
  std::printf("video-only probe: audio stream absent=%d (HRESULT=0x%08lx)\n",absent,(unsigned long)audioProbe);
  return absent&&videoCount>=5;
 }
 if(!ReadStream(r.Get(),MF_SOURCE_READER_FIRST_AUDIO_STREAM,audioCount,audioStart,audioEnd,audioTimestamps))return false;
 avStartDelta=videoStart>audioStart?videoStart-audioStart:audioStart-videoStart;
 const LONGLONG videoDuration=videoEnd-videoStart,audioDuration=audioEnd-audioStart;
 avDurationDelta=videoDuration>audioDuration?videoDuration-audioDuration:audioDuration-videoDuration;
 return videoCount>=5&&audioCount>=5&&avStartDelta<=1'000'000&&avDurationDelta<=1'500'000;
}
bool VerifyPauseTimeline(const std::vector<LONGLONG>&videoPts,
                         const std::vector<LONGLONG>&audioPts,
                         const char*label){
 constexpr LONGLONG boundary=30'000'000; // 3 seconds of active recording
 // H.264 samples can be delivered in decode order (B-frame reordering), so
 // validate the presentation timeline after sorting the Source Reader PTS.
 std::vector<LONGLONG>sortedVideo=videoPts,sortedAudio=audioPts;
 std::sort(sortedVideo.begin(),sortedVideo.end());
 std::sort(sortedAudio.begin(),sortedAudio.end());
 auto strictAndContinuous=[](const std::vector<LONGLONG>&pts,LONGLONG maxGap){
  if(pts.size()<2)return false;
  for(size_t i=1;i<pts.size();++i){
   const LONGLONG delta=pts[i]-pts[i-1];
   if(delta<=0||delta>maxGap)return false; // no duplicate or dropped boundary samples
  }
  return true;
 };
 const auto videoBoundary=std::lower_bound(sortedVideo.begin(),sortedVideo.end(),boundary);
 const auto audioBoundary=std::lower_bound(sortedAudio.begin(),sortedAudio.end(),boundary);
 if(videoBoundary==sortedVideo.begin()||videoBoundary==sortedVideo.end()||
    audioBoundary==sortedAudio.begin()||audioBoundary==sortedAudio.end())return false;
 const auto videoBefore=static_cast<DWORD>(videoBoundary-sortedVideo.begin());
 const auto videoAfter=static_cast<DWORD>(sortedVideo.end()-videoBoundary);
 const auto audioBefore=static_cast<DWORD>(audioBoundary-sortedAudio.begin());
 const auto audioAfter=static_cast<DWORD>(sortedAudio.end()-audioBoundary);
 const LONGLONG videoBoundaryGap=*videoBoundary-*(videoBoundary-1);
 const LONGLONG audioBoundaryGap=*audioBoundary-*(audioBoundary-1);
 const bool balancedVideo=videoBefore>=89&&videoAfter>=89&&
     (videoBefore>videoAfter?videoBefore-videoAfter:videoAfter-videoBefore)<=2;
 const bool balancedAudio=audioBefore>=130&&audioAfter>=130&&
     (audioBefore>audioAfter?audioBefore-audioAfter:audioAfter-audioBefore)<=4;
 const bool valid=strictAndContinuous(sortedVideo,500'000)&&
     strictAndContinuous(sortedAudio,400'000)&&balancedVideo&&balancedAudio&&
     videoBoundaryGap<=500'000&&audioBoundaryGap<=400'000&&
     sortedVideo.back()<65'000'000&&sortedAudio.back()<65'000'000;
 std::printf("%s: video before/after=%lu/%lu (last-before=%lld first-after=%lld gap=%lld hns), "
             "audio before/after=%lu/%lu (last-before=%lld first-after=%lld gap=%lld hns)\n",
             label,videoBefore,videoAfter,*(videoBoundary-1),*videoBoundary,videoBoundaryGap,
             audioBefore,audioAfter,*(audioBoundary-1),*audioBoundary,audioBoundaryGap);
 return valid;
}
std::wstring Q(const std::wstring&s);
bool RunFfmpegRemux(const std::wstring&inputPath,const wchar_t*ffmpegPath,
                    const char*label,bool recoveringIncomplete,
                    DWORD*recoveredVideoCount=nullptr,DWORD*recoveredAudioCount=nullptr,
                    bool verifyPauseBoundary=false,bool expectAudio=true,
                    LONGLONG*recoveredVideoLastTimestamp=nullptr,
                    LONGLONG*recoveredAudioLastTimestamp=nullptr);
bool RunFinalized(const wchar_t*executable,const wchar_t*mode,const char*label,
                  const wchar_t*ffmpegPath=nullptr,bool remuxForPlayback=false){
 wchar_t dir[MAX_PATH]{},temp[MAX_PATH]{};
 if(!GetTempPathW(MAX_PATH,dir)||!GetTempFileNameW(dir,L"sfm",0,temp)){
  std::fprintf(stderr,"%s: could not create temp path\n",label);return false;
 }
 std::wstring path=temp;path+=L".mp4";DeleteFileW(temp);
 std::wstring command=Q(executable)+L" "+mode+L" "+Q(path);
 STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(executable,command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,
                    nullptr,nullptr,&si,&pi)){
  std::fprintf(stderr,"%s: CreateProcess failed: %lu\n",label,GetLastError());
  DeleteFileW(path.c_str());return false;
 }
 CloseHandle(pi.hThread);
 DWORD wait=WaitForSingleObject(pi.hProcess,30'000),exitCode=STILL_ACTIVE;
 if(wait==WAIT_TIMEOUT){TerminateProcess(pi.hProcess,98);WaitForSingleObject(pi.hProcess,5'000);}
 GetExitCodeProcess(pi.hProcess,&exitCode);CloseHandle(pi.hProcess);
 if(wait!=WAIT_OBJECT_0||exitCode!=0){
  std::fprintf(stderr,"%s: writer did not finalize cleanly (wait=%lu exit=%lu)\n",label,wait,exitCode);
  DeleteFileW(path.c_str());return false;
 }
 Sleep(200);
 DWORD video=0,audio=0;LONGLONG startDelta=0,durationDelta=0;
 const bool readable=Decode(path,video,audio,startDelta,durationDelta);
 const bool remuxed=!readable||!remuxForPlayback||!ffmpegPath||
     RunFfmpegRemux(path,ffmpegPath,"faststart finalized fragmented MP4",false);
 DeleteFileW(path.c_str());
 if(!readable||!remuxed){
  std::fprintf(stderr,"%s: finalized file failed A/V decode or faststart remux (video=%lu audio=%lu start=%lld duration=%lld hns)\n",
               label,video,audio,startDelta,durationDelta);return false;
 }
 std::printf("PASS: %s decoded video=%lu audio=%lu; A/V start delta=%lld duration delta=%lld hns\n",
             label,video,audio,startDelta,durationDelta);
 return true;
}
bool RunFfmpegRemux(const std::wstring&inputPath,const wchar_t*ffmpegPath,
                    const char*label,bool recoveringIncomplete,
                    DWORD*recoveredVideoCount,DWORD*recoveredAudioCount,
                    bool verifyPauseBoundary,bool expectAudio,
                    LONGLONG*recoveredVideoLastTimestamp,
                    LONGLONG*recoveredAudioLastTimestamp){
 wchar_t dir[MAX_PATH]{},temp[MAX_PATH]{};
 if(!GetTempPathW(MAX_PATH,dir)||!GetTempFileNameW(dir,L"sfr",0,temp)){
  std::fprintf(stderr,"%s: could not create temp path\n",label);return false;
 }
 std::wstring outputPath=temp;outputPath+=L".mp4";DeleteFileW(temp);
 const std::wstring recoveryFlags=recoveringIncomplete?L"-fflags +igndts+discardcorrupt ":L"";
 std::wstring command=Q(ffmpegPath)+L" -y "+recoveryFlags+L"-i "+Q(inputPath)+
                      L" -c copy -movflags +faststart "+Q(outputPath);
 STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(ffmpegPath,command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,
                    nullptr,nullptr,&si,&pi)){
  std::fprintf(stderr,"%s: CreateProcess failed: %lu\n",label,GetLastError());
  DeleteFileW(outputPath.c_str());return false;
 }
 CloseHandle(pi.hThread);
 DWORD wait=WaitForSingleObject(pi.hProcess,30'000),exitCode=STILL_ACTIVE;
 if(wait==WAIT_TIMEOUT){TerminateProcess(pi.hProcess,97);WaitForSingleObject(pi.hProcess,5'000);}
 GetExitCodeProcess(pi.hProcess,&exitCode);CloseHandle(pi.hProcess);
 if(wait!=WAIT_OBJECT_0||exitCode!=0){
  std::fprintf(stderr,"%s: FFmpeg remux failed (wait=%lu exit=%lu)\n",label,wait,exitCode);
  DeleteFileW(outputPath.c_str());return false;
 }
 DWORD video=0,audio=0;LONGLONG startDelta=0,durationDelta=0;
 std::vector<LONGLONG>videoPts,audioPts;
 const bool collectVideoPts=verifyPauseBoundary||recoveredVideoLastTimestamp!=nullptr;
 const bool collectAudioPts=expectAudio&&(verifyPauseBoundary||recoveredAudioLastTimestamp!=nullptr);
 const bool readable=Decode(outputPath,video,audio,startDelta,durationDelta,
     collectVideoPts?&videoPts:nullptr,collectAudioPts?&audioPts:nullptr,expectAudio);
 const bool timelineOk=!verifyPauseBoundary||VerifyPauseTimeline(videoPts,audioPts,"recovered pause timeline");
 if(recoveredVideoCount)*recoveredVideoCount=video;
 if(recoveredAudioCount)*recoveredAudioCount=audio;
 if(recoveredVideoLastTimestamp)*recoveredVideoLastTimestamp=
     videoPts.empty()?-1:*std::max_element(videoPts.begin(),videoPts.end());
 if(recoveredAudioLastTimestamp)*recoveredAudioLastTimestamp=
     audioPts.empty()?-1:*std::max_element(audioPts.begin(),audioPts.end());
 DeleteFileW(outputPath.c_str());
 const DWORD minVideoSamples=recoveringIncomplete?120:5;
 const DWORD minAudioSamples=recoveringIncomplete?160:5;
 if(!readable||!timelineOk||video<minVideoSamples||(expectAudio&&audio<minAudioSamples)||(!expectAudio&&audio!=0)){
  std::fprintf(stderr,"%s: FFmpeg output failed A/V decode/timing threshold (video=%lu audio=%lu start=%lld duration=%lld hns)\n",
               label,video,audio,startDelta,durationDelta);return false;
 }
 std::printf("PASS: %s remux decoded video=%lu audio=%lu; start delta=%lld duration delta=%lld hns\n",
             label,video,audio,startDelta,durationDelta);
 return true;
}
bool RunPauseResumeCrash(const wchar_t*executable,const wchar_t*ffmpegPath){
 wchar_t dir[MAX_PATH]{},temp[MAX_PATH]{};
 if(!GetTempPathW(MAX_PATH,dir)||!GetTempFileNameW(dir,L"sfp",0,temp))return false;
 std::wstring path=temp;path+=L".mp4";DeleteFileW(temp);
 std::wstring command=Q(executable)+L" --writer-pause "+Q(path);
 STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(executable,command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,
                    nullptr,nullptr,&si,&pi)){
  std::fprintf(stderr,"pause/resume writer CreateProcess failed: %lu\n",GetLastError());
  DeleteFileW(path.c_str());return false;
 }
 CloseHandle(pi.hThread);
 DWORD start=GetTickCount(),fragments=0;
 while(GetTickCount()-start<45'000){
  fragments=CountBoxes(path,"moof");
  if(fragments>=3)break;
  DWORD ec=0;
  if(GetExitCodeProcess(pi.hProcess,&ec)&&ec!=STILL_ACTIVE)break;
  Sleep(250);
 }
 if(fragments<3){
  TerminateProcess(pi.hProcess,99);WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);
  std::fprintf(stderr,"pause/resume writer committed only %lu fragments; expected at least 3\n",fragments);
  DeleteFileW(path.c_str());return false;
 }
 if(!TerminateProcess(pi.hProcess,99)){
  WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);
  DeleteFileW(path.c_str());return false;
 }
 WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);Sleep(200);
 DWORD videoBefore=0,audioBefore=0;
 LONGLONG startDelta=0,durationDelta=0;
 std::vector<LONGLONG>videoPts,audioPts;
 const bool decoded=Decode(path,videoBefore,audioBefore,startDelta,durationDelta,&videoPts,&audioPts);
 const bool timelineOk=decoded&&VerifyPauseTimeline(videoPts,audioPts,"interrupted pause timeline");
 DWORD videoAfter=0,audioAfter=0;
 const bool recovered=RunFfmpegRemux(path,ffmpegPath,
     "pause/resume interrupted-capture recovery",true,&videoAfter,&audioAfter,true);
 DeleteFileW(path.c_str());
 const bool countsPreserved=videoBefore==videoAfter&&audioBefore==audioAfter;
 std::printf("pause/resume crash sample counts: before recovery video=%lu audio=%lu; "
             "after recovery video=%lu audio=%lu\n",
             videoBefore,audioBefore,videoAfter,audioAfter);
 if(!timelineOk||!recovered||!countsPreserved){
  std::fprintf(stderr,"pause/resume crash recovery failed (timeline=%d recovered=%d countsPreserved=%d)\n",
               timelineOk,recovered,countsPreserved);
  return false;
 }
 std::printf("PASS: pause/resume crash recovery after %lu committed fragments; "
             "no duplicate/drop at 3-second pause boundary; sample counts preserved\n",fragments);
 return true;
}

bool RunPreFragmentCrash(const wchar_t*executable,const wchar_t*ffmpegPath){
 wchar_t dir[MAX_PATH]{},temp[MAX_PATH]{};
 if(!GetTempPathW(MAX_PATH,dir)||!GetTempFileNameW(dir,L"sfe",0,temp))return false;
 std::wstring path=temp;path+=L".mp4";DeleteFileW(temp);
 std::wstring readyPath=path+L".ready";
 std::wstring command=Q(executable)+L" --writer-empty "+Q(path);
 STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(executable,command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,
                    nullptr,nullptr,&si,&pi)){
  std::fprintf(stderr,"pre-fragment writer CreateProcess failed: %lu\n",GetLastError());
  DeleteFileW(path.c_str());return false;
 }
 CloseHandle(pi.hThread);
 const DWORD start=GetTickCount();
 while(GetTickCount()-start<15'000&&GetFileAttributesW(readyPath.c_str())==INVALID_FILE_ATTRIBUTES){
  DWORD exitCode=STILL_ACTIVE;
  if(GetExitCodeProcess(pi.hProcess,&exitCode)&&exitCode!=STILL_ACTIVE)break;
  Sleep(50);
 }
 const bool initialized=GetFileAttributesW(readyPath.c_str())!=INVALID_FILE_ATTRIBUTES;
 if(!initialized){
  TerminateProcess(pi.hProcess,99);WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);
  DeleteFileW(path.c_str());DeleteFileW(readyPath.c_str());
  std::fprintf(stderr,"pre-fragment writer never signalled BeginWriting readiness\n");
  return false;
 }
 const DWORD fragments=CountBoxes(path,"moof");
 const bool terminated=TerminateProcess(pi.hProcess,99)!=FALSE;
 WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);Sleep(200);
 const bool recoveryRejected=!RunFfmpegRemux(path,ffmpegPath,
     "pre-first-fragment crash rejection",true,nullptr,nullptr,false,false);
 DeleteFileW(path.c_str());DeleteFileW(readyPath.c_str());
 if(!terminated||fragments!=0||!recoveryRejected){
  std::fprintf(stderr,"pre-fragment crash failed (terminated=%d fragments=%lu recoveryRejected=%d)\n",
               terminated,fragments,recoveryRejected);
  return false;
 }
 std::printf("PASS: pre-first-fragment crash rejected recovery; writer reached BeginWriting, no committed moof, and no decodable video\n");
 return true;
}

bool RunNoAudioCrash(const wchar_t*executable,const wchar_t*ffmpegPath,
                     const wchar_t*mode,const char*label){
 wchar_t dir[MAX_PATH]{},temp[MAX_PATH]{};
 if(!GetTempPathW(MAX_PATH,dir)||!GetTempFileNameW(dir,L"sfn",0,temp))return false;
 std::wstring path=temp;path+=L".mp4";DeleteFileW(temp);
 std::wstring command=Q(executable)+L" "+mode+L" "+Q(path);
 STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(executable,command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,
                    nullptr,nullptr,&si,&pi)){
  std::fprintf(stderr,"%s writer CreateProcess failed: %lu\\n",label,GetLastError());
  DeleteFileW(path.c_str());return false;
 }
 CloseHandle(pi.hThread);DWORD start=GetTickCount(),fragments=0;
 while(GetTickCount()-start<45'000){
  fragments=CountBoxes(path,"moof");if(fragments>=3)break;
  DWORD ec=0;if(GetExitCodeProcess(pi.hProcess,&ec)&&ec!=STILL_ACTIVE)break;
  Sleep(250);
 }
 if(fragments<3){TerminateProcess(pi.hProcess,99);WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);DeleteFileW(path.c_str());
  std::fprintf(stderr,"%s: only %lu fragments committed; expected >=3\\n",label,fragments);return false;}
 TerminateProcess(pi.hProcess,99);WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);Sleep(200);
 DWORD videoBefore=0,audioBefore=0;LONGLONG startDelta=0,durationDelta=0;
 const bool decoded=Decode(path,videoBefore,audioBefore,startDelta,durationDelta,nullptr,nullptr,false);
 DWORD videoAfter=0,audioAfter=0;
 const bool recovered=RunFfmpegRemux(path,ffmpegPath,label,true,&videoAfter,&audioAfter,false,false);
 DeleteFileW(path.c_str());
 const bool countsPreserved=videoBefore==videoAfter&&audioBefore==0&&audioAfter==0;
 std::printf("%s sample counts: before recovery video=%lu audio=%lu; after recovery video=%lu audio=%lu\\n",
             label,videoBefore,audioBefore,videoAfter,audioAfter);
 if(!decoded||!recovered||!countsPreserved){
  std::fprintf(stderr,"%s failed (videoOnly=%d recovered=%d countsPreserved=%d)\\n",label,decoded,recovered,countsPreserved);return false;}
 std::printf("PASS: %s after %lu committed fragments; no audio stream; video samples preserved\\n",label,fragments);
 return true;
}

std::wstring Q(const std::wstring&s){return L"\""+s+L"\"";}
}
int wmain(int argc,wchar_t**argv){
 if(argc==3){
  const std::wstring mode=argv[1];
  if(mode==L"--writer")return Writer(argv[2],true,false);
  if(mode==L"--writer-finalize-fragmented")return Writer(argv[2],true,true);
  if(mode==L"--writer-finalize-standard")return Writer(argv[2],false,true);
  if(mode==L"--writer-finalize-short-fragmented")return Writer(argv[2],true,true,30);
  if(mode==L"--writer-pause")return Writer(argv[2],true,false,180,true);
  if(mode==L"--writer-audio-disabled")return Writer(argv[2],true,false,180,false,false);
  if(mode==L"--writer-audio-device-missing")return Writer(argv[2],true,false,180,false,false);
  if(mode==L"--writer-empty")return Writer(argv[2],true,false,180,false,false,false);
 }
 HRESULT h=CoInitializeEx(nullptr, COINIT_MULTITHREADED);
 if (FAILED(h) && h != RPC_E_CHANGED_MODE) { LogHr("CoInitializeEx(parent)", h); return 19; }
 h=MFStartup(MF_VERSION);if(FAILED(h)){LogHr("MFStartup parent",h);return 20;}
 wchar_t dir[MAX_PATH]{},tmp[MAX_PATH]{};if(!GetTempPathW(MAX_PATH,dir)||!GetTempFileNameW(dir,L"sfm",0,tmp)){MFShutdown();return 21;}
 std::wstring path=tmp;path+=L".mp4";DeleteFileW(tmp);wchar_t exe[MAX_PATH]{};
 if(!GetModuleFileNameW(nullptr,exe,MAX_PATH)){DeleteFileW(path.c_str());MFShutdown();return 22;}
 std::wstring cmd=Q(exe)+L" --writer "+Q(path);STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(exe,cmd.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,nullptr,nullptr,&si,&pi)){std::fprintf(stderr,"CreateProcess: %lu\n",GetLastError());DeleteFileW(path.c_str());MFShutdown();return 23;}
 CloseHandle(pi.hThread);DWORD start=GetTickCount(),committedFragments=0;
 while(GetTickCount()-start<30000){
  committedFragments=CountBoxes(path,"moof");
  if(committedFragments>=3)break;
  DWORD ec=0;
  if(GetExitCodeProcess(pi.hProcess,&ec)&&ec!=STILL_ACTIVE){
   std::fprintf(stderr,"writer exited early: %lu\n",ec);break;
  }
  Sleep(250);
 }
 if(committedFragments<3){
  TerminateProcess(pi.hProcess,99);WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);
  std::fprintf(stderr,"Only %lu moof fragments committed before timeout; expected at least 3\n",committedFragments);
  DeleteFileW(path.c_str());MFShutdown();return 24;
 }
 if(!TerminateProcess(pi.hProcess,99)){std::fprintf(stderr,"TerminateProcess: %lu\n",GetLastError());WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);DeleteFileW(path.c_str());MFShutdown();return 25;}
 WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);Sleep(200);
 DWORD videoSamples=0,audioSamples=0;
 LONGLONG avStartDelta=0,avDurationDelta=0;
 std::vector<LONGLONG>inputVideoPts,inputAudioPts;
 bool ok=Decode(path,videoSamples,audioSamples,avStartDelta,avDurationDelta,
     &inputVideoPts,&inputAudioPts);
 if(!ok){
  std::fprintf(stderr,"Interrupted fragmented MP4 failed A/V decode or timing: video=%lu audio=%lu startDelta=%lld durationDelta=%lld hns\n",
               videoSamples,audioSamples,avStartDelta,avDurationDelta);
  DeleteFileW(path.c_str());MFShutdown();return 26;
 }
 std::printf("PASS: interrupted fragmented MP4 after %lu committed fragments decoded video=%lu audio=%lu; A/V start delta=%lld duration delta=%lld hns\n",
             committedFragments,videoSamples,audioSamples,avStartDelta,avDurationDelta);
 wchar_t ffmpegPath[MAX_PATH]{};
 const DWORD ffmpegPathLength=GetEnvironmentVariableW(L"FRAMEWRIGHT_FFMPEG_PATH",ffmpegPath,MAX_PATH);
 bool recoveryPassed=true;
 if(ffmpegPathLength>0&&ffmpegPathLength<MAX_PATH){
  LONGLONG recoveredVideoLast=-1,recoveredAudioLast=-1;
  recoveryPassed=RunFfmpegRemux(path,ffmpegPath,"FFmpeg interrupted-capture recovery",true,
      nullptr,nullptr,false,true,&recoveredVideoLast,&recoveredAudioLast);
  if(recoveryPassed){
   const LONGLONG inputVideoLast=*std::max_element(inputVideoPts.begin(),inputVideoPts.end());
   const LONGLONG inputAudioLast=*std::max_element(inputAudioPts.begin(),inputAudioPts.end());
   const LONGLONG videoLoss=inputVideoLast-recoveredVideoLast;
   const LONGLONG audioLoss=inputAudioLast-recoveredAudioLast;
   std::printf("RECOVERY ENDPOINTS: video input=%lld recovered=%lld delta=%lld hns; "
               "audio input=%lld recovered=%lld delta=%lld hns\n",
               inputVideoLast,recoveredVideoLast,videoLoss,
               inputAudioLast,recoveredAudioLast,audioLoss);
  }
 }else{
  std::printf("SKIP: FRAMEWRIGHT_FFMPEG_PATH is not configured; FFmpeg recovery remux was not exercised\n");
 }
 DeleteFileW(path.c_str());
 const bool fragmentedFinal=RunFinalized(exe,L"--writer-finalize-fragmented",
     "finalized fragmented MP4",ffmpegPathLength>0&&ffmpegPathLength<MAX_PATH?ffmpegPath:nullptr,true);
 const bool standardFinal=RunFinalized(exe,L"--writer-finalize-standard","finalized conventional MP4");
 const bool shortFinal=RunFinalized(exe,L"--writer-finalize-short-fragmented",
     "short finalized fragmented MP4",ffmpegPathLength>0&&ffmpegPathLength<MAX_PATH?ffmpegPath:nullptr,true);
 const bool pauseCrash=ffmpegPathLength>0&&ffmpegPathLength<MAX_PATH&&
     RunPauseResumeCrash(exe,ffmpegPath);
 const bool audioDisabled=ffmpegPathLength>0&&ffmpegPathLength<MAX_PATH&&
     RunNoAudioCrash(exe,ffmpegPath,L"--writer-audio-disabled","audio-disabled crash recovery");
 const bool audioDeviceMissing=ffmpegPathLength>0&&ffmpegPathLength<MAX_PATH&&
     RunNoAudioCrash(exe,ffmpegPath,L"--writer-audio-device-missing","missing-audio-device crash recovery");
 const bool preFragmentCrash=ffmpegPathLength>0&&ffmpegPathLength<MAX_PATH&&
     RunPreFragmentCrash(exe,ffmpegPath);
 MFShutdown();
 if(!recoveryPassed)return 28;
 if(!fragmentedFinal||!standardFinal||!shortFinal)return 27;
 if(!pauseCrash)return 29;
 if(!audioDisabled)return 30;
 if(!audioDeviceMissing)return 31;
 if(!preFragmentCrash)return 32;
 return 0;
}
