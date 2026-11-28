package main

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/binary"
	"net"
	"slices"
	"sync"
	"time"
)

const (
	defaultRecvRange = 10000 // Unreal units (cm): the game's SetRangeAudioRecvRange
	maxAudioPayload  = 1200
	maxIDLen         = 127
)

type packetConn interface {
	WriteToUDP(b []byte, addr *net.UDPAddr) (int, error)
}

type session struct {
	id      uint64
	addr    *net.UDPAddr
	ip      string
	keys    sessionKeys
	sendSeq uint64
	recv    replayWindow

	authed          bool
	voiceID, roomID string

	hasState                    bool
	x, y, z                     int32
	recvRange, teamMode, teamID int32
	created, lastSeen, bucketAt time.Time
	bucket                      float64
	lastPeers                   []string
	lastPeersAt                 time.Time
}

type server struct {
	mu      sync.Mutex
	conn    packetConn
	appKey  []byte
	appID   uint32 // 0 = accept any AppID in the token
	now     func() time.Time
	logf    func(format string, args ...any)
	newSeed func(b []byte)

	maxSessions    int
	maxPending     int
	maxPendingIP   int
	idleTimeout    time.Duration
	pendingTimeout time.Duration
	peersEvery     time.Duration
	ratePerSec     float64
	logPings       bool // VOICE_RELAY_LOG_PINGS=1: log every PING's source (reachability checks)

	sessions map[uint64]*session
	byVoice  map[string]*session
}

func newServer(conn packetConn, appKey []byte, appID uint32, logf func(string, ...any)) *server {
	return &server{
		conn:           conn,
		appKey:         appKey,
		appID:          appID,
		now:            time.Now,
		logf:           logf,
		newSeed:        func(b []byte) { _, _ = rand.Read(b) },
		maxSessions:    512,
		maxPending:     128,
		maxPendingIP:   4,
		idleTimeout:    10 * time.Second,
		pendingTimeout: 5 * time.Second,
		peersEvery:     3 * time.Second,
		ratePerSec:     150,
		sessions:       map[uint64]*session{},
		byVoice:        map[string]*session{},
	}
}

// handle processes one datagram. Callers serialise calls (the UDP loop holds s.mu).
func (s *server) handle(p []byte, addr *net.UDPAddr) {
	if len(p) < 5 || len(p) > maxPacket || string(p[:4]) != magic {
		return
	}
	switch p[4] {
	case tPing:
		if len(p) == 13 {
			out := slices.Clone(p)
			out[4] = tPong
			_, err := s.conn.WriteToUDP(out, addr)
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

func (s *server) handleHello(p []byte, addr *net.UDPAddr) {
	if len(p) < helloMinLen || p[5] != protoVer {
		return
	}
	ip := addr.IP.String()
	pending, pendingIP := 0, 0
	for _, x := range s.sessions {
		if !x.authed {
			pending++
			if x.ip == ip {
				pendingIP++
			}
		}
	}
	if pending >= s.maxPending || pendingIP >= s.maxPendingIP {
		return
	}
	clientPub, err := ecdh.X25519().NewPublicKey(p[6:38])
	if err != nil {
		return
	}
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return
	}
	shared, err := priv.ECDH(clientPub)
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
	keys, err := deriveKeys(shared, salt)
	if err != nil {
		return
	}
	now := s.now()
	s.sessions[id] = &session{id: id, addr: addr, ip: ip, keys: keys, created: now, lastSeen: now,
		bucket: s.ratePerSec, bucketAt: now}
	out := make([]byte, 0, 61)
	out = append(out, magic...)
	out = append(out, tChallenge)
	out = binary.BigEndian.AppendUint64(out, id)
	out = append(out, priv.PublicKey().Bytes()...)
	out = append(out, salt...)
	_, _ = s.conn.WriteToUDP(out, addr)
}

func (s *server) handleSealed(p []byte, addr *net.UDPAddr) {
	id, seq, ok := parseSealedHeader(p)
	if !ok {
		return
	}
	x := s.sessions[id]
	if x == nil {
		return
	}
	inner, err := openPacket(x.keys.c2s, p)
	if err != nil || !x.recv.accept(seq) || len(inner) == 0 {
		return
	}
	now := s.now()
	x.addr, x.ip, x.lastSeen = addr, addr.IP.String(), now // a verified packet may roam (NAT rebinding)
	x.bucket += now.Sub(x.bucketAt).Seconds() * s.ratePerSec
	if x.bucket > s.ratePerSec {
		x.bucket = s.ratePerSec
	}
	x.bucketAt = now
	if x.bucket < 1 {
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
		s.route(x, frameSeq, codec, r.b)
	case mBye:
		s.remove(x, "bye")
	}
}

func (s *server) handleAuth(x *session, r *reader) {
	voice, room, tok := r.str16(), r.str16(), r.str16()
	if r.bad || voice == "" || len(voice) > maxIDLen || room == "" || len(room) > maxIDLen {
		return
	}
	reject := func(reason byte, why string) {
		s.send(x, []byte{mReject, reason})
		s.logf("reject voiceId=%s room=%s from %s: %s", voice, room, x.ip, why)
		s.remove(x, "")
	}
	a, err := decodeToken(tok, s.appKey)
	if err != nil {
		reject(rejectBadToken, err.Error())
		return
	}
	if a.OpenID != voice || a.RoomID != room {
		reject(rejectMismatch, "token is for another voice ID or room")
		return
	}
	if s.appID != 0 && a.AppID != s.appID {
		reject(rejectAppID, "token AppID differs")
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
		s.remove(old, "replaced by a new session")
	}
	if x.authed && x.voiceID != voice {
		delete(s.byVoice, x.voiceID)
	}
	changed := !x.authed || x.roomID != room
	x.authed, x.voiceID, x.roomID = true, voice, room
	s.byVoice[voice] = x
	s.send(x, []byte{mWelcome})
	if changed {
		s.logf("joined voiceId=%s room=%s from %s (%d in relay)", voice, room, x.ip, len(s.byVoice))
	}
}

func inRange(speaker, listener *session) bool {
	if !speaker.hasState || !listener.hasState {
		return false
	}
	r := int64(listener.recvRange)
	if r <= 0 {
		r = defaultRecvRange
	}
	dx := int64(speaker.x) - int64(listener.x)
	dy := int64(speaker.y) - int64(listener.y)
	dz := int64(speaker.z) - int64(listener.z)
	return dx*dx+dy*dy+dz*dz <= r*r
}

func (s *server) route(speaker *session, frameSeq uint32, codec byte, payload []byte) {
	var fwd []byte
	for _, l := range s.byVoice {
		if l == speaker || l.roomID != speaker.roomID || !inRange(speaker, l) {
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
	}
}

func (s *server) peersOf(l *session) []string {
	var ids []string
	for _, o := range s.byVoice {
		if o != l && o.roomID == l.roomID && inRange(o, l) {
			ids = append(ids, o.voiceID)
		}
	}
	slices.Sort(ids)
	return ids
}

// tick drops idle sessions and sends PEERS on change (and every peersEvery).
func (s *server) tick() {
	now := s.now()
	for _, x := range s.sessions {
		if (x.authed && now.Sub(x.lastSeen) > s.idleTimeout) || (!x.authed && now.Sub(x.created) > s.pendingTimeout) {
			s.remove(x, "timed out")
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
	_, _ = s.conn.WriteToUDP(sealPacket(x.keys.s2c, x.id, x.sendSeq, inner), x.addr)
}

func (s *server) remove(x *session, why string) {
	delete(s.sessions, x.id)
	if x.authed && s.byVoice[x.voiceID] == x {
		delete(s.byVoice, x.voiceID)
		if why != "" {
			s.logf("left voiceId=%s room=%s: %s (%d in relay)", x.voiceID, x.roomID, why, len(s.byVoice))
		}
	}
}
