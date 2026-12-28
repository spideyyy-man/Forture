#include "CaptureEngine.h"
#include "CaptureTiming.h"

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cmath>
#include <cstdlib>
#include <mfobjects.h>
#include <stdexcept>
#include <thread>
#include <utility>
#include <vector>

// IDirect3DDxgiInterfaceAccess is the correct interop path for WGC surfaces.
// Declared inline to avoid SDK include-path dependencies.
struct __declspec(uuid("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1"))
IDirect3DDxgiInterfaceAccess : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE GetInterface(REFIID iid, void** p) = 0;
};

// ── Helpers ───────────────────────────────────────────────────────────────────

static void LogFmt(const char* fmt, ...) {
    va_list args;
    va_start(args, fmt);
    vfprintf(stderr, fmt, args);
    va_end(args);
    fflush(stderr);
}

static HRESULT SetAttribute(IMFAttributes* pAttr, REFGUID key, UINT32 value) {
    return pAttr->SetUINT32(key, value);
}

// Compute bitrate matching macOS: 0.07 bpp/frame, 20–100 Mbps range.
static UINT32 ComputeBitrate(UINT32 w, UINT32 h, int fps) {
    double bps = (double)w * h * fps * 0.07;
    bps = std::max(bps, 20'000'000.0);
    bps = std::min(bps, 100'000'000.0);
    return static_cast<UINT32>(bps);
}

static UINT32 ComputeAudioBitrateBytesPerSecond(UINT32 channels) {
    return std::clamp<UINT32>(channels * 12'000, 12'000, 96'000);
}

constexpr std::size_t kCopyTexturePoolSize = 8;

static const WAVEFORMATEXTENSIBLE* AsExtensible(const WAVEFORMATEX* format) {
    if (!format || format->wFormatTag != WAVE_FORMAT_EXTENSIBLE) {
        return nullptr;
    }

    if (format->cbSize < sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX)) {
        return nullptr;
    }

    return reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(format);
}

static GUID AudioSubtypeForWaveFormat(const WAVEFORMATEX* format) {
    if (!format) return GUID_NULL;

    if (format->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) {
        return MFAudioFormat_Float;
    }

    if (format->wFormatTag == WAVE_FORMAT_PCM) {
        return MFAudioFormat_PCM;
    }

    const WAVEFORMATEXTENSIBLE* extensible = AsExtensible(format);
    if (!extensible) {
        return GUID_NULL;
    }

    if (IsEqualGUID(extensible->SubFormat, KSDATAFORMAT_SUBTYPE_IEEE_FLOAT)) {
        return MFAudioFormat_Float;
    }

    if (IsEqualGUID(extensible->SubFormat, KSDATAFORMAT_SUBTYPE_PCM)) {
        return MFAudioFormat_PCM;
    }

    return GUID_NULL;
}

static UINT32 AudioChannelMaskForWaveFormat(const WAVEFORMATEX* format) {
    const WAVEFORMATEXTENSIBLE* extensible = AsExtensible(format);
    if (extensible && extensible->dwChannelMask != 0) {
        return extensible->dwChannelMask;
    }

    if (!format) return 0;
    if (format->nChannels == 1) return SPEAKER_FRONT_CENTER;
    if (format->nChannels == 2) return SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT;
    return 0;
}

static HRESULT SetDxgiBufferCurrentLength(IMFMediaBuffer* pBuf) {
    winrt::com_ptr<IMF2DBuffer> p2DBuffer;
    HRESULT hr = pBuf->QueryInterface(IID_PPV_ARGS(p2DBuffer.put()));
    if (SUCCEEDED(hr)) {
        DWORD contiguousLength = 0;
        hr = p2DBuffer->GetContiguousLength(&contiguousLength);
        if (SUCCEEDED(hr)) {
            return pBuf->SetCurrentLength(contiguousLength);
        }
    }

    DWORD maxLength = 0;
    hr = pBuf->GetMaxLength(&maxLength);
    if (SUCCEEDED(hr) && maxLength > 0) {
        return pBuf->SetCurrentLength(maxLength);
    }

    return hr;
}

static HRESULT WaitForGpuWork(ID3D11Device* device, ID3D11DeviceContext* ctx) {
    D3D11_QUERY_DESC queryDesc{};
    queryDesc.Query = D3D11_QUERY_EVENT;

    winrt::com_ptr<ID3D11Query> query;
    HRESULT hr = device->CreateQuery(&queryDesc, query.put());
    if (FAILED(hr)) return hr;

    ctx->End(query.get());
    ctx->Flush();

    while ((hr = ctx->GetData(query.get(), nullptr, 0, 0)) == S_FALSE) {
        Sleep(0);
    }

    return hr;
}

// Convert a D3D11 texture to a winrt IDirect3DSurface for WinRT interop.
static winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice
CreateWinRTDevice(ID3D11Device* pDevice) {
    winrt::com_ptr<IDXGIDevice> dxgiDevice;
    winrt::check_hresult(pDevice->QueryInterface(IID_PPV_ARGS(dxgiDevice.put())));
    winrt::com_ptr<IInspectable> inspectable;
    winrt::check_hresult(
        CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.get(), inspectable.put()));
    return inspectable.as<
        winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice>();
}

static winrt::com_ptr<ID3D11Texture2D>
GetTextureFromSurface(
    winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DSurface const& surface) {
    // IDirect3DDxgiInterfaceAccess is the correct interop path for WGC surfaces.
    auto access = surface.as<IDirect3DDxgiInterfaceAccess>();
    winrt::com_ptr<ID3D11Texture2D> tex;
    winrt::check_hresult(access->GetInterface(IID_PPV_ARGS(tex.put())));
    return tex;
}

// ── Constructor / Destructor ──────────────────────────────────────────────────

CaptureEngine::CaptureEngine(const CaptureConfig& cfg) : m_cfg(cfg) {
    QueryPerformanceFrequency(&m_perfFreq);
}

CaptureEngine::~CaptureEngine() {
    if (m_audioRunning) {
        m_audioRunning = false;
        if (m_audioThread.joinable()) m_audioThread.join();
    }
    if (m_pAudioFormat) {
        CoTaskMemFree(m_pAudioFormat);
        m_pAudioFormat = nullptr;
    }
}

// ── Timing ────────────────────────────────────────────────────────────────────

LONGLONG CaptureEngine::NowHns() const {
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    // Use the same integer QPC epoch conversion as WASAPI audio timestamps.
    return forture::capture::timing::ComputeSessionPts(
        static_cast<UINT64>(now.QuadPart),
        static_cast<UINT64>(m_sessionStart.QuadPart),
        m_perfFreq.QuadPart,
        m_pauseOffset.load(std::memory_order_acquire));
}

// ── D3D init ──────────────────────────────────────────────────────────────────

HRESULT CaptureEngine::InitD3D() {
    D3D_FEATURE_LEVEL featureLevel;
    UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    HRESULT hr = D3D11CreateDevice(
        nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, flags,
        nullptr, 0, D3D11_SDK_VERSION,
        m_d3dDevice.put(), &featureLevel, m_d3dCtx.put());
    if (FAILED(hr)) {
        LogFmt("[CaptureEngine] D3D11CreateDevice failed: 0x%08lX\n", hr);
        return hr;
    }

    if (m_cfg.HasPrivacyMask()) {
        hr = m_d3dCtx->QueryInterface(IID_PPV_ARGS(m_d3dCtx1.put()));
        if (FAILED(hr)) {
            LogFmt("[CaptureEngine] D3D11.1 context required for privacy masking: 0x%08lX\n", hr);
            return hr;
        }
    }

    m_winrtDevice = CreateWinRTDevice(m_d3dDevice.get());

    // DXGI device manager for hardware MF encoding.
    UINT resetToken = 0;
    hr = MFCreateDXGIDeviceManager(&resetToken, m_dxgiMgr.put());
    if (FAILED(hr)) return hr;
    hr = m_dxgiMgr->ResetDevice(m_d3dDevice.get(), resetToken);
    return hr;
}

// ── Monitor selection ────────────────────────────────────────────────────────

namespace {

// Physical-pixel rectangles of every monitor, in EnumDisplayMonitors order.
// This process is not DPI aware, so the enumeration runs per-monitor aware:
// otherwise GetMonitorInfo reports rectangles scaled by the system DPI, which
// would not match the physical bounds Electron passes in.
std::vector<std::pair<HMONITOR, RECT>> ListMonitors() {
    std::vector<std::pair<HMONITOR, RECT>> monitors;
    DPI_AWARENESS_CONTEXT previous =
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR hmon, HDC, LPRECT, LPARAM lp) -> BOOL {
        MONITORINFO mi{};
        mi.cbSize = sizeof(mi);
        if (GetMonitorInfoW(hmon, &mi)) {
            reinterpret_cast<std::vector<std::pair<HMONITOR, RECT>>*>(lp)->emplace_back(
                hmon, mi.rcMonitor);
        }
        return TRUE;
    }, reinterpret_cast<LPARAM>(&monitors));
    if (previous) SetThreadDpiAwarenessContext(previous);
    return monitors;
}

} // namespace

HMONITOR CaptureEngine::FindMonitorByBounds(const RECT& wanted) {
    // Electron's dipToScreenRect gives the monitor's exact physical origin, but
    // at fractional scales its size can be a pixel or two over (it rounds up).
    // Two monitors never share an origin, so an origin match with a size within
    // that slack is the same monitor.
    constexpr LONG kSizeSlack = 2;
    const auto monitors = ListMonitors();
    const std::pair<HMONITOR, RECT>* exact = nullptr;
    const std::pair<HMONITOR, RECT>* closeMatch = nullptr;
    int closeMatches = 0;
    for (const auto& monitor : monitors) {
        const RECT& r = monitor.second;
        LogFmt("[CaptureEngine] monitor %ld,%ld %ldx%ld\n",
               r.left, r.top, r.right - r.left, r.bottom - r.top);
        if (EqualRect(&r, &wanted)) {
            exact = &monitor;
        } else if (r.left == wanted.left && r.top == wanted.top &&
                   std::abs((r.right - r.left) - (wanted.right - wanted.left)) <= kSizeSlack &&
                   std::abs((r.bottom - r.top) - (wanted.bottom - wanted.top)) <= kSizeSlack) {
            closeMatch = &monitor;
            ++closeMatches;
        }
    }
    const auto* match = exact ? exact : (closeMatches == 1 ? closeMatch : nullptr);
    if (!match) return nullptr;
    const RECT& r = match->second;
    LogFmt("[CaptureEngine] recording the monitor at %ld,%ld %ldx%ld\n",
           r.left, r.top, r.right - r.left, r.bottom - r.top);
    return match->first;
}

HMONITOR CaptureEngine::FindMonitorByIndex(int index) {
    const auto monitors = ListMonitors();
    if (index < 0 || index >= static_cast<int>(monitors.size())) return nullptr;
    return monitors[static_cast<size_t>(index)].first;
}

// ── WGC capture item ──────────────────────────────────────────────────────────

HRESULT CaptureEngine::BuildCaptureItem(
    winrt::Windows::Graphics::Capture::GraphicsCaptureItem& itemOut) {

    auto interop = winrt::get_activation_factory<
        winrt::Windows::Graphics::Capture::GraphicsCaptureItem,
        IGraphicsCaptureItemInterop>();

    if (m_cfg.hasWindowId) {
        HWND hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(m_cfg.windowId));
        try {
            winrt::check_hresult(interop->CreateForWindow(
                hwnd,
                winrt::guid_of<winrt::Windows::Graphics::Capture::GraphicsCaptureItem>(),
                winrt::put_abi(itemOut)));
        } catch (winrt::hresult_error const& e) {
            LogFmt("[CaptureEngine] CreateForWindow failed: 0x%08lX\n",
                   static_cast<HRESULT>(e.code()));
            return static_cast<HRESULT>(e.code());
        }
        return S_OK;
    }

    // Display capture. With --display-bounds the monitor is the one whose
    // rectangle those bounds are; otherwise it is picked by enumeration index.
    HMONITOR monitor = nullptr;
    if (m_cfg.hasDisplayBounds) {
        monitor = FindMonitorByBounds(m_cfg.displayBounds);
        if (!monitor) {
            const RECT& b = m_cfg.displayBounds;
            LogFmt("[CaptureEngine] no monitor at %ld,%ld %ldx%ld; not recording another one\n",
                   b.left, b.top, b.right - b.left, b.bottom - b.top);
            return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
        }
    } else {
        monitor = FindMonitorByIndex(m_cfg.displayIndex);
        if (!monitor) {
            // Fall back to primary monitor.
            monitor = MonitorFromPoint({ 0, 0 }, MONITOR_DEFAULTTOPRIMARY);
        }
    }

    MONITORINFO monitorInfo{};
    monitorInfo.cbSize = sizeof(monitorInfo);
    if (!GetMonitorInfoW(monitor, &monitorInfo)) {
        return HRESULT_FROM_WIN32(GetLastError());
    }
    m_captureBounds = monitorInfo.rcMonitor;
    m_hasCaptureBounds = true;

    try {
        winrt::check_hresult(interop->CreateForMonitor(
            monitor,
            winrt::guid_of<winrt::Windows::Graphics::Capture::GraphicsCaptureItem>(),
            winrt::put_abi(itemOut)));
    } catch (winrt::hresult_error const& e) {
        LogFmt("[CaptureEngine] CreateForMonitor failed: 0x%08lX\n",
               static_cast<HRESULT>(e.code()));
        return static_cast<HRESULT>(e.code());
    }
    return S_OK;
}

HRESULT CaptureEngine::ResolveExcludedWindows() {
    if (!m_cfg.HasPrivacyMask()) return S_OK;
    if (!m_hasCaptureBounds) {
        LogFmt("[CaptureEngine] privacy exclusion requires a display capture with known bounds\n");
        return E_INVALIDARG;
    }

    std::vector<std::wstring> matchedTitles;
    struct SearchContext {
        const std::vector<std::wstring>* titles;
        std::vector<HWND>* matches;
        std::vector<std::wstring>* matchedTitles;
    } context{ &m_cfg.excludeTitles, &m_excludedWindows, &matchedTitles };

    EnumWindows([](HWND hwnd, LPARAM parameter) -> BOOL {
        auto* search = reinterpret_cast<SearchContext*>(parameter);
        if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return TRUE;

        const int length = GetWindowTextLengthW(hwnd);
        if (length <= 0) return TRUE;
        std::wstring title(static_cast<std::size_t>(length) + 1, L'\0');
        const int copied = GetWindowTextW(hwnd, title.data(), length + 1);
        if (copied <= 0) return TRUE;
        title.resize(static_cast<std::size_t>(copied));
        if (std::find(search->titles->begin(), search->titles->end(), title) != search->titles->end()) {
            search->matches->push_back(hwnd);
            if (std::find(search->matchedTitles->begin(), search->matchedTitles->end(), title) ==
                search->matchedTitles->end()) {
                search->matchedTitles->push_back(title);
            }
        }
        return TRUE;
    }, reinterpret_cast<LPARAM>(&context));

    if (matchedTitles.size() != m_cfg.excludeTitles.size()) {
        LogFmt("[CaptureEngine] only %zu of %zu privacy exclusion title(s) were found; refusing to record unmasked content\n",
               matchedTitles.size(), m_cfg.excludeTitles.size());
        m_excludedWindows.clear();
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }

    LogFmt("[CaptureEngine] privacy exclusion armed for %zu matching window(s) across %zu title(s)\n",
           m_excludedWindows.size(), matchedTitles.size());
    return S_OK;
}

HRESULT CaptureEngine::ApplyPrivacyMask(
    ID3D11Texture2D* texture,
    ID3D11RenderTargetView* target) {
    if (!m_cfg.HasPrivacyMask()) return S_OK;
    if (!texture || !target || !m_d3dCtx1 || !m_hasCaptureBounds) return E_POINTER;

    D3D11_TEXTURE2D_DESC textureDesc{};
    texture->GetDesc(&textureDesc);
    const double scaleX = static_cast<double>(textureDesc.Width) /
        static_cast<double>(m_captureBounds.right - m_captureBounds.left);
    const double scaleY = static_cast<double>(textureDesc.Height) /
        static_cast<double>(m_captureBounds.bottom - m_captureBounds.top);

    std::vector<D3D11_RECT> rectangles;
    rectangles.reserve(m_excludedWindows.size() + m_cfg.excludeRegions.size());
    for (HWND hwnd : m_excludedWindows) {
        // A closed, hidden or minimised target cannot contribute pixels.
        if (!IsWindow(hwnd) || !IsWindowVisible(hwnd) || IsIconic(hwnd)) continue;

        RECT windowBounds{};
        if (!GetWindowRect(hwnd, &windowBounds)) {
            const DWORD error = GetLastError();
            return HRESULT_FROM_WIN32(error == ERROR_SUCCESS ? ERROR_GEN_FAILURE : error);
        }

        RECT clipped{};
        if (!IntersectRect(&clipped, &windowBounds, &m_captureBounds)) continue;

        const LONG left = static_cast<LONG>(std::clamp(
            std::floor((clipped.left - m_captureBounds.left) * scaleX),
            0.0, static_cast<double>(textureDesc.Width)));
        const LONG top = static_cast<LONG>(std::clamp(
            std::floor((clipped.top - m_captureBounds.top) * scaleY),
            0.0, static_cast<double>(textureDesc.Height)));
        const LONG right = static_cast<LONG>(std::clamp(
            std::ceil((clipped.right - m_captureBounds.left) * scaleX),
            0.0, static_cast<double>(textureDesc.Width)));
        const LONG bottom = static_cast<LONG>(std::clamp(
            std::ceil((clipped.bottom - m_captureBounds.top) * scaleY),
            0.0, static_cast<double>(textureDesc.Height)));

        if (right > left && bottom > top) {
            rectangles.push_back({ left, top, right, bottom });
        }
    }

    // Explicit region exclusions are supplied in absolute physical-screen
    // coordinates. Clip them to this monitor, then scale edges independently
    // so fractional display scaling cannot leave a one-pixel privacy seam.
    for (const RECT& region : m_cfg.excludeRegions) {
        if (region.right <= region.left || region.bottom <= region.top) return E_INVALIDARG;
        RECT clipped{};
        if (!IntersectRect(&clipped, &region, &m_captureBounds)) return E_INVALIDARG;
        const LONG left = static_cast<LONG>(std::clamp(
            std::floor((clipped.left - m_captureBounds.left) * scaleX),
            0.0, static_cast<double>(textureDesc.Width)));
        const LONG top = static_cast<LONG>(std::clamp(
            std::floor((clipped.top - m_captureBounds.top) * scaleY),
            0.0, static_cast<double>(textureDesc.Height)));
        const LONG right = static_cast<LONG>(std::clamp(
            std::ceil((clipped.right - m_captureBounds.left) * scaleX),
            0.0, static_cast<double>(textureDesc.Width)));
        const LONG bottom = static_cast<LONG>(std::clamp(
            std::ceil((clipped.bottom - m_captureBounds.top) * scaleY),
            0.0, static_cast<double>(textureDesc.Height)));
        if (right > left && bottom > top) rectangles.push_back({ left, top, right, bottom });
    }

    if (!rectangles.empty()) {
        constexpr FLOAT black[4] = { 0.0f, 0.0f, 0.0f, 1.0f };
        m_d3dCtx1->ClearView(target, black, rectangles.data(),
                             static_cast<UINT>(rectangles.size()));
    }
    return S_OK;
}

// ── Frame pool setup ──────────────────────────────────────────────────────────

HRESULT CaptureEngine::SetupFramePool(
    const winrt::Windows::Graphics::Capture::GraphicsCaptureItem& item) {

    auto size = item.Size();
    m_captureW = static_cast<UINT32>(size.Width);
    m_captureH = static_cast<UINT32>(size.Height);

    // Ensure even dimensions for H.264.
    m_captureW &= ~1u;
    m_captureH &= ~1u;
    if (m_captureW < 2) m_captureW = 2;
    if (m_captureH < 2) m_captureH = 2;

    LogFmt("[CaptureEngine] capture size: %ux%u at %d fps, bitrate=%.1f Mbps\n",
           m_captureW, m_captureH, m_cfg.fps,
           ComputeBitrate(m_captureW, m_captureH, m_cfg.fps) / 1'000'000.0);

    D3D11_TEXTURE2D_DESC td{};
    td.Width            = m_captureW;
    td.Height           = m_captureH;
    td.MipLevels        = 1;
    td.ArraySize        = 1;
    td.Format           = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc       = { 1, 0 };
    td.Usage            = D3D11_USAGE_DEFAULT;
    td.BindFlags        = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    td.MiscFlags        = D3D11_RESOURCE_MISC_SHARED;

    m_copyTexPool.clear();
    m_copyRtvPool.clear();
    m_copyTexPool.reserve(kCopyTexturePoolSize);
    if (m_cfg.HasPrivacyMask()) m_copyRtvPool.reserve(kCopyTexturePoolSize);
    for (std::size_t i = 0; i < kCopyTexturePoolSize; ++i) {
        winrt::com_ptr<ID3D11Texture2D> tex;
        HRESULT hr = m_d3dDevice->CreateTexture2D(&td, nullptr, tex.put());
        if (FAILED(hr)) {
            LogFmt("[CaptureEngine] CreateTexture2D(pool[%zu]) failed: 0x%08lX\n", i, hr);
            return hr;
        }
        if (m_cfg.HasPrivacyMask()) {
            winrt::com_ptr<ID3D11RenderTargetView> rtv;
            hr = m_d3dDevice->CreateRenderTargetView(tex.get(), nullptr, rtv.put());
            if (FAILED(hr)) {
                LogFmt("[CaptureEngine] CreateRenderTargetView(pool[%zu]) failed: 0x%08lX\n", i, hr);
                return hr;
            }
            m_copyRtvPool.push_back(std::move(rtv));
        }
        m_copyTexPool.push_back(std::move(tex));
    }
    m_copyTexIndex = 0;

    m_framePool = winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool::Create(
        m_winrtDevice,
        winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,
        2,
        size);

    m_frameToken = m_framePool.FrameArrived(
        { this, &CaptureEngine::OnFrameArrived });

    m_session = m_framePool.CreateCaptureSession(item);
    m_session.IsCursorCaptureEnabled(false);

    // Suppress the yellow capture indicator border (Windows 11 build 20348+).
    try {
        m_session.IsBorderRequired(false);
    } catch (...) {}

    return S_OK;
}

// ── MF sink writer ────────────────────────────────────────────────────────────

HRESULT CaptureEngine::InitSinkWriter(UINT32 w, UINT32 h) {
    // Keep committed media fragments independently readable if the capture
    // process is interrupted before Finalize(). Electron remuxes the finalized
    // fragmented MP4 to a conventional fast-start MP4 for downstream consumers.
    constexpr UINT64 kFragmentDurationHns = 20'000'000ULL; // 2 seconds

    winrt::com_ptr<IMFAttributes> pAttr;
    HRESULT hr = MFCreateAttributes(pAttr.put(), 5);
    if (FAILED(hr)) return hr;

    hr = pAttr->SetUnknown(MF_SINK_WRITER_D3D_MANAGER, m_dxgiMgr.get());
    if (FAILED(hr)) return hr;
    hr = pAttr->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
    if (FAILED(hr)) return hr;

    // Disable WriteSample back-pressure so the WGC callback thread never blocks.
    // Without this, a slow encoder stalls OnFrameArrived and causes WGC to drop frames.
    // The Finalize timeout below handles the resulting queue drain time.
    hr = pAttr->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING, TRUE);
    if (FAILED(hr)) return hr;

    hr = pAttr->SetGUID(MF_TRANSCODE_CONTAINERTYPE, MFTranscodeContainerType_FMPEG4);
    if (FAILED(hr)) return hr;
    hr = pAttr->SetUINT64(MF_MPEG4SINK_MIN_FRAGMENT_DURATION, kFragmentDurationHns);
    if (FAILED(hr)) return hr;

    hr = MFCreateSinkWriterFromURL(
        m_cfg.outputPath.c_str(), nullptr, pAttr.get(), m_sinkWriter.put());
    if (FAILED(hr)) {
        LogFmt("[CaptureEngine] MFCreateSinkWriterFromURL failed: 0x%08lX\n", hr);
        return hr;
    }

    // ── Video stream ─────────────────────────────────────────────────────────
    winrt::com_ptr<IMFMediaType> pVideoOut;
    MFCreateMediaType(pVideoOut.put());
    pVideoOut->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    pVideoOut->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
    MFSetAttributeSize(pVideoOut.get(), MF_MT_FRAME_SIZE, w, h);
    MFSetAttributeRatio(pVideoOut.get(), MF_MT_FRAME_RATE, m_cfg.fps, 1);
    MFSetAttributeRatio(pVideoOut.get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    pVideoOut->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    pVideoOut->SetUINT32(MF_MT_AVG_BITRATE, ComputeBitrate(w, h, m_cfg.fps));
    pVideoOut->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High);

    hr = m_sinkWriter->AddStream(pVideoOut.get(), &m_videoStream);
    if (FAILED(hr)) {
        LogFmt("[CaptureEngine] AddStream (video) failed: 0x%08lX\n", hr);
        return hr;
    }

    // Input type: BGRA (what WGC produces).
    winrt::com_ptr<IMFMediaType> pVideoIn;
    MFCreateMediaType(pVideoIn.put());
    pVideoIn->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    pVideoIn->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_ARGB32);
    MFSetAttributeSize(pVideoIn.get(), MF_MT_FRAME_SIZE, w, h);
    MFSetAttributeRatio(pVideoIn.get(), MF_MT_FRAME_RATE, m_cfg.fps, 1);
    MFSetAttributeRatio(pVideoIn.get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    pVideoIn->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);

    hr = m_sinkWriter->SetInputMediaType(m_videoStream, pVideoIn.get(), nullptr);
    if (FAILED(hr)) {
        LogFmt("[CaptureEngine] SetInputMediaType (video) failed: 0x%08lX\n", hr);
        return hr;
    }

    // ── Audio stream ─────────────────────────────────────────────────────────
    if (m_pAudioFormat) {
        GUID audioInputSubtype = AudioSubtypeForWaveFormat(m_pAudioFormat);
        if (IsEqualGUID(audioInputSubtype, GUID_NULL)) {
            LogFmt("[CaptureEngine] unsupported WASAPI mix format tag=0x%04X; recording without system audio\n",
                   m_pAudioFormat->wFormatTag);
        } else {
            const UINT32 audioRate = m_pAudioFormat->nSamplesPerSec;
            const UINT32 audioChannels = m_pAudioFormat->nChannels;
            const UINT32 channelMask = AudioChannelMaskForWaveFormat(m_pAudioFormat);
            const UINT32 audioBitrateBytes = ComputeAudioBitrateBytesPerSecond(audioChannels);

            winrt::com_ptr<IMFMediaType> pAudioOut;
            MFCreateMediaType(pAudioOut.put());
            pAudioOut->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
            pAudioOut->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
            pAudioOut->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
            pAudioOut->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, audioRate);
            pAudioOut->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, audioChannels);
            pAudioOut->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, audioBitrateBytes);
            pAudioOut->SetUINT32(MF_MT_AAC_PAYLOAD_TYPE, 0);
            if (channelMask != 0) {
                pAudioOut->SetUINT32(MF_MT_AUDIO_CHANNEL_MASK, channelMask);
            }

            hr = m_sinkWriter->AddStream(pAudioOut.get(), &m_audioStream);
            if (FAILED(hr)) {
                LogFmt("[CaptureEngine] AddStream (audio) failed: 0x%08lX\n", hr);
                return hr;
            }

            winrt::com_ptr<IMFMediaType> pAudioIn;
            MFCreateMediaType(pAudioIn.put());
            pAudioIn->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
            pAudioIn->SetGUID(MF_MT_SUBTYPE, audioInputSubtype);
            pAudioIn->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, m_pAudioFormat->wBitsPerSample);
            pAudioIn->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, audioRate);
            pAudioIn->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, audioChannels);
            pAudioIn->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, m_pAudioFormat->nBlockAlign);
            pAudioIn->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, m_pAudioFormat->nAvgBytesPerSec);
            if (channelMask != 0) {
                pAudioIn->SetUINT32(MF_MT_AUDIO_CHANNEL_MASK, channelMask);
            }

            hr = m_sinkWriter->SetInputMediaType(m_audioStream, pAudioIn.get(), nullptr);
            if (FAILED(hr)) {
                LogFmt("[CaptureEngine] SetInputMediaType (audio) failed: 0x%08lX\n", hr);
                return hr;
            }

            m_hasAudioStream.store(true, std::memory_order_release);
            LogFmt("[CaptureEngine] audio stream: %u Hz, %u channels, %u bits, block=%u\n",
                   audioRate,
                   audioChannels,
                   m_pAudioFormat->wBitsPerSample,
                   m_pAudioFormat->nBlockAlign);
        }
    } else {
        LogFmt("[CaptureEngine] no WASAPI mix format; recording without system audio\n");
    }

    return m_sinkWriter->BeginWriting();
}

// ── WASAPI loopback ───────────────────────────────────────────────────────────

HRESULT CaptureEngine::InitAudio() {
    winrt::com_ptr<IMMDeviceEnumerator> pEnum;
    HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr,
        CLSCTX_ALL, IID_PPV_ARGS(pEnum.put()));
    if (FAILED(hr)) return hr;

    winrt::com_ptr<IMMDevice> pDevice;
    hr = pEnum->GetDefaultAudioEndpoint(eRender, eConsole, pDevice.put());
    if (FAILED(hr)) return hr;

    hr = pDevice->Activate(__uuidof(IAudioClient), CLSCTX_ALL,
        nullptr, m_audioClient.put_void());
    if (FAILED(hr)) return hr;

    // Use device mix format (usually 32-bit float, 48 kHz, 2ch).
    hr = m_audioClient->GetMixFormat(&m_pAudioFormat);
    if (FAILED(hr)) return hr;

    const REFERENCE_TIME buf100ns = 2 * 10'000'000LL; // 200ms buffer
    hr = m_audioClient->Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK,
        buf100ns, 0, m_pAudioFormat, nullptr);
    if (FAILED(hr)) return hr;

    hr = m_audioClient->GetService(
        __uuidof(IAudioCaptureClient), m_captureClient.put_void());
    if (FAILED(hr)) return hr;

    return m_audioClient->Start();
}

void CaptureEngine::AudioCaptureLoop() {
    // Raise thread priority for audio.
    DWORD taskIndex = 0;
    HANDLE hTask = AvSetMmThreadCharacteristics(L"Audio", &taskIndex);
    LONGLONG lastAudioEndPts = 0;

    while (m_audioRunning) {
        UINT32 packetSize = 0;
        if (FAILED(m_captureClient->GetNextPacketSize(&packetSize)) || packetSize == 0) {
            Sleep(5);
            continue;
        }

        BYTE* pData = nullptr;
        UINT32 numFrames = 0;
        DWORD flags = 0;
        UINT64 devPos = 0, qpcPos = 0;

        HRESULT hr = m_captureClient->GetBuffer(
            &pData, &numFrames, &flags, &devPos, &qpcPos);
        if (FAILED(hr) || numFrames == 0) {
            Sleep(5);
            continue;
        }

        if (m_isPaused ||
            !m_sinkWriterReady.load(std::memory_order_acquire) ||
            !m_hasAudioStream.load(std::memory_order_acquire)) {
            m_captureClient->ReleaseBuffer(numFrames);
            continue;
        }

        const bool timestampError = (flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR) != 0;
        const bool discontinuity = (flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0;
        const bool uncertainPacket = timestampError || qpcPos == 0;
        const bool discardUncertainPacket = uncertainPacket &&
            m_discardNextUncertainAudioPacket.exchange(false, std::memory_order_acq_rel);
        const LONGLONG resumeBoundary =
            m_resumeBoundaryHns.load(std::memory_order_acquire);
        if (!uncertainPacket && resumeBoundary != 0 &&
            qpcPos >= static_cast<UINT64>(resumeBoundary)) {
            // A timestamped packet has crossed the resume edge; later uncertain
            // packets no longer need the one-packet conservative fallback.
            m_discardNextUncertainAudioPacket.store(false, std::memory_order_release);
        }
        if (forture::capture::timing::ShouldDiscardAudioPacket(
                qpcPos, uncertainPacket, resumeBoundary, discardUncertainPacket)) {
            // A packet that begins before the latest resume belongs to the paused
            // interval. If WASAPI marks its timestamp unreliable, discard the
            // first uncertain packet after resume rather than risk leaking pause audio.
            m_captureClient->ReleaseBuffer(numFrames);
            continue;
        }
        // WASAPI's packet QPC position is already in 100-ns units and shares
        // the system QPC epoch. Remove the session origin and paused intervals
        // to align audio with video. A valid discontinuity keeps its real time gap.
        LONGLONG packetPts = 0;
        if (!forture::capture::timing::ComputeAudioPacketPts(
                qpcPos, timestampError, m_sessionStartHns,
                m_pauseOffset.load(std::memory_order_acquire),
                lastAudioEndPts, packetPts)) {
            // Discard buffered audio from before the recording-ready edge.
            m_captureClient->ReleaseBuffer(numFrames);
            continue;
        }
        if (timestampError || qpcPos == 0) {
            LogFmt("[CaptureEngine] WASAPI timestamp uncertain; continuing at %.3fs\n",
                   packetPts / 10'000'000.0);
        }
        if (discontinuity) {
            LogFmt("[CaptureEngine] WASAPI data discontinuity at %.3fs\n",
                   packetPts / 10'000'000.0);
        }

        bool isSilent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
        UINT32 bytesPerFrame = m_pAudioFormat->nBlockAlign;
        UINT32 dataBytes = numFrames * bytesPerFrame;

        winrt::com_ptr<IMFMediaBuffer> pBuf;
        BYTE* pDest = nullptr;
        if (SUCCEEDED(MFCreateMemoryBuffer(dataBytes, pBuf.put())) &&
            SUCCEEDED(pBuf->Lock(&pDest, nullptr, nullptr))) {
            if (isSilent) {
                ZeroMemory(pDest, dataBytes);
            } else {
                CopyMemory(pDest, pData, dataBytes);
            }
            pBuf->Unlock();
            pBuf->SetCurrentLength(dataBytes);
        }

        m_captureClient->ReleaseBuffer(numFrames);

        if (!pBuf) continue;

        winrt::com_ptr<IMFSample> pSample;
        MFCreateSample(pSample.put());
        pSample->AddBuffer(pBuf.get());

        // Preserve packet duration independently of its QPC-based start time.
        LONGLONG dur = (LONGLONG)numFrames * 10'000'000LL / m_pAudioFormat->nSamplesPerSec;

        {
            std::lock_guard<std::mutex> lock(m_mfMutex);
            // Pause() serializes its state transition with this lock. Recheck
            // after acquiring it: a packet prepared just before pause must not
            // be written into the paused interval while waiting for the lock.
            if (m_hasAudioStream.load(std::memory_order_acquire) &&
                forture::capture::timing::ShouldWriteSample(
                    static_cast<bool>(m_sinkWriter),
                    m_isPaused.load(std::memory_order_acquire),
                    m_stopping.load(std::memory_order_acquire))) {
                pSample->SetSampleTime(packetPts);
                pSample->SetSampleDuration(dur);
                hr = m_sinkWriter->WriteSample(m_audioStream, pSample.get());
                if (SUCCEEDED(hr)) {
                    lastAudioEndPts = packetPts + dur;
                } else {
                    LogFmt("[CaptureEngine] WriteSample(audio) failed: 0x%08lX\n", hr);
                }
            }
        }
    }

    if (hTask) AvRevertMmThreadCharacteristics(hTask);
}

// ── Frame arrived callback ────────────────────────────────────────────────────

void CaptureEngine::OnFrameArrived(
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool const& pool,
    winrt::Windows::Foundation::IInspectable const&) {

    if (m_stopping) return;

    // Drain the frame if the sink writer isn't ready yet (MF init still in progress)
    // or if paused — always consume to keep the WGC queue from backing up.
    if (!m_sinkWriterReady.load(std::memory_order_acquire) || m_isPaused) {
        pool.TryGetNextFrame();
        return;
    }

    auto frame = pool.TryGetNextFrame();
    if (!frame) return;

    winrt::com_ptr<ID3D11Texture2D> frameTex;
    try {
        auto surface = frame.Surface();
        auto srcTex  = GetTextureFromSurface(surface);

        if (m_copyTexPool.empty()) {
            LogFmt("[CaptureEngine] copy texture pool is empty\n");
            return;
        }

        // Use a small texture ring. MFCreateDXGISurfaceBuffer wraps the texture,
        // so a single shared texture can be overwritten while the encoder still
        // reads it; allocating a brand-new texture per frame is too expensive
        // during mic/camera recordings.
        const std::size_t textureIndex = m_copyTexIndex;
        frameTex.copy_from(m_copyTexPool[textureIndex].get());
        m_copyTexIndex = (m_copyTexIndex + 1) % m_copyTexPool.size();

        // Copy to a texture with bind flags the H.264 hardware MFT can read.
        D3D11_TEXTURE2D_DESC srcDesc{};
        srcTex->GetDesc(&srcDesc);
        UINT copyW = std::min(srcDesc.Width,  m_captureW);
        UINT copyH = std::min(srcDesc.Height, m_captureH);
        D3D11_BOX box{ 0, 0, 0, copyW, copyH, 1 };
        m_d3dCtx->CopySubresourceRegion(
            frameTex.get(), 0, 0, 0, 0, srcTex.get(), 0, &box);

        if (m_cfg.HasPrivacyMask()) {
            if (textureIndex >= m_copyRtvPool.size()) {
                LogFmt("[CaptureEngine] privacy mask render target is missing\n");
                return;
            }
            HRESULT maskHr = ApplyPrivacyMask(frameTex.get(), m_copyRtvPool[textureIndex].get());
            if (FAILED(maskHr)) {
                LogFmt("[CaptureEngine] privacy mask failed: 0x%08lX\n", maskHr);
                return;
            }
        }

        HRESULT hr = WaitForGpuWork(m_d3dDevice.get(), m_d3dCtx.get());
        if (FAILED(hr)) {
            LogFmt("[CaptureEngine] wait for frame copy failed: 0x%08lX\n", hr);
            return;
        }
    } catch (winrt::hresult_error const& e) {
        LogFmt("[CaptureEngine] frame copy failed: 0x%08lX %ls\n",
               static_cast<HRESULT>(e.code()), e.message().c_str());
        return;
    } catch (...) {
        LogFmt("[CaptureEngine] frame copy failed: unknown exception\n");
        return;
    }

    if (!m_sessionStarted) {
        QueryPerformanceCounter(&m_sessionStart);
        m_sessionStartHns = forture::capture::timing::QpcTicksToHns(
            static_cast<UINT64>(m_sessionStart.QuadPart), m_perfFreq.QuadPart);
        m_sessionStarted = true;
    }

    // Create MF sample from the copy texture via DXGI surface buffer.
    winrt::com_ptr<IMFMediaBuffer> pBuf;
    HRESULT hr = MFCreateDXGISurfaceBuffer(
        __uuidof(ID3D11Texture2D), frameTex.get(), 0, FALSE, pBuf.put());
    if (FAILED(hr)) return;

    hr = SetDxgiBufferCurrentLength(pBuf.get());
    if (FAILED(hr)) return;

    winrt::com_ptr<IMFSample> pSample;
    MFCreateSample(pSample.put());
    pSample->AddBuffer(pBuf.get());

    {
        std::lock_guard<std::mutex> lock(m_mfMutex);
        if (forture::capture::timing::ShouldWriteSample(
                static_cast<bool>(m_sinkWriter),
                m_isPaused.load(std::memory_order_acquire),
                m_stopping.load(std::memory_order_acquire))) {
            // Recheck pause after acquiring m_mfMutex: Pause() uses this same
            // lock, so a callback that raced the pause edge cannot write late.
            // Use the shared monotonic session clock rather than frame-count PTS.
            // WGC can drop callbacks under load; frame-count timing would then
            // compress video time while audio continues, causing A/V drift.
            // NowHns() also removes paused intervals, matching the audio sample clock.
            LONGLONG dur = 10'000'000LL / m_cfg.fps;
            LONGLONG pts = forture::capture::timing::ComputeVideoSamplePts(
                NowHns(), m_lastVideoPts, dur);
            pSample->SetSampleTime(pts);
            pSample->SetSampleDuration(dur);

            hr = m_sinkWriter->WriteSample(m_videoStream, pSample.get());
            if (SUCCEEDED(hr)) {
                m_lastVideoPts = pts;
                m_framesWritten++;

                if (m_framesWritten % 60 == 0) {
                    LogFmt("[CaptureEngine] %llu frames written\n", m_framesWritten);
                }
            } else {
                LogFmt("[CaptureEngine] WriteSample(video) failed: 0x%08lX\n", hr);
            }
        }
    }
}

// ── Public API ────────────────────────────────────────────────────────────────

void CaptureEngine::Start(std::function<void(bool)> completion) {
    HRESULT hr = InitD3D();
    if (FAILED(hr)) { completion(false); return; }

    hr = BuildCaptureItem(m_item);
    if (FAILED(hr)) { completion(false); return; }

    hr = ResolveExcludedWindows();
    if (FAILED(hr)) { completion(false); return; }

    hr = SetupFramePool(m_item);
    if (FAILED(hr)) { completion(false); return; }

    // Start audio (best-effort — some machines have no audio device).
    if (FAILED(InitAudio())) {
        LogFmt("[CaptureEngine] audio init failed; recording without system audio\n");
    } else {
        m_audioRunning = true;
        m_audioThread = std::thread(&CaptureEngine::AudioCaptureLoop, this);
    }

    // Start WGC immediately. Frames are dropped in OnFrameArrived until
    // m_sinkWriterReady is set. "Recording started" is emitted only after the
    // encoder is ready so recordingStartTime in Electron matches PTS=0.
    m_session.StartCapture();
    LogFmt("[CaptureEngine] WGC started (%ux%u @ %dfps), waiting for MF init\n",
           m_captureW, m_captureH, m_cfg.fps);
    completion(true);

    // MFCreateSinkWriterFromURL blocks 2–5 s on Windows. Run on a background
    // thread so the process doesn't stall while waiting. "Recording started" is
    // emitted here (not before) so Electron's recordingStartTime and the camera
    // recorder both start after the encoder is ready — preventing a phantom
    // timeline gap and keeping camera PTS in sync with the screen video.
    m_initThread = std::thread([this]() {
        HRESULT initHr = InitSinkWriter(m_captureW, m_captureH);
        if (SUCCEEDED(initHr)) {
            bool announceReady = false;
            {
                // Serialize the ready transition with Stop() so shutdown cannot
                // slip between the stop check and publishing the ready signal.
                std::lock_guard<std::mutex> lock(m_mfMutex);
                if (!m_stopping.load(std::memory_order_acquire)) {
                    // Establish the session clock before any frame or audio write
                    // can call NowHns(). Publish it before the ready flag.
                    QueryPerformanceCounter(&m_sessionStart);
                    m_sessionStartHns = forture::capture::timing::QpcTicksToHns(
                        static_cast<UINT64>(m_sessionStart.QuadPart), m_perfFreq.QuadPart);
                    m_sessionStarted.store(true, std::memory_order_relaxed);
                    m_sinkWriterReady.store(true, std::memory_order_release);
                    announceReady = true;
                }
            }

            if (!announceReady) {
                LogFmt("[CaptureEngine] sink writer initialized during shutdown; skipping recording-ready signal\n");
                return;
            }

            LogFmt("[CaptureEngine] sink writer ready — recording frames\n");
            // Signal Electron now that the encoder is ready.
            fprintf(stderr, "Recording started\n");
            fflush(stderr);
        } else {
            LogFmt("[CaptureEngine] InitSinkWriter failed: 0x%08lX\n", initHr);
            m_stopping = true;
        }
    });
}

void CaptureEngine::Stop(std::function<void()> completion) {
    {
        // Serialize the stop transition with MF initialization and all active
        // sample writes. Once this lock is released, no new write can begin.
        std::lock_guard<std::mutex> lock(m_mfMutex);
        m_stopping.store(true, std::memory_order_release);
    }

    // Wait for background MF init to finish before we touch the sink writer.
    if (m_initThread.joinable()) m_initThread.join();

    // Stop audio thread.
    m_audioRunning = false;
    if (m_audioThread.joinable()) m_audioThread.join();
    if (m_audioClient) m_audioClient->Stop();

    // Unregister the frame callback so no new frames arrive during finalize.
    if (m_session) {
        m_framePool.FrameArrived(m_frameToken);
    }

    // Run Finalize on a background thread with a watchdog.
    //
    // MF_SINK_WRITER_DISABLE_THROTTLING lets WriteSample accept frames without
    // back-pressure, so the hardware encoder can accumulate a large internal
    // queue during long recordings. Finalize() must drain that queue before it
    // can write the moov atom, which can take tens of seconds. Running it on
    // a separate thread lets us time-box the wait and exit cleanly rather than
    // blocking the parent process indefinitely.
    bool finalizeOk = false;
    winrt::com_ptr<IMFSinkWriter> sw;
    std::uint64_t framesToFinalize = 0;
    bool writerReady = false;

    // Quiesce any frame callback that entered WriteSample before m_stopping
    // was set, then detach the writer while holding the same mutex used by
    // both audio and video writes. Event removal prevents future callbacks;
    // this lock is the barrier for a callback already in flight.
    {
        std::lock_guard<std::mutex> lock(m_mfMutex);
        framesToFinalize = m_framesWritten;
        writerReady = m_sinkWriterReady.load(std::memory_order_acquire);
        if (m_sinkWriter) {
            if (writerReady) {
                sw.copy_from(m_sinkWriter.get());
            }
            // A partially configured sink writer (InitSinkWriter failed before
            // BeginWriting) must be released, not finalized as a valid session.
            m_sinkWriter = nullptr;
        }
    }

    if (sw) {
        LogFmt("[CaptureEngine] finalizing — written=%llu frames\n", framesToFinalize);

        // The writer is now exclusively owned by the finalize thread.
        std::atomic<int> state{0}; // 0=running, 1=ok, 2=failed

        std::thread finalizeThread([sw, &state]() {
            HRESULT hr = sw->Finalize();
            state.store(SUCCEEDED(hr) ? 1 : 2, std::memory_order_release);
            if (FAILED(hr)) {
                LogFmt("[CaptureEngine] Finalize failed: 0x%08lX\n", hr);
            } else {
                LogFmt("[CaptureEngine] Finalize completed\n");
            }
        });

        // A long recording can have many seconds of frames still to encode: giving up
        // early cuts its end off. FortureCapture's parent waits a little longer than this.
        constexpr DWORD kTimeoutMs = 300000;
        constexpr DWORD kPollMs    = 100;
        for (DWORD elapsed = 0; elapsed < kTimeoutMs; elapsed += kPollMs) {
            if (state.load(std::memory_order_acquire) != 0) break;
            Sleep(kPollMs);
            if (elapsed > 0 && elapsed % 2000 == 0) {
                LogFmt("[CaptureEngine] still finalizing... %lus elapsed\n",
                       (unsigned long)(elapsed / 1000));
            }
        }

        if (state.load(std::memory_order_acquire) != 0) {
            finalizeThread.join();
            finalizeOk = (state.load() == 1);
        } else {
            LogFmt("[CaptureEngine] Finalize timed out after %lus — file will be incomplete\n",
                   (unsigned long)(kTimeoutMs / 1000));
            finalizeThread.detach();
            // Exit immediately via _Exit so we don't run destructors that could
            // race with the still-running finalizeThread.
            std::_Exit(1);
        }
    } else if (m_sinkWriter) {
        m_sinkWriter = nullptr;
    }

    // Close WGC session and frame pool.
    if (m_session) {
        m_session.Close();
        m_framePool.Close();
    }

    if (completion) completion();

    // Exit non-zero when Finalize completed but returned an error (file may be
    // unreadable), so the parent process can trigger recovery logic.
    if (!finalizeOk && m_framesWritten > 0) {
        std::_Exit(1);
    }
}

void CaptureEngine::Pause() {
    {
        // Serialize the pause edge with both audio and video WriteSample calls.
        // This prevents a sample prepared before the edge from being committed
        // after the UI has already reported the recording as paused.
        std::lock_guard<std::mutex> lock(m_mfMutex);
        if (m_isPaused.load(std::memory_order_acquire)) return;
        m_pauseStart = NowHns() + m_pauseOffset.load(std::memory_order_acquire); // absolute session time
        m_isPaused.store(true, std::memory_order_release);
    }
    LogFmt("[CaptureEngine] paused\n");
}

void CaptureEngine::Resume() {
    LONGLONG totalPause = 0;
    {
        // Match Pause() and sample writes so no media sample can cross a
        // partially-published pause/resume transition.
        std::lock_guard<std::mutex> lock(m_mfMutex);
        if (!m_isPaused.load(std::memory_order_acquire)) return;
        LARGE_INTEGER li;
        QueryPerformanceCounter(&li);
        const LONGLONG now = forture::capture::timing::QpcElapsedHns(
            static_cast<UINT64>(li.QuadPart),
            static_cast<UINT64>(m_sessionStart.QuadPart),
            m_perfFreq.QuadPart);
        // Publish the absolute resume edge before clearing the paused flag so
        // the audio thread can reject packets captured during the paused interval.
        m_resumeBoundaryHns.store(
            forture::capture::timing::QpcTicksToHns(static_cast<UINT64>(li.QuadPart), m_perfFreq.QuadPart),
            std::memory_order_release);
        m_discardNextUncertainAudioPacket.store(true, std::memory_order_release);
        const LONGLONG pauseDuration = now - m_pauseStart;
        totalPause = m_pauseOffset.fetch_add(pauseDuration, std::memory_order_acq_rel) + pauseDuration;
        m_isPaused.store(false, std::memory_order_release);
    }
    LogFmt("[CaptureEngine] resumed (pauseOffset=%.3fs)\n",
           totalPause / 10'000'000.0);
}
