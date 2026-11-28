/*
 * Loads the built libAuthbuffer.so the way the Director does (dlopen + symbol lookup), calls
 * GMESDK_GenAuthBuffer with the real clock and /run/dune-voice/token.conf, and prints one
 * vector line in gen_vectors.c's format (issuedAt/expiresAt "-": checked against the clock).
 */
#include <dlfcn.h>
#include <stdio.h>
#include <string.h>

typedef int (*gen_fn)(unsigned int, const char*, const char*, const char*, unsigned char*, unsigned int);

int main(int argc, char** argv) {
    static const char* names[] = {"GMESDK_GenAuthBuffer", "GMESDK_GenAuthBufferRaw", "GMESDK_Str2Hex",
                                  "OI_TeaEncryptECB_1", "OI_TeaDecryptECB_1"};
    void* h = dlopen(argc > 1 ? argv[1] : "./libAuthbuffer.so", RTLD_NOW | RTLD_LOCAL);
    if (!h) {
        fprintf(stderr, "dlopen_check: %s\n", dlerror());
        return 1;
    }
    for (unsigned i = 0; i < sizeof names / sizeof *names; i++) {
        if (!dlsym(h, names[i])) {
            fprintf(stderr, "dlopen_check: missing export %s\n", names[i]);
            return 1;
        }
    }
    gen_fn gen = (gen_fn)dlsym(h, "GMESDK_GenAuthBuffer");
    unsigned char out[1024];
    int n = gen(1000000001u, "sh372e084875362ee5krlquy_0_Survival_1", "10005", "0123456789abcdef", out, sizeof out);
    if (n <= 0) {
        fprintf(stderr, "dlopen_check: GMESDK_GenAuthBuffer returned %d\n", n);
        return 1;
    }
    printf("token\tdlopen\t1000000001\t10005\tsh372e084875362ee5krlquy_0_Survival_1\t-\t-\t%.*s\t"
           "2=19790,3=10000,4=24000,5=1\n",
           n, (const char*)out);
    return 0;
}
