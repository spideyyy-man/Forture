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
constexpr LONGLONG FRAME_HNS=10'000'000LL/FPS;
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
int Writer(const wchar_t* path){
 HRESULT h=CoInitializeEx(nullptr, COINIT_MULTITHREADED);
 if (FAILED(h) && h != RPC_E_CHANGED_MODE) { LogHr("CoInitializeEx(writer)", h); return 9; }
 h=MFStartup(MF_VERSION); if(FAILED(h)){LogHr("MFStartup",h);return 10;}
 ComPtr<IMFAttributes>a; h=MFCreateAttributes(&a,3);
 if(SUCCEEDED(h))h=a->SetGUID(MF_TRANSCODE_CONTAINERTYPE,MFTranscodeContainerType_FMPEG4);
 if(SUCCEEDED(h))h=a->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING,TRUE);
 if(SUCCEEDED(h))h=a->SetUINT64(MF_MPEG4SINK_MIN_FRAGMENT_DURATION,20'000'000ULL);
 if(FAILED(h)){LogHr("fragmented MP4 attributes",h);MFShutdown();return 11;}
 ComPtr<IMFSinkWriter>sw; h=MFCreateSinkWriterFromURL(path,nullptr,a.Get(),&sw);
 if(FAILED(h)){LogHr("Create FMPEG4 sink writer",h);MFShutdown();return 12;}
 ComPtr<IMFMediaType>out; h=VideoType(MFVideoFormat_H264,out);
 if(SUCCEEDED(h))h=out->SetUINT32(MF_MT_AVG_BITRATE,2'000'000);
 if(SUCCEEDED(h))h=out->SetUINT32(MF_MT_MPEG2_PROFILE,eAVEncH264VProfile_Main);
 DWORD stream=0;if(SUCCEEDED(h))h=sw->AddStream(out.Get(),&stream);
 ComPtr<IMFMediaType>in;if(SUCCEEDED(h))h=VideoType(MFVideoFormat_RGB32,in);
 if(SUCCEEDED(h))h=sw->SetInputMediaType(stream,in.Get(),nullptr);
 if(SUCCEEDED(h))h=sw->BeginWriting();
 if(FAILED(h)){LogHr("configure writer",h);sw.Reset();MFShutdown();return 13;}
 const DWORD bytes=W*H*4;std::vector<BYTE>pixels(bytes);std::uint64_t n=0;
 for(;;){
  BYTE v=(BYTE)((n*3)%220);for(size_t i=0;i<pixels.size();i+=4){pixels[i]=v;pixels[i+1]=(BYTE)((v+70)%255);pixels[i+2]=(BYTE)((v+130)%255);pixels[i+3]=255;}
  ComPtr<IMFMediaBuffer>b;h=MFCreateMemoryBuffer(bytes,&b);BYTE*p=nullptr;
  if(SUCCEEDED(h))h=b->Lock(&p,nullptr,nullptr);
  if(SUCCEEDED(h)){std::memcpy(p,pixels.data(),pixels.size());b->Unlock();h=b->SetCurrentLength(bytes);}
  ComPtr<IMFSample>s;if(SUCCEEDED(h))h=MFCreateSample(&s);
  if(SUCCEEDED(h))h=s->AddBuffer(b.Get());
  if(SUCCEEDED(h))h=s->SetSampleTime((LONGLONG)n*FRAME_HNS);
  if(SUCCEEDED(h))h=s->SetSampleDuration(FRAME_HNS);
  if(SUCCEEDED(h))h=sw->WriteSample(stream,s.Get());
  if(FAILED(h)){LogHr("WriteSample",h);return 14;}++n;Sleep(33);
 }
}
bool HasBox(const std::wstring&path,const char*name){
 HANDLE f=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
 if(f==INVALID_HANDLE_VALUE)return false;std::vector<char>b(1024*1024+3);DWORD carry=0;bool found=false;
 for(;;){DWORD n=0;if(!ReadFile(f,b.data()+carry,1024*1024,&n,nullptr)||!n)break;DWORD total=carry+n;
  for(DWORD i=0;i+4<=total;i++)if(!std::memcmp(b.data()+i,name,4)){found=true;break;}
  if(found)break;carry=std::min<DWORD>(3,total);std::memmove(b.data(),b.data()+total-carry,carry);
 }CloseHandle(f);return found;
}
bool Decode(const std::wstring&path,DWORD&count){
 count=0;ComPtr<IMFSourceReader>r;HRESULT h=MFCreateSourceReaderFromURL(path.c_str(),nullptr,&r);
 if(FAILED(h)){LogHr("SourceReader after forced kill",h);return false;}
 h=r->SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS,FALSE);
 if(SUCCEEDED(h))h=r->SetStreamSelection(MF_SOURCE_READER_FIRST_VIDEO_STREAM,TRUE);
 if(FAILED(h))return false;
 for(DWORD i=0;i<500;i++){DWORD stream=0,flags=0;LONGLONG ts=0;ComPtr<IMFSample>s;
  h=r->ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM,0,&stream,&flags,&ts,&s);
  if(FAILED(h)){LogHr("ReadSample interrupted file",h);return false;}
  if(flags&MF_SOURCE_READERF_ERROR)return false;if(flags&MF_SOURCE_READERF_ENDOFSTREAM)break;if(s)++count;if(count>=5)return true;
 }return count>0;
}
std::wstring Q(const std::wstring&s){return L"\""+s+L"\"";}
}
int wmain(int argc,wchar_t**argv){
 if(argc==3&&std::wstring(argv[1])==L"--writer")return Writer(argv[2]);
 HRESULT h=CoInitializeEx(nullptr, COINIT_MULTITHREADED);
 if (FAILED(h) && h != RPC_E_CHANGED_MODE) { LogHr("CoInitializeEx(parent)", h); return 19; }
 h=MFStartup(MF_VERSION);if(FAILED(h)){LogHr("MFStartup parent",h);return 20;}
 wchar_t dir[MAX_PATH]{},tmp[MAX_PATH]{};if(!GetTempPathW(MAX_PATH,dir)||!GetTempFileNameW(dir,L"sfm",0,tmp)){MFShutdown();return 21;}
 std::wstring path=tmp;path+=L".mp4";DeleteFileW(tmp);wchar_t exe[MAX_PATH]{};
 if(!GetModuleFileNameW(nullptr,exe,MAX_PATH)){DeleteFileW(path.c_str());MFShutdown();return 22;}
 std::wstring cmd=Q(exe)+L" --writer "+Q(path);STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(exe,cmd.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,nullptr,nullptr,&si,&pi)){std::fprintf(stderr,"CreateProcess: %lu\n",GetLastError());DeleteFileW(path.c_str());MFShutdown();return 23;}
 CloseHandle(pi.hThread);DWORD start=GetTickCount();bool moof=false;
 while(GetTickCount()-start<30000){if(HasBox(path,"moof")){moof=true;break;}DWORD ec=0;if(GetExitCodeProcess(pi.hProcess,&ec)&&ec!=STILL_ACTIVE){std::fprintf(stderr,"writer exited early: %lu\n",ec);break;}Sleep(250);}
 if(!moof){TerminateProcess(pi.hProcess,99);WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);std::fprintf(stderr,"No moof committed before timeout\n");DeleteFileW(path.c_str());MFShutdown();return 24;}
 if(!TerminateProcess(pi.hProcess,99)){std::fprintf(stderr,"TerminateProcess: %lu\n",GetLastError());WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);DeleteFileW(path.c_str());MFShutdown();return 25;}
 WaitForSingleObject(pi.hProcess,5000);CloseHandle(pi.hProcess);DWORD samples=0;bool ok=Decode(path,samples);
 DeleteFileW(path.c_str());MFShutdown();if(!ok){std::fprintf(stderr,"moof existed but no samples decoded after crash\n");return 26;}
 std::printf("PASS: decoded %lu video samples after abrupt writer termination\n",samples);return 0;
}
