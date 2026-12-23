package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"
)

type sent struct {
	to  string
	pkt []byte
}

type fakeConn struct{ out []sent }

func (f *fakeConn) WriteToUDP(b []byte, a *net.UDPAddr) (int, error) {
	f.out = append(f.out, sent{a.String(), bytes.Clone(b)})
	return len(b), nil
}

func (f *fakeConn) take(addr *net.UDPAddr) [][]byte {
	var mine [][]byte
	rest := f.out[:0]
	for _, s := range f.out {
		if s.to == addr.String() {
			mine = append(mine, s.pkt)
		} else {
			rest = append(rest, s)
		}
	}
	f.out = rest
	return mine
}

type testClock struct{ t time.Time }

func (c *testClock) now() time.Time { return c.t }

func newTestServer(t *testing.T) (*server, *fakeConn, *testClock) {
	t.Helper()
	fc := &fakeConn{}
	clk := &testClock{t: time.Unix(1_800_000_000, 0)}
	id, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	s := newServer(fc, []byte(testAppKey), 0, id, t.Logf)
	s.now = clk.now
	return s, fc, clk
}

// testClient speaks the client side of protocol.go.
type testClient struct {
	t       *testing.T
	s       *server
	fc      *fakeConn
	addr    *net.UDPAddr
	session uint64
	keys    sessionKeys
	seq     uint64
	recv    replayWindow
	static  []byte
}

var nextPort = 40000

func nextAddr() *net.UDPAddr {
	nextPort++
	return &net.UDPAddr{IP: net.IPv4(10, 0, byte(nextPort>>8), byte(nextPort)), Port: nextPort}
}

func helloPkt(pub, cookie []byte) []byte {
	h := make([]byte, helloMinLen)
	copy(h, magic)
	h[4], h[5] = tHello, protoVer
	copy(h[6:], pub)
	copy(h[38:], cookie)
	return h
}

func newClient(t *testing.T, s *server, fc *fakeConn) *testClient {
	return newClientAt(t, s, fc, nextAddr())
}

// newClientAt runs the full handshake: HELLO, RETRY, HELLO with the cookie, CHALLENGE.
func newClientAt(t *testing.T, s *server, fc *fakeConn, addr *net.UDPAddr) *testClient {
	t.Helper()
	c := &testClient{t: t, s: s, fc: fc, addr: addr}
	priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	pub := priv.PublicKey().Bytes()
	s.handle(helloPkt(pub, nil), c.addr)
	got := fc.take(c.addr)
	if len(got) != 1 || len(got[0]) != retryLen || got[0][4] != tRetry {
		t.Fatalf("expected one RETRY, got %d packets", len(got))
	}
	s.handle(helloPkt(pub, got[0][5:]), c.addr)
	got = fc.take(c.addr)
	if len(got) != 1 || len(got[0]) != challengeLen || got[0][4] != tChallenge {
		t.Fatalf("expected one %d-byte CHALLENGE, got %d packets", challengeLen, len(got))
	}
	ch := got[0]
	c.session = binary.BigEndian.Uint64(ch[5:])
	eph, err := ecdh.X25519().NewPublicKey(ch[13:45])
	if err != nil {
		t.Fatal(err)
	}
	static, err := ecdh.X25519().NewPublicKey(ch[45:77])
	if err != nil {
		t.Fatal(err)
	}
	c.static = ch[45:77]
	dh1, _ := priv.ECDH(eph)
	dh2, _ := priv.ECDH(static)
	if c.keys, err = deriveKeys(append(dh1, dh2...), handshakeSalt(ch[77:93], pub, ch[13:45], ch[45:77])); err != nil {
		t.Fatal(err)
	}
	return c
}

func (c *testClient) sendInner(inner []byte) {
	c.seq++
	c.s.handle(sealPacket(c.keys.c2s, c.session, c.seq, inner), c.addr)
}

// inbox decrypts everything the relay sent this client since the last call.
func (c *testClient) inbox() [][]byte {
	var msgs [][]byte
	for _, p := range c.fc.take(c.addr) {
		_, seq, ok := parseSealedHeader(p)
		if !ok {
			c.t.Fatalf("unexpected plain packet type %#x", p[4])
		}
		inner, err := openPacket(c.keys.s2c, p)
		if err != nil || !c.recv.accept(seq) {
			c.t.Fatalf("bad packet from relay: %v", err)
		}
		msgs = append(msgs, inner)
	}
	return msgs
}

func token(t *testing.T, openID, room string) string {
	b, err := mintToken([]byte(testAppKey), 1000000001, openID, room, time.Unix(1_800_000_000, 0), 24*time.Hour, nil)
	if err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

// expiredToken ran out one second before the test clock.
func expiredToken(t *testing.T, openID, room string) string {
	b, err := mintToken([]byte(testAppKey), 1000000001, openID, room, time.Unix(1_800_000_000-3600, 0), time.Hour, nil)
	if err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

// stockToken is a well-formed Director TEA token, which the relay no longer accepts.
func stockToken(t *testing.T, openID, room string) string {
	enc, err := symmetryEncrypt(encodeAuthPlain(authBuffer{Version: 1, OpenID: openID, AppID: 1000000001,
		Expiry: directorExpiry, Privileges: directorPrivileges, RoomID: room}), []byte(testAppKey), func(n int) []byte {
		b := make([]byte, n)
		_, _ = rand.Read(b)
		return b
	})
	if err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(enc)
}

func authMsg(voice, room, tok string) []byte {
	b := []byte{mAuth}
	b = appendStr16(b, voice)
	b = appendStr16(b, room)
	return appendStr16(b, tok)
}

func stateMsg(x, y, z, rng int32) []byte {
	b := []byte{mState}
	for _, v := range []int32{x, y, z, rng, 105, 1} {
		b = binary.BigEndian.AppendUint32(b, uint32(v))
	}
	return b
}

func audioMsg(seq uint32, payload string) []byte {
	b := binary.BigEndian.AppendUint32([]byte{mAudio}, seq)
	return append(append(b, 0), payload...)
}

func joinAt(t *testing.T, s *server, fc *fakeConn, addr *net.UDPAddr, voice, room string, x, y int32) *testClient {
	t.Helper()
	c := newClientAt(t, s, fc, addr)
	c.sendInner(authMsg(voice, room, token(t, voice, room)))
	if m := c.inbox(); len(m) != 1 || m[0][0] != mWelcome {
		t.Fatalf("%s: expected WELCOME, got %v", voice, m)
	}
	c.sendInner(stateMsg(x, y, 0, 10000))
	return c
}

func join(t *testing.T, s *server, fc *fakeConn, voice, room string, x, y int32) *testClient {
	return joinAt(t, s, fc, nextAddr(), voice, room, x, y)
}

func peersIn(msgs [][]byte) (ids []string, found bool) {
	for _, m := range msgs {
		if m[0] != mPeers {
			continue
		}
		r := &reader{b: m[1:]}
		n := int(r.u16())
		ids = nil
		for i := 0; i < n; i++ {
			ids = append(ids, r.str8())
		}
		found = true
	}
	return ids, found
}

func audioIn(msgs [][]byte) []string {
	var out []string
	for _, m := range msgs {
		if m[0] != mAudioFwd {
			continue
		}
		r := &reader{b: m[1:]}
		id := r.str8()
		seq := r.u32()
		r.u8()
		out = append(out, fmt.Sprintf("%s#%d:%s", id, seq, r.b))
	}
	return out
}

func TestPingPong(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 5}
	ping := append([]byte(magic), tPing, 1, 2, 3, 4, 5, 6, 7, 8)
	s.handle(ping, a)
	got := fc.take(a)
	if len(got) != 1 || got[0][4] != tPong || !bytes.Equal(got[0][5:], ping[5:]) {
		t.Fatalf("bad pong: %v", got)
	}
}

func TestShortOrOldHelloIgnored(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 6}
	hello := helloPkt(make([]byte, 32), nil)[:helloMinLen-1] // a reply must never be larger than its request
	s.handle(hello, a)
	v1 := helloPkt(make([]byte, 32), nil)
	v1[5] = 1
	s.handle(v1, a)
	old := append([]byte("DVR1"), helloPkt(make([]byte, 32), nil)[4:]...)
	s.handle(old, a)
	if len(fc.out) != 0 {
		t.Fatal("answered a short, version-1 or DVR1 HELLO")
	}
}

// No plain reply is larger than the packet that caused it.
func TestNoAmplification(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := nextAddr()
	priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	h := helloPkt(priv.PublicKey().Bytes(), nil)
	s.handle(h, a)
	r := fc.take(a)
	if len(r) != 1 || len(r[0]) > len(h) {
		t.Fatalf("RETRY %d bytes for a %d-byte HELLO", len(r[0]), len(h))
	}
	h = helloPkt(priv.PublicKey().Bytes(), r[0][5:])
	s.handle(h, a)
	if r = fc.take(a); len(r) != 1 || len(r[0]) > len(h) {
		t.Fatalf("CHALLENGE larger than HELLO")
	}
}

// The reviewer's PoC: HELLOs from many forged sources used to fill the pending slots. Without
// cookies they now get only RETRYs (sent to the forged addresses) and no state.
func TestCookieStopsForgedHelloFlood(t *testing.T) {
	s, fc, _ := newTestServer(t)
	for i := 0; i < 1000; i++ {
		priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
		forged := &net.UDPAddr{IP: net.IPv4(198, 51, byte(i>>8), byte(i)), Port: 1000 + i}
		s.handle(helloPkt(priv.PublicKey().Bytes(), nil), forged)
		// A guessed cookie is no better than none.
		s.handle(helloPkt(priv.PublicKey().Bytes(), bytes.Repeat([]byte{byte(i)}, cookieLen)), forged)
	}
	if len(s.sessions) != 0 {
		t.Fatalf("%d sessions created without a valid cookie", len(s.sessions))
	}
	fc.out = nil
	join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
}

func TestCookieBoundToAddressKeyAndTime(t *testing.T) {
	s, fc, clk := newTestServer(t)
	a := nextAddr()
	priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	pub := priv.PublicKey().Bytes()
	s.handle(helloPkt(pub, nil), a)
	cookie := fc.take(a)[0][5:]

	other := &net.UDPAddr{IP: a.IP, Port: a.Port + 1}
	s.handle(helloPkt(pub, cookie), other)
	other2, _ := ecdh.X25519().GenerateKey(rand.Reader)
	s.handle(helloPkt(other2.PublicKey().Bytes(), cookie), a)
	if len(s.sessions) != 0 {
		t.Fatal("cookie accepted from another port or for another key")
	}
	clk.t = clk.t.Add(cookieEpoch) // the previous epoch is still accepted
	s.handle(helloPkt(pub, cookie), a)
	if len(s.sessions) != 1 {
		t.Fatal("cookie from the previous epoch rejected")
	}
	clk.t = clk.t.Add(2 * cookieEpoch)
	b := nextAddr()
	s.handle(helloPkt(pub, nil), b)
	stale := fc.take(b)[0][5:]
	clk.t = clk.t.Add(3 * cookieEpoch)
	s.handle(helloPkt(pub, stale), b)
	if len(s.sessions) != 1 {
		t.Fatal("stale cookie accepted")
	}
}

// Keys depend on the relay's static key, so a man in the middle who substitutes its own can't
// read the session.
func TestKeysNeedRelayStaticKey(t *testing.T) {
	s, fc, _ := newTestServer(t)
	c := newClient(t, s, fc)
	if !bytes.Equal(c.static, s.identity.PublicKey().Bytes()) {
		t.Fatal("CHALLENGE doesn't carry the relay's static key")
	}
	if fingerprint(c.static) != fingerprint(s.identity.PublicKey().Bytes()) || len(fingerprint(c.static)) != 32 {
		t.Fatal("fingerprint")
	}
	// The same handshake without the static half of the key agreement gives other keys.
	c.sendInner(authMsg("10005", "bg_0_Survival_1", token(t, "10005", "bg_0_Survival_1")))
	pkts := fc.take(c.addr)
	if len(pkts) != 1 {
		t.Fatalf("expected WELCOME, got %d packets", len(pkts))
	}
	if _, err := openPacket(c.keys.s2c, pkts[0]); err != nil {
		t.Fatal(err)
	}
	wrong, _ := deriveKeys(make([]byte, 64), handshakeSalt(make([]byte, 16), nil, nil, nil))
	if _, err := openPacket(wrong.s2c, pkts[0]); err == nil {
		t.Fatal("opened with keys that don't include the static key agreement")
	}
}

func TestAuthRejects(t *testing.T) {
	s, fc, _ := newTestServer(t)
	cases := []struct {
		name               string
		voice, room, token string
		reason             byte
	}{
		{"other voice ID", "10005", "bg_0_Survival_1", token(t, "13628", "bg_0_Survival_1"), rejectMismatch},
		{"other room", "10005", "bg_0_Survival_1", token(t, "10005", "bg_0_Overmap"), rejectMismatch},
		{"garbage", "10005", "bg_0_Survival_1", "00112233445566778899aabbccddeeff", rejectBadToken},
		{"stock TEA token", "10005", "bg_0_Survival_1", stockToken(t, "10005", "bg_0_Survival_1"), rejectBadToken},
		{"expired", "10005", "bg_0_Survival_1", expiredToken(t, "10005", "bg_0_Survival_1"), rejectExpired},
	}
	for _, tc := range cases {
		c := newClient(t, s, fc)
		c.sendInner(authMsg(tc.voice, tc.room, tc.token))
		m := c.inbox()
		if len(m) != 1 || m[0][0] != mReject || m[0][1] != tc.reason {
			t.Fatalf("%s: expected REJECT %d, got %v", tc.name, tc.reason, m)
		}
		if len(s.sessions) != 0 {
			t.Fatalf("%s: rejected session kept", tc.name)
		}
	}
	// Unauthenticated sessions can't send state or audio.
	c := newClient(t, s, fc)
	c.sendInner(audioMsg(1, "x"))
	if m := c.inbox(); len(m) != 1 || m[0][1] != rejectNotAuthed {
		t.Fatalf("expected REJECT not-authed, got %v", m)
	}
}

func TestRoomPrefix(t *testing.T) {
	s, fc, _ := newTestServer(t)
	s.roomPrefix = "sh-abc_"
	c := newClient(t, s, fc)
	c.sendInner(authMsg("10005", "Survival", token(t, "10005", "Survival")))
	if m := c.inbox(); len(m) != 1 || m[0][0] != mReject || m[0][1] != rejectMismatch {
		t.Fatalf("room outside the prefix accepted: %v", m)
	}
	join(t, s, fc, "10005", "sh-abc_0_Survival_1", 0, 0)
}

func TestFailedAuthsBlockIP(t *testing.T) {
	s, fc, clk := newTestServer(t)
	ip := net.IPv4(203, 0, 113, 9)
	for i := 0; i < authFailLimit; i++ {
		c := newClientAt(t, s, fc, &net.UDPAddr{IP: ip, Port: 5000 + i})
		c.sendInner(authMsg("10005", "bg_0_Survival_1", "00112233445566778899aabbccddeeff"))
		c.inbox()
	}
	a := &net.UDPAddr{IP: ip, Port: 6000}
	priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	s.handle(helloPkt(priv.PublicKey().Bytes(), nil), a)
	if got := fc.take(a); len(got) != 0 {
		t.Fatal("blocked IP still gets handshake replies")
	}
	clk.t = clk.t.Add(authFailWindow + time.Second)
	s.tick()
	newClientAt(t, s, fc, a) // unblocked
}

func TestStatsSummary(t *testing.T) {
	s, fc, clk := newTestServer(t)
	var lines []string
	s.logf = func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	stats := func() []string {
		var out []string
		for _, l := range lines {
			if strings.HasPrefix(l, "last ") {
				out = append(out, l)
			}
		}
		return out
	}
	s.tick() // starts the period
	clk.t = clk.t.Add(statsEvery)
	s.tick()
	if len(stats()) != 0 {
		t.Fatalf("idle relay logged a summary: %v", stats())
	}
	a := join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
	b := join(t, s, fc, "13628", "bg_0_Survival_1", 100, 0)
	for i := 0; i < 3; i++ {
		a.sendInner(audioMsg(uint32(i+1), "abc"))
	}
	_ = b
	clk.t = clk.t.Add(statsEvery)
	s.tick()
	got := stats()
	if len(got) != 1 || !strings.Contains(got[0], "2 in relay, 1 room(s)") || !strings.Contains(got[0], "audio 3 frames in, 3 forwarded") {
		t.Fatalf("summary: %v", got)
	}
	lines = nil
	clk.t = clk.t.Add(30 * time.Second) // not a full period yet
	s.tick()
	if len(stats()) != 0 {
		t.Fatalf("summary before the period ended: %v", stats())
	}
}

func TestLogsBlockStockTokenAndExpiry(t *testing.T) {
	s, fc, _ := newTestServer(t)
	var lines []string
	s.logf = func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	ip := net.IPv4(203, 0, 113, 10)
	for i := 0; i < authFailLimit; i++ {
		c := newClientAt(t, s, fc, &net.UDPAddr{IP: ip, Port: 5000 + i})
		c.sendInner(authMsg("10005", "bg_0_Survival_1", stockToken(t, "10005", "bg_0_Survival_1")))
		c.inbox()
	}
	all := strings.Join(lines, "\n")
	if !strings.Contains(all, "stock Director token") {
		t.Fatalf("stock token not named:\n%s", all)
	}
	if n := strings.Count(all, "blocking new handshakes from 203.0.113.10"); n != 1 {
		t.Fatalf("block logged %d times:\n%s", n, all)
	}
	lines = nil
	join(t, s, fc, "13628", "bg_0_Survival_1", 0, 0)
	if !strings.Contains(strings.Join(lines, "\n"), "token valid until 2027-01-16 08:00 UTC") {
		t.Fatalf("join line has no expiry: %v", lines)
	}
}

func TestRejectLogsQuotedAndLimited(t *testing.T) {
	fc := &fakeConn{}
	id, _ := ecdh.X25519().GenerateKey(rand.Reader)
	var logs []string
	s := newServer(fc, []byte(testAppKey), 0, id, func(f string, a ...any) { logs = append(logs, fmt.Sprintf(f, a...)) })
	clk := &testClock{t: time.Unix(1_800_000_000, 0)}
	s.now = clk.now
	ip := net.IPv4(203, 0, 113, 10)
	for i := 0; i < 3; i++ {
		c := newClientAt(t, s, fc, &net.UDPAddr{IP: ip, Port: 7000 + i})
		c.sendInner(authMsg("1\nforged line", "r", "00112233445566778899aabbccddeeff"))
	}
	if len(logs) != 1 {
		t.Fatalf("expected one rate-limited reject line, got %d", len(logs))
	}
	if strings.Contains(logs[0], "\n") || !strings.Contains(logs[0], `"1\nforged line"`) {
		t.Fatalf("voice ID not quoted: %s", logs[0])
	}
}

func TestRangeRoomAndForwarding(t *testing.T) {
	s, fc, clk := newTestServer(t)
	a := join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
	b := join(t, s, fc, "13628", "bg_0_Survival_1", 6000, 8000) // 100 m away: exactly in range
	far := join(t, s, fc, "10007", "bg_0_Survival_1", 20001, 0)
	other := join(t, s, fc, "10008", "bg_0_Overmap", 0, 0) // same spot, other room
	s.tick()
	if ids, ok := peersIn(a.inbox()); !ok || fmt.Sprint(ids) != "[13628]" {
		t.Fatalf("a peers = %v", ids)
	}
	if ids, _ := peersIn(b.inbox()); fmt.Sprint(ids) != "[10005]" {
		t.Fatalf("b peers = %v", ids)
	}
	if ids, _ := peersIn(far.inbox()); len(ids) != 0 {
		t.Fatalf("far peers = %v", ids)
	}
	if ids, _ := peersIn(other.inbox()); len(ids) != 0 {
		t.Fatalf("other-room peers = %v", ids)
	}

	a.sendInner(audioMsg(7, "hello"))
	if got := audioIn(b.inbox()); fmt.Sprint(got) != "[10005#7:hello]" {
		t.Fatalf("b audio = %v", got)
	}
	for name, c := range map[string]*testClient{"a": a, "far": far, "other": other} {
		if got := audioIn(c.inbox()); len(got) != 0 {
			t.Fatalf("%s heard %v", name, got)
		}
	}

	// PEERS is only resent on change or after peersEvery.
	s.tick()
	if _, ok := peersIn(a.inbox()); ok {
		t.Fatal("PEERS resent without change")
	}
	b.sendInner(stateMsg(30000, 0, 0, 10000)) // walks away
	s.tick()
	if ids, ok := peersIn(a.inbox()); !ok || len(ids) != 0 {
		t.Fatalf("a peers after b left range = %v (sent=%v)", ids, ok)
	}
	clk.t = clk.t.Add(4 * time.Second)
	s.tick()
	if _, ok := peersIn(a.inbox()); !ok {
		t.Fatal("PEERS not refreshed after peersEvery")
	}
}

// A client can't widen its receive range past the relay's cap, and extreme coordinates
// can't overflow the distance check.
func TestRangeClampAndOverflow(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
	b := join(t, s, fc, "13628", "bg_0_Survival_1", 50000, 0) // 500 m
	a.sendInner(stateMsg(0, 0, 0, 1<<31-1))
	s.tick()
	if ids, _ := peersIn(a.inbox()); len(ids) != 0 {
		t.Fatalf("huge recvRange heard %v", ids)
	}
	b.sendInner(stateMsg(-1<<31, -1<<31, -1<<31, 10000))
	a.sendInner(stateMsg(1<<31-1, 1<<31-1, 1<<31-1, 10000))
	s.tick()
	if ids, _ := peersIn(a.inbox()); len(ids) != 0 {
		t.Fatalf("overflowed distance: %v", ids)
	}
}

func TestPeersCappedNearestFirst(t *testing.T) {
	s, fc, _ := newTestServer(t)
	l := join(t, s, fc, "1", "bg_0_Survival_1", 0, 0)
	for i := 0; i < 300; i++ {
		join(t, s, fc, fmt.Sprintf("%040d", i), "bg_0_Survival_1", int32(i), 0) // nearer = smaller i
	}
	s.tick()
	var msg []byte
	for _, m := range l.inbox() {
		if m[0] == mPeers {
			msg = m
		}
	}
	if len(msg) == 0 || len(msg) > maxPeersBytes {
		t.Fatalf("PEERS is %d bytes", len(msg))
	}
	ids, _ := peersIn([][]byte{msg})
	if len(ids) == 0 || ids[0] != fmt.Sprintf("%040d", 0) || ids[len(ids)-1] != fmt.Sprintf("%040d", len(ids)-1) {
		t.Fatalf("not the nearest %d: first %s last %s", len(ids), ids[0], ids[len(ids)-1])
	}
}

// A session ends when the token it logged in with runs out, even if the client keeps sending;
// logging in again with a newer token extends it.
func TestSessionEndsWhenTokenExpires(t *testing.T) {
	s, fc, clk := newTestServer(t)
	const room = "bg_0_Survival_1"
	start := clk.t
	var lines []string
	s.logf = func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	a := join(t, s, fc, "10005", room, 0, 0)
	b := join(t, s, fc, "13628", room, 100, 0)
	clk.t = start.Add(12 * time.Hour)
	fresh, err := mintToken([]byte(testAppKey), 1000000001, "13628", room, clk.t, 24*time.Hour, nil)
	if err != nil {
		t.Fatal(err)
	}
	b.sendInner(authMsg("13628", room, hex.EncodeToString(fresh)))
	b.sendInner(stateMsg(100, 0, 0, 10000))
	b.inbox()

	clk.t = start.Add(24*time.Hour - time.Second)
	a.sendInner(stateMsg(0, 0, 0, 10000))
	b.sendInner(stateMsg(100, 0, 0, 10000))
	s.tick()
	if s.byVoice["10005"] == nil {
		t.Fatal("dropped before its token ran out")
	}
	a.inbox()

	clk.t = start.Add(24 * time.Hour)
	a.sendInner(stateMsg(0, 0, 0, 10000))
	b.sendInner(stateMsg(100, 0, 0, 10000))
	s.tick()
	m := a.inbox()
	if len(m) != 1 || m[0][0] != mReject || m[0][1] != rejectExpired {
		t.Fatalf("expected REJECT expired, got %v", m)
	}
	if s.byVoice["10005"] != nil || s.sessions[a.session] != nil {
		t.Fatal("session outlived its token")
	}
	if s.byVoice["13628"] == nil {
		t.Fatal("a newer token didn't extend the session")
	}
	if !strings.Contains(strings.Join(lines, "\n"), `left voiceId="10005" room="bg_0_Survival_1": token expired`) {
		t.Fatalf("no leave line: %v", lines)
	}
	b.inbox()
	a.sendInner(audioMsg(1, "x"))
	if got := audioIn(b.inbox()); len(got) != 0 {
		t.Fatalf("still heard: %v", got)
	}
}

// After a map change the old map's position isn't used in the new one.
func TestRoomChangeForgetsPosition(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := join(t, s, fc, "10005", "bg_0_Overmap", 0, 0)
	b := join(t, s, fc, "13628", "bg_0_Survival_1", 100, 0)
	a.sendInner(authMsg("10005", "bg_0_Survival_1", token(t, "10005", "bg_0_Survival_1")))
	a.sendInner(audioMsg(1, "x"))
	b.sendInner(audioMsg(1, "y"))
	s.tick()
	if got := audioIn(b.inbox()); len(got) != 0 {
		t.Fatalf("heard at the old map's position: %v", got)
	}
	if got := audioIn(a.inbox()); len(got) != 0 {
		t.Fatalf("hears at the old map's position: %v", got)
	}
	a.sendInner(stateMsg(0, 0, 0, 10000))
	a.sendInner(audioMsg(2, "z"))
	if got := audioIn(b.inbox()); fmt.Sprint(got) != "[10005#2:z]" {
		t.Fatalf("b audio = %v", got)
	}
	// Logging in again to the same room keeps the position.
	a.sendInner(authMsg("10005", "bg_0_Survival_1", token(t, "10005", "bg_0_Survival_1")))
	a.sendInner(audioMsg(3, "w"))
	if got := audioIn(b.inbox()); fmt.Sprint(got) != "[10005#3:w]" {
		t.Fatalf("b audio after a same-room login = %v", got)
	}
}

// Packets for a session are only accepted from the address that completed the handshake, so a
// session holder can't redirect the relay's traffic to someone else.
func TestNoRoaming(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
	join(t, s, fc, "13628", "bg_0_Survival_1", 100, 0)
	victim := &net.UDPAddr{IP: net.IPv4(192, 0, 2, 77), Port: 9}
	a.seq++
	s.handle(sealPacket(a.keys.c2s, a.session, a.seq, stateMsg(0, 0, 0, 10000)), victim)
	s.tick()
	if got := fc.take(victim); len(got) != 0 {
		t.Fatalf("relay sent %d packets to the spoofed address", len(got))
	}
	if !s.sessions[a.session].addr.IP.Equal(a.addr.IP) {
		t.Fatal("session address changed")
	}
}

func TestReplayTimeoutAndReplaceRule(t *testing.T) {
	s, fc, clk := newTestServer(t)
	a := join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
	b := join(t, s, fc, "13628", "bg_0_Survival_1", 100, 0)

	// A replayed AUDIO packet is dropped.
	a.seq++
	pkt := sealPacket(a.keys.c2s, a.session, a.seq, audioMsg(1, "once"))
	s.handle(pkt, a.addr)
	s.handle(pkt, a.addr)
	if got := audioIn(b.inbox()); len(got) != 1 {
		t.Fatalf("replay forwarded: %v", got)
	}

	// The same voice ID from another IP is refused while the first session is live.
	thief := newClient(t, s, fc)
	thief.sendInner(authMsg("10005", "bg_0_Survival_1", token(t, "10005", "bg_0_Survival_1")))
	if m := thief.inbox(); len(m) != 1 || m[0][0] != mReject || m[0][1] != rejectBusy {
		t.Fatalf("expected REJECT busy, got %v", m)
	}
	if s.byVoice["10005"] != s.sessions[a.session] {
		t.Fatal("live session was kicked")
	}
	// From the same IP (a new local port after a router rebind) it replaces at once.
	a2 := joinAt(t, s, fc, &net.UDPAddr{IP: a.addr.IP, Port: a.addr.Port + 1000}, "10005", "bg_0_Survival_1", 0, 0)
	if s.sessions[a.session] != nil || s.byVoice["10005"] != s.sessions[a2.session] {
		t.Fatal("same-IP session not replaced")
	}
	// From another IP after the old session went quiet, it replaces too.
	clk.t = clk.t.Add(replaceSilence + time.Second)
	a3 := join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
	if s.byVoice["10005"] != s.sessions[a3.session] {
		t.Fatal("quiet session not replaced from a new IP")
	}

	// Idle sessions time out.
	clk.t = clk.t.Add(11 * time.Second)
	a3.sendInner(stateMsg(0, 0, 0, 10000))
	s.tick()
	if s.byVoice["13628"] != nil || s.byVoice["10005"] == nil {
		t.Fatalf("timeout: 13628 should be gone, 10005 kept (have %d)", len(s.byVoice))
	}
}

func TestPendingLimitPerIP(t *testing.T) {
	s, fc, _ := newTestServer(t)
	for i := 0; i < 10; i++ {
		a := &net.UDPAddr{IP: net.IPv4(192, 0, 2, 1), Port: 1000 + i}
		priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
		pub := priv.PublicKey().Bytes()
		s.handle(helloPkt(pub, nil), a)
		s.handle(helloPkt(pub, fc.take(a)[0][5:]), a)
	}
	if len(s.sessions) != s.maxPendingIP {
		t.Fatalf("pending sessions from one IP = %d, want %d", len(s.sessions), s.maxPendingIP)
	}
}

// helloWithCookie sends HELLO, takes the RETRY cookie, and sends HELLO again with it; it returns
// what came back to the second HELLO.
func helloWithCookie(s *server, fc *fakeConn, a *net.UDPAddr, pub []byte) [][]byte {
	s.handle(helloPkt(pub, nil), a)
	got := fc.take(a)
	if len(got) != 1 || got[0][4] != tRetry {
		return nil
	}
	s.handle(helloPkt(pub, got[0][5:]), a)
	return fc.take(a)
}

func newPub() []byte {
	priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	return priv.PublicKey().Bytes()
}

func TestIPv6Slash64SharesPerAddressLimits(t *testing.T) {
	s, fc, _ := newTestServer(t)
	for i := 1; i <= 10; i++ {
		a := &net.UDPAddr{IP: net.ParseIP(fmt.Sprintf("2001:db8:1:2::%x", i)), Port: 2000 + i}
		helloWithCookie(s, fc, a, newPub())
	}
	if len(s.sessions) != s.maxPendingIP {
		t.Fatalf("pending sessions from one /64 = %d, want %d", len(s.sessions), s.maxPendingIP)
	}
	other := &net.UDPAddr{IP: net.ParseIP("2001:db8:1:3::1"), Port: 3000}
	if got := helloWithCookie(s, fc, other, newPub()); len(got) != 1 || got[0][4] != tChallenge {
		t.Fatal("another /64 was limited too")
	}
	if addrKey(net.ParseIP("::ffff:192.0.2.7")) != "192.0.2.7" {
		t.Fatal("IPv4-mapped addresses must key as their IPv4 address")
	}
}

func TestFailedAuthsBlockWholeSlash64(t *testing.T) {
	s, fc, _ := newTestServer(t)
	for i := 0; i < authFailLimit; i++ {
		c := newClientAt(t, s, fc, &net.UDPAddr{IP: net.ParseIP(fmt.Sprintf("2001:db8:5:6::%x", i+1)), Port: 4000 + i})
		c.sendInner(authMsg("10005", "bg_0_Survival_1", "00112233445566778899aabbccddeeff"))
		c.inbox()
	}
	if got := helloWithCookie(s, fc, &net.UDPAddr{IP: net.ParseIP("2001:db8:5:6::ff"), Port: 4100}, newPub()); got != nil {
		t.Fatal("a new address in the blocked /64 still gets handshake replies")
	}
}

// A resent HELLO with the same key gets the same CHALLENGE and no second session, without new
// key agreements; a different key from the same address replaces the pending session.
func TestResentHelloReusesChallenge(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := nextAddr()
	pub := newPub()
	first := helloWithCookie(s, fc, a, pub)
	s.handle(helloPkt(pub, nil), a)
	cookie := fc.take(a)[0][5:]
	s.handle(helloPkt(pub, cookie), a)
	again := fc.take(a)
	if len(first) != 1 || len(again) != 1 || !bytes.Equal(first[0], again[0]) || len(s.sessions) != 1 {
		t.Fatalf("resend: %d sessions, same challenge %v", len(s.sessions), len(again) == 1 && bytes.Equal(first[0], again[0]))
	}
	helloWithCookie(s, fc, a, newPub())
	if len(s.sessions) != 1 {
		t.Fatalf("new key from the same address left %d sessions", len(s.sessions))
	}
}

func TestHandshakeRateLimit(t *testing.T) {
	s, fc, clk := newTestServer(t)
	s.maxPendingIP, s.maxPending = 100, 1000
	ip := net.IPv4(198, 51, 100, 20)
	challenges := func(n, port int) int {
		count := 0
		for i := 0; i < n; i++ {
			got := helloWithCookie(s, fc, &net.UDPAddr{IP: ip, Port: port + i}, newPub())
			if len(got) == 1 && got[0][4] == tChallenge {
				count++
			}
		}
		return count
	}
	if got := challenges(20, 10000); got != int(handshakeBurst) {
		t.Fatalf("burst of handshakes from one address = %d, want %d", got, int(handshakeBurst))
	}
	clk.t = clk.t.Add(time.Second)
	if got := challenges(20, 20000); got != int(handshakeRate) {
		t.Fatalf("handshakes after 1 s = %d, want %d", got, int(handshakeRate))
	}
}

func TestPlainReplyRateLimit(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := &net.UDPAddr{IP: net.IPv4(203, 0, 113, 50), Port: 9}
	ping := append([]byte(magic), tPing, 1, 2, 3, 4, 5, 6, 7, 8)
	for i := 0; i < 100; i++ {
		s.handle(ping, a)
	}
	if got := len(fc.take(a)); got != int(plainReplyBurst) {
		t.Fatalf("PONGs to one address = %d, want %d", got, int(plainReplyBurst))
	}
	b := &net.UDPAddr{IP: net.IPv4(203, 0, 113, 51), Port: 9}
	s.handle(ping, b)
	if got := len(fc.take(b)); got != 1 {
		t.Fatal("another address was limited too")
	}
}

func TestReplayWindow(t *testing.T) {
	var w replayWindow
	for _, c := range []struct {
		seq uint64
		ok  bool
	}{{5, true}, {5, false}, {3, true}, {3, false}, {70, true}, {6, false}, {69, true}, {200, true}, {137, true}, {136, false}} {
		if got := w.accept(c.seq); got != c.ok {
			t.Fatalf("seq %d: got %v want %v", c.seq, got, c.ok)
		}
	}
}

func FuzzHandle(f *testing.F) {
	f.Add(append([]byte(magic), tPing, 1, 2, 3, 4, 5, 6, 7, 8))
	f.Add(helloPkt(make([]byte, 32), nil))
	f.Add(append(append([]byte(magic), tSealed), make([]byte, 40)...))
	f.Fuzz(func(t *testing.T, p []byte) {
		fc := &fakeConn{}
		id, _ := ecdh.X25519().GenerateKey(rand.Reader)
		s := newServer(fc, []byte(testAppKey), 0, id, func(string, ...any) {})
		a := &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 9}
		s.handle(p, a)
		for _, o := range fc.out {
			if len(o.pkt) > len(p) {
				t.Fatalf("%d-byte reply to a %d-byte packet", len(o.pkt), len(p))
			}
		}
		s.tick()
	})
}

func TestSpoofedSourcesCannotGrowBuckets(t *testing.T) {
	s, fc, clk := newTestServer(t)
	ping := append([]byte(magic), tPing, 1, 2, 3, 4, 5, 6, 7, 8)
	// Far more distinct sources than the cap, spread over time so the total budget refills.
	for i := 0; i < maxBuckets+5000; i++ {
		ip := net.IPv4(10, byte(i>>16), byte(i>>8), byte(i))
		s.handle(ping, &net.UDPAddr{IP: ip, Port: 9})
		if i%1000 == 999 {
			clk.t = clk.t.Add(time.Second)
		}
	}
	if len(s.plainReplies) > maxBuckets {
		t.Fatalf("%d per-address buckets kept, cap is %d", len(s.plainReplies), maxBuckets)
	}
	// A new address still gets an answer from the shared budget while the map is full.
	clk.t = clk.t.Add(time.Second)
	a := &net.UDPAddr{IP: net.IPv4(203, 0, 113, 77), Port: 9}
	fc.take(a)
	s.handle(ping, a)
	if got := len(fc.take(a)); got != 1 {
		t.Fatalf("new address while full got %d PONGs, want 1", got)
	}
	// Entries age out, and the map shrinks back.
	clk.t = clk.t.Add(2 * time.Minute)
	s.tick()
	if len(s.plainReplies) != 0 {
		t.Fatalf("%d buckets left after they aged out", len(s.plainReplies))
	}
}

func TestPendingHandshakesLimitedPerIPv6Net48(t *testing.T) {
	s, fc, _ := newTestServer(t)
	challenges := func(prefix string, n int) int {
		count := 0
		for i := 0; i < n; i++ {
			// A different /64 inside the same /48 each time.
			ip := net.ParseIP(fmt.Sprintf("%s:%x::1", prefix, i))
			got := helloWithCookie(s, fc, &net.UDPAddr{IP: ip, Port: 5000}, newPub())
			if len(got) == 1 && got[0][4] == tChallenge {
				count++
			}
		}
		return count
	}
	if got := challenges("2001:db8:1", 40); got != s.maxPendingNet {
		t.Fatalf("pending handshakes from one /48 = %d, want %d", got, s.maxPendingNet)
	}
	if got := challenges("2001:db8:2", 1); got != 1 {
		t.Fatal("another /48 was refused too")
	}
	// IPv4 has no /48 limit: separate addresses each get their own handshake.
	ipv4 := 0
	for i := 0; i < 20; i++ {
		got := helloWithCookie(s, fc, &net.UDPAddr{IP: net.IPv4(198, 51, 100, byte(i+1)), Port: 5000}, newPub())
		if len(got) == 1 && got[0][4] == tChallenge {
			ipv4++
		}
	}
	if ipv4 != 20 {
		t.Fatalf("IPv4 handshakes = %d, want 20", ipv4)
	}
}
