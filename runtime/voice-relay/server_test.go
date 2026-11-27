package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net"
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
	s := newServer(fc, []byte(testAppKey), 0, t.Logf)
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
}

var nextPort = 40000

func newClient(t *testing.T, s *server, fc *fakeConn) *testClient {
	nextPort++
	c := &testClient{t: t, s: s, fc: fc, addr: &net.UDPAddr{IP: net.IPv4(10, 0, byte(nextPort>>8), byte(nextPort)), Port: nextPort}}
	priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	hello := make([]byte, helloMinLen)
	copy(hello, magic)
	hello[4], hello[5] = tHello, protoVer
	copy(hello[6:], priv.PublicKey().Bytes())
	s.handle(hello, c.addr)
	got := fc.take(c.addr)
	if len(got) != 1 || len(got[0]) != 61 || got[0][4] != tChallenge {
		t.Fatalf("expected one 61-byte CHALLENGE, got %d packets", len(got))
	}
	ch := got[0]
	c.session = binary.BigEndian.Uint64(ch[5:])
	serverPub, err := ecdh.X25519().NewPublicKey(ch[13:45])
	if err != nil {
		t.Fatal(err)
	}
	shared, _ := priv.ECDH(serverPub)
	if c.keys, err = deriveKeys(shared, ch[45:61]); err != nil {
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
	enc, err := symmetryEncrypt(encodeAuthPlain(authBuffer{Version: 1, OpenID: openID, AppID: 1000000001,
		Expiry: 2100000000, Privileges: 0xFFFFFFFF, RoomID: room}), []byte(testAppKey), func(n int) []byte {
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

func join(t *testing.T, s *server, fc *fakeConn, voice, room string, x, y int32) *testClient {
	c := newClient(t, s, fc)
	c.sendInner(authMsg(voice, room, token(t, voice, room)))
	if m := c.inbox(); len(m) != 1 || m[0][0] != mWelcome {
		t.Fatalf("%s: expected WELCOME, got %v", voice, m)
	}
	c.sendInner(stateMsg(x, y, 0, 10000))
	return c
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

func TestShortHelloIgnored(t *testing.T) {
	s, fc, _ := newTestServer(t)
	a := &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 6}
	hello := make([]byte, helloMinLen-1) // a reply must never be larger than its request
	copy(hello, magic)
	hello[4], hello[5] = tHello, protoVer
	s.handle(hello, a)
	if len(fc.out) != 0 {
		t.Fatal("answered a short HELLO")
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

func TestReplayAndTimeoutAndReplace(t *testing.T) {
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

	// A new session for the same voice ID replaces the old one.
	a2 := join(t, s, fc, "10005", "bg_0_Survival_1", 0, 0)
	if s.sessions[a.session] != nil || s.byVoice["10005"] != s.sessions[a2.session] {
		t.Fatal("old session for 10005 not replaced")
	}

	// Idle sessions time out.
	clk.t = clk.t.Add(11 * time.Second)
	a2.sendInner(stateMsg(0, 0, 0, 10000))
	s.tick()
	if s.byVoice["13628"] != nil || s.byVoice["10005"] == nil {
		t.Fatalf("timeout: 13628 should be gone, 10005 kept (have %d)", len(s.byVoice))
	}
}

func TestPendingLimitPerIP(t *testing.T) {
	s, fc, _ := newTestServer(t)
	addr := &net.UDPAddr{IP: net.IPv4(192, 0, 2, 1), Port: 1}
	for i := 0; i < 10; i++ {
		priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
		hello := make([]byte, helloMinLen)
		copy(hello, magic)
		hello[4], hello[5] = tHello, protoVer
		copy(hello[6:], priv.PublicKey().Bytes())
		addr.Port = 1000 + i
		s.handle(hello, addr)
	}
	if len(s.sessions) != s.maxPendingIP {
		t.Fatalf("pending sessions from one IP = %d, want %d", len(s.sessions), s.maxPendingIP)
	}
	_ = fc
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
