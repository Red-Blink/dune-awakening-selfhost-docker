FROM golang:1.26-alpine AS build

WORKDIR /src
COPY go.mod ./
COPY *.go ./
RUN go test ./... \
    && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/dune-voice-relay .

FROM alpine:3.22

COPY --from=build /out/dune-voice-relay /usr/local/bin/dune-voice-relay

# Runs as the host user's UID (compose `user:`), so it can read the 0600 AppKey secret
# without making it world-readable.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD ["/usr/local/bin/dune-voice-relay", "-healthcheck"]
ENTRYPOINT ["/usr/local/bin/dune-voice-relay"]
