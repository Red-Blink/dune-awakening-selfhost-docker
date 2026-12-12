#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <windowsx.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <dcomp.h>

#ifndef WS_EX_NOREDIRECTIONBITMAP
#define WS_EX_NOREDIRECTIONBITMAP 0x00200000L
#endif

#include "imgui.h"
#include "imgui_impl_win32.h"
#include "imgui_impl_dx11.h"

#include "bridge.h"
#include "dune_theme.h"
#include "overlay_ui.h"

#include <atomic>
#include <mutex>
#include <vector>
#include <string>
#include <algorithm>
#include <cstdio>

extern IMGUI_IMPL_API LRESULT ImGui_ImplWin32_WndProcHandler(HWND hWnd, UINT msg, WPARAM wParam, LPARAM lParam);

namespace {

constexpr UINT WM_DUNE_OVERLAY_STATE = WM_APP + 101;

enum class InputEvType {
    MousePos,
    MouseBtn,
    MouseWheel,
    Key,
    Char,
    ModFlags
};

struct QueuedInputEv {
    InputEvType type;
    float f1 = 0.0f;
    float f2 = 0.0f;
    int   i1 = 0;
    bool  b1 = false;
    unsigned int u1 = 0;
};

HMODULE g_hModule = nullptr;
std::atomic<bool> g_Started{false};
std::atomic<bool> g_StopRequested{false};
std::atomic<bool> g_PreviewMode{false};
HANDLE g_Thread = nullptr;

HWND g_OverlayHwnd = nullptr;
HWND g_GameHwnd = nullptr;
WNDPROC g_OrigGameWndProc = nullptr;
std::atomic<bool> g_HookActive{false};
bool g_AppliedOpenState = false;
bool g_WindowShown = false;
unsigned long long g_LastOpenTick = 0;
int  g_Width = 1280;
int  g_Height = 720;

// Saved game-thread cursor / clip state (only touched on g_GameHwnd's thread!)
int  g_ShowCursorDelta = 0;
bool g_HadSavedClip = false;
RECT g_SavedClip{};
HCURSOR g_ArrowCursor = nullptr;
std::atomic<unsigned long long> g_WmInputPassCount{0};
std::atomic<unsigned long long> g_WmMouseMovePassCount{0};

static void WriteMouseDiag(const char* phase, HWND hWnd) {
    char tempPath[MAX_PATH] = {};
    DWORD len = GetTempPathA(MAX_PATH, tempPath);
    std::string path = (len > 0 && len < MAX_PATH)
        ? (std::string(tempPath) + "DuneImperialGM\\mouse_diag.txt")
        : "C:\\Windows\\Temp\\DuneImperialGM\\mouse_diag.txt";

    RECT clip{};
    BOOL hasClip = GetClipCursor(&clip);
    POINT pt{};
    GetCursorPos(&pt);
    CURSORINFO ci{};
    ci.cbSize = sizeof(ci);
    GetCursorInfo(&ci);

    UINT numRaw = 0;
    GetRegisteredRawInputDevices(nullptr, &numRaw, sizeof(RAWINPUTDEVICE));
    std::vector<RAWINPUTDEVICE> rids(numRaw);
    if (numRaw > 0) {
        GetRegisteredRawInputDevices(rids.data(), &numRaw, sizeof(RAWINPUTDEVICE));
    }
    int mouseRawCount = 0;
    DWORD mouseRawFlags = 0;
    for (const auto& d : rids) {
        if (d.usUsagePage == 1 && d.usUsage == 2) {
            mouseRawCount++;
            mouseRawFlags = d.dwFlags;
        }
    }

    FILE* f = std::fopen(path.c_str(), "a");
    if (f) {
        std::fprintf(f,
            "[%llu] %s hwnd=0x%p fg=0x%p cap=0x%p clip=%d(%ld,%ld-%ld,%ld) cur=(%ld,%ld) cflags=%lu rawMouse=%d(0x%lx) passIn=%llu passMove=%llu\n",
            (unsigned long long)GetTickCount64(), phase, (void*)hWnd, (void*)GetForegroundWindow(), (void*)GetCapture(),
            (int)hasClip, clip.left, clip.top, clip.right, clip.bottom,
            pt.x, pt.y, (unsigned long)ci.flags, mouseRawCount, (unsigned long)mouseRawFlags,
            (unsigned long long)g_WmInputPassCount.load(), (unsigned long long)g_WmMouseMovePassCount.load());
        std::fclose(f);
    }
}

// Thread-safe input queue from GameHookWndProc (Game Thread) -> OverlayThreadProc (Render Thread)
std::mutex g_InputMutex;
std::vector<QueuedInputEv> g_InputQueue;

ID3D11Device*            g_Device = nullptr;
ID3D11DeviceContext*     g_Context = nullptr;
IDXGISwapChain1*         g_SwapChain = nullptr;
ID3D11RenderTargetView*  g_RTV = nullptr;
IDCompositionDevice*     g_DCompDevice = nullptr;
IDCompositionTarget*     g_DCompTarget = nullptr;
IDCompositionVisual*     g_DCompVisual = nullptr;

static ImGuiKey MapVirtualKeyToImGuiKey(WPARAM vk) {
    switch (vk) {
        case VK_TAB: return ImGuiKey_Tab;
        case VK_LEFT: return ImGuiKey_LeftArrow;
        case VK_RIGHT: return ImGuiKey_RightArrow;
        case VK_UP: return ImGuiKey_UpArrow;
        case VK_DOWN: return ImGuiKey_DownArrow;
        case VK_PRIOR: return ImGuiKey_PageUp;
        case VK_NEXT: return ImGuiKey_PageDown;
        case VK_HOME: return ImGuiKey_Home;
        case VK_END: return ImGuiKey_End;
        case VK_INSERT: return ImGuiKey_Insert;
        case VK_DELETE: return ImGuiKey_Delete;
        case VK_BACK: return ImGuiKey_Backspace;
        case VK_SPACE: return ImGuiKey_Space;
        case VK_RETURN: return ImGuiKey_Enter;
        case VK_ESCAPE: return ImGuiKey_Escape;
        case VK_OEM_7: return ImGuiKey_Apostrophe;
        case VK_OEM_COMMA: return ImGuiKey_Comma;
        case VK_OEM_MINUS: return ImGuiKey_Minus;
        case VK_OEM_PERIOD: return ImGuiKey_Period;
        case VK_OEM_2: return ImGuiKey_Slash;
        case VK_OEM_1: return ImGuiKey_Semicolon;
        case VK_OEM_PLUS: return ImGuiKey_Equal;
        case VK_OEM_4: return ImGuiKey_LeftBracket;
        case VK_OEM_5: return ImGuiKey_Backslash;
        case VK_OEM_6: return ImGuiKey_RightBracket;
        case VK_OEM_3: return ImGuiKey_GraveAccent;
        case VK_SHIFT: return ImGuiKey_LeftShift;
        case VK_CONTROL: return ImGuiKey_LeftCtrl;
        case VK_MENU: return ImGuiKey_LeftAlt;
        case '0': return ImGuiKey_0; case '1': return ImGuiKey_1; case '2': return ImGuiKey_2;
        case '3': return ImGuiKey_3; case '4': return ImGuiKey_4; case '5': return ImGuiKey_5;
        case '6': return ImGuiKey_6; case '7': return ImGuiKey_7; case '8': return ImGuiKey_8;
        case '9': return ImGuiKey_9;
        case 'A': return ImGuiKey_A; case 'B': return ImGuiKey_B; case 'C': return ImGuiKey_C;
        case 'D': return ImGuiKey_D; case 'E': return ImGuiKey_E; case 'F': return ImGuiKey_F;
        case 'G': return ImGuiKey_G; case 'H': return ImGuiKey_H; case 'I': return ImGuiKey_I;
        case 'J': return ImGuiKey_J; case 'K': return ImGuiKey_K; case 'L': return ImGuiKey_L;
        case 'M': return ImGuiKey_M; case 'N': return ImGuiKey_N; case 'O': return ImGuiKey_O;
        case 'P': return ImGuiKey_P; case 'Q': return ImGuiKey_Q; case 'R': return ImGuiKey_R;
        case 'S': return ImGuiKey_S; case 'T': return ImGuiKey_T; case 'U': return ImGuiKey_U;
        case 'V': return ImGuiKey_V; case 'W': return ImGuiKey_W; case 'X': return ImGuiKey_X;
        case 'Y': return ImGuiKey_Y; case 'Z': return ImGuiKey_Z;
        case VK_NUMPAD0: return ImGuiKey_Keypad0; case VK_NUMPAD1: return ImGuiKey_Keypad1;
        case VK_NUMPAD2: return ImGuiKey_Keypad2; case VK_NUMPAD3: return ImGuiKey_Keypad3;
        case VK_NUMPAD4: return ImGuiKey_Keypad4; case VK_NUMPAD5: return ImGuiKey_Keypad5;
        case VK_NUMPAD6: return ImGuiKey_Keypad6; case VK_NUMPAD7: return ImGuiKey_Keypad7;
        case VK_NUMPAD8: return ImGuiKey_Keypad8; case VK_NUMPAD9: return ImGuiKey_Keypad9;
        case VK_DECIMAL: return ImGuiKey_KeypadDecimal;
        case VK_DIVIDE: return ImGuiKey_KeypadDivide;
        case VK_MULTIPLY: return ImGuiKey_KeypadMultiply;
        case VK_SUBTRACT: return ImGuiKey_KeypadSubtract;
        case VK_ADD: return ImGuiKey_KeypadAdd;
        default: return ImGuiKey_None;
    }
}

static void PushInputEv(const QueuedInputEv& ev) {
    std::lock_guard<std::mutex> lock(g_InputMutex);
    if (g_InputQueue.size() < 2048) {
        g_InputQueue.push_back(ev);
    }
}

// Executed ON g_GameHwnd's UI thread — saves/restores Dune's exact cursor & clip state without ever losing WM_ACTIVATE!
static void ApplyHookStateOnGameThread(HWND hWnd, bool open) {
    if (open) {
        if (!g_HookActive.load()) {
            WriteMouseDiag("BEFORE_OPEN", hWnd);
            g_LastOpenTick = GetTickCount64();
            g_HadSavedClip = (GetClipCursor(&g_SavedClip) != 0);

            // Allow cursor to move freely across the entire game window while overlay is open
            RECT rc{};
            if (GetClientRect(hWnd, &rc)) {
                POINT tl{ rc.left, rc.top };
                POINT br{ rc.right, rc.bottom };
                ClientToScreen(hWnd, &tl);
                ClientToScreen(hWnd, &br);
                RECT screenRc{ tl.x, tl.y, br.x, br.y };
                ClipCursor(&screenRc);
            }

            // Show OS arrow cursor (record exact ShowCursor call count so we undo it 1:1!)
            g_ShowCursorDelta = 0;
            CURSORINFO ci{};
            ci.cbSize = sizeof(ci);
            if (!GetCursorInfo(&ci) || !(ci.flags & CURSOR_SHOWING)) {
                int cnt = -1;
                while (cnt < 0 && g_ShowCursorDelta < 16) {
                    cnt = ShowCursor(TRUE);
                    g_ShowCursorDelta++;
                }
            }
            if (!g_ArrowCursor) g_ArrowCursor = LoadCursorW(nullptr, IDC_ARROW);
            SetCursor(g_ArrowCursor);

            // Push initial cursor position immediately
            POINT pt{};
            if (GetCursorPos(&pt) && ScreenToClient(hWnd, &pt)) {
                QueuedInputEv ev{};
                ev.type = InputEvType::MousePos;
                ev.f1 = (float)pt.x;
                ev.f2 = (float)pt.y;
                PushInputEv(ev);
            }

            g_HookActive.store(true);
            WriteMouseDiag("AFTER_OPEN", hWnd);
        }
    } else {
        if (g_HookActive.load()) {
            g_HookActive.store(false);

            // Restore exact ShowCursor display count
            while (g_ShowCursorDelta > 0) {
                ShowCursor(FALSE);
                g_ShowCursorDelta--;
            }

            // Re-center OS cursor inside game client area before restoring clip so it never sits pinned at an edge
            RECT rc{};
            if (GetClientRect(hWnd, &rc)) {
                POINT mid{ (rc.left + rc.right) / 2, (rc.top + rc.bottom) / 2 };
                ClientToScreen(hWnd, &mid);
                SetCursorPos(mid.x, mid.y);
            }

            // Restore exact ClipCursor rect that Dune had before F8 opened
            if (g_HadSavedClip) {
                ClipCursor(&g_SavedClip);
            } else {
                ClipCursor(nullptr);
            }
            SetCursor(nullptr);

            // Clear any held ImGui mouse buttons
            for (int b = 0; b < 3; ++b) {
                QueuedInputEv ev{};
                ev.type = InputEvType::MouseBtn;
                ev.i1 = b;
                ev.b1 = false;
                PushInputEv(ev);
            }
            WriteMouseDiag("AFTER_CLOSE", hWnd);
        }
    }
}

// Subclassed WndProc on Dune's UnrealWindow:
// - When overlay is CLOSED: passes 100% of every message untouched straight to Dune!
// - When overlay is OPEN: swallows WM_INPUT (via DefWindowProcW for kernel cleanup!) + mouse + keyboard
//   so Dune never spins/shoots, and feeds ImGui via the thread-safe queue without losing WM_ACTIVATE!
static LRESULT CALLBACK GameHookWndProc(HWND hWnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    if (msg == WM_DUNE_OVERLAY_STATE) {
        ApplyHookStateOnGameThread(hWnd, wParam != 0);
        return 0;
    }

    if (!g_HookActive.load()) {
        if (msg == WM_INPUT) g_WmInputPassCount.fetch_add(1, std::memory_order_relaxed);
        else if (msg == WM_MOUSEMOVE) g_WmMouseMovePassCount.fetch_add(1, std::memory_order_relaxed);
        return CallWindowProcW(g_OrigGameWndProc, hWnd, msg, wParam, lParam);
    }

    switch (msg) {
        case WM_SETCURSOR:
            if (!g_ArrowCursor) g_ArrowCursor = LoadCursorW(nullptr, IDC_ARROW);
            SetCursor(g_ArrowCursor);
            return TRUE;

        case WM_INPUT:
            // Win32 spec requires DefWindowProcW on WM_INPUT so kernel cleans up HRAWINPUT handles!
            return DefWindowProcW(hWnd, msg, wParam, lParam);

        case WM_MOUSEMOVE: {
            QueuedInputEv ev{};
            ev.type = InputEvType::MousePos;
            ev.f1 = (float)GET_X_LPARAM(lParam);
            ev.f2 = (float)GET_Y_LPARAM(lParam);
            PushInputEv(ev);
            return 0;
        }
        case WM_LBUTTONDOWN:
        case WM_LBUTTONDBLCLK: {
            QueuedInputEv ev{}; ev.type = InputEvType::MouseBtn; ev.i1 = 0; ev.b1 = true; PushInputEv(ev);
            return 0;
        }
        case WM_LBUTTONUP: {
            QueuedInputEv ev{}; ev.type = InputEvType::MouseBtn; ev.i1 = 0; ev.b1 = false; PushInputEv(ev);
            return 0;
        }
        case WM_RBUTTONDOWN:
        case WM_RBUTTONDBLCLK: {
            QueuedInputEv ev{}; ev.type = InputEvType::MouseBtn; ev.i1 = 1; ev.b1 = true; PushInputEv(ev);
            return 0;
        }
        case WM_RBUTTONUP: {
            QueuedInputEv ev{}; ev.type = InputEvType::MouseBtn; ev.i1 = 1; ev.b1 = false; PushInputEv(ev);
            return 0;
        }
        case WM_MBUTTONDOWN:
        case WM_MBUTTONDBLCLK: {
            QueuedInputEv ev{}; ev.type = InputEvType::MouseBtn; ev.i1 = 2; ev.b1 = true; PushInputEv(ev);
            return 0;
        }
        case WM_MBUTTONUP: {
            QueuedInputEv ev{}; ev.type = InputEvType::MouseBtn; ev.i1 = 2; ev.b1 = false; PushInputEv(ev);
            return 0;
        }
        case WM_MOUSEWHEEL: {
            QueuedInputEv ev{};
            ev.type = InputEvType::MouseWheel;
            ev.f1 = (float)GET_WHEEL_DELTA_WPARAM(wParam) / (float)WHEEL_DELTA;
            PushInputEv(ev);
            return 0;
        }
        case WM_KEYDOWN:
        case WM_SYSKEYDOWN: {
            bool isRepeat = (lParam & 0x40000000) != 0;
            if (!isRepeat) {
                if (wParam == VK_ESCAPE) {
                    ApplyHookStateOnGameThread(hWnd, false);
                    g_Bridge.SetVisibleLocal(false, true);
                    return 0;
                }
                if (wParam == VK_F8) {
                    if ((GetTickCount64() - g_LastOpenTick) >= 350) {
                        bool shiftDown = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
                        ApplyHookStateOnGameThread(hWnd, false);
                        g_Bridge.SetVisibleLocal(false, true);
                        if (shiftDown) {
                            g_Bridge.SendControl("@OPEN_CLASSIC");
                        }
                    }
                    return 0;
                }
            }
            ImGuiKey k = MapVirtualKeyToImGuiKey(wParam);
            if (k != ImGuiKey_None) {
                QueuedInputEv ev{}; ev.type = InputEvType::Key; ev.i1 = (int)k; ev.b1 = true; PushInputEv(ev);
            }
            QueuedInputEv mod{};
            mod.type = InputEvType::ModFlags;
            mod.i1 = ((GetKeyState(VK_CONTROL) & 0x8000) ? 1 : 0) |
                     ((GetKeyState(VK_SHIFT)   & 0x8000) ? 2 : 0) |
                     ((GetKeyState(VK_MENU)    & 0x8000) ? 4 : 0);
            PushInputEv(mod);
            return 0;
        }
        case WM_KEYUP:
        case WM_SYSKEYUP: {
            ImGuiKey k = MapVirtualKeyToImGuiKey(wParam);
            if (k != ImGuiKey_None) {
                QueuedInputEv ev{}; ev.type = InputEvType::Key; ev.i1 = (int)k; ev.b1 = false; PushInputEv(ev);
            }
            QueuedInputEv mod{};
            mod.type = InputEvType::ModFlags;
            mod.i1 = ((GetKeyState(VK_CONTROL) & 0x8000) ? 1 : 0) |
                     ((GetKeyState(VK_SHIFT)   & 0x8000) ? 2 : 0) |
                     ((GetKeyState(VK_MENU)    & 0x8000) ? 4 : 0);
            PushInputEv(mod);
            return 0;
        }
        case WM_CHAR: {
            if (wParam > 0 && wParam < 0x10000) {
                QueuedInputEv ev{}; ev.type = InputEvType::Char; ev.u1 = (unsigned int)wParam; PushInputEv(ev);
            }
            return 0;
        }
        case WM_KILLFOCUS:
        case WM_ACTIVATE: {
            // If user Alt+Tabs away from Dune while overlay is open, let Dune process it normally
            return CallWindowProcW(g_OrigGameWndProc, hWnd, msg, wParam, lParam);
        }
        default:
            break;
    }

    return CallWindowProcW(g_OrigGameWndProc, hWnd, msg, wParam, lParam);
}

static void InstallGameWndProcHook() {
    if (!g_GameHwnd || g_OrigGameWndProc || g_PreviewMode.load()) return;
    g_OrigGameWndProc = reinterpret_cast<WNDPROC>(
        SetWindowLongPtrW(g_GameHwnd, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(GameHookWndProc)));
}

static void RemoveGameWndProcHook() {
    if (g_GameHwnd && IsWindow(g_GameHwnd) && g_OrigGameWndProc) {
        SendMessageW(g_GameHwnd, WM_DUNE_OVERLAY_STATE, 0, 0);
        SetWindowLongPtrW(g_GameHwnd, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(g_OrigGameWndProc));
        g_OrigGameWndProc = nullptr;
    }
}

struct FindGameCtx {
    DWORD pid;
    HWND best;
    int bestArea;
};

static BOOL CALLBACK EnumGameWinProc(HWND hwnd, LPARAM lParam) {
    auto* ctx = reinterpret_cast<FindGameCtx*>(lParam);
    if (hwnd == g_OverlayHwnd) return TRUE;
    if (!IsWindowVisible(hwnd)) return TRUE;

    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid != ctx->pid) return TRUE;

    LONG_PTR ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    if (ex & WS_EX_TOOLWINDOW) return TRUE;

    wchar_t cls[128] = {};
    wchar_t title[256] = {};
    GetClassNameW(hwnd, cls, 128);
    GetWindowTextW(hwnd, title, 256);

    RECT r{};
    if (!GetClientRect(hwnd, &r)) return TRUE;
    int w = r.right - r.left;
    int h = r.bottom - r.top;
    if (w < 640 || h < 360) return TRUE;

    bool isUnreal = (wcsstr(cls, L"UnrealWindow") != nullptr) || (wcsstr(title, L"Dune") != nullptr);
    int score = w * h + (isUnreal ? 50000000 : 0);
    if (score > ctx->bestArea) {
        ctx->bestArea = score;
        ctx->best = hwnd;
    }
    return TRUE;
}

static HWND FindCurrentProcessGameWindow() {
    FindGameCtx ctx{ GetCurrentProcessId(), nullptr, 0 };
    EnumWindows(EnumGameWinProc, reinterpret_cast<LPARAM>(&ctx));
    return ctx.best;
}

static void ReleaseRenderTarget() {
    if (g_RTV) { g_RTV->Release(); g_RTV = nullptr; }
}

static bool CreateRenderTarget() {
    if (!g_SwapChain || !g_Device) return false;
    ID3D11Texture2D* backBuf = nullptr;
    HRESULT hr = g_SwapChain->GetBuffer(0, IID_PPV_ARGS(&backBuf));
    if (FAILED(hr) || !backBuf) return false;
    hr = g_Device->CreateRenderTargetView(backBuf, nullptr, &g_RTV);
    backBuf->Release();
    return SUCCEEDED(hr);
}

static void CleanupD3D() {
    ReleaseRenderTarget();
    if (g_DCompVisual) { g_DCompVisual->Release(); g_DCompVisual = nullptr; }
    if (g_DCompTarget) { g_DCompTarget->Release(); g_DCompTarget = nullptr; }
    if (g_DCompDevice) { g_DCompDevice->Release(); g_DCompDevice = nullptr; }
    if (g_SwapChain)   { g_SwapChain->Release();   g_SwapChain = nullptr; }
    if (g_Context)     { g_Context->Release();     g_Context = nullptr; }
    if (g_Device)      { g_Device->Release();      g_Device = nullptr; }
}

static bool InitD3DAndDComp(HWND hwnd, int w, int h) {
    UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    D3D_FEATURE_LEVEL levels[] = { D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0 };
    D3D_FEATURE_LEVEL outLevel{};
    HRESULT hr = D3D11CreateDevice(
        nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, flags,
        levels, 2, D3D11_SDK_VERSION,
        &g_Device, &outLevel, &g_Context);
    if (FAILED(hr)) {
        hr = D3D11CreateDevice(
            nullptr, D3D_DRIVER_TYPE_WARP, nullptr, flags,
            levels, 2, D3D11_SDK_VERSION,
            &g_Device, &outLevel, &g_Context);
        if (FAILED(hr)) return false;
    }

    IDXGIDevice* dxgiDevice = nullptr;
    hr = g_Device->QueryInterface(IID_PPV_ARGS(&dxgiDevice));
    if (FAILED(hr)) return false;

    IDXGIAdapter* adapter = nullptr;
    hr = dxgiDevice->GetAdapter(&adapter);
    if (FAILED(hr)) { dxgiDevice->Release(); return false; }

    IDXGIFactory2* factory = nullptr;
    hr = adapter->GetParent(IID_PPV_ARGS(&factory));
    adapter->Release();
    if (FAILED(hr)) { dxgiDevice->Release(); return false; }

    DXGI_SWAP_CHAIN_DESC1 scd{};
    scd.Width = (UINT)std::max(64, w);
    scd.Height = (UINT)std::max(64, h);
    scd.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    scd.Stereo = FALSE;
    scd.SampleDesc.Count = 1;
    scd.SampleDesc.Quality = 0;
    scd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    scd.BufferCount = 2;
    scd.Scaling = DXGI_SCALING_STRETCH;
    scd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL;
    scd.AlphaMode = DXGI_ALPHA_MODE_PREMULTIPLIED;

    hr = factory->CreateSwapChainForComposition(dxgiDevice, &scd, nullptr, &g_SwapChain);
    factory->Release();
    if (FAILED(hr)) {
        dxgiDevice->Release();
        return false;
    }

    hr = DCompositionCreateDevice(dxgiDevice, IID_PPV_ARGS(&g_DCompDevice));
    dxgiDevice->Release();
    if (FAILED(hr)) return false;

    hr = g_DCompDevice->CreateTargetForHwnd(hwnd, TRUE, &g_DCompTarget);
    if (FAILED(hr)) return false;

    hr = g_DCompDevice->CreateVisual(&g_DCompVisual);
    if (FAILED(hr)) return false;

    hr = g_DCompVisual->SetContent(g_SwapChain);
    if (FAILED(hr)) return false;

    hr = g_DCompTarget->SetRoot(g_DCompVisual);
    if (FAILED(hr)) return false;

    hr = g_DCompDevice->Commit();
    if (FAILED(hr)) return false;

    return CreateRenderTarget();
}

static void ResizeSwapChainIfNeeded(int newW, int newH) {
    newW = std::max(64, newW);
    newH = std::max(64, newH);
    if (newW == g_Width && newH == g_Height) return;
    g_Width = newW;
    g_Height = newH;
    if (!g_SwapChain) return;

    ReleaseRenderTarget();
    g_Context->OMSetRenderTargets(0, nullptr, nullptr);
    g_Context->Flush();
    if (SUCCEEDED(g_SwapChain->ResizeBuffers(2, (UINT)g_Width, (UINT)g_Height, DXGI_FORMAT_B8G8R8A8_UNORM, 0))) {
        CreateRenderTarget();
    }
}

static LRESULT CALLBACK OverlayWndProc(HWND hWnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    if (!g_PreviewMode.load()) {
        // Pure non-activating visual layer in injected mode: NEVER intercept mouse or focus!
        if (msg == WM_NCHITTEST)     return HTTRANSPARENT;
        if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
        if (msg == WM_SETCURSOR)     return FALSE;
        if (msg == WM_DESTROY)       { PostQuitMessage(0); return 0; }
        return DefWindowProcW(hWnd, msg, wParam, lParam);
    }

    // Standalone preview_host.exe mode
    if (ImGui_ImplWin32_WndProcHandler(hWnd, msg, wParam, lParam)) {
        return TRUE;
    }
    if (msg == WM_KEYDOWN && (wParam == VK_ESCAPE || wParam == VK_F8)) {
        PostQuitMessage(0);
        return 0;
    }
    if (msg == WM_DESTROY) {
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hWnd, msg, wParam, lParam);
}

static void SyncToGameWindowRect() {
    if (g_PreviewMode.load()) {
        int sw = GetSystemMetrics(SM_CXSCREEN);
        int sh = GetSystemMetrics(SM_CYSCREEN);
        int w = std::min(1600, sw);
        int h = std::min(920, sh);
        int x = (sw - w) / 2;
        int y = (sh - h) / 2;
        if (w != g_Width || h != g_Height) {
            SetWindowPos(g_OverlayHwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE);
            ResizeSwapChainIfNeeded(w, h);
        }
        return;
    }

    if (!g_GameHwnd || !IsWindow(g_GameHwnd)) {
        g_GameHwnd = FindCurrentProcessGameWindow();
        if (!g_GameHwnd) return;
        InstallGameWndProcHook();
    }

    RECT rc{};
    if (!GetClientRect(g_GameHwnd, &rc)) return;
    int w = rc.right - rc.left;
    int h = rc.bottom - rc.top;
    if (w < 320 || h < 240) return;

    POINT pt{ 0, 0 };
    ClientToScreen(g_GameHwnd, &pt);

    RECT curOverlay{};
    GetWindowRect(g_OverlayHwnd, &curOverlay);
    if (curOverlay.left != pt.x || curOverlay.top != pt.y ||
        (curOverlay.right - curOverlay.left) != w ||
        (curOverlay.bottom - curOverlay.top) != h) {
        SetWindowPos(g_OverlayHwnd, HWND_TOPMOST, pt.x, pt.y, w, h, SWP_NOACTIVATE);
        ResizeSwapChainIfNeeded(w, h);
    }
}

static void PumpQueuedGameInputToImGui(ImGuiIO& io) {
    std::vector<QueuedInputEv> batch;
    {
        std::lock_guard<std::mutex> lock(g_InputMutex);
        batch.swap(g_InputQueue);
    }
    for (const auto& ev : batch) {
        switch (ev.type) {
            case InputEvType::MousePos:
                io.AddMousePosEvent(ev.f1, ev.f2);
                break;
            case InputEvType::MouseBtn:
                io.AddMouseButtonEvent(ev.i1, ev.b1);
                break;
            case InputEvType::MouseWheel:
                io.AddMouseWheelEvent(0.0f, ev.f1);
                break;
            case InputEvType::Key:
                io.AddKeyEvent((ImGuiKey)ev.i1, ev.b1);
                break;
            case InputEvType::Char:
                io.AddInputCharacter(ev.u1);
                break;
            case InputEvType::ModFlags:
                io.AddKeyEvent(ImGuiMod_Ctrl,  (ev.i1 & 1) != 0);
                io.AddKeyEvent(ImGuiMod_Shift, (ev.i1 & 2) != 0);
                io.AddKeyEvent(ImGuiMod_Alt,   (ev.i1 & 4) != 0);
                break;
        }
    }

    // Keep mouse position synced even if OS cursor moved without WM_MOUSEMOVE
    if (g_GameHwnd && g_HookActive.load()) {
        POINT pt{};
        if (GetCursorPos(&pt) && ScreenToClient(g_GameHwnd, &pt)) {
            io.AddMousePosEvent((float)pt.x, (float)pt.y);
        }
    }
}

static DWORD WINAPI OverlayThreadProc(LPVOID) {
    g_Bridge.Init(g_PreviewMode.load());

    if (!g_PreviewMode.load()) {
        for (int tries = 0; tries < 200 && !g_StopRequested.load(); ++tries) {
            g_GameHwnd = FindCurrentProcessGameWindow();
            if (g_GameHwnd) break;
            Sleep(150);
        }
        if (g_GameHwnd) {
            InstallGameWndProcHook();
        }
    }

    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = OverlayWndProc;
    wc.hInstance = g_hModule ? g_hModule : GetModuleHandleW(nullptr);
    wc.hCursor = nullptr;
    wc.lpszClassName = L"DuneImperialGMOverlayClass";
    RegisterClassExW(&wc);

    int initX = 0, initY = 0, initW = 1280, initH = 720;
    if (g_PreviewMode.load()) {
        int sw = GetSystemMetrics(SM_CXSCREEN);
        int sh = GetSystemMetrics(SM_CYSCREEN);
        initW = std::min(1600, sw);
        initH = std::min(920, sh);
        initX = (sw - initW) / 2;
        initY = (sh - initH) / 2;
    } else if (g_GameHwnd) {
        RECT rc{};
        if (GetClientRect(g_GameHwnd, &rc) && (rc.right - rc.left) >= 640) {
            POINT pt{ 0, 0 };
            ClientToScreen(g_GameHwnd, &pt);
            initX = pt.x;
            initY = pt.y;
            initW = rc.right - rc.left;
            initH = rc.bottom - rc.top;
        }
    }
    g_Width = initW;
    g_Height = initH;

    // In injected mode, ALWAYS permanently click-through + non-activating (pure visual layer!)
    DWORD exStyle = WS_EX_NOREDIRECTIONBITMAP | WS_EX_TOPMOST | WS_EX_TOOLWINDOW;
    if (!g_PreviewMode.load()) {
        exStyle |= WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE;
    }

    g_OverlayHwnd = CreateWindowExW(
        exStyle,
        wc.lpszClassName,
        L"Dune Docker GM Interface",
        WS_POPUP,
        initX, initY, initW, initH,
        nullptr, nullptr, wc.hInstance, nullptr);

    if (!g_OverlayHwnd) {
        RemoveGameWndProcHook();
        UnregisterClassW(wc.lpszClassName, wc.hInstance);
        return 1;
    }

    if (!InitD3DAndDComp(g_OverlayHwnd, g_Width, g_Height)) {
        CleanupD3D();
        RemoveGameWndProcHook();
        DestroyWindow(g_OverlayHwnd);
        UnregisterClassW(wc.lpszClassName, wc.hInstance);
        return 2;
    }

    IMGUI_CHECKVERSION();
    ImGui::CreateContext();
    ImGuiIO& io = ImGui::GetIO();
    io.IniFilename = nullptr;
    io.ConfigFlags |= ImGuiConfigFlags_NavEnableKeyboard;
    if (!g_PreviewMode.load()) {
        io.ConfigFlags |= ImGuiConfigFlags_NoMouseCursorChange;
    }

    DuneTheme::InitStyleAndFonts(io);
    ImGui_ImplWin32_Init(g_OverlayHwnd);
    ImGui_ImplDX11_Init(g_Device, g_Context);

    if (g_PreviewMode.load()) {
        g_WindowShown = true;
        ShowWindow(g_OverlayHwnd, SW_SHOW);
        SetForegroundWindow(g_OverlayHwnd);
    }

    unsigned long long lastFrameTick = GetTickCount64();

    MSG msg{};
    while (!g_StopRequested.load()) {
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) {
                g_StopRequested = true;
                break;
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if (g_StopRequested.load()) break;

        g_Bridge.Tick();
        SyncToGameWindowRect();

        bool authorized = g_Bridge.IsAuthorized();
        bool wantOpen   = g_Bridge.IsVisible();
        bool wantChips  = authorized && OverlayUI::g_Prefs.showHudChips;

        HWND fg = GetForegroundWindow();
        bool gameActive = g_PreviewMode.load() ||
                          (g_GameHwnd && IsWindow(g_GameHwnd) && !IsIconic(g_GameHwnd) && fg == g_GameHwnd);

        bool activeOpen    = gameActive && wantOpen;
        bool shouldShowWin = gameActive && (wantOpen || wantChips);

        // Notify game thread cleanly on open/close transitions
        if (!g_PreviewMode.load() && g_GameHwnd && activeOpen != g_AppliedOpenState) {
            g_AppliedOpenState = activeOpen;
            PostMessageW(g_GameHwnd, WM_DUNE_OVERLAY_STATE, activeOpen ? 1 : 0, 0);
        }

        if (!shouldShowWin) {
            if (g_WindowShown) {
                ShowWindow(g_OverlayHwnd, SW_HIDE);
                g_WindowShown = false;
            }
            Sleep(35);
            continue;
        }

        if (!g_WindowShown) {
            ShowWindow(g_OverlayHwnd, g_PreviewMode.load() ? SW_SHOW : SW_SHOWNOACTIVATE);
            g_WindowShown = true;
        }

        ImGui_ImplDX11_NewFrame();
        if (g_PreviewMode.load()) {
            ImGui_ImplWin32_NewFrame();
        } else {
            unsigned long long now = GetTickCount64();
            float dt = (float)(now - lastFrameTick) / 1000.0f;
            lastFrameTick = now;
            io.DeltaTime = (dt > 0.0f && dt < 0.5f) ? dt : (1.0f / 60.0f);
            io.DisplaySize = ImVec2((float)g_Width, (float)g_Height);
            if (activeOpen) {
                PumpQueuedGameInputToImGui(io);
            }
        }
        ImGui::NewFrame();

        float fw = (float)g_Width;
        float fh = (float)g_Height;

        if (wantChips) {
            OverlayUI::RenderFloatingHudChips(fw, fh);
        }

        if (activeOpen) {
            bool closeReq = OverlayUI::RenderMainOverlay(fw, fh);
            if (closeReq) {
                if (g_PreviewMode.load()) {
                    g_StopRequested = true;
                } else {
                    g_Bridge.SetVisibleLocal(false, true);
                    if (g_GameHwnd) {
                        g_AppliedOpenState = false;
                        PostMessageW(g_GameHwnd, WM_DUNE_OVERLAY_STATE, 0, 0);
                    }
                }
            }
        }

        ImGui::Render();

        const float clearCol[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
        g_Context->OMSetRenderTargets(1, &g_RTV, nullptr);
        g_Context->ClearRenderTargetView(g_RTV, clearCol);
        ImGui_ImplDX11_RenderDrawData(ImGui::GetDrawData());

        g_SwapChain->Present(activeOpen ? 1 : 0, 0);
        if (!activeOpen) {
            Sleep(45);
        }
    }

    RemoveGameWndProcHook();
    ImGui_ImplDX11_Shutdown();
    ImGui_ImplWin32_Shutdown();
    ImGui::DestroyContext();
    CleanupD3D();

    if (g_OverlayHwnd) {
        DestroyWindow(g_OverlayHwnd);
        g_OverlayHwnd = nullptr;
    }
    UnregisterClassW(wc.lpszClassName, wc.hInstance);
    return 0;
}

static void EnsureOverlayStarted(bool previewMode) {
    bool expected = false;
    if (g_Started.compare_exchange_strong(expected, true)) {
        g_PreviewMode = previewMode;
        g_StopRequested = false;
        g_Thread = CreateThread(nullptr, 0, OverlayThreadProc, nullptr, 0, nullptr);
    }
}

} // anonymous namespace

BOOL APIENTRY DllMain(HMODULE hModule, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_hModule = hModule;
        DisableThreadLibraryCalls(hModule);
    } else if (reason == DLL_PROCESS_DETACH) {
        g_StopRequested = true;
    }
    return TRUE;
}

extern "C" __declspec(dllexport) int DuneOverlay_Bootstrap(void* /*luaState*/) {
    EnsureOverlayStarted(false);
    return 0;
}

extern "C" __declspec(dllexport) void DuneOverlay_RunPreviewStandalone(void) {
    EnsureOverlayStarted(true);
    if (g_Thread) {
        WaitForSingleObject(g_Thread, INFINITE);
    }
}
