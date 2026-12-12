/*
 * DuneGmRelay.dll -- GM Ingame Console client relay (Windows, UE4SS helper)
 * ===========================================================================
 * Loaded by DuneDevModMenu/Scripts/main.lua via package.loadlib(...,
 * "DuneGmRelay_Bootstrap"). It starts one background thread that:
 *
 *   1. reads this player's FLS id from  %TEMP%\DuneImperialGM\relay_state.ini
 *      (written by main.lua once the local PlayerController is known),
 *   2. polls  GET {url}/api/gm-relay/poll?fls=<FLS>   (header x-gm-relay-token)
 *      and hands any commands to main.lua via        relay_in.txt
 *      ("<id>\t<console command>" per line, written atomically),
 *   3. forwards main.lua's results from relay_ack.txt to
 *      POST {url}/api/gm-relay/ack?fls=<FLS>.
 *
 * It never touches game memory and never executes anything itself: main.lua
 * runs each command through the same ServerExecRPC path as the in-game GM
 * overlay, and the server-side FLS gate decides whether it is allowed.
 *
 * Config: gm-relay.ini next to this DLL (url=, token=, interval_ms=), written
 * by the Dune Docker Console into the downloaded client package.
 *
 * Build (MinGW-w64):
 *   x86_64-w64-mingw32-gcc -O2 -shared -o DuneGmRelay.dll DuneGmRelay.c \
 *       -lwinhttp -static-libgcc -s
 * ===========================================================================
 */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <winhttp.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static HMODULE g_module = NULL;
static volatile LONG g_started = 0;

static wchar_t g_bridge_dir[MAX_PATH];
static wchar_t g_cfg_path[MAX_PATH];
static wchar_t g_log_path[MAX_PATH];

static char g_url[512];
static char g_token[128];
static DWORD g_interval_ms = 2000;

/* ---------------------------------------------------------------- utils -- */
static void join_path(wchar_t *out, size_t cap, const wchar_t *dir, const wchar_t *name) {
    _snwprintf(out, cap, L"%ls\\%ls", dir, name);
    out[cap - 1] = 0;
}

static void relay_log(const char *fmt, ...) {
    if (!g_log_path[0]) return;
    WIN32_FILE_ATTRIBUTE_DATA info;
    if (GetFileAttributesExW(g_log_path, GetFileExInfoStandard, &info) && info.nFileSizeLow > 65536) {
        DeleteFileW(g_log_path);
    }
    FILE *f = _wfopen(g_log_path, L"ab");
    if (!f) return;
    SYSTEMTIME t;
    GetLocalTime(&t);
    fprintf(f, "[%02d:%02d:%02d] ", t.wHour, t.wMinute, t.wSecond);
    va_list ap;
    va_start(ap, fmt);
    vfprintf(f, fmt, ap);
    va_end(ap);
    fputc('\n', f);
    fclose(f);
}

static char *read_file(const wchar_t *path, DWORD *out_len) {
    HANDLE h = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return NULL;
    DWORD size = GetFileSize(h, NULL);
    if (size == INVALID_FILE_SIZE || size > 256 * 1024) { CloseHandle(h); return NULL; }
    char *buf = (char *)malloc(size + 1);
    if (!buf) { CloseHandle(h); return NULL; }
    DWORD got = 0;
    if (!ReadFile(h, buf, size, &got, NULL)) got = 0;
    CloseHandle(h);
    buf[got] = 0;
    if (out_len) *out_len = got;
    return buf;
}

static int write_file_atomic(const wchar_t *final_path, const char *data, DWORD len) {
    wchar_t tmp[MAX_PATH];
    _snwprintf(tmp, MAX_PATH, L"%ls.tmp", final_path);
    tmp[MAX_PATH - 1] = 0;
    HANDLE h = CreateFileW(tmp, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return 0;
    DWORD wrote = 0;
    BOOL ok = WriteFile(h, data, len, &wrote, NULL) && wrote == len;
    CloseHandle(h);
    if (!ok) { DeleteFileW(tmp); return 0; }
    return MoveFileExW(tmp, final_path, MOVEFILE_REPLACE_EXISTING) ? 1 : 0;
}

static void trim(char *s) {
    char *start = s;
    while (*start == ' ' || *start == '\t') start++;
    if (start != s) memmove(s, start, strlen(start) + 1);
    size_t n = strlen(s);
    while (n && (s[n - 1] == ' ' || s[n - 1] == '\t' || s[n - 1] == '\r' || s[n - 1] == '\n')) s[--n] = 0;
}

/* Reads "key=value" from a small ini text into out (empty if missing). */
static void ini_value(const char *text, const char *key, char *out, size_t cap) {
    out[0] = 0;
    if (!text) return;
    size_t klen = strlen(key);
    const char *p = text;
    while (*p) {
        const char *eol = strchr(p, '\n');
        size_t len = eol ? (size_t)(eol - p) : strlen(p);
        if (len > klen && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            size_t vlen = len - klen - 1;
            if (vlen >= cap) vlen = cap - 1;
            memcpy(out, p + klen + 1, vlen);
            out[vlen] = 0;
            trim(out);
            return;
        }
        if (!eol) break;
        p = eol + 1;
    }
}

static int valid_fls(const char *s) {
    if (strlen(s) != 16) return 0;
    for (int i = 0; i < 16; i++) {
        char c = s[i];
        if (!((c >= '0' && c <= '9') || (c >= 'A' && c <= 'F') || (c >= 'a' && c <= 'f'))) return 0;
    }
    return 1;
}

/* Percent-encodes s into out (RFC 3986 unreserved characters pass through). */
static void url_encode(const char *s, char *out, size_t cap) {
    static const char hex[] = "0123456789ABCDEF";
    size_t o = 0;
    for (const unsigned char *p = (const unsigned char *)s; *p && o + 4 < cap; p++) {
        if ((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9') ||
            *p == '-' || *p == '_' || *p == '.' || *p == '~') {
            out[o++] = (char)*p;
        } else {
            out[o++] = '%'; out[o++] = hex[*p >> 4]; out[o++] = hex[*p & 15];
        }
    }
    out[o] = 0;
}

static int load_config(void) {
    char *text = read_file(g_cfg_path, NULL);
    if (!text) return 0;
    char interval[32];
    ini_value(text, "url", g_url, sizeof(g_url));
    ini_value(text, "token", g_token, sizeof(g_token));
    ini_value(text, "interval_ms", interval, sizeof(interval));
    free(text);
    size_t n = strlen(g_url);
    while (n && g_url[n - 1] == '/') g_url[--n] = 0;
    long ms = interval[0] ? strtol(interval, NULL, 10) : 2000;
    g_interval_ms = (DWORD)(ms < 1000 ? 1000 : ms > 30000 ? 30000 : ms);
    return g_url[0] && g_token[0];
}

/* ------------------------------------------------------------------ http -- */
/* Performs one request; returns HTTP status (0 on transport error) and a
 * malloc'ed body in *body (caller frees). */
static DWORD http_request(const wchar_t *method, const char *path_and_query,
                          const char *payload, DWORD payload_len, char **body) {
    *body = NULL;
    wchar_t wurl[600];
    MultiByteToWideChar(CP_UTF8, 0, g_url, -1, wurl, 600);
    URL_COMPONENTS uc;
    wchar_t host[256], base[256];
    ZeroMemory(&uc, sizeof(uc));
    uc.dwStructSize = sizeof(uc);
    uc.lpszHostName = host; uc.dwHostNameLength = 256;
    uc.lpszUrlPath = base;  uc.dwUrlPathLength = 256;
    if (!WinHttpCrackUrl(wurl, 0, 0, &uc)) return 0;

    wchar_t wpath[1024], wtail[700];
    MultiByteToWideChar(CP_UTF8, 0, path_and_query, -1, wtail, 700);
    size_t blen = wcslen(base);
    while (blen && base[blen - 1] == L'/') base[--blen] = 0;
    _snwprintf(wpath, 1024, L"%ls%ls", base, wtail);
    wpath[1023] = 0;

    DWORD status = 0;
    HINTERNET session = WinHttpOpen(L"DuneGmRelay/1.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                                    WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!session) return 0;
    WinHttpSetTimeouts(session, 3000, 3000, 4000, 4000);
    HINTERNET conn = WinHttpConnect(session, host, uc.nPort, 0);
    HINTERNET req = conn ? WinHttpOpenRequest(conn, method, wpath, NULL, WINHTTP_NO_REFERER,
                                              WINHTTP_DEFAULT_ACCEPT_TYPES,
                                              uc.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0) : NULL;
    if (req) {
        wchar_t header[256];
        wchar_t wtoken[128];
        MultiByteToWideChar(CP_UTF8, 0, g_token, -1, wtoken, 128);
        _snwprintf(header, 256, L"x-gm-relay-token: %ls\r\nContent-Type: text/plain; charset=utf-8", wtoken);
        header[255] = 0;
        BOOL sent = WinHttpSendRequest(req, header, (DWORD)-1L,
                                       (LPVOID)payload, payload_len, payload_len, 0);
        if (sent && WinHttpReceiveResponse(req, NULL)) {
            DWORD sz = sizeof(status);
            WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                WINHTTP_HEADER_NAME_BY_INDEX, &status, &sz, WINHTTP_NO_HEADER_INDEX);
            size_t cap = 4096, len = 0;
            char *buf = (char *)malloc(cap);
            DWORD avail = 0;
            while (buf && WinHttpQueryDataAvailable(req, &avail) && avail > 0) {
                if (len + avail + 1 > cap) {
                    if (len + avail + 1 > 256 * 1024) break;
                    cap = (len + avail + 1) * 2;
                    char *grown = (char *)realloc(buf, cap);
                    if (!grown) break;
                    buf = grown;
                }
                DWORD got = 0;
                if (!WinHttpReadData(req, buf + len, avail, &got) || got == 0) break;
                len += got;
            }
            if (buf) { buf[len] = 0; *body = buf; }
        }
    }
    if (req) WinHttpCloseHandle(req);
    if (conn) WinHttpCloseHandle(conn);
    WinHttpCloseHandle(session);
    return status;
}

/* ------------------------------------------------------------------ loop -- */
static void flush_acks(const char *query) {
    wchar_t ack[MAX_PATH], sending[MAX_PATH];
    join_path(ack, MAX_PATH, g_bridge_dir, L"relay_ack.txt");
    join_path(sending, MAX_PATH, g_bridge_dir, L"relay_ack.sending");
    if (GetFileAttributesW(sending) == INVALID_FILE_ATTRIBUTES) {
        if (GetFileAttributesW(ack) == INVALID_FILE_ATTRIBUTES) return;
        if (!MoveFileExW(ack, sending, MOVEFILE_REPLACE_EXISTING)) return;
    }
    DWORD len = 0;
    char *data = read_file(sending, &len);
    if (!data) return;
    char path[512];
    _snprintf(path, sizeof(path), "/api/gm-relay/ack?%s", query);
    path[sizeof(path) - 1] = 0;
    char *body = NULL;
    DWORD status = http_request(L"POST", path, data, len, &body);
    free(data);
    free(body);
    if (status == 200) DeleteFileW(sending);
    else relay_log("ack upload failed (HTTP %lu), will retry", (unsigned long)status);
}

static DWORD poll_commands(const char *query) {
    wchar_t in_path[MAX_PATH];
    join_path(in_path, MAX_PATH, g_bridge_dir, L"relay_in.txt");
    /* main.lua has not consumed the previous batch yet (not in game?): do not
     * fetch more, so the server never marks commands delivered prematurely. */
    if (GetFileAttributesW(in_path) != INVALID_FILE_ATTRIBUTES) return 200;
    char path[512];
    _snprintf(path, sizeof(path), "/api/gm-relay/poll?%s", query);
    path[sizeof(path) - 1] = 0;
    char *body = NULL;
    DWORD status = http_request(L"GET", path, NULL, 0, &body);
    if (status == 200 && body && body[0]) {
        if (write_file_atomic(in_path, body, (DWORD)strlen(body))) relay_log("received commands:\n%s", body);
    } else if (status == 401) {
        relay_log("relay token rejected by the console -- download the client package again");
    }
    free(body);
    return status;
}

static DWORD WINAPI relay_thread(LPVOID arg) {
    (void)arg;
    relay_log("DuneGmRelay started (bridge dir ready)");
    int have_config = 0;
    char last_identity[256] = "";
    DWORD last_status = 0xFFFFFFFF;
    DWORD idle_ticks = 0;
    for (;;) {
        if (!have_config) {
            have_config = load_config();
            if (!have_config) {
                relay_log("gm-relay.ini missing or incomplete next to the DLL -- download the client package again");
                Sleep(15000);
                continue;
            }
            relay_log("relay target %s every %lums", g_url, (unsigned long)g_interval_ms);
        }
        wchar_t state_path[MAX_PATH];
        join_path(state_path, MAX_PATH, g_bridge_dir, L"relay_state.ini");
        char *state = read_file(state_path, NULL);
        char fls[64], name[128];
        ini_value(state, "fls_id", fls, sizeof(fls));
        ini_value(state, "player_name", name, sizeof(name));
        free(state);

        /* Identity: the FLS id when main.lua could read it, the character name
         * otherwise (the console maps names to whitelisted FLS ids). */
        char query[400] = "", enc[300];
        if (valid_fls(fls)) {
            _snprintf(query, sizeof(query), "fls=%s", fls);
        }
        if (name[0]) {
            url_encode(name, enc, sizeof(enc));
            size_t q = strlen(query);
            _snprintf(query + q, sizeof(query) - q, "%sname=%s", q ? "&" : "", enc);
        }
        query[sizeof(query) - 1] = 0;

        char identity[256];
        _snprintf(identity, sizeof(identity), "fls=%s name=%s", valid_fls(fls) ? fls : "-", name[0] ? name : "-");
        identity[sizeof(identity) - 1] = 0;
        if (strcmp(identity, last_identity) != 0) {
            relay_log("identity from main.lua: %s", identity);
            strcpy(last_identity, identity);
        }

        DWORD status;
        if (query[0]) {
            flush_acks(query);
            status = poll_commands(query);
            idle_ticks = 0;
        } else {
            /* Not in the game world yet: only a light heartbeat every ~10 s so
             * the console can show that the client is running. */
            if (idle_ticks++ % 5 != 0) { Sleep(g_interval_ms); continue; }
            status = poll_commands("hello=1");
        }
        if (status != last_status) {
            if (status == 200) relay_log("console reachable (HTTP 200)");
            else if (status == 0) relay_log("console unreachable at %s (network / firewall?)", g_url);
            else relay_log("console answered HTTP %lu", (unsigned long)status);
            last_status = status;
        }
        Sleep(g_interval_ms);
    }
    return 0;
}

/* --------------------------------------------------------------- exports -- */
__declspec(dllexport) int DuneGmRelay_Bootstrap(void *lua_state) {
    (void)lua_state;
    if (InterlockedExchange(&g_started, 1) != 0) return 0;

    wchar_t temp[MAX_PATH];
    DWORD n = GetTempPathW(MAX_PATH, temp);
    if (n == 0 || n >= MAX_PATH) wcscpy(temp, L"C:\\Windows\\Temp\\");
    _snwprintf(g_bridge_dir, MAX_PATH, L"%lsDuneImperialGM", temp);
    g_bridge_dir[MAX_PATH - 1] = 0;
    CreateDirectoryW(g_bridge_dir, NULL);
    join_path(g_log_path, MAX_PATH, g_bridge_dir, L"relay_log.txt");

    wchar_t dll_path[MAX_PATH];
    GetModuleFileNameW(g_module, dll_path, MAX_PATH);
    wchar_t *slash = wcsrchr(dll_path, L'\\');
    if (slash) *slash = 0;
    join_path(g_cfg_path, MAX_PATH, dll_path, L"gm-relay.ini");

    HANDLE thread = CreateThread(NULL, 0, relay_thread, NULL, 0, NULL);
    if (thread) CloseHandle(thread);
    return 0;
}

BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        g_module = instance;
        DisableThreadLibraryCalls(instance);
    }
    return TRUE;
}
