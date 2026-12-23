// Claims Win+Shift+R for Forture. Windows reserves it for Snipping Tool, so it cannot be
// registered; a low-level hook sees it first. Every other key passes through untouched.
// Prints "record" per press and exits when the parent closes stdin.
#include <windows.h>
#include <cstdio>
#include <thread>

namespace {
bool swallowed = false;

bool down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

LRESULT CALLBACK onKey(int code, WPARAM message, LPARAM data) {
    const auto* key = reinterpret_cast<const KBDLLHOOKSTRUCT*>(data);
    if (code == HC_ACTION && key->vkCode == 'R') {
        const bool pressed = message == WM_KEYDOWN || message == WM_SYSKEYDOWN;
        if (pressed && (swallowed || ((down(VK_LWIN) || down(VK_RWIN)) && down(VK_SHIFT) &&
                                      !down(VK_CONTROL) && !down(VK_MENU)))) {
            if (!swallowed) {
                swallowed = true;
                std::puts("record");
                std::fflush(stdout);
                // Otherwise letting go of Win looks like a lone tap and opens Start.
                INPUT filler[2] = {};
                filler[0].type = filler[1].type = INPUT_KEYBOARD;
                filler[0].ki.wVk = filler[1].ki.wVk = 0xE8;
                filler[1].ki.dwFlags = KEYEVENTF_KEYUP;
                SendInput(2, filler, sizeof(INPUT));
            }
            return 1;
        }
        if (!pressed && swallowed) {
            swallowed = false;
            return 1;
        }
    }
    return CallNextHookEx(nullptr, code, message, data);
}
}  // namespace

int main() {
    const DWORD mainThread = GetCurrentThreadId();
    MSG msg;
    PeekMessageW(&msg, nullptr, WM_USER, WM_USER, PM_NOREMOVE);
    const HHOOK hook = SetWindowsHookExW(WH_KEYBOARD_LL, onKey, GetModuleHandleW(nullptr), 0);
    if (!hook) {
        return 1;
    }
    std::thread([mainThread] {
        while (std::getchar() != EOF) {
        }
        PostThreadMessageW(mainThread, WM_QUIT, 0, 0);
    }).detach();
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    }
    UnhookWindowsHookEx(hook);
    return 0;
}
