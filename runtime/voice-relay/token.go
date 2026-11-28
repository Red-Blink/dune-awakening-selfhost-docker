package main

// Signed voice tokens (v2), issued by the replacement libAuthbuffer.so the Director loads
// (authbuffer/authbuffer.c). The Director hex-encodes the bytes and the client passes them on
// unchanged:
//
//	"DVT2" | u32 issuedAt | u32 expiresAt | u32 appId | nonce[8] |
//	u8 len+openId | u8 len+roomId | u16 len+TLV | HMAC-SHA256(AppKey, all previous)[:16]
//
// TLV entries (u8 tag | u8 len | value) are hints for the client shim; the relay only checks
// they are well formed. Stock TEA tokens (auth.go) are no longer accepted.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"time"
)

const (
	tokenMagic    = "DVT2"
	tokenMACLen   = 16
	tokenMaxID    = 127
	tokenMaxTLV   = 128
	tokenMaxBytes = 4 + 4 + 4 + 4 + 8 + 1 + tokenMaxID + 1 + tokenMaxID + 2 + tokenMaxTLV + tokenMACLen
	tokenMinBytes = 4 + 4 + 4 + 4 + 8 + 1 + 1 + 2 + tokenMACLen
	tokenMaxTTL   = 168 * time.Hour
	tokenSkew     = 60 * time.Second

	hintHost    = 1
	hintPort    = 2
	hintRange   = 3
	hintBitrate = 4
	hintEnabled = 5
	hintMinShim = 6
)

var (
	errTokenExpired = errors.New("token expired")
	// The Director issued its own unsigned token: it started without the signed-token library.
	errStockToken = errors.New("stock Director token: the Director isn't loading the signed-token library " +
		"(run dune voice-relay reconcile, then dune restart director)")
)

type voiceToken struct {
	IssuedAt, ExpiresAt uint32
	AppID               uint32
	OpenID, RoomID      string
	Hints               []tokenHint
}

type tokenHint struct {
	Tag   byte
	Value []byte
}

// verifyTokenV2 checks the MAC first, then the layout and the validity window.
func verifyTokenV2(raw, appKey []byte, now time.Time) (voiceToken, error) {
	var t voiceToken
	if len(appKey) != 16 {
		return t, errors.New("GME AppKey must be exactly 16 characters")
	}
	if len(raw) < 4 || string(raw[:4]) != tokenMagic {
		// Stock tokens are TEA blocks: a multiple of 8 bytes, at least two blocks.
		if len(raw) >= 16 && len(raw)%8 == 0 {
			return t, errStockToken
		}
		return t, errors.New("not a signed voice token")
	}
	if len(raw) < tokenMinBytes || len(raw) > tokenMaxBytes {
		return t, errors.New("not a signed voice token")
	}
	body, tag := raw[:len(raw)-tokenMACLen], raw[len(raw)-tokenMACLen:]
	m := hmac.New(sha256.New, appKey)
	m.Write(body)
	if !hmac.Equal(m.Sum(nil)[:tokenMACLen], tag) {
		return t, errors.New("token signature does not match this AppKey")
	}
	p := body[4:]
	t.IssuedAt = binary.BigEndian.Uint32(p)
	t.ExpiresAt = binary.BigEndian.Uint32(p[4:])
	t.AppID = binary.BigEndian.Uint32(p[8:])
	p = p[12+8:]
	str := func() (string, bool) {
		if len(p) < 1 || len(p) < 1+int(p[0]) {
			return "", false
		}
		s := string(p[1 : 1+int(p[0])])
		p = p[1+int(p[0]):]
		return s, true
	}
	var ok bool
	if t.OpenID, ok = str(); !ok {
		return t, errors.New("truncated token")
	}
	if t.RoomID, ok = str(); !ok {
		return t, errors.New("truncated token")
	}
	if len(t.OpenID) > tokenMaxID || len(t.RoomID) > tokenMaxID || len(p) < 2 {
		return t, errors.New("truncated token")
	}
	n := int(binary.BigEndian.Uint16(p))
	p = p[2:]
	if n > tokenMaxTLV || len(p) != n {
		return t, errors.New("token length mismatch")
	}
	for len(p) > 0 {
		if len(p) < 2 || len(p) < 2+int(p[1]) {
			return t, errors.New("malformed token hints")
		}
		t.Hints = append(t.Hints, tokenHint{p[0], p[2 : 2+int(p[1])]})
		p = p[2+int(p[1]):]
	}
	issued := time.Unix(int64(t.IssuedAt), 0)
	expires := time.Unix(int64(t.ExpiresAt), 0)
	switch {
	case issued.After(now.Add(tokenSkew)):
		return t, errors.New("token issued in the future")
	case !expires.After(issued) || expires.Sub(issued) > tokenMaxTTL:
		return t, errors.New("token lifetime out of range")
	case !now.Before(expires):
		return t, errTokenExpired
	}
	return t, nil
}

// decodeToken reads a hex token as the client sends it (uppercase from the Director).
func decodeToken(tokenHex string, appKey []byte, now time.Time) (voiceToken, error) {
	if len(tokenHex) > 2*tokenMaxBytes {
		return voiceToken{}, errors.New("token too long")
	}
	raw, err := hex.DecodeString(tokenHex)
	if err != nil {
		return voiceToken{}, errors.New("token is not hex")
	}
	return verifyTokenV2(raw, appKey, now)
}

// mintToken issues a v2 token the way authbuffer.c does (tests and -mint-token).
func mintToken(appKey []byte, appID uint32, openID, roomID string, issued time.Time, ttl time.Duration, hints []tokenHint) ([]byte, error) {
	if len(appKey) != 16 || len(openID) > tokenMaxID || len(roomID) > tokenMaxID {
		return nil, errors.New("bad token input")
	}
	b := []byte(tokenMagic)
	b = binary.BigEndian.AppendUint32(b, uint32(issued.Unix()))
	b = binary.BigEndian.AppendUint32(b, uint32(issued.Add(ttl).Unix()))
	b = binary.BigEndian.AppendUint32(b, appID)
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	b = append(b, nonce...)
	b = append(b, byte(len(openID)))
	b = append(b, openID...)
	b = append(b, byte(len(roomID)))
	b = append(b, roomID...)
	var tlv []byte
	for _, h := range hints {
		tlv = append(tlv, h.Tag, byte(len(h.Value)))
		tlv = append(tlv, h.Value...)
	}
	if len(tlv) > tokenMaxTLV {
		return nil, errors.New("token hints too long")
	}
	b = binary.BigEndian.AppendUint16(b, uint16(len(tlv)))
	b = append(b, tlv...)
	return appendMAC(appKey, b), nil
}

func appendMAC(appKey, body []byte) []byte {
	m := hmac.New(sha256.New, appKey)
	m.Write(body)
	return append(body, m.Sum(nil)[:tokenMACLen]...)
}
