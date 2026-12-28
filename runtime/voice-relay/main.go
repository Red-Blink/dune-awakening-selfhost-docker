// dune-voice-relay forwards proximity voice between Dune: Awakening clients that run the
// gme-voice-shim gmesdk.dll. Clients authenticate with the signed voice token the Battlegroup
// Director issues (checked with the same GmeAppKey), report their position, and receive
// the audio of players in range in the same room. See protocol.go for the wire format.
package main

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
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
	presenceFile string
	sessionsFile string
}

func loadConfig() (config, error) {
	c := config{
		listen:       envOr("VOICE_RELAY_LISTEN", ":19790"),
		appKeyFile:   envOr("VOICE_RELAY_APPKEY_FILE", "/run/secrets/gme-appkey"),
		identityFile: envOr("VOICE_RELAY_IDENTITY_FILE", "/run/secrets/voice-relay-identity"),
		maxRange:     int32(clampInt(os.Getenv("VOICE_RELAY_MAX_RANGE"), defaultMaxRange, 1000, 50000)),
		roomPrefix:   strings.TrimSpace(os.Getenv("VOICE_RELAY_ROOM_PREFIX")),
		presenceFile: envOr("VOICE_RELAY_PRESENCE_FILE", "/run/voice-presence/state.tsv"),
		sessionsFile: envOr("VOICE_RELAY_SESSIONS_FILE", "/run/voice/sessions.tsv"),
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

// parseHints reads "tag=value,..." (as gen_vectors.c prints them): 1 is a host, 2 and 6 are
// u16, 3 and 4 u32, 5 a byte.
func parseHints(s string) ([]tokenHint, error) {
	var hs []tokenHint
	if s == "" {
		return nil, nil
	}
	for _, part := range strings.Split(s, ",") {
		k, v, ok := strings.Cut(part, "=")
		tag, err := strconv.Atoi(k)
		if !ok || err != nil || tag < 1 || tag > 6 {
			return nil, fmt.Errorf("bad hint %q", part)
		}
		if tag == hintHost {
			hs = append(hs, tokenHint{byte(tag), []byte(v)})
			continue
		}
		n, err := strconv.ParseUint(v, 10, 32)
		if err != nil {
			return nil, fmt.Errorf("bad hint %q", part)
		}
		switch tag {
		case hintPort, hintMinShim:
			hs = append(hs, tokenHint{byte(tag), binary.BigEndian.AppendUint16(nil, uint16(n))})
		case hintRange, hintBitrate:
			hs = append(hs, tokenHint{byte(tag), binary.BigEndian.AppendUint32(nil, uint32(n))})
		case hintEnabled:
			hs = append(hs, tokenHint{byte(tag), []byte{byte(n)}})
		}
	}
	return hs, nil
}

// mintTokenCmd reads only the AppKey file and prints only the token. -expired makes one that
// ran out an hour ago (for the shim's end-to-end test).
func mintTokenCmd(cfg config, voice, room string, ttlHours int, hintSpec string, expired bool) int {
	if voice == "" || room == "" || ttlHours < 1 || ttlHours > 168 {
		fmt.Fprintln(os.Stderr, "-mint-token needs -voice, -room and -ttl 1-168")
		return 2
	}
	hints, err := parseHints(hintSpec)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	key, err := readAppKey(cfg.appKeyFile)
	if err != nil {
		fmt.Fprintln(os.Stderr, "app key", cfg.appKeyFile+":", err)
		return 1
	}
	issued := time.Now()
	if expired {
		issued = issued.Add(-time.Duration(ttlHours)*time.Hour - time.Hour)
	}
	tok, err := mintToken(key, cfg.appID, voice, room, issued, time.Duration(ttlHours)*time.Hour, hints)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println(strings.ToUpper(hex.EncodeToString(tok)))
	return 0
}

func main() {
	showVersion := flag.Bool("version", false, "print the version and exit")
	feedMode := flag.Bool("presence", false, "run the presence feed instead of the relay")
	feedCheck := flag.Bool("presence-healthcheck", false, "exit 0 if the presence feed's file is fresh")
	sessions := flag.Bool("sessions", false, "print who is connected to the running relay and exit")
	check := flag.Bool("healthcheck", false, "ping the local relay and exit 0 if it answers")
	printFP := flag.Bool("fingerprint", false, "print the relay identity's fingerprint and exit")
	mint := flag.Bool("mint-token", false, "print a signed voice token for -voice and -room (tests), then exit")
	mintVoice := flag.String("voice", "", "with -mint-token: the voice ID")
	mintRoom := flag.String("room", "", "with -mint-token: the room")
	mintTTL := flag.Int("ttl", 24, "with -mint-token: hours the token is valid (1-168)")
	mintHints := flag.String("hints", "", `with -mint-token: hints as "tag=value,...", e.g. "2=19790,5=0"`)
	mintExpired := flag.Bool("expired", false, "with -mint-token: a token that has already expired")
	flag.Parse()
	if *showVersion {
		fmt.Println("dune-voice-relay", version)
		return
	}
	switch {
	case *feedMode:
		runFeed()
		return
	case *feedCheck:
		if !feedHealthy(filepath.Join(envOr("VOICE_PRESENCE_OUT_DIR", "/run/voice-presence"), "state.tsv")) {
			os.Exit(1)
		}
		return
	}
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	if *sessions {
		b, err := readIfSmall(cfg.sessionsFile)
		if err != nil || b == nil {
			log.Fatal("no session report")
		}
		_, _ = os.Stdout.Write(b)
		return
	}
	if *check {
		os.Exit(healthcheck(cfg.listen))
	}
	if *mint {
		os.Exit(mintTokenCmd(cfg, *mintVoice, *mintRoom, *mintTTL, *mintHints, *mintExpired))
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
	log.Printf("voice relay %s listening on udp %s (identity %s, range %d cm, room prefix %q)",
		version, conn.LocalAddr(), fp, cfg.maxRange, cfg.roomPrefix)

	loader := &presenceLoader{path: cfg.presenceFile}
	if p := loader.poll(log.Printf); p != nil {
		srv.presence = p
	}
	go func() {
		reportSessions := true
		for range time.Tick(time.Second) {
			p := loader.poll(log.Printf)
			srv.mu.Lock()
			if p != nil {
				srv.presence = p
			}
			report := srv.sessionReport()
			srv.mu.Unlock()
			if !reportSessions {
				continue
			}
			if err := writeFileAtomic(cfg.sessionsFile, report, 0o600); err != nil {
				log.Printf("session report off: %v", err)
				reportSessions = false
			}
		}
	}()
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
