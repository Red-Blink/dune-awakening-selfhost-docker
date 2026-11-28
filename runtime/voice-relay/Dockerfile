# Signed voice-token library for the Director (replaces its libAuthbuffer.so). Built on the
# Director's base (Alpine 3.23, musl); also writes the C-made test vectors the Go tests verify.
FROM alpine:3.23 AS authbuffer

RUN apk add --no-cache gcc musl-dev binutils
WORKDIR /src
COPY authbuffer/ ./
RUN mkdir -p /out/testdata /run/dune-voice \
    && gcc -O2 -Wall -Wextra -Werror -shared -fPIC -fvisibility=hidden -o /out/libAuthbuffer.so authbuffer.c \
    && exports="$(nm -D --defined-only /out/libAuthbuffer.so | awk '$2 == "T" && $3 !~ /^_(init|fini)$/ { print $3 }' | sort | tr '\n' ' ')" \
    && [ "$exports" = "GMESDK_GenAuthBuffer GMESDK_GenAuthBufferRaw GMESDK_Str2Hex OI_TeaDecryptECB_1 OI_TeaEncryptECB_1 " ] \
    || { echo "unexpected exports: $exports" >&2; exit 1; }
RUN gcc -O2 -Wall -Wextra -Werror -o gen_vectors gen_vectors.c \
    && gcc -O2 -Wall -Wextra -Werror -o dlopen_check dlopen_check.c \
    && printf 'port=19790\nmax_range=10000\nbitrate=24000\nenabled=1\n' > /run/dune-voice/token.conf \
    && ./gen_vectors > /out/testdata/c_vectors.txt \
    && ./dlopen_check /out/libAuthbuffer.so >> /out/testdata/c_vectors.txt

FROM golang:1.26-alpine AS build

WORKDIR /src
COPY go.mod ./
COPY *.go ./
COPY --from=authbuffer /out/testdata/ ./testdata/
RUN go test ./... \
    && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/dune-voice-relay .

FROM alpine:3.22

COPY --from=build /out/dune-voice-relay /usr/local/bin/dune-voice-relay
# Not used by the relay: voice-relay.sh copies it out for the Director (install_authbuffer).
COPY --from=authbuffer /out/libAuthbuffer.so /usr/local/lib/dune-voice/libAuthbuffer.so

# Never root. Compose replaces this with the host user's UID (`user:`), so the relay can read the
# 0600 AppKey secret without making it world-readable.
USER 1000:1000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD ["/usr/local/bin/dune-voice-relay", "-healthcheck"]
ENTRYPOINT ["/usr/local/bin/dune-voice-relay"]
