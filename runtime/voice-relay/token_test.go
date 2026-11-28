package main

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// testdata/c_vectors.txt is written by authbuffer/gen_vectors.c and dlopen_check.c in the
// Dockerfile's authbuffer stage, so these tests check the C issuer against the Go verifier.
type cVector struct {
	name, openID, room, hex, hints string
	appID, issued, expires           uint32 // issued/expires 0: made with the real clock
}

func loadCVectors(t *testing.T) ([]cVector, [][3]string) {
	t.Helper()
	f, err := os.Open("testdata/c_vectors.txt")
	if err != nil {
		t.Fatalf("%v (the vectors come from the Dockerfile's authbuffer stage: run the tests through docker build)", err)
	}
	defer f.Close()
	var toks []cVector
	var teas [][3]string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 4096), 4096)
	for sc.Scan() {
		c := strings.Split(sc.Text(), "\t")
		switch c[0] {
		case "token":
			if len(c) != 9 {
				t.Fatalf("bad vector line %q", sc.Text())
			}
			num := func(s string) uint32 {
				if s == "-" {
					return 0
				}
				v, err := strconv.ParseUint(s, 10, 32)
				if err != nil {
					t.Fatal(err)
				}
				return uint32(v)
			}
			toks = append(toks, cVector{name: c[1], appID: num(c[2]), openID: c[3], room: c[4],
				issued: num(c[5]), expires: num(c[6]), hex: c[7], hints: c[8]})
		case "tea":
			teas = append(teas, [3]string{c[1], c[2], c[3]})
		}
	}
	if len(toks) < 9 || len(teas) != 1 {
		t.Fatalf("expected at least 9 token vectors and 1 TEA vector, got %d and %d", len(toks), len(teas))
	}
	return toks, teas
}

// formatHints renders hints the way gen_vectors.c writes them.
func formatHints(hs []tokenHint) string {
	if len(hs) == 0 {
		return "-"
	}
	var parts []string
	for _, h := range hs {
		var v string
		switch h.Tag {
		case hintHost:
			v = string(h.Value)
		case hintPort, hintMinShim:
			v = strconv.Itoa(int(binary.BigEndian.Uint16(h.Value)))
		case hintRange, hintBitrate:
			v = strconv.Itoa(int(binary.BigEndian.Uint32(h.Value)))
		case hintEnabled:
			v = strconv.Itoa(int(h.Value[0]))
		default:
			v = hex.EncodeToString(h.Value)
		}
		parts = append(parts, fmt.Sprintf("%d=%s", h.Tag, v))
	}
	return strings.Join(parts, ",")
}

func TestCVectorsVerify(t *testing.T) {
	toks, _ := loadCVectors(t)
	for _, v := range toks {
		now := time.Unix(int64(v.issued)+1, 0)
		if v.issued == 0 {
			now = time.Now()
		}
		got, err := decodeToken(v.hex, []byte(testAppKey), now)
		if err != nil {
			t.Fatalf("%s: %v", v.name, err)
		}
		if got.OpenID != v.openID || got.RoomID != v.room || got.AppID != v.appID {
			t.Fatalf("%s: got openId=%q room=%q appId=%d", v.name, got.OpenID, got.RoomID, got.AppID)
		}
		if v.issued != 0 && (got.IssuedAt != v.issued || got.ExpiresAt != v.expires) {
			t.Fatalf("%s: got window %d-%d, want %d-%d", v.name, got.IssuedAt, got.ExpiresAt, v.issued, v.expires)
		}
		if v.issued == 0 && got.ExpiresAt-got.IssuedAt != 24*3600 {
			t.Fatalf("%s: default TTL is %d s", v.name, got.ExpiresAt-got.IssuedAt)
		}
		if h := formatHints(got.Hints); h != v.hints {
			t.Fatalf("%s: hints %s, want %s", v.name, h, v.hints)
		}
		if v.hex != strings.ToUpper(v.hex) {
			t.Fatalf("%s: the Director's hex is uppercase", v.name)
		}
	}
}

func TestCVectorsTTLClamp(t *testing.T) {
	toks, _ := loadCVectors(t)
	want := map[string]uint32{"ttl-clamped-high": 168 * 3600, "ttl-clamped-low": 3600, "ttl-default": 24 * 3600}
	for _, v := range toks {
		if w, ok := want[v.name]; ok {
			if v.expires-v.issued != w {
				t.Fatalf("%s: TTL %d s, want %d", v.name, v.expires-v.issued, w)
			}
			delete(want, v.name)
		}
	}
	if len(want) != 0 {
		t.Fatalf("missing vectors: %v", want)
	}
}

func TestCTeaMatchesGo(t *testing.T) {
	_, teas := loadCVectors(t)
	key, _ := hex.DecodeString(teas[0][0])
	in, _ := hex.DecodeString(teas[0][1])
	k, err := teaKey(key)
	if err != nil {
		t.Fatal(err)
	}
	out := make([]byte, 8)
	teaEncryptBlock(k, out, in)
	if hex.EncodeToString(out) != teas[0][2] {
		t.Fatalf("TEA: Go %x, C %s", out, teas[0][2])
	}
}

func TestEveryByteFlipRejected(t *testing.T) {
	toks, _ := loadCVectors(t)
	for _, v := range toks {
		if v.name != "all-hints" {
			continue
		}
		raw, _ := hex.DecodeString(v.hex)
		now := time.Unix(int64(v.issued)+1, 0)
		for i := range raw {
			for _, bit := range []byte{0x01, 0x80} {
				b := append([]byte(nil), raw...)
				b[i] ^= bit
				if _, err := verifyTokenV2(b, []byte(testAppKey), now); err == nil {
					t.Fatalf("flip of byte %d bit %#x accepted", i, bit)
				}
			}
		}
		return
	}
	t.Fatal("all-hints vector missing")
}

func TestTokenWindow(t *testing.T) {
	key := []byte(testAppKey)
	issued := time.Unix(1764300000, 0)
	mk := func(ttl time.Duration) []byte {
		b, err := mintToken(key, 7, "1", "r", issued, ttl, nil)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	cases := []struct {
		name string
		tok  []byte
		now  time.Time
		ok   bool
		exp  bool
	}{
		{"fresh", mk(24 * time.Hour), issued, true, false},
		{"small clock skew", mk(24 * time.Hour), issued.Add(-59 * time.Second), true, false},
		{"issued in the future", mk(24 * time.Hour), issued.Add(-61 * time.Second), false, false},
		{"last second", mk(24 * time.Hour), issued.Add(24*time.Hour - time.Second), true, false},
		{"expired", mk(24 * time.Hour), issued.Add(24 * time.Hour), false, true},
		{"max TTL", mk(168 * time.Hour), issued, true, false},
		{"TTL over 168 h", mk(169 * time.Hour), issued, false, false},
		{"zero TTL", mk(0), issued, false, false},
	}
	for _, c := range cases {
		_, err := verifyTokenV2(c.tok, key, c.now)
		if (err == nil) != c.ok || (err == errTokenExpired) != c.exp {
			t.Fatalf("%s: err=%v", c.name, err)
		}
	}
}

func TestTokenRejects(t *testing.T) {
	key := []byte(testAppKey)
	now := time.Unix(1764300000, 0)
	good, err := mintToken(key, 7, "10005", "room", now, time.Hour, []tokenHint{{hintPort, []byte{0x4d, 0x4e}}, {99, []byte("x")}})
	if err != nil {
		t.Fatal(err)
	}
	got, err := verifyTokenV2(good, key, now)
	if err != nil || formatHints(got.Hints) != "2=19790,99=78" {
		t.Fatalf("good token: %v %s", err, formatHints(got.Hints))
	}
	if _, err := verifyTokenV2(good, []byte("fedcba9876543210"), now); err == nil {
		t.Fatal("wrong key accepted")
	}
	if _, err := verifyTokenV2(append(append([]byte(nil), good...), 0), key, now); err == nil {
		t.Fatal("trailing byte accepted")
	}
	if _, err := verifyTokenV2(good[:len(good)-1], key, now); err == nil {
		t.Fatal("short token accepted")
	}
	for _, v := range directorVectors {
		if _, err := decodeToken(v.token, key, now); err != errStockToken {
			t.Fatalf("stock TEA token: got %v, want errStockToken", err)
		}
	}
	if _, err := decodeToken(strings.Repeat("A", 2*tokenMaxBytes+2), key, now); err == nil {
		t.Fatal("over-long hex accepted")
	}
	if _, err := decodeToken("zz", key, now); err == nil {
		t.Fatal("non-hex accepted")
	}
	// A correctly signed token whose lengths don't add up is still refused.
	bad := append([]byte(nil), good[:len(good)-tokenMACLen]...)
	bad = append(bad, 0x05) // stray byte after the TLV
	bad = resign(key, bad)
	if _, err := verifyTokenV2(bad, key, now); err == nil {
		t.Fatal("bad layout accepted")
	}
}

func TestMalformedHintsRefused(t *testing.T) {
	key := []byte(testAppKey)
	now := time.Unix(1764300000, 0)
	good, _ := mintToken(key, 7, "1", "r", now, time.Hour, []tokenHint{{hintEnabled, []byte{1}}})
	body := append([]byte(nil), good[:len(good)-tokenMACLen]...)
	body[len(body)-2] = 5 // entry claims 5 value bytes, has 1
	if _, err := verifyTokenV2(resign(key, body), key, now); err == nil {
		t.Fatal("malformed hint accepted")
	}
}

func resign(key, body []byte) []byte { return appendMAC(key, body) }

func FuzzVerifyTokenV2(f *testing.F) {
	now := time.Unix(1764300000, 0)
	b, _ := mintToken([]byte(testAppKey), 7, "10005", "room", now, time.Hour, []tokenHint{{hintHost, []byte("h")}})
	f.Add(b)
	f.Fuzz(func(t *testing.T, raw []byte) {
		_, _ = verifyTokenV2(raw, []byte(testAppKey), now)
		_, _ = verifyTokenV2(appendMAC([]byte(testAppKey), append([]byte(nil), raw...)), []byte(testAppKey), now)
	})
}

func TestParseHintsRoundTrip(t *testing.T) {
	const spec = "1=voice.example.net,2=19790,3=10000,4=24000,5=0,6=3"
	hs, err := parseHints(spec)
	if err != nil || formatHints(hs) != spec {
		t.Fatalf("got %s, %v", formatHints(hs), err)
	}
	for _, bad := range []string{"7=1", "2=x", "x", "0=1"} {
		if _, err := parseHints(bad); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
}
