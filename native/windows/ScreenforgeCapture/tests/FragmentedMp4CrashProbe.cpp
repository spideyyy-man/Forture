#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <wrl/client.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfreadwrite.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "ole32.lib")

using Microsoft::WRL::ComPtr;

namespace {
constexpr UINT32 kWidth = 320;
constexpr UINT32 kHeight = 180;
constexpr UINT32 kFps = 30;
constexpr LONGLONG kFrameDuration = 10'000'000LL / kFps;

bool Check(HRESULT hr, const char* operation) {
    if (FAILED(hr)) {
        std::fprintf(stderr, "%s failed: 0x%08lX\n", operation, static_cast<unsigned long>(hr));
        return false;
    }
    return true;
}

HRESULT WriteFrames(const wchar_t* outputPath) {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr) && hr != RPC_E_CHANGED_MODE) return hr;
    hr = MFStartup(MF_VERSION);
    if (FAILED(hr)) return hr;

    ComPtr<IMFAttributes> attributes;
    hr = MFCreateAttributes(&attributes, 2);
    if (FAILED(hr)) return hr;
    hr = attributes->SetGUID(MF_TRANSCODE_CONTAINERTYPE, MFTranscodeContainerType_FMPEG4);
    if (FAILED(hr)) return hr;
    // Request short, independently committed fragments (100 ns units).
    hr = attributes->SetUINT64(MF_MPEG4SINK_MIN_FRAGMENT_DURATION, 2ULL * 10'000'000ULL);
    if (FAILED(hr)) return hr;

    ComPtr<IMFSinkWriter> writer;
    hr = MFCreateSinkWriterFromURL(outputPath, nullptr, attributes.Get(), &writer);
    if (FAILED(hr)) return hr;

    ComPtr<IMFMediaType> outputType;
    hr = MFCreateMediaType(&outputType);
    if (FAILED(hr)) return hr;
    outputType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    outputType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
    MFSetAttributeSize(outputType.Get(), MF_MT_FRAME_SIZE, kWidth, kHeight);
    MFSetAttributeRatio(outputType.Get(), MF_MT_FRAME_RATE, kFps, 1);
    MFSetAttributeRatio(outputType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    outputType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    outputType->SetUINT32(MF_MT_AVG_BITRATE, 1'000'000);

    DWORD stream = 0;
    hr = writer->AddStream(outputType.Get(), &stream);
    if (FAILED(hr)) return hr;

    ComPtr<IMFMediaType> inputType;
    hr = MFCreateMediaType(&inputType);
    if (FAILED(hr)) return hr;
    inputType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    inputType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
    MFSetAttributeSize(inputType.Get(), MF_MT_FRAME_SIZE, kWidth, kHeight);
    MFSetAttributeRatio(inputType.Get(), MF_MT_FRAME_RATE, kFps, 1);
    MFSetAttributeRatio(inputType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    inputType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    hr = writer->SetInputMediaType(stream, inputType.Get(), nullptr);
    if (FAILED(hr)) return hr;

    hr = writer->BeginWriting();
    if (FAILED(hr)) return hr;

    const DWORD frameBytes = kWidth * kHeight * 4;
    std::vector<BYTE> pixels(frameBytes);
    for (UINT32 frame = 0; frame < 900; ++frame) {
        std::fill(pixels.begin(), pixels.end(), static_cast<BYTE>((frame * 3) & 0xff));
        ComPtr<IMFMediaBuffer> buffer;
        hr = MFCreateMemoryBuffer(frameBytes, &buffer);
        if (FAILED(hr)) return hr;
        BYTE* destination = nullptr;
        DWORD maximum = 0, current = 0;
        hr = buffer->Lock(&destination, &maximum, &current);
        if (FAILED(hr)) return hr;
        std::memcpy(destination, pixels.data(), frameBytes);
        buffer->Unlock();
        hr = buffer->SetCurrentLength(frameBytes);
        if (FAILED(hr)) return hr;

        ComPtr<IMFSample> sample;
        hr = MFCreateSample(&sample);
        if (FAILED(hr)) return hr;
        hr = sample->AddBuffer(buffer.Get());
        if (FAILED(hr)) return hr;
        hr = sample->SetSampleTime(static_cast<LONGLONG>(frame) * kFrameDuration);
        if (FAILED(hr)) return hr;
        hr = sample->SetSampleDuration(kFrameDuration);
        if (FAILED(hr)) return hr;
        hr = writer->WriteSample(stream, sample.Get());
        if (FAILED(hr)) return hr;
        Sleep(1000 / kFps);
    }
    // The parent is expected to terminate this process before Finalize().
    Sleep(INFINITE);
    return S_OK;
}

bool HasBox(const std::vector<char>& bytes, const char* box) {
    return std::search(bytes.begin(), bytes.end(), box, box + 4) != bytes.end();
}

int RunCrashTest(const wchar_t* outputPath) {
    DeleteFileW(outputPath);
    wchar_t executable[MAX_PATH]{};
    if (!GetModuleFileNameW(nullptr, executable, MAX_PATH)) return 10;

    std::wstring command = L"\"" + std::wstring(executable) + L"\" --writer \"" + outputPath + L"\"";
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(nullptr, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                        nullptr, nullptr, &startup, &process)) {
        std::fprintf(stderr, "CreateProcess failed: %lu\n", GetLastError());
        return 11;
    }

    // Allow several 2-second fragments to be emitted, then kill the child without Finalize().
    const DWORD wait = WaitForSingleObject(process.hProcess, 7'500);
    if (wait == WAIT_OBJECT_0) {
        DWORD exitCode = 0;
        GetExitCodeProcess(process.hProcess, &exitCode);
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
        std::fprintf(stderr, "Writer exited before forced termination: %lu\n", exitCode);
        return 12;
    }
    if (wait != WAIT_TIMEOUT || !TerminateProcess(process.hProcess, 99)) {
        std::fprintf(stderr, "Could not force-terminate writer: %lu\n", GetLastError());
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
        return 13;
    }
    WaitForSingleObject(process.hProcess, 5'000);
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);

    std::ifstream file(outputPath, std::ios::binary);
    if (!file) {
        std::fprintf(stderr, "No output file survived forced termination.\n");
        return 14;
    }
    std::vector<char> bytes((std::istreambuf_iterator<char>(file)), {});
    const bool moof = HasBox(bytes, "moof");
    const bool mdat = HasBox(bytes, "mdat");
    std::printf("Forced-crash artifact: %zu bytes; moof=%s; mdat=%s\n",
                bytes.size(), moof ? "yes" : "no", mdat ? "yes" : "no");
    if (!moof || !mdat || bytes.size() < 4096) return 15;
    return 0;
}
} // namespace

int wmain(int argc, wchar_t** argv) {
    if (argc == 3 && std::wstring(argv[1]) == L"--writer") {
        const HRESULT hr = WriteFrames(argv[2]);
        return FAILED(hr) ? 20 : 0;
    }
    if (argc != 2) {
        std::fwprintf(stderr, L"Usage: FragmentedMp4CrashProbe <output.mp4>\n");
        return 2;
    }
    return RunCrashTest(argv[1]);
}
