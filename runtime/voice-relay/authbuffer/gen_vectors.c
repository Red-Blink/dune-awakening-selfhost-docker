/*
 * Builds authbuffer.c with a fixed clock, nonce and token.conf path and writes test vectors
 * for the relay's Go tests (auth_test.go reads testdata/c_vectors.txt), so the C issuer and
 * the Go verifier can't drift. It also checks the refusal cases and exits non-zero on any
 * mismatch. Run from the Dockerfile's authbuffer stage.
 *
 * Output, one tab-separated line per case:
 *   token <name> <appId> <openId> <roomId> <issuedAt> <expiresAt> <hex> <hints|->
 *   tea   <keyhex> <inhex> <outhex>
 * hints are "tag=value" joined by commas, values as the shim reads them.
 */
#include <stdint.h>

static uint32_t g_now = 1764300000u;
static const char* g_conf_path = "/nonexistent";
static int fixed_nonce(uint8_t* b, unsigned n) {
    for (unsigned i = 0; i < n; i++) b[i] = (uint8_t)(0xA0 + i);
    return 0;
}

#define AB_NOW() (g_now)
#define AB_RANDOM(buf, n) fixed_nonce((buf), (n))
#define AB_CONF_PATH g_conf_path
#include "authbuffer.c"

static const char* kKey = "0123456789abcdef";
static int failures;

static void check(int ok, const char* what) {
    if (!ok) {
        fprintf(stderr, "gen_vectors: FAIL %s\n", what);
        failures++;
    }
}

static void write_conf(const char* path, const char* body) {
    FILE* f = fopen(path, "w");
    if (!f) {
        perror(path);
        exit(2);
    }
    fputs(body, f);
    fclose(f);
}

static void emit(const char* name, uint32_t appId, const char* openId, const char* room, const char* hints) {
    unsigned char out[1024];
    int n = GMESDK_GenAuthBuffer(appId, room, openId, kKey, out, sizeof out);
    check(n > 0, name);
    if (n <= 0) return;
    check(out[n] == 0, "output is NUL padded");
    printf("token\t%s\t%u\t%s\t%s\t%u\t%u\t%.*s\t%s\n", name, appId, openId, room, g_now,
           g_now + (uint32_t)ttl_seconds(), n, (const char*)out, hints);
}

int main(void) {
    const char* conf = "/tmp/gen-vectors-token.conf";

    unsetenv("VOICE_TOKEN_TTL_HOURS");
    emit("no-conf", 1000000001u, "10005", "bgtest0000000000example_0_Survival_1", "-");

    g_conf_path = conf;
    write_conf(conf, "port=19790\nmax_range=10000\nbitrate=24000\nenabled=1\n");
    emit("default-hints", 1000000001u, "10005", "bgtest0000000000example_0_Survival_1",
         "2=19790,3=10000,4=24000,5=1");

    write_conf(conf, "# comment\nhost=voice.example.net\nport=20000\nmax_range=50000\nbitrate=64000\n"
                     "enabled=0\nmin_shim=3\nfuture_key=9\n");
    emit("all-hints", 7u, "13628", "bg_1_DeepDesert_1", "1=voice.example.net,2=20000,3=50000,4=64000,5=0,6=3");

    write_conf(conf, "host=bad host\nport=99999\nmax_range=10\nbitrate=24000x\nenabled=2\nmin_shim=0\n");
    emit("bad-values-dropped", 7u, "1", "r", "-");

    setenv("VOICE_TOKEN_TTL_HOURS", "1000", 1);
    emit("ttl-clamped-high", 7u, "1", "r", "-");
    setenv("VOICE_TOKEN_TTL_HOURS", "0", 1);
    emit("ttl-clamped-low", 7u, "1", "r", "-");
    setenv("VOICE_TOKEN_TTL_HOURS", "abc", 1);
    emit("ttl-default", 7u, "1", "r", "-");
    unsetenv("VOICE_TOKEN_TTL_HOURS");

    char id127[128], id128[129];
    memset(id127, 'a', 127), id127[127] = 0;
    memset(id128, 'a', 128), id128[128] = 0;
    emit("max-lengths", 7u, id127, id127, "-");

    /* Refusals. */
    unsigned char out[1024];
    check(GMESDK_GenAuthBuffer(7u, "r", "1", "short", out, sizeof out) == 0, "15-char key refused");
    check(GMESDK_GenAuthBuffer(7u, "r", "1", "0123456789abcdef0", out, sizeof out) == 0, "17-char key refused");
    check(GMESDK_GenAuthBuffer(7u, "r", id128, kKey, out, sizeof out) == 0, "128-byte openId refused");
    check(GMESDK_GenAuthBuffer(7u, id128, "1", kKey, out, sizeof out) == 0, "128-byte room refused");
    check(GMESDK_GenAuthBuffer(7u, "r", "1", kKey, out, 20) == 0, "small outLen refused");
    /* The hex must leave room for a NUL terminator: an exact fit is refused, one byte more works. */
    int full = GMESDK_GenAuthBuffer(7u, "r", "1", kKey, out, sizeof out);
    check(full > 0 && GMESDK_GenAuthBuffer(7u, "r", "1", kKey, out, (unsigned)full) == 0, "exact-fit outLen refused");
    check(GMESDK_GenAuthBuffer(7u, "r", "1", kKey, out, (unsigned)full + 1) == full && out[full] == 0,
          "outLen one past the hex is NUL-terminated");
    check(GMESDK_GenAuthBuffer(7u, NULL, "1", kKey, out, sizeof out) == 0, "NULL room refused");

    /* Str2Hex and TEA match the stock behaviour. */
    unsigned char hex[8];
    int hexLen = 0;
    const unsigned char in2[2] = {0xAB, 0x01};
    check(GMESDK_Str2Hex(in2, 2, hex, &hexLen) == 4 && hexLen == 4 && !memcmp(hex, "AB01", 4), "Str2Hex uppercase");
    const unsigned char block[8] = {1, 2, 3, 4, 5, 6, 7, 8};
    unsigned char enc[8], dec[8];
    OI_TeaEncryptECB_1(block, (const unsigned char*)kKey, enc);
    OI_TeaDecryptECB_1(enc, (const unsigned char*)kKey, dec);
    check(!memcmp(dec, block, 8), "TEA round trip");
    printf("tea\t");
    for (int i = 0; i < 16; i++) printf("%02x", (unsigned char)kKey[i]);
    printf("\t0102030405060708\t");
    for (int i = 0; i < 8; i++) printf("%02x", enc[i]);
    printf("\n");

    return failures ? 1 : 0;
}
