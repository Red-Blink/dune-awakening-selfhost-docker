package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"net"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	defaultMaxRange = 10000 // Unreal units (cm): the game's SetRangeAudioRecvRange, 100 m
	maxAudioPayload = 1200
	maxIDLen        = 127
	maxPeersBytes   = 1100 // PEERS inner message, so it always fits one packet

	cookieEpoch     = 30 * time.Second
	replaceSilence  = 3 * time.Second // a live session for a voice ID is only replaced from its own IP
	authFailLimit   = 5               // failed AUTHs per address key per authFailWindow before new handshakes are refused
	authFailWindow  = time.Minute
	rejectLogPeriod = 10 * time.Second
	statsEvery      = time.Minute // summary line period

	// Replies to addresses that haven't completed a handshake (PONG, RETRY, CHALLENGE), per
	// address key and in total, so the relay can't be used to reflect traffic at volume.
	plainReplyRate, plainReplyBurst   = 10.0, 20.0
	plainReplyTotal, plainReplyTotalB = 2000.0, 4000.0
	// New handshakes (each costs three X25519 operations), per address key and in total.
	handshakeRate, handshakeBurst   = 2.0, 5.0
	handshakeTotal, handshakeTotalB = 500.0, 1000.0
	// Per-address buckets kept at most (each map). Spoofed sources can't grow memory past this;
	// addresses seen while it is full share only the total budget until entries age out.
	maxBuckets = 16384
)

// addrKey groups addresses for the per-address limits: one IPv4 address, or one IPv6 /64 (a
// single host usually controls a whole /64, so per-address IPv6 limits would mean nothing).
func addrKey(ip net.IP) string {
	if v4 := ip.To4(); v4 != nil {
		return v4.String()
	}
	return ip.Mask(net.CIDRMask(64, 128)).String() + "/64"
}

// ipv6Net48 is the /48 an IPv6 address is in ("" for IPv4). A site is usually given a /48, so
// one attacker can hold many /64s but few /48s; pending handshakes are also limited per /48.
func ipv6Net48(ip net.IP) string {
	if ip.To4() != nil {
		return ""
	}
	return ip.Mask(net.CIDRMask(48, 128)).String()
}

// bucket is a token bucket: rate tokens per second, up to burst.
type bucket struct {
	tokens float64
	at     time.Time
}

func (b *bucket) take(now time.Time, rate, burst float64) bool {
	if b.at.IsZero() {
		b.tokens = burst
	} else {
		b.tokens = min(burst, b.tokens+now.Sub(b.at).Seconds()*rate)
	}
	b.at = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

type packetConn interface {
	WriteToUDP(b []byte, addr *net.UDPAddr) (int, error)
}

type session struct {
	id   uint64
	addr *net.UDPAddr // the address that completed the handshake; packets from elsewhere are dropped
	ip   string
	key  string // addrKey(addr.IP), for the per-address limits
	// The handshake as sent, so a resent HELLO (lost CHALLENGE) gets the same answer without
	// new key agreements.
	clientPub []byte
	challenge []byte
	keys      sessionKeys
	sendSeq   uint64
	recv      replayWindow

	authed          bool
	voiceID, roomID string
	expires         time.Time // of the token it last logged in with
	issued          uint32    // when that token was issued
	joinedAt        time.Time
	muted           bool // voice blocked: hears others, isn't forwarded

	hasState                    bool
	x, y, z                     int32
	recvRange, teamMode, teamID int32
	created, lastSeen, bucketAt time.Time
	bucket                      float64
	lastPeers                   []string
	lastPeersAt                 time.Time
}

type authFails struct {
	count        int
	since, until time.Time
}

type server struct {
	mu       sync.Mutex
	conn     packetConn
	appKey   []byte
	appID    uint32 // 0 = accept any AppID in the token
	identity *ecdh.PrivateKey
	now      func() time.Time
	logf     func(format string, args ...any)
	newSeed  func(b []byte)

	cookieSecret   []byte
	maxSessions    int
	maxPending     int
	maxPendingIP   int
	maxPendingNet  int // per IPv6 /48
	idleTimeout    time.Duration
	pendingTimeout time.Duration
	peersEvery     time.Duration
	ratePerSec     float64
	maxRange       int32  // receive range cap (cm); clients can't ask for more
	roomPrefix     string // VOICE_RELAY_ROOM_PREFIX: tokens must name a room on this battlegroup
	logPings       bool   // VOICE_RELAY_LOG_PINGS=1: log every PING's source (reachability checks)

	sessions  map[uint64]*session
	byVoice   map[string]*session
	fails     map[string]*authFails
	rejectLog map[string]time.Time

	plainReplies, handshakes       map[string]*bucket
	plainRepliesAll, handshakesAll bucket

	presence *presence            // nil until the feed has been read once
	refused  map[string]time.Time // genuine tokens refused lately, by voice ID

	stats relayStats
}

// relayStats counts one summary period (statsEvery); tick logs and resets it.
type relayStats struct {
	since                                 time.Time
	pktsIn, bytesIn, pktsOut, bytesOut    uint64
	framesIn, framesOut                   uint64 // audio frames received, and copies forwarded
	framesBlocked                         uint64 // audio frames dropped: the speaker is voice blocked
	dropPlain, dropHandshake, dropSession uint64 // rate-limited: PONG/RETRY, handshakes, session packets
	rejectsUnlogged                       uint64
}

func (s *server) write(b []byte, addr *net.UDPAddr) error {
	s.stats.pktsOut++
	s.stats.bytesOut += uint64(len(b))
	_, err := s.conn.WriteToUDP(b, addr)
	return err
}

// logStats writes the summary line when anyone is connected or something was dropped, so an
// idle relay stays quiet.
func (s *server) logStats(now time.Time) {
	st := &s.stats
	if st.since.IsZero() {
		st.since = now
		return
	}
	if now.Sub(st.since) < statsEvery {
		return
	}
	rooms := map[string]bool{}
	for _, x := range s.byVoice {
		rooms[x.roomID] = true
	}
	if len(s.byVoice) > 0 || st.dropPlain+st.dropHandshake+st.dropSession+st.rejectsUnlogged > 0 {
		s.logf("last %s: %d in relay, %d room(s); in %d pkts %d KB, out %d pkts %d KB; audio %d frames in, %d forwarded, %d blocked; "+
			"rate-limited: %d replies, %d handshakes, %d session pkts; %d reject line(s) not logged",
			now.Sub(st.since).Round(time.Second), len(s.byVoice), len(rooms), st.pktsIn, st.bytesIn/1024,
			st.pktsOut, st.bytesOut/1024, st.framesIn, st.framesOut, st.framesBlocked, st.dropPlain, st.dropHandshake,
			st.dropSession, st.rejectsUnlogged)
	}
	*st = relayStats{since: now}
}

func (s *server) allow(m map[string]*bucket, all *bucket, key string, rate, burst, totalRate, totalBurst float64) bool {
	now := s.now()
	b := m[key]
	if b == nil {
		if len(m) >= maxBuckets {
			return all.take(now, totalRate, totalBurst)
		}
		b = &bucket{}
		m[key] = b
	}
	// Check the per-key budget first, so one noisy address can't drain the shared one.
	return b.take(now, rate, burst) && all.take(now, totalRate, totalBurst)
}

func (s *server) allowPlainReply(key string) bool {
	ok := s.allow(s.plainReplies, &s.plainRepliesAll, key, plainReplyRate, plainReplyBurst, plainReplyTotal, plainReplyTotalB)
	if !ok {
		s.stats.dropPlain++
	}
	return ok
}

func newServer(conn packetConn, appKey []byte, appID uint32, identity *ecdh.PrivateKey, logf func(string, ...any)) *server {
	secret := make([]byte, 32)
	_, _ = rand.Read(secret)
	return &server{
		conn:           conn,
		appKey:         appKey,
		appID:          appID,
		identity:       identity,
		now:            time.Now,
		logf:           logf,
		newSeed:        func(b []byte) { _, _ = rand.Read(b) },
		cookieSecret:   secret,
		maxSessions:    512,
		maxPending:     128,
		maxPendingIP:   4,
		maxPendingNet:  16,
		idleTimeout:    10 * time.Second,
		pendingTimeout: 5 * time.Second,
		peersEvery:     3 * time.Second,
		ratePerSec:     150,
		maxRange:       defaultMaxRange,
		sessions:       map[uint64]*session{},
		byVoice:        map[string]*session{},
		fails:          map[string]*authFails{},
		rejectLog:      map[string]time.Time{},
		plainReplies:   map[string]*bucket{},
		handshakes:     map[string]*bucket{},
		refused:        map[string]time.Time{},
	}
}

// handle processes one datagram. Callers serialise calls (the UDP loop holds s.mu).
func (s *server) handle(p []byte, addr *net.UDPAddr) {
	s.stats.pktsIn++
	s.stats.bytesIn += uint64(len(p))
	if len(p) < 5 || len(p) > maxPacket || string(p[:4]) != magic {
		return
	}
	switch p[4] {
	case tPing:
		if len(p) == 13 && s.allowPlainReply(addrKey(addr.IP)) {
			out := slices.Clone(p)
			out[4] = tPong
			err := s.write(out, addr)
			if s.logPings {
				s.logf("ping from %s (reply error: %v)", addr, err)
			}
		}
	case tHello:
		s.handleHello(p, addr)
	case tSealed:
		s.handleSealed(p, addr)
	}
}

// cookie is the stateless return-routability check: only a client that receives at addr can
// echo it back.
func (s *server) cookie(addr *net.UDPAddr, clientPub []byte, epoch int64) []byte {
	m := hmac.New(sha256.New, s.cookieSecret)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(epoch))
	m.Write(b[:])
	m.Write(addr.IP.To16())
	binary.BigEndian.PutUint16(b[:2], uint16(addr.Port))
	m.Write(b[:2])
	m.Write(clientPub)
	return m.Sum(nil)[:cookieLen]
}

func (s *server) cookieOK(addr *net.UDPAddr, clientPub, got []byte) bool {
	e := s.now().UnixNano() / int64(cookieEpoch)
	return hmac.Equal(got, s.cookie(addr, clientPub, e)) || hmac.Equal(got, s.cookie(addr, clientPub, e-1))
}

func (s *server) handleHello(p []byte, addr *net.UDPAddr) {
	if len(p) < helloMinLen || p[5] != protoVer {
		return
	}
	ip, key := addr.IP.String(), addrKey(addr.IP)
	now := s.now()
	if f := s.fails[key]; f != nil && now.Before(f.until) {
		return
	}
	clientPubB, gotCookie := p[6:38], p[38:38+cookieLen]
	if !s.cookieOK(addr, clientPubB, gotCookie) {
		if !s.allowPlainReply(key) {
			return
		}
		out := make([]byte, 0, retryLen)
		out = append(append(append(out, magic...), tRetry), s.cookie(addr, clientPubB, now.UnixNano()/int64(cookieEpoch))...)
		_ = s.write(out, addr)
		return
	}
	pending, pendingKey, pendingNet := 0, 0, 0
	net48 := ipv6Net48(addr.IP)
	for _, x := range s.sessions {
		if x.authed {
			continue
		}
		if x.addr.Port == addr.Port && x.addr.IP.Equal(addr.IP) {
			// A resent HELLO (lost CHALLENGE): the same key gets the same answer, with no new key
			// agreements; a new key from this address replaces the pending session.
			if bytes.Equal(x.clientPub, clientPubB) {
				if s.allowPlainReply(key) {
					_ = s.write(x.challenge, addr)
				}
				return
			}
			s.remove(x, "")
			continue
		}
		pending++
		if x.key == key {
			pendingKey++
		}
		if net48 != "" && ipv6Net48(x.addr.IP) == net48 {
			pendingNet++
		}
	}
	if pending >= s.maxPending || pendingKey >= s.maxPendingIP || pendingNet >= s.maxPendingNet {
		return
	}
	if !s.allow(s.handshakes, &s.handshakesAll, key, handshakeRate, handshakeBurst, handshakeTotal, handshakeTotalB) {
		s.stats.dropHandshake++
		return
	}
	if !s.allowPlainReply(key) {
		return
	}
	clientPub, err := ecdh.X25519().NewPublicKey(clientPubB)
	if err != nil {
		return
	}
	eph, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return
	}
	dh1, err := eph.ECDH(clientPub)
	if err != nil {
		return
	}
	dh2, err := s.identity.ECDH(clientPub)
	if err != nil {
		return
	}
	seed := make([]byte, 24)
	var id uint64
	for id == 0 || s.sessions[id] != nil {
		s.newSeed(seed)
		id = binary.BigEndian.Uint64(seed)
	}
	salt := seed[8:24]
	ephPub, staticPub := eph.PublicKey().Bytes(), s.identity.PublicKey().Bytes()
	keys, err := deriveKeys(append(dh1, dh2...), handshakeSalt(salt, clientPubB, ephPub, staticPub))
	if err != nil {
		return
	}
	out := make([]byte, 0, challengeLen)
	out = append(out, magic...)
	out = append(out, tChallenge)
	out = binary.BigEndian.AppendUint64(out, id)
	out = append(out, ephPub...)
	out = append(out, staticPub...)
	out = append(out, salt...)
	s.sessions[id] = &session{id: id, addr: addr, ip: ip, key: key, keys: keys, created: now, lastSeen: now,
		bucket: s.ratePerSec, bucketAt: now, clientPub: bytes.Clone(clientPubB), challenge: out}
	_ = s.write(out, addr)
}

func (s *server) handleSealed(p []byte, addr *net.UDPAddr) {
	id, seq, ok := parseSealedHeader(p)
	if !ok {
		return
	}
	x := s.sessions[id]
	// No roaming: replies only ever go to the address the handshake proved.
	if x == nil || x.addr.Port != addr.Port || !x.addr.IP.Equal(addr.IP) {
		return
	}
	inner, err := openPacket(x.keys.c2s, p)
	if err != nil || !x.recv.accept(seq) || len(inner) == 0 {
		return
	}
	now := s.now()
	x.lastSeen = now
	x.bucket += now.Sub(x.bucketAt).Seconds() * s.ratePerSec
	if x.bucket > s.ratePerSec {
		x.bucket = s.ratePerSec
	}
	x.bucketAt = now
	if x.bucket < 1 {
		s.stats.dropSession++
		return
	}
	x.bucket--
	s.handleInner(x, inner)
}

func (s *server) handleInner(x *session, inner []byte) {
	r := &reader{b: inner}
	t := r.u8()
	if t == mAuth {
		s.handleAuth(x, r)
		return
	}
	if !x.authed {
		s.send(x, []byte{mReject, rejectNotAuthed})
		return
	}
	switch t {
	case mState:
		v := [6]int32{}
		for i := range v {
			v[i] = int32(r.u32())
		}
		if r.bad {
			return
		}
		x.x, x.y, x.z, x.recvRange, x.teamMode, x.teamID = v[0], v[1], v[2], v[3], v[4], v[5]
		x.hasState = true
	case mAudio:
		frameSeq, codec := r.u32(), r.u8()
		if r.bad || len(r.b) == 0 || len(r.b) > maxAudioPayload {
			return
		}
		s.stats.framesIn++
		if x.muted {
			s.stats.framesBlocked++
			return
		}
		s.route(x, frameSeq, codec, r.b)
	case mBye:
		s.remove(x, "bye")
	}
}

// logReject logs at most one reject line per address key per rejectLogPeriod. Client-supplied
// strings are quoted, so they can't forge log lines.
func (s *server) logReject(x *session, voice, room, why string) {
	now := s.now()
	if last, ok := s.rejectLog[x.key]; ok && now.Sub(last) < rejectLogPeriod {
		s.stats.rejectsUnlogged++
		return
	}
	s.rejectLog[x.key] = now
	s.logf("reject voiceId=%q room=%q from %s: %s", voice, room, x.ip, why)
}

func (s *server) noteAuthFail(key string) {
	now := s.now()
	f := s.fails[key]
	if f == nil || now.Sub(f.since) > authFailWindow {
		f = &authFails{since: now}
		s.fails[key] = f
	}
	f.count++
	if f.count >= authFailLimit {
		if !now.Before(f.until) {
			s.logf("blocking new handshakes from %s for %s after %d failed logins", key, authFailWindow, f.count)
		}
		f.until = now.Add(authFailWindow)
	}
}

func (s *server) handleAuth(x *session, r *reader) {
	voice, room, tok := r.str16(), r.str16(), r.str16()
	if r.bad || voice == "" || len(voice) > maxIDLen || room == "" || len(room) > maxIDLen {
		return
	}
	reject := func(reason byte, why string) {
		s.send(x, []byte{mReject, reason})
		s.logReject(x, voice, room, why)
		if reason != rejectFull && reason != rejectBusy {
			s.noteAuthFail(x.key)
		}
		s.remove(x, "")
	}
	a, err := decodeToken(tok, s.appKey, s.now())
	if err == errTokenExpired {
		if !s.extends(a.OpenID, a.IssuedAt) {
			if a.OpenID == voice {
				s.noteRefused(voice)
			}
			reject(rejectExpired, err.Error())
			return
		}
		err = nil
	}
	if err != nil {
		reject(rejectBadToken, err.Error())
		return
	}
	if a.OpenID != voice || a.RoomID != room {
		reject(rejectMismatch, "token is for another voice ID or room")
		return
	}
	if s.roomPrefix != "" && !strings.HasPrefix(room, s.roomPrefix) {
		reject(rejectMismatch, "room is not on this battlegroup")
		return
	}
	if s.appID != 0 && a.AppID != s.appID {
		reject(rejectAppID, "token AppID differs")
		return
	}
	if why := s.endedWhy(voice, a.IssuedAt); why != "" {
		// "Expired" makes the client wait for its next token instead of retrying, and it isn't a
		// failed login: the token is genuine.
		s.noteRefused(voice)
		s.send(x, []byte{mReject, rejectExpired})
		s.logReject(x, voice, room, why)
		s.remove(x, why)
		return
	}
	if !x.authed {
		authed := 0
		for _, o := range s.sessions {
			if o.authed {
				authed++
			}
		}
		if authed >= s.maxSessions {
			reject(rejectFull, "relay full")
			return
		}
	}
	if old := s.byVoice[voice]; old != nil && old != x {
		if old.ip != x.ip && s.now().Sub(old.lastSeen) <= replaceSilence {
			reject(rejectBusy, "voice ID is connected from another address")
			return
		}
		s.remove(old, "replaced by a new session")
	}
	if !x.authed || x.voiceID != voice {
		x.joinedAt, x.muted = s.now(), false
	}
	if x.authed && x.voiceID != voice {
		delete(s.byVoice, x.voiceID)
	}
	changed := !x.authed || x.roomID != room
	if changed {
		x.hasState = false // the position is in the old map; wait for one in the new map
	}
	x.authed, x.voiceID, x.roomID = true, voice, room
	x.expires, x.issued = time.Unix(int64(a.ExpiresAt), 0), a.IssuedAt
	s.byVoice[voice] = x
	delete(s.refused, voice)
	s.setMuted(x)
	s.send(x, []byte{mWelcome})
	if changed {
		s.logf("joined voiceId=%q room=%q from %s (%d in relay, token valid until %s)", voice, room, x.ip,
			len(s.byVoice), x.expires.UTC().Format("2006-01-02 15:04 UTC"))
	}
}

// dist2 is the squared distance if speaker is within listener's receive range (capped at
// maxRange), else -1. Each axis is checked first, so the squares can't overflow.
func (s *server) dist2(speaker, listener *session) int64 {
	if !speaker.hasState || !listener.hasState {
		return -1
	}
	r := int64(listener.recvRange)
	if r <= 0 || r > int64(s.maxRange) {
		r = int64(s.maxRange)
	}
	d := [3]int64{int64(speaker.x) - int64(listener.x), int64(speaker.y) - int64(listener.y),
		int64(speaker.z) - int64(listener.z)}
	var sum int64
	for _, v := range d {
		if v > r || v < -r {
			return -1
		}
		sum += v * v
	}
	if sum > r*r {
		return -1
	}
	return sum
}

func (s *server) route(speaker *session, frameSeq uint32, codec byte, payload []byte) {
	var fwd []byte
	for _, l := range s.byVoice {
		if l == speaker || l.roomID != speaker.roomID || s.dist2(speaker, l) < 0 {
			continue
		}
		if fwd == nil {
			fwd = append([]byte{mAudioFwd}, byte(len(speaker.voiceID)))
			fwd = append(fwd, speaker.voiceID...)
			fwd = binary.BigEndian.AppendUint32(fwd, frameSeq)
			fwd = append(fwd, codec)
			fwd = append(fwd, payload...)
		}
		s.send(l, fwd)
		s.stats.framesOut++
	}
}

// peersOf lists the in-range speakers nearest first, as many as fit maxPeersBytes, then sorts
// them by ID so the list only changes when its members do.
func (s *server) peersOf(l *session) []string {
	type near struct {
		id string
		d  int64
	}
	var all []near
	for _, o := range s.byVoice {
		if o != l && o.roomID == l.roomID {
			if d := s.dist2(o, l); d >= 0 {
				all = append(all, near{o.voiceID, d})
			}
		}
	}
	slices.SortFunc(all, func(a, b near) int {
		if a.d != b.d {
			if a.d < b.d {
				return -1
			}
			return 1
		}
		return strings.Compare(a.id, b.id)
	})
	var ids []string
	size := 3 // type + u16 count
	for _, n := range all {
		if size+1+len(n.id) > maxPeersBytes {
			break
		}
		size += 1 + len(n.id)
		ids = append(ids, n.id)
	}
	slices.Sort(ids)
	return ids
}

// tick drops idle sessions and those whose token ran out or was ended (presence.go), updates voice
// blocks, and sends PEERS on change (and every peersEvery).
func (s *server) tick() {
	s.logStats(s.now())
	now := s.now()
	for _, x := range s.sessions {
		if (x.authed && now.Sub(x.lastSeen) > s.idleTimeout) || (!x.authed && now.Sub(x.created) > s.pendingTimeout) {
			s.remove(x, "timed out")
		} else if x.authed {
			why := s.endedWhy(x.voiceID, x.issued)
			if why == "" && !now.Before(x.expires) && !s.extends(x.voiceID, x.issued) {
				why = errTokenExpired.Error()
			}
			if why != "" {
				s.send(x, []byte{mReject, rejectExpired})
				s.remove(x, why)
				continue
			}
			s.setMuted(x)
		}
	}
	for ip, f := range s.fails {
		if now.Sub(f.since) > authFailWindow && !now.Before(f.until) {
			delete(s.fails, ip)
		}
	}
	for ip, t := range s.rejectLog {
		if now.Sub(t) > rejectLogPeriod {
			delete(s.rejectLog, ip)
		}
	}
	// An idle bucket refills to its burst within seconds; drop it rather than keep one per
	// address ever seen.
	for _, m := range []map[string]*bucket{s.plainReplies, s.handshakes} {
		for k, b := range m {
			if now.Sub(b.at) > time.Minute {
				delete(m, k)
			}
		}
	}
	for _, l := range s.byVoice {
		ids := s.peersOf(l)
		if slices.Equal(ids, l.lastPeers) && now.Sub(l.lastPeersAt) < s.peersEvery {
			continue
		}
		l.lastPeers, l.lastPeersAt = ids, now
		msg := binary.BigEndian.AppendUint16([]byte{mPeers}, uint16(len(ids)))
		for _, id := range ids {
			msg = appendStr8(msg, id)
		}
		s.send(l, msg)
	}
}

func (s *server) send(x *session, inner []byte) {
	x.sendSeq++
	_ = s.write(sealPacket(x.keys.s2c, x.id, x.sendSeq, inner), x.addr)
}

func (s *server) remove(x *session, why string) {
	delete(s.sessions, x.id)
	if x.authed && s.byVoice[x.voiceID] == x {
		delete(s.byVoice, x.voiceID)
		if why != "" {
			s.logf("left voiceId=%q room=%q: %s (%d in relay)", x.voiceID, x.roomID, why, len(s.byVoice))
		}
	}
}
