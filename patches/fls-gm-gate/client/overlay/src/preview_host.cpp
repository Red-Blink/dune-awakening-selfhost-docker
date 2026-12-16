#include <windows.h>
#include <cstdio>

typedef void (*RunPreviewFn)(void);

int main() {
    HMODULE mod = LoadLibraryA("DuneImperialOverlay.dll");
    if (!mod) {
        std::printf("Failed to load DuneImperialOverlay.dll (err=%lu)\n", GetLastError());
        return 1;
    }
    auto fn = reinterpret_cast<RunPreviewFn>(GetProcAddress(mod, "DuneOverlay_RunPreviewStandalone"));
    if (!fn) {
        std::printf("Missing export DuneOverlay_RunPreviewStandalone\n");
        return 2;
    }
    fn();
    return 0;
}
