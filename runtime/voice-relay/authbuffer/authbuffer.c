/*
 * Replacement for the Battlegroup Director's libAuthbuffer.so (GME voice tokens).
 *
 * The Director P/Invokes GMESDK_GenAuthBuffer(appId, roomId, openId, key, out, outLen) and
 * sends the hex result to the game client, which hands it to gmesdk.dll unchanged. Stock
 * tokens are TEA with no MAC and a fixed expiry; this library issues signed, expiring v2
 * tokens instead, verified by the voice relay with the same AppKey (auth.go verifyTokenV2):
 *
 *   "DVT2" | u32 issuedAt | u32 expiresAt | u32 appId | nonce[8] |
 *   u8 len+openId | u8 len+roomId | u16 len+TLV | HMAC-SHA256(key, all previous)[:16]
 *
 * All integers big-endian. TLV entries are u8 tag | u8 len | value, read from
 * /run/dune-voice/token.conf on every call; they are hints for the client shim (relay
 * address, range, bitrate, voice on/off, minimum shim version), covered by the MAC.
 *
 * The other three exports match the stock library, in case the Director calls them.
 */
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <time.h>
#include <unistd.h>

#define EXPORT __attribute__((visibility("default")))

/* Overridden by gen_vectors.c, which #includes this file with fixed values. */
#ifndef AB_NOW
#define AB_NOW() ((uint32_t)time(NULL))
#endif
#ifndef AB_RANDOM
#define AB_RANDOM(buf, n) ab_random((buf), (n))
#endif
#ifndef AB_CONF_PATH
#define AB_CONF_PATH "/run/dune-voice/token.conf"
#endif

enum {
    AB_MAX_ID = 127,
    AB_MAX_TLV = 128,
    AB_MAX_HOST = 63,
    AB_MAC_LEN = 16,
    AB_MAX_TOKEN = 4 + 4 + 4 + 4 + 8 + 1 + AB_MAX_ID + 1 + AB_MAX_ID + 2 + AB_MAX_TLV + AB_MAC_LEN,
    TAG_HOST = 1,
    TAG_PORT = 2,
    TAG_RANGE = 3,
    TAG_BITRATE = 4,
    TAG_ENABLED = 5,
    TAG_MIN_SHIM = 6,
};

/* ---- SHA-256 / HMAC-SHA256 ---- */

typedef struct {
    uint32_t h[8];
    uint64_t len;
    uint8_t buf[64];
    size_t n;
} sha256_ctx;

static const uint32_t K256[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
};

#define ROR(x, n) (((x) >> (n)) | ((x) << (32 - (n))))

static void sha256_block(sha256_ctx* c, const uint8_t* p) {
    uint32_t w[64], a, b, cc, d, e, f, g, h;
    for (int i = 0; i < 16; i++)
        w[i] = (uint32_t)p[i * 4] << 24 | (uint32_t)p[i * 4 + 1] << 16 | (uint32_t)p[i * 4 + 2] << 8 | p[i * 4 + 3];
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = ROR(w[i - 15], 7) ^ ROR(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = ROR(w[i - 2], 17) ^ ROR(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    a = c->h[0], b = c->h[1], cc = c->h[2], d = c->h[3], e = c->h[4], f = c->h[5], g = c->h[6], h = c->h[7];
    for (int i = 0; i < 64; i++) {
        uint32_t t1 = h + (ROR(e, 6) ^ ROR(e, 11) ^ ROR(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i];
        uint32_t t2 = (ROR(a, 2) ^ ROR(a, 13) ^ ROR(a, 22)) + ((a & b) ^ (a & cc) ^ (b & cc));
        h = g, g = f, f = e, e = d + t1, d = cc, cc = b, b = a, a = t1 + t2;
    }
    c->h[0] += a, c->h[1] += b, c->h[2] += cc, c->h[3] += d;
    c->h[4] += e, c->h[5] += f, c->h[6] += g, c->h[7] += h;
}

static void sha256_init(sha256_ctx* c) {
    static const uint32_t iv[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                   0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    memcpy(c->h, iv, sizeof iv);
    c->len = 0;
    c->n = 0;
}

static void sha256_update(sha256_ctx* c, const uint8_t* p, size_t n) {
    c->len += n;
    while (n) {
        size_t k = 64 - c->n < n ? 64 - c->n : n;
        memcpy(c->buf + c->n, p, k);
        c->n += k, p += k, n -= k;
        if (c->n == 64) {
            sha256_block(c, c->buf);
            c->n = 0;
        }
    }
}

static void sha256_final(sha256_ctx* c, uint8_t out[32]) {
    uint64_t bits = c->len * 8;
    uint8_t pad = 0x80, zero = 0, lenb[8];
    sha256_update(c, &pad, 1);
    while (c->n != 56) sha256_update(c, &zero, 1);
    for (int i = 0; i < 8; i++) lenb[i] = (uint8_t)(bits >> (56 - 8 * i));
    sha256_update(c, lenb, 8);
    for (int i = 0; i < 8; i++) {
        out[i * 4] = (uint8_t)(c->h[i] >> 24);
        out[i * 4 + 1] = (uint8_t)(c->h[i] >> 16);
        out[i * 4 + 2] = (uint8_t)(c->h[i] >> 8);
        out[i * 4 + 3] = (uint8_t)c->h[i];
    }
}

/* key is at most 64 bytes here (the AppKey is 16). */
static void hmac_sha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t n, uint8_t out[32]) {
    uint8_t k[64] = {0}, pad[64], inner[32];
    sha256_ctx c;
    memcpy(k, key, keyLen);
    for (int i = 0; i < 64; i++) pad[i] = k[i] ^ 0x36;
    sha256_init(&c);
    sha256_update(&c, pad, 64);
    sha256_update(&c, msg, n);
    sha256_final(&c, inner);
    for (int i = 0; i < 64; i++) pad[i] = k[i] ^ 0x5c;
    sha256_init(&c);
    sha256_update(&c, pad, 64);
    sha256_update(&c, inner, 32);
    sha256_final(&c, out);
    memset(k, 0, sizeof k);
    memset(pad, 0, sizeof pad);
}

/* ---- helpers ---- */

__attribute__((unused)) static int ab_random(uint8_t* buf, size_t n) {
    size_t got = 0;
    while (got < n) {
        ssize_t r = getrandom(buf + got, n - got, 0);
        if (r < 0) {
            if (errno == EINTR) continue;
            break;
        }
        got += (size_t)r;
    }
    if (got == n) return 0;
    int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd < 0) return -1;
    got = 0;
    while (got < n) {
        ssize_t r = read(fd, buf + got, n - got);
        if (r <= 0) {
            if (r < 0 && errno == EINTR) continue;
            break;
        }
        got += (size_t)r;
    }
    close(fd);
    return got == n ? 0 : -1;
}

static void put32(uint8_t* p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24), p[1] = (uint8_t)(v >> 16), p[2] = (uint8_t)(v >> 8), p[3] = (uint8_t)v;
}

/* A whole decimal number in [lo, hi], or -1. */
static long parse_int(const char* s, long lo, long hi) {
    if (!*s || strlen(s) > 9) return -1;
    long v = 0;
    for (; *s; s++) {
        if (*s < '0' || *s > '9') return -1;
        v = v * 10 + (*s - '0');
    }
    return v < lo || v > hi ? -1 : v;
}

static int valid_host(const char* s) {
    size_t n = strlen(s);
    if (n == 0 || n > AB_MAX_HOST || s[0] == '-' || s[0] == '.') return 0;
    for (; *s; s++) {
        char ch = *s;
        if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '.' ||
              ch == '-'))
            return 0;
    }
    return 1;
}

static long ttl_seconds(void) {
    const char* v = getenv("VOICE_TOKEN_TTL_HOURS");
    long h = v ? parse_int(v, 0, 100000) : -1;
    if (h < 0) h = 24;
    if (h < 1) h = 1;
    if (h > 168) h = 168;
    return h * 3600;
}

static size_t tlv_put(uint8_t* t, size_t n, uint8_t tag, const uint8_t* v, uint8_t len) {
    if (n + 2 + len > AB_MAX_TLV) return n;
    t[n] = tag;
    t[n + 1] = len;
    memcpy(t + n + 2, v, len);
    return n + 2 + len;
}

/* TLV hints from token.conf. A missing file gives none; a bad value drops only its tag. */
static size_t read_hints(uint8_t* tlv) {
    FILE* f = fopen(AB_CONF_PATH, "re");
    if (!f) return 0;
    char line[160];
    long port = -1, range = -1, bitrate = -1, enabled = -1, minShim = -1;
    char host[AB_MAX_HOST + 1] = "";
    while (fgets(line, sizeof line, f)) {
        size_t n = strcspn(line, "\r\n");
        if (line[n] == 0 && n == sizeof line - 1) break; /* over-long line: stop reading */
        line[n] = 0;
        char* eq = strchr(line, '=');
        if (!eq || line[0] == '#') continue;
        *eq = 0;
        const char *k = line, *v = eq + 1;
        if (!strcmp(k, "port")) port = parse_int(v, 1024, 65535);
        else if (!strcmp(k, "max_range")) range = parse_int(v, 1000, 50000);
        else if (!strcmp(k, "bitrate")) bitrate = parse_int(v, 12000, 64000);
        else if (!strcmp(k, "enabled")) enabled = parse_int(v, 0, 1);
        else if (!strcmp(k, "min_shim")) minShim = parse_int(v, 1, 65535);
        else if (!strcmp(k, "host")) {
            if (valid_host(v)) strcpy(host, v);
            else host[0] = 0;
        }
    }
    fclose(f);
    size_t n = 0;
    uint8_t b[4];
    if (host[0]) n = tlv_put(tlv, n, TAG_HOST, (const uint8_t*)host, (uint8_t)strlen(host));
    if (port >= 0) b[0] = (uint8_t)(port >> 8), b[1] = (uint8_t)port, n = tlv_put(tlv, n, TAG_PORT, b, 2);
    if (range >= 0) put32(b, (uint32_t)range), n = tlv_put(tlv, n, TAG_RANGE, b, 4);
    if (bitrate >= 0) put32(b, (uint32_t)bitrate), n = tlv_put(tlv, n, TAG_BITRATE, b, 4);
    if (enabled >= 0) b[0] = (uint8_t)enabled, n = tlv_put(tlv, n, TAG_ENABLED, b, 1);
    if (minShim >= 0) b[0] = (uint8_t)(minShim >> 8), b[1] = (uint8_t)minShim, n = tlv_put(tlv, n, TAG_MIN_SHIM, b, 2);
    return n;
}

/* ---- exports ---- */

EXPORT int GMESDK_GenAuthBufferRaw(unsigned int appId, const char* roomId, const char* openId, const char* key,
                                   unsigned char* out, unsigned int outLen) {
    if (!roomId || !openId || !key || !out) return 0;
    size_t keyLen = strlen(key), openLen = strlen(openId), roomLen = strlen(roomId);
    if (keyLen != 16 || openLen > AB_MAX_ID || roomLen > AB_MAX_ID) return 0;

    uint8_t tlv[AB_MAX_TLV], t[AB_MAX_TOKEN], mac[32];
    size_t tlvLen = read_hints(tlv), n = 0;
    uint32_t now = AB_NOW();

    memcpy(t, "DVT2", 4), n = 4;
    put32(t + n, now), n += 4;
    put32(t + n, now + (uint32_t)ttl_seconds()), n += 4;
    put32(t + n, appId), n += 4;
    if (AB_RANDOM(t + n, 8) != 0) return 0;
    n += 8;
    t[n++] = (uint8_t)openLen;
    memcpy(t + n, openId, openLen), n += openLen;
    t[n++] = (uint8_t)roomLen;
    memcpy(t + n, roomId, roomLen), n += roomLen;
    t[n++] = (uint8_t)(tlvLen >> 8);
    t[n++] = (uint8_t)tlvLen;
    memcpy(t + n, tlv, tlvLen), n += tlvLen;
    hmac_sha256((const uint8_t*)key, keyLen, t, n, mac);
    memcpy(t + n, mac, AB_MAC_LEN), n += AB_MAC_LEN;
    memset(mac, 0, sizeof mac);

    if (n > outLen) return 0;
    memcpy(out, t, n);
    return (int)n;
}

EXPORT int GMESDK_Str2Hex(const unsigned char* in, int inLen, unsigned char* out, int* outLen) {
    static const char digits[] = "0123456789ABCDEF";
    if (!in || !out || inLen < 0) return 0;
    for (int i = 0; i < inLen; i++) {
        out[i * 2] = (unsigned char)digits[in[i] >> 4];
        out[i * 2 + 1] = (unsigned char)digits[in[i] & 15];
    }
    if (outLen) *outLen = inLen * 2;
    return inLen * 2;
}

EXPORT int GMESDK_GenAuthBuffer(unsigned int appId, const char* roomId, const char* openId, const char* key,
                                unsigned char* out, unsigned int outLen) {
    uint8_t raw[512];
    char hex[1024];
    int hexLen = 0;
    if (!out) return 0;
    int n = GMESDK_GenAuthBufferRaw(appId, roomId, openId, key, raw, sizeof raw);
    if (n <= 0) return 0;
    GMESDK_Str2Hex(raw, n, (unsigned char*)hex, &hexLen);
    memset(raw, 0, sizeof raw);
    if ((unsigned int)hexLen >= outLen) return 0; /* leave room for the NUL terminator */
    memset(out, 0, outLen);
    memcpy(out, hex, (size_t)hexLen);
    return hexLen;
}

/* TEA, 16 rounds, big-endian words: one 8-byte block, as the stock library. */
EXPORT void OI_TeaEncryptECB_1(const unsigned char* in, const unsigned char* key, unsigned char* out) {
    uint32_t y = (uint32_t)in[0] << 24 | (uint32_t)in[1] << 16 | (uint32_t)in[2] << 8 | in[3];
    uint32_t z = (uint32_t)in[4] << 24 | (uint32_t)in[5] << 16 | (uint32_t)in[6] << 8 | in[7];
    uint32_t k[4], sum = 0;
    for (int i = 0; i < 4; i++)
        k[i] = (uint32_t)key[i * 4] << 24 | (uint32_t)key[i * 4 + 1] << 16 | (uint32_t)key[i * 4 + 2] << 8 | key[i * 4 + 3];
    for (int i = 0; i < 16; i++) {
        sum += 0x9E3779B9;
        y += ((z << 4) + k[0]) ^ (z + sum) ^ ((z >> 5) + k[1]);
        z += ((y << 4) + k[2]) ^ (y + sum) ^ ((y >> 5) + k[3]);
    }
    put32(out, y);
    put32(out + 4, z);
}

EXPORT void OI_TeaDecryptECB_1(const unsigned char* in, const unsigned char* key, unsigned char* out) {
    uint32_t y = (uint32_t)in[0] << 24 | (uint32_t)in[1] << 16 | (uint32_t)in[2] << 8 | in[3];
    uint32_t z = (uint32_t)in[4] << 24 | (uint32_t)in[5] << 16 | (uint32_t)in[6] << 8 | in[7];
    uint32_t k[4], sum = 0xE3779B90;
    for (int i = 0; i < 4; i++)
        k[i] = (uint32_t)key[i * 4] << 24 | (uint32_t)key[i * 4 + 1] << 16 | (uint32_t)key[i * 4 + 2] << 8 | key[i * 4 + 3];
    for (int i = 0; i < 16; i++) {
        z -= ((y << 4) + k[2]) ^ (y + sum) ^ ((y >> 5) + k[3]);
        y -= ((z << 4) + k[0]) ^ (z + sum) ^ ((z >> 5) + k[1]);
        sum -= 0x9E3779B9;
    }
    put32(out, y);
    put32(out + 4, z);
}
