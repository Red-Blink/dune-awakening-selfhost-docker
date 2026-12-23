package main

// What the game and the server's admins say about each player, from the presence feed (feed.go).
// The relay never talks to the database: it reads one file, mounted read-only.
//
//	DVP1 \t <when the database was last read, epoch seconds>
//	<voice ID> \t <online 0|1> \t <disconnected at> \t <kicked at> \t <voice blocked until> \t <refused until>
//
// Times are epoch seconds, 0 for never; presenceForever means until removed. The feed can only
// take access away, or let a player who is online keep a token that ran out.

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	presenceMagic   = "DVP1"
	presenceForever = int64(4294967295)
	presenceMaxFile = 4 << 20
	presenceFresh   = 30 * time.Second // older than this, the feed no longer extends tokens
	// A token may be issued for the next map shortly before the old one records the disconnect.
	travelAllowance = 30 * time.Second

	refusedKeep = 10 * time.Minute
	refusedMax  = 1024
)

type presenceRow struct {
	online                                         bool
	disconnectedAt, kickedAt, muteUntil, denyUntil int64
}

type presence struct {
	readAt int64
	rows   map[string]presenceRow
}

// parsePresence refuses the whole file if any line is wrong, so a half-understood file never
// replaces a good one.
func parsePresence(b []byte) (*presence, error) {
	if len(b) > presenceMaxFile {
		return nil, errors.New("presence file is too large")
	}
	if len(b) == 0 || b[len(b)-1] != '\n' {
		return nil, errors.New("presence file is empty or cut off")
	}
	lines := strings.Split(string(b[:len(b)-1]), "\n")
	head := strings.Split(lines[0], "\t")
	if len(head) != 2 || head[0] != presenceMagic {
		return nil, errors.New("not a presence file")
	}
	readAt, err := presenceTime(head[1])
	if err != nil {
		return nil, err
	}
	p := &presence{readAt: readAt, rows: make(map[string]presenceRow, len(lines)-1)}
	for i, line := range lines[1:] {
		f := strings.Split(line, "\t")
		if len(f) != 6 || !isDigits(f[0]) || (f[1] != "0" && f[1] != "1") {
			return nil, fmt.Errorf("presence line %d is malformed", i+2)
		}
		var t [4]int64
		for j := range t {
			if t[j], err = presenceTime(f[2+j]); err != nil {
				return nil, fmt.Errorf("presence line %d: %w", i+2, err)
			}
		}
		if _, dup := p.rows[f[0]]; dup {
			return nil, fmt.Errorf("presence line %d repeats a voice ID", i+2)
		}
		p.rows[f[0]] = presenceRow{f[1] == "1", t[0], t[1], t[2], t[3]}
	}
	return p, nil
}

func presenceTime(s string) (int64, error) {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 0 || n > presenceForever {
		return 0, errors.New("bad time")
	}
	return n, nil
}

func isDigits(s string) bool {
	if s == "" || len(s) > 20 {
		return false
	}
	for _, c := range []byte(s) {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

func (p *presence) encode() []byte {
	var b bytes.Buffer
	fmt.Fprintf(&b, "%s\t%d\n", presenceMagic, p.readAt)
	ids := make([]string, 0, len(p.rows))
	for id := range p.rows {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		r := p.rows[id]
		online := 0
		if r.online {
			online = 1
		}
		fmt.Fprintf(&b, "%s\t%d\t%d\t%d\t%d\t%d\n", id, online, r.disconnectedAt, r.kickedAt, r.muteUntil, r.denyUntil)
	}
	return b.Bytes()
}

// endedWhy says why a token may no longer be used ("" if it may). These hold even when the feed
// is stale: they only ever take access away.
func (s *server) endedWhy(voice string, issued uint32) string {
	if s.presence == nil {
		return ""
	}
	r, ok := s.presence.rows[voice]
	if !ok {
		return ""
	}
	at := int64(issued)
	switch {
	case r.denyUntil > s.now().Unix():
		return "refused by the server"
	case at <= r.kickedAt:
		return "kicked"
	case at < r.disconnectedAt-int64(travelAllowance/time.Second):
		return "left the game"
	}
	return ""
}

// extends reports whether a token past its expiry is still good: the game says, recently, that
// the player is online.
func (s *server) extends(voice string, issued uint32) bool {
	if s.presence == nil {
		return false
	}
	now := s.now()
	age := now.Unix() - s.presence.readAt
	return s.presence.rows[voice].online && age <= int64(presenceFresh/time.Second) &&
		now.Before(time.Unix(int64(issued), 0).Add(tokenMaxTTL))
}

func (s *server) isMuted(voice string) bool {
	return s.presence != nil && s.presence.rows[voice].muteUntil > s.now().Unix()
}

// setMuted updates a session's voice block, logging changes.
func (s *server) setMuted(x *session) {
	m := s.isMuted(x.voiceID)
	if m == x.muted {
		return
	}
	x.muted = m
	if m {
		s.logf("voice blocked voiceId=%q", x.voiceID)
	} else {
		s.logf("voice unblocked voiceId=%q", x.voiceID)
	}
}

// presenceLoader rereads the feed's file when it changes. A missing or malformed file keeps what
// was loaded before.
type presenceLoader struct {
	path    string
	lastMod time.Time
	lastLen int64
	badMod  time.Time
}

func (l *presenceLoader) poll(logf func(string, ...any)) *presence {
	st, err := os.Stat(l.path)
	if err != nil || !st.Mode().IsRegular() || (st.ModTime().Equal(l.lastMod) && st.Size() == l.lastLen) {
		return nil
	}
	if st.Size() > presenceMaxFile {
		err = errors.New("too large")
	}
	var p *presence
	if err == nil {
		var b []byte
		if b, err = os.ReadFile(l.path); err == nil {
			p, err = parsePresence(b)
		}
	}
	if err != nil {
		if !st.ModTime().Equal(l.badMod) {
			l.badMod = st.ModTime()
			logf("presence: ignoring %s: %v", l.path, err)
		}
		return nil
	}
	l.lastMod, l.lastLen = st.ModTime(), st.Size()
	return p
}

// noteRefused remembers a player whose signed token was genuine but refused, so the Console can
// tell "has the client" from "doesn't".
func (s *server) noteRefused(voice string) {
	if len(s.refused) < refusedMax {
		s.refused[voice] = s.now()
	}
}

// sessionReport lists who is connected: voice ID, since when, and "joined" or "refused".
func (s *server) sessionReport() []byte {
	var lines []string
	for id, x := range s.byVoice {
		lines = append(lines, fmt.Sprintf("%s\t%d\tjoined\n", id, x.joinedAt.Unix()))
	}
	now := s.now()
	for id, at := range s.refused {
		if now.Sub(at) > refusedKeep {
			delete(s.refused, id)
		} else if s.byVoice[id] == nil {
			lines = append(lines, fmt.Sprintf("%s\t%d\trefused\n", id, at.Unix()))
		}
	}
	slices.Sort(lines)
	return []byte(fmt.Sprintf("DVS1\t%d\n", now.Unix()) + strings.Join(lines, ""))
}

// writeFileAtomic replaces path in one step, so a reader never sees half a file.
func writeFileAtomic(path string, b []byte, mode os.FileMode) error {
	tmp := filepath.Join(filepath.Dir(path), "."+filepath.Base(path)+".tmp")
	_ = os.Remove(tmp)
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}
