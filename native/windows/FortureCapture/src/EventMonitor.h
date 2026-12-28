#pragma once
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>

class EventMonitor {
public:
    EventMonitor();
    ~EventMonitor();

    void Start();
    void Stop();
    void Pause();
    void Resume();

private:
    static LRESULT CALLBACK MouseProc(int nCode, WPARAM wParam, LPARAM lParam);
    static LRESULT CALLBACK KeyboardProc(int nCode, WPARAM wParam, LPARAM lParam);
    static VOID   CALLBACK CursorTimerProc(HWND, UINT, UINT_PTR, DWORD);

    void HandleMouse(WPARAM wParam, MSLLHOOKSTRUCT* ms);
    void HandleKeyboard(WPARAM wParam, KBDLLHOOKSTRUCT* kb);
    void PollCursor();
    void EmitEvent(const char* json);
    void EmitMove(double x, double y, int64_t ts);
    void FlushMove();
    void HookLoop();
    void WriteLoop();

    // Every mouse move on the PC waits for the hook to return, so the hooks get a thread of
    // their own and hand events to a writer: a slow reader must never slow the pointer down.
    std::thread m_hookThread;
    std::thread m_writeThread;
    DWORD m_hookThreadId = 0;
    std::mutex m_queueMutex;
    std::condition_variable m_queueReady;
    std::string m_queue;
    bool m_closing = false;

    // Hook thread only: moves are thinned out, and the last one is kept for the cursor timer.
    std::chrono::steady_clock::time_point m_lastMoveAt{};
    bool m_movePending = false;
    double m_pendingX = 0;
    double m_pendingY = 0;
    int64_t m_pendingTs = 0;

    std::atomic<bool> m_isPaused{ false };

    // Cursor state
    HCURSOR m_lastCursor  = nullptr;
    const char* m_lastCursorType = "default";

    // Statistics
    uint64_t m_moveCount   = 0;
    uint64_t m_downCount   = 0;
    uint64_t m_upCount     = 0;
    uint64_t m_scrollCount = 0;
    uint64_t m_keyDownCount = 0;
    uint64_t m_keyUpCount  = 0;

    // Thread-local pointer for static hook callbacks.
    static EventMonitor* s_instance;
};
