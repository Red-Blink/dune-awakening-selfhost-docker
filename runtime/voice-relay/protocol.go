package main

// Wire protocol, version 1. One UDP port; integers big-endian; every packet starts with the
// 4-byte magic "DVR1" and a type byte.
//
// Before a session exists (plain):
//
//	PING      0x01  magic|type|nonce[8]                         -> PONG 0x02, same bytes back
//	HELLO     0x10  magic|type|ver(1)|clientPub[32]|zero pad      (at least helloMinLen bytes, so
//	                                                              no reply is larger than its request)
//	CHALLENGE 0x11  magic|type|session u64|serverPub[32]|salt[16]
//
// Both sides then derive two AES-128-GCM keys from X25519(clientPub, serverPub):
// HKDF-SHA256(shared, salt, "dvr1 c2s") and (..., "dvr1 s2c"). Every later packet is
//
//	SEALED    0x20  magic|type|session u64|seq u64|GCM(inner)
//
// with nonce = 4 zero bytes | seq, AAD = the 21 header bytes, seq strictly new per direction
// (64-packet replay window). Inner messages start with their own type byte:
//
//	client -> relay
//	  AUTH   0x30  u16 len|voiceId  u16 len|roomId  u16 len|token(hex)   first message; again on room change
//	  STATE  0x31  i32 x|i32 y|i32 z|i32 recvRange|i32 teamMode|i32 teamId   on change, and every 2 s
//	  AUDIO  0x32  u32 frameSeq|u8 codec|payload                       one 20 ms frame
//	  BYE    0x33
//	relay -> client
//	  WELCOME   0x50
//	  REJECT    0x51  u8 reason
//	  PEERS     0x52  u16 n, then n x (u8 len|voiceId)                  in-range speakers, on change and every 3 s
//	  AUDIO_FWD 0x53  u8 len|voiceId|u32 frameSeq|u8 codec|payload
//
// Codecs: 0 = 16 kHz mono s16le PCM (debug), 1 = Opus, 48 kHz mono.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/binary"
	"errors"
)

const (
	magic       = "DVR1"
	protoVer    = 1
	maxPacket   = 1400
	helloMinLen = 96
	headerLen   = 4 + 1 + 8 + 8

	tPing      = 0x01
	tPong      = 0x02
	tHello     = 0x10
	tChallenge = 0x11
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
)

type sessionKeys struct {
	c2s, s2c cipher.AEAD
}

func deriveKeys(shared, salt []byte) (sessionKeys, error) {
	mk := func(info string) (cipher.AEAD, error) {
		k, err := hkdf.Key(sha256.New, shared, salt, info, 16)
		if err != nil {
			return nil, err
		}
		b, err := aes.NewCipher(k)
		if err != nil {
			return nil, err
		}
		return cipher.NewGCM(b)
	}
	c2s, err := mk("dvr1 c2s")
	if err != nil {
		return sessionKeys{}, err
	}
	s2c, err := mk("dvr1 s2c")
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
