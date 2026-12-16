cmake_minimum_required(VERSION 3.20)
project(DuneImperialOverlay LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(DuneImperialOverlay SHARED
    third_party/imgui/imgui.cpp
    third_party/imgui/imgui_draw.cpp
    third_party/imgui/imgui_tables.cpp
    third_party/imgui/imgui_widgets.cpp
    third_party/imgui/backends/imgui_impl_win32.cpp
    third_party/imgui/backends/imgui_impl_dx11.cpp
    src/bridge.cpp
    src/dune_theme.cpp
    src/overlay_ui.cpp
    src/main_dll.cpp
)

set_target_properties(DuneImperialOverlay PROPERTIES PREFIX "")

target_compile_definitions(DuneImperialOverlay PRIVATE
    UNICODE _UNICODE NOMINMAX _WIN32_WINNT=0x0A00
)

target_include_directories(DuneImperialOverlay PRIVATE
    third_party/imgui
    third_party/imgui/backends
    src
)

target_link_options(DuneImperialOverlay PRIVATE
    -s -static-libgcc -static-libstdc++ -static
)

target_link_libraries(DuneImperialOverlay PRIVATE
    d3d11 d3dcompiler dxgi dcomp dwmapi user32 gdi32 imm32
)

add_executable(preview_host src/preview_host.cpp)
target_link_options(preview_host PRIVATE -static-libgcc -static-libstdc++)
