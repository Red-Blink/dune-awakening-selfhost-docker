package main

// GME auth buffers ("voice tokens") as the Battlegroup Director issues them through
// libAuthbuffer.so (GMESDK_GenAuthBuffer). The token is the hex string of
// symmetry_encrypt(plain, AppKey): TEA (16 rounds, big-endian words, 16-character key) in
// CBC mode with a zero IV, over a random-padded copy of
//
//	u8 version(1) | u16 openIdLen | openId | u32 appId | u32 0 | u32 expiry | u32 privileges | u32 0 |
//	u16 roomIdLen | roomId
//
// The Director's expiry is a fixed 2100000000, so a token never expires in practice. The
// format has no MAC: flipping ciphertext bits rewrites the next plaintext block (CBC) at the
// cost of garbling the current one. So every fixed field is checked exactly, and the length
// must match, which catches most such edits; the relay also checks the voice ID and room.

import (
	"encoding/binary"
	"encoding/hex"
	"errors"
)

const (
	teaDelta = 0x9E3779B9

	// What libAuthbuffer.so always writes (GMESDK_GenAuthBufferRaw).
	directorExpiry     = 2100000000
	directorPrivileges = 0xFFFFFFFF
)

type authBuffer struct {
	Version    byte
	OpenID     string
	AppID      uint32
	Expiry     uint32
	Privileges uint32
	RoomID     string
}

func teaKey(key []byte) ([4]uint32, error) {
	var k [4]uint32
	if len(key) != 16 {
		return k, errors.New("GME AppKey must be exactly 16 characters")
	}
	for i := range k {
		k[i] = binary.BigEndian.Uint32(key[i*4:])
	}
	return k, nil
}

func teaEncryptBlock(k [4]uint32, dst, src []byte) {
	y, z := binary.BigEndian.Uint32(src), binary.BigEndian.Uint32(src[4:])
	var sum uint32
	for i := 0; i < 16; i++ {
		sum += teaDelta
		y += ((z << 4) + k[0]) ^ (z + sum) ^ ((z >> 5) + k[1])
		z += ((y << 4) + k[2]) ^ (y + sum) ^ ((y >> 5) + k[3])
	}
	binary.BigEndian.PutUint32(dst, y)
	binary.BigEndian.PutUint32(dst[4:], z)
}

func teaDecryptBlock(k [4]uint32, dst, src []byte) {
	y, z := binary.BigEndian.Uint32(src), binary.BigEndian.Uint32(src[4:])
	var sum uint32 = 0xE3779B90 // teaDelta * 16, mod 2^32
	for i := 0; i < 16; i++ {
		z -= ((y << 4) + k[2]) ^ (y + sum) ^ ((y >> 5) + k[3])
		y -= ((z << 4) + k[0]) ^ (z + sum) ^ ((z >> 5) + k[1])
		sum -= teaDelta
	}
	binary.BigEndian.PutUint32(dst, y)
	binary.BigEndian.PutUint32(dst[4:], z)
}

// symmetryEncrypt mirrors libAuthbuffer's symmetry_encrypt; pad supplies the random header,
// padding and salt bytes (tests pass fixed bytes, so vectors are reproducible).
func symmetryEncrypt(plain []byte, key []byte, pad func(n int) []byte) ([]byte, error) {
	k, err := teaKey(key)
	if err != nil {
		return nil, err
	}
	padLen := (len(plain) + 10) % 8
	if padLen != 0 {
		padLen = 8 - padLen
	}
	r := pad(1 + padLen + 2)
	buf := make([]byte, 0, 1+padLen+2+len(plain)+7)
	buf = append(buf, (r[0]&0xF8)|byte(padLen))
	buf = append(buf, r[1:]...)
	buf = append(buf, plain...)
	buf = append(buf, make([]byte, 7)...)
	out := make([]byte, len(buf))
	prev := make([]byte, 8)
	block := make([]byte, 8)
	for i := 0; i < len(buf); i += 8 {
		for j := 0; j < 8; j++ {
			block[j] = buf[i+j] ^ prev[j]
		}
		teaEncryptBlock(k, out[i:], block)
		prev = out[i : i+8]
	}
	return out, nil
}

func symmetryDecrypt(cipher []byte, key []byte) ([]byte, error) {
	k, err := teaKey(key)
	if err != nil {
		return nil, err
	}
	if len(cipher) < 16 || len(cipher)%8 != 0 {
		return nil, errors.New("bad token length")
	}
	buf := make([]byte, len(cipher))
	prev := make([]byte, 8)
	for i := 0; i < len(cipher); i += 8 {
		teaDecryptBlock(k, buf[i:], cipher[i:i+8])
		for j := 0; j < 8; j++ {
			buf[i+j] ^= prev[j]
		}
		prev = cipher[i : i+8]
	}
	start := 1 + int(buf[0]&7) + 2
	end := len(buf) - 7
	if start > end {
		return nil, errors.New("bad token padding")
	}
	for _, b := range buf[end:] {
		if b != 0 {
			return nil, errors.New("token does not decrypt with this AppKey")
		}
	}
	return buf[start:end], nil
}

func parseAuthPlain(p []byte) (authBuffer, error) {
	var a authBuffer
	str := func() (string, bool) {
		if len(p) < 2 {
			return "", false
		}
		n := int(binary.BigEndian.Uint16(p))
		if len(p) < 2+n {
			return "", false
		}
		s := string(p[2 : 2+n])
		p = p[2+n:]
		return s, true
	}
	if len(p) < 1 {
		return a, errors.New("empty token")
	}
	a.Version, p = p[0], p[1:]
	var ok bool
	if a.OpenID, ok = str(); !ok {
		return a, errors.New("truncated token")
	}
	if len(p) < 20 {
		return a, errors.New("truncated token")
	}
	a.AppID = binary.BigEndian.Uint32(p)
	zero1 := binary.BigEndian.Uint32(p[4:])
	a.Expiry = binary.BigEndian.Uint32(p[8:])
	a.Privileges = binary.BigEndian.Uint32(p[12:])
	zero2 := binary.BigEndian.Uint32(p[16:])
	p = p[20:]
	if a.RoomID, ok = str(); !ok {
		return a, errors.New("truncated token")
	}
	switch {
	case a.Version != 1:
		return a, errors.New("unknown token version")
	case len(p) != 0:
		return a, errors.New("token has trailing bytes")
	case zero1 != 0 || zero2 != 0 || a.Expiry != directorExpiry || a.Privileges != directorPrivileges:
		return a, errors.New("token fields differ from what the Director writes")
	}
	return a, nil
}

// decodeStockToken turns a stock Director token (hex) into its fields. The relay no longer
// accepts these (token.go); it stays for the tests that document the stock format.
func decodeStockToken(tokenHex string, appKey []byte) (authBuffer, error) {
	raw, err := hex.DecodeString(tokenHex)
	if err != nil {
		return authBuffer{}, errors.New("token is not hex")
	}
	plain, err := symmetryDecrypt(raw, appKey)
	if err != nil {
		return authBuffer{}, err
	}
	return parseAuthPlain(plain)
}

// encodeAuthPlain builds the plaintext the Director encrypts (tests and the R0 check).
func encodeAuthPlain(a authBuffer) []byte {
	b := []byte{a.Version}
	b = binary.BigEndian.AppendUint16(b, uint16(len(a.OpenID)))
	b = append(b, a.OpenID...)
	b = binary.BigEndian.AppendUint32(b, a.AppID)
	b = binary.BigEndian.AppendUint32(b, 0)
	b = binary.BigEndian.AppendUint32(b, a.Expiry)
	b = binary.BigEndian.AppendUint32(b, a.Privileges)
	b = binary.BigEndian.AppendUint32(b, 0)
	b = binary.BigEndian.AppendUint16(b, uint16(len(a.RoomID)))
	b = append(b, a.RoomID...)
	return b
}
