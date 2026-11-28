package main

// Wire protocol, version 2. One UDP port; integers big-endian; every packet starts with the
// 4-byte magic "DVR2" and a type byte. No plain reply is larger than the request it answers.
//
// Before a session exists (plain):
//
//	PING      0x01  magic|type|nonce[8]                         -> PONG 0x02, same bytes back
//	HELLO     0x10  magic|type|ver(2)|clientPub[32]|cookie[16]|zero pad   (at least helloMinLen)
//	RETRY     0x12  magic|type|cookie[16]                       the HELLO had no valid cookie
//	CHALLENGE 0x11  magic|type|session u64|serverEph[32]|serverStatic[32]|salt[16]
//
// The first HELLO carries a zero cookie and gets a RETRY: the cookie is an HMAC of the
// sender's address, clientPub and a 30 s epoch, so only a client that receives at its source
// address can start a session and the relay keeps no state until then. serverStatic is the
// relay's long-term X25519 key; clients pin it (fingerprint: SHA-256, first 16 bytes, in hex).
//
// Both sides then derive two AES-128-GCM keys with HKDF-SHA256 from
// X25519(clientPub, serverEph) || X25519(clientPub, serverStatic), salt = salt|clientPub|
// serverEph|serverStatic, info "dvr2 c2s" and "dvr2 s2c". Only the holder of the static key
// can derive them. Every later packet is
//
//	SEALED    0x20  magic|type|session u64|seq u64|GCM(inner)
//
// with nonce = 4 zero bytes | seq, AAD = the 21 header bytes, seq strictly new per direction
// (64-packet replay window). The relay only accepts a session's packets from the address that
// completed its handshake. Inner messages start with their own type byte:
//
//	client -> relay
//	  AUTH   0x30  u16 len|voiceId  u16 len|roomId  u16 len|token(hex)   first message; again on room change
//	                 token: a signed v2 voice token (token.go), at most 852 hex digits
//	  STATE  0x31  i32 x|i32 y|i32 z|i32 recvRange|i32 teamMode|i32 teamId   on change, and every 2 s
//	  AUDIO  0x32  u32 frameSeq|u8 codec|payload                       one 20 ms frame
//	  BYE    0x33
//	relay -> client
//	  WELCOME   0x50
//	  REJECT    0x51  u8 reason (7 = token expired: get a new one by changing map or relogging)
//	  PEERS     0x52  u16 n, then n x (u8 len|voiceId)    the nearest in-range speakers (at most
//	                                                       maxPeersBytes), on change and every 3 s
//	  AUDIO_FWD 0x53  u8 len|voiceId|u32 frameSeq|u8 codec|payload
//
// Codecs: 0 = 16 kHz mono s16le PCM (debug), 1 = Opus, 48 kHz mono.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
)

const (
	magic        = "DVR2"
	protoVer     = 2
	maxPacket    = 1400
	helloMinLen  = 96
	cookieLen    = 16
	challengeLen = 4 + 1 + 8 + 32 + 32 + 16
	retryLen     = 4 + 1 + cookieLen
	headerLen    = 4 + 1 + 8 + 8

	tPing      = 0x01
	tPong      = 0x02
	tHello     = 0x10
	tChallenge = 0x11
	tRetry     = 0x12
	tSealed    = 0x20

	mAuth  = 0x30
	mState = 0x31
	mAudio = 0x32
	mBye   = 0x33

	mWelcome  = 0x50
	mReject   = 0x51
	mPeers    = 0x52
	mAudioFwd = 0x53

	rejectBadToken  = 1
	rejectMismatch  = 2
	rejectAppID     = 3
	rejectFull      = 4
	rejectNotAuthed = 5
	rejectBusy      = 6 // the voice ID is live from another address
	rejectExpired   = 7 // the signed token is past its expiry
)

type sessionKeys struct {
	c2s, s2c cipher.AEAD
}

// fingerprint identifies a relay's static key for pinning.
func fingerprint(staticPub []byte) string {
	sum := sha256.Sum256(staticPub)
	return hex.EncodeToString(sum[:16])
}

// handshakeSalt binds the derived keys to every public value of the handshake.
func handshakeSalt(salt, clientPub, serverEph, serverStatic []byte) []byte {
	b := make([]byte, 0, len(salt)+96)
	return append(append(append(append(b, salt...), clientPub...), serverEph...), serverStatic...)
}

// deriveKeys: ikm = X25519(client, serverEph) || X25519(client, serverStatic).
func deriveKeys(ikm, salt []byte) (sessionKeys, error) {
	mk := func(info string) (cipher.AEAD, error) {
		k, err := hkdf.Key(sha256.New, ikm, salt, info, 16)
		if err != nil {
			return nil, err
		}
		b, err := aes.NewCipher(k)
		if err != nil {
			return nil, err
		}
		return cipher.NewGCM(b)
	}
	c2s, err := mk("dvr2 c2s")
	if err != nil {
		return sessionKeys{}, err
	}
	s2c, err := mk("dvr2 s2c")
	if err != nil {
		return sessionKeys{}, err
	}
	return sessionKeys{c2s, s2c}, nil
}

func nonceFor(seq uint64) []byte {
	n := make([]byte, 12)
	binary.BigEndian.PutUint64(n[4:], seq)
	return n
}

func sealPacket(aead cipher.AEAD, session, seq uint64, inner []byte) []byte {
	h := make([]byte, headerLen, headerLen+len(inner)+aead.Overhead())
	copy(h, magic)
	h[4] = tSealed
	binary.BigEndian.PutUint64(h[5:], session)
	binary.BigEndian.PutUint64(h[13:], seq)
	return aead.Seal(h, nonceFor(seq), inner, h[:headerLen])
}

// openPacket checks the header shape; the caller looks up the session and replay window.
func parseSealedHeader(p []byte) (session, seq uint64, ok bool) {
	if len(p) < headerLen+16 || string(p[:4]) != magic || p[4] != tSealed {
		return 0, 0, false
	}
	return binary.BigEndian.Uint64(p[5:]), binary.BigEndian.Uint64(p[13:]), true
}

func openPacket(aead cipher.AEAD, p []byte) ([]byte, error) {
	_, seq, ok := parseSealedHeader(p)
	if !ok {
		return nil, errors.New("not a sealed packet")
	}
	return aead.Open(nil, nonceFor(seq), p[headerLen:], p[:headerLen])
}

// replayWindow accepts each sequence number once, within 64 of the highest seen.
type replayWindow struct {
	max  uint64
	bits uint64
	any  bool
}

func (w *replayWindow) accept(seq uint64) bool {
	if !w.any {
		w.any, w.max, w.bits = true, seq, 1
		return true
	}
	if seq > w.max {
		shift := seq - w.max
		if shift >= 64 {
			w.bits = 1
		} else {
			w.bits = w.bits<<shift | 1
		}
		w.max = seq
		return true
	}
	d := w.max - seq
	if d >= 64 || w.bits&(1<<d) != 0 {
		return false
	}
	w.bits |= 1 << d
	return true
}

// reader is a tiny bounds-checked decoder for inner messages.
type reader struct {
	b   []byte
	bad bool
}

func (r *reader) u8() byte {
	if len(r.b) < 1 {
		r.bad = true
		return 0
	}
	v := r.b[0]
	r.b = r.b[1:]
	return v
}

func (r *reader) u16() uint16 {
	if len(r.b) < 2 {
		r.bad = true
		return 0
	}
	v := binary.BigEndian.Uint16(r.b)
	r.b = r.b[2:]
	return v
}

func (r *reader) u32() uint32 {
	if len(r.b) < 4 {
		r.bad = true
		return 0
	}
	v := binary.BigEndian.Uint32(r.b)
	r.b = r.b[4:]
	return v
}

func (r *reader) bytes(n int) []byte {
	if len(r.b) < n {
		r.bad = true
		return nil
	}
	v := r.b[:n]
	r.b = r.b[n:]
	return v
}

func (r *reader) str16() string { return string(r.bytes(int(r.u16()))) }
func (r *reader) str8() string  { return string(r.bytes(int(r.u8()))) }

func appendStr16(b []byte, s string) []byte {
	b = binary.BigEndian.AppendUint16(b, uint16(len(s)))
	return append(b, s...)
}

func appendStr8(b []byte, s string) []byte {
	return append(append(b, byte(len(s))), s...)
}
