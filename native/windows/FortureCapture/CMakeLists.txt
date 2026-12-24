cmake_minimum_required(VERSION 3.20)
project(FortureCapture LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# ── Windows SDK version (min Win10 1803 for WGC) ──────────────────────────────
if(NOT CMAKE_SYSTEM_VERSION)
  set(CMAKE_SYSTEM_VERSION "10.0.19041.0")
endif()

add_executable(FortureCapture
    src/main.cpp
    src/CaptureEngine.cpp
    src/EventMonitor.cpp
)

# ── Win+Shift+R helper ────────────────────────────────────────────────────────
add_executable(FortureHotkey src/HotkeyHook.cpp)
target_link_libraries(FortureHotkey PRIVATE user32.lib)
set_target_properties(FortureHotkey PROPERTIES
    MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>"
    RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_SOURCE_DIR}/../../bin/win32-x64"
    RUNTIME_OUTPUT_DIRECTORY_DEBUG "${CMAKE_SOURCE_DIR}/../../bin/win32-x64")

# ── C++/WinRT headers ─────────────────────────────────────────────────────────
# The Windows SDK ships C++/WinRT projections under Include\<sdk>\cppwinrt.
# CMake's find_package doesn't cover this; we set it via compile options.
target_compile_options(FortureCapture PRIVATE
    /W3
    /WX-
    /permissive-
    /DUNICODE
    /D_UNICODE
    /DWINVER=0x0A00
    /D_WIN32_WINNT=0x0A00
    /DNTDDI_VERSION=0x0A000005  # Win10 1803
    /utf-8
)

target_link_libraries(FortureCapture PRIVATE
    d3d11.lib
    dxgi.lib
    mf.lib
    mfuuid.lib
    mfplat.lib
    mfreadwrite.lib
    ole32.lib
    oleaut32.lib
    runtimeobject.lib   # WinRT activation
    avrt.lib            # MMCSS (audio thread priority)
    ksuser.lib
    windowsapp.lib
)

# ── Static CRT (no VC++ Redist dependency) ────────────────────────────────────
set_property(TARGET FortureCapture PROPERTY
    MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

# ── Output directly into native/bin/win32-x64 ─────────────────────────────────
set_target_properties(FortureCapture PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY_RELEASE
        "${CMAKE_SOURCE_DIR}/../../bin/win32-x64"
    RUNTIME_OUTPUT_DIRECTORY_DEBUG
        "${CMAKE_SOURCE_DIR}/../../bin/win32-x64"
)

include(CTest)
if(BUILD_TESTING)
  add_executable(CaptureTimingTests tests/CaptureTimingTests.cpp)
  add_test(NAME CaptureTimingTests COMMAND CaptureTimingTests)

  if(WIN32)
    add_executable(FragmentedMp4CrashProbe tests/FragmentedMp4CrashProbe.cpp)
    target_link_libraries(FragmentedMp4CrashProbe PRIVATE
      mf.lib
      mfuuid.lib
      mfplat.lib
      mfreadwrite.lib
      ole32.lib
    )
    add_test(NAME FragmentedMp4ForcedCrash COMMAND FragmentedMp4CrashProbe)
    set_tests_properties(FragmentedMp4ForcedCrash PROPERTIES TIMEOUT 90)
  endif()
endif()
