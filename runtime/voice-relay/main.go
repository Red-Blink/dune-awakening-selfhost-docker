// dune-voice-relay forwards proximity voice between Dune: Awakening clients that run the
// gme-voice-shim gmesdk.dll. Clients authenticate with the GME token the Battlegroup
// Director issues (decrypted with the same GmeAppKey), report their position, and receive
// the audio of players in range in the same room. See protocol.go for the wire format.
package main

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type config struct {
	listen       string
	appKeyFile   string
	identityFile string
	appID        uint32
	maxRange     int32
	roomPrefix   string
}

func loadConfig() (config, error) {
	c := config{
		listen:       envOr("VOICE_RELAY_LISTEN", ":19790"),
		appKeyFile:   envOr("VOICE_RELAY_APPKEY_FILE", "/run/secrets/gme-appkey"),
		identityFile: envOr("VOICE_RELAY_IDENTITY_FILE", "/run/secrets/voice-relay-identity"),
		maxRange:     int32(clampInt(os.Getenv("VOICE_RELAY_MAX_RANGE"), defaultMaxRange, 1000, 50000)),
		roomPrefix:   strings.TrimSpace(os.Getenv("VOICE_RELAY_ROOM_PREFIX")),
	}
	if v := os.Getenv("VOICE_RELAY_APPID"); v != "" {
		n, err := strconv.ParseUint(v, 10, 32)
		if err != nil {
			return c, errors.New("VOICE_RELAY_APPID must be a number")
		}
		c.appID = uint32(n)
	}
	return c, nil
}

// clampInt parses v, falling back to def when it's empty or not a number.
func clampInt(v string, def, lo, hi int) int {
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil {
		return def
	}
	return min(max(n, lo), hi)
}

// readIdentity loads the relay's static X25519 key: 64 hex characters (voice-relay.sh writes
// it with openssl rand -hex 32).
func readIdentity(path string) (*ecdh.PrivateKey, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	raw, err := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(raw) != 32 {
		return nil, errors.New("the relay identity must be 64 hex characters")
	}
	return ecdh.X25519().NewPrivateKey(raw)
}

func envOr(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

// readAppKey accepts either the bare 16-character key or an ini with a GmeAppKey= line.
func readAppKey(path string) ([]byte, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	key := strings.TrimSpace(string(b))
	if m := regexp.MustCompile(`(?m)^\s*GmeAppKey\s*=\s*(\S+)`).FindStringSubmatch(key); m != nil {
		key = m[1]
	}
	if len(key) != 16 {
		return nil, errors.New("the GME AppKey must be exactly 16 characters")
	}
	return []byte(key), nil
}

// healthcheck pings the relay on localhost and waits for the PONG.
func healthcheck(listen string) int {
	_, port, err := net.SplitHostPort(listen)
	if err != nil {
		return 1
	}
	c, err := net.Dial("udp", net.JoinHostPort("127.0.0.1", port))
	if err != nil {
		return 1
	}
	defer c.Close()
	ping := make([]byte, 13)
	copy(ping, magic)
	ping[4] = tPing
	_, _ = rand.Read(ping[5:])
	_ = c.SetDeadline(time.Now().Add(2 * time.Second))
	if _, err := c.Write(ping); err != nil {
		return 1
	}
	buf := make([]byte, 64)
	n, err := c.Read(buf)
	if err != nil || n != 13 || buf[4] != tPong || string(buf[5:13]) != string(ping[5:]) {
		return 1
	}
	return 0
}

func main() {
	check := flag.Bool("healthcheck", false, "ping the local relay and exit 0 if it answers")
	printFP := flag.Bool("fingerprint", false, "print the relay identity's fingerprint and exit")
	flag.Parse()
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	if *check {
		os.Exit(healthcheck(cfg.listen))
	}
	identity, err := readIdentity(cfg.identityFile)
	if err != nil {
		log.Fatalf("relay identity %s: %v", cfg.identityFile, err)
	}
	fp := fingerprint(identity.PublicKey().Bytes())
	if *printFP {
		fmt.Println(fp)
		return
	}
	key, err := readAppKey(cfg.appKeyFile)
	if err != nil {
		log.Fatalf("app key %s: %v", cfg.appKeyFile, err)
	}
	addr, err := net.ResolveUDPAddr("udp", cfg.listen)
	if err != nil {
		log.Fatal(err)
	}
	conn, err := net.ListenUDP("udp", addr)
	if err != nil {
		log.Fatal(err)
	}
	srv := newServer(conn, key, cfg.appID, identity, log.Printf)
	srv.logPings = os.Getenv("VOICE_RELAY_LOG_PINGS") == "1"
	srv.maxRange = cfg.maxRange
	srv.roomPrefix = cfg.roomPrefix
	log.Printf("voice relay listening on udp %s (identity %s, range %d cm, room prefix %q)",
		conn.LocalAddr(), fp, cfg.maxRange, cfg.roomPrefix)

	go func() {
		t := time.NewTicker(500 * time.Millisecond)
		for range t.C {
			srv.mu.Lock()
			srv.tick()
			srv.mu.Unlock()
		}
	}()
	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT)
		<-sig
		log.Printf("voice relay stopping")
		os.Exit(0)
	}()
	buf := make([]byte, 2048)
	for {
		n, from, err := conn.ReadFromUDP(buf)
		if err != nil {
			log.Printf("read: %v", err)
			continue
		}
		srv.mu.Lock()
		srv.handle(buf[:n], from)
		srv.mu.Unlock()
	}
}
