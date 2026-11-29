package main

// The presence feed (dune-voice-relay -presence): a separate container that reads the game
// database, joins it with the admins' rules, and writes the file presence.go reads. It opens no
// port and holds no voice key.
//
//	rules.tsv  <FLS ID> \t mute|deny \t <until, epoch seconds; 0 = until removed>    (the Console)
//	kicks.tsv  <FLS ID, or *> \t <when, epoch seconds>                               (dune admin kick)

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	feedDBEvery   = 5 * time.Second
	feedFileEvery = time.Second
	feedTimeout   = 4 * time.Second
	feedMaxFile   = 4 << 20

	// Deleted characters are only in the base table; the game's player_state view hides them. The
	// excluded accounts are the game's and the Console's own (GM, Server, Message of the Day).
	feedQuery = `select 10000 + ps.player_state_id, (ps.character_state::text = 'Active')::int,
 (ps.online_status::text = 'Online')::int,
 coalesce(floor(extract(epoch from ps.last_avatar_activity))::bigint, 0), upper(a."user")
 from dune.encrypted_player_state ps join dune.accounts a on a.id = ps.account_id
 where ps.player_state_id > 0 and a."user" is not null and a.id not in (9000001, 9000002, 9000003)`
)

type feedPlayer struct {
	voice          string
	active, online bool
	disconnectedAt int64
	fls            string
}

type feedRules struct {
	mute, deny map[string]int64
}

func isFLS(s string) bool {
	if len(s) < 15 || len(s) > 64 {
		return false
	}
	for _, c := range []byte(s) {
		if (c < '0' || c > '9') && (c < 'A' || c > 'F') {
			return false
		}
	}
	return true
}

// parsePlayers reads psql's tab-separated rows. A row it can't read fails the whole read: the
// last good one stays in use.
func parsePlayers(b []byte) ([]feedPlayer, error) {
	var out []feedPlayer
	for i, line := range strings.Split(strings.TrimSuffix(string(b), "\n"), "\n") {
		if line == "" {
			continue
		}
		f := strings.Split(line, "\t")
		if len(f) != 5 || !isDigits(f[0]) {
			return nil, fmt.Errorf("database row %d is malformed", i+1)
		}
		at, err := strconv.ParseInt(f[3], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("database row %d is malformed", i+1)
		}
		if !isFLS(f[4]) {
			continue // not a player account
		}
		out = append(out, feedPlayer{f[0], f[1] == "1", f[2] == "1", min(max(at, 0), presenceForever-1), f[4]})
	}
	return out, nil
}

// parseRules refuses the whole file on any bad line: dropping one could unblock someone.
func parseRules(b []byte) (feedRules, error) {
	r := feedRules{map[string]int64{}, map[string]int64{}}
	if len(b) > 0 && b[len(b)-1] != '\n' {
		return r, errors.New("rules file is cut off")
	}
	for i, line := range strings.Split(strings.TrimSuffix(string(b), "\n"), "\n") {
		if line == "" {
			continue
		}
		f := strings.Split(line, "\t")
		if len(f) != 3 || !isFLS(f[0]) {
			return r, fmt.Errorf("rules line %d is malformed", i+1)
		}
		until, err := presenceTime(f[2])
		if err != nil {
			return r, fmt.Errorf("rules line %d is malformed", i+1)
		}
		if until == 0 {
			until = presenceForever
		}
		m := r.mute
		switch f[1] {
		case "mute":
		case "deny":
			m = r.deny
		default:
			return r, fmt.Errorf("rules line %d is malformed", i+1)
		}
		m[f[0]] = max(m[f[0]], until)
	}
	return r, nil
}

// parseKicks skips lines it can't read (the file is appended to, so the last may be half
// written) and times in the future, which would refuse every later token.
func parseKicks(b []byte, now time.Time) map[string]int64 {
	out := map[string]int64{}
	for _, line := range strings.SplitAfter(string(b), "\n") {
		if !strings.HasSuffix(line, "\n") {
			continue
		}
		f := strings.Split(strings.TrimSuffix(line, "\n"), "\t")
		if len(f) != 2 || (f[0] != "*" && !isFLS(f[0])) {
			continue
		}
		at, err := presenceTime(f[1])
		if err != nil || at > now.Add(tokenSkew).Unix() {
			continue
		}
		out[f[0]] = max(out[f[0]], at)
	}
	return out
}

func buildPresence(players []feedPlayer, rules feedRules, kicks map[string]int64, readAt time.Time) *presence {
	p := &presence{readAt: readAt.Unix(), rows: make(map[string]presenceRow, len(players))}
	for _, pl := range players {
		r := presenceRow{online: pl.online && pl.active, disconnectedAt: pl.disconnectedAt,
			kickedAt: max(kicks[pl.fls], kicks["*"]), muteUntil: rules.mute[pl.fls], denyUntil: rules.deny[pl.fls]}
		if !pl.active {
			r.denyUntil = presenceForever
		}
		// A voice ID should have one row; if not, keep whichever takes more away.
		if old, dup := p.rows[pl.voice]; dup {
			r = presenceRow{old.online && r.online, max(old.disconnectedAt, r.disconnectedAt), max(old.kickedAt, r.kickedAt),
				max(old.muteUntil, r.muteUntil), max(old.denyUntil, r.denyUntil)}
		}
		p.rows[pl.voice] = r
	}
	return p
}

// limitedBuffer fails the command instead of growing without bound.
type limitedBuffer struct{ bytes.Buffer }

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.Len()+len(p) > feedMaxFile {
		return 0, errors.New("too much output")
	}
	return b.Buffer.Write(p)
}

// queryPlayers runs psql; host, user and password come from PG* variables. Every connection is
// read-only and short.
func queryPlayers() ([]feedPlayer, error) {
	ctx, cancel := context.WithTimeout(context.Background(), feedTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "psql", "-X", "-q", "-A", "-t", "-F", "\t", "-v", "ON_ERROR_STOP=1", "-c", feedQuery)
	cmd.Env = append(os.Environ(), "PGCONNECT_TIMEOUT=3", "PGAPPNAME=dune-voice-presence",
		"PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=2000")
	var out, errOut limitedBuffer
	cmd.Stdout, cmd.Stderr = &out, &errOut
	if err := cmd.Run(); err != nil {
		msg, _, _ := strings.Cut(strings.TrimSpace(errOut.String()), "\n")
		return nil, fmt.Errorf("%v %.200s", err, msg)
	}
	return parsePlayers(out.Bytes())
}

// readIfSmall returns nil, nil for a missing file.
func readIfSmall(path string) ([]byte, error) {
	st, err := os.Stat(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() > feedMaxFile {
		return nil, errors.New("not a regular file, or too large")
	}
	b, err := os.ReadFile(path)
	if b == nil && err == nil {
		b = []byte{}
	}
	return b, err
}

// feed holds the last good copy of everything, so one failing source never loosens the others.
type feed struct {
	rulesDir, outPath string
	query             func() ([]feedPlayer, error)
	now               func() time.Time
	logf              func(string, ...any)

	players  []feedPlayer
	readAt   time.Time
	rules    feedRules
	kicks    map[string]int64
	nextDB   time.Time
	lastOut  []byte
	problems map[string]string
}

func newFeed(rulesDir, outPath string, query func() ([]feedPlayer, error), logf func(string, ...any)) *feed {
	return &feed{rulesDir: rulesDir, outPath: outPath, query: query, now: time.Now, logf: logf,
		rules: feedRules{map[string]int64{}, map[string]int64{}}, kicks: map[string]int64{}, problems: map[string]string{}}
}

// report logs a source's failure once, and its recovery.
func (f *feed) report(source string, err error) {
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	if old := f.problems[source]; (old == "") != (msg == "") {
		if msg != "" {
			f.logf("presence: %s: %s", source, msg)
		} else {
			f.logf("presence: %s is readable again", source)
		}
	}
	f.problems[source] = msg
}

func (f *feed) step() {
	now := f.now()
	if b, err := readIfSmall(filepath.Join(f.rulesDir, "rules.tsv")); err != nil {
		f.report("rules", err)
	} else if b != nil { // a missing file keeps the rules in force: unblocking writes an empty one
		r, err := parseRules(b)
		f.report("rules", err)
		if err == nil {
			f.rules = r
		}
	}
	if b, err := readIfSmall(filepath.Join(f.rulesDir, "kicks.tsv")); err != nil {
		f.report("kicks", err)
	} else {
		f.report("kicks", nil)
		for id, at := range parseKicks(b, now) {
			f.kicks[id] = max(f.kicks[id], at)
		}
		for id, at := range f.kicks {
			if now.Unix()-at > int64(tokenMaxTTL/time.Second) {
				delete(f.kicks, id)
			}
		}
	}
	if !now.Before(f.nextDB) {
		f.nextDB = now.Add(feedDBEvery)
		players, err := f.query()
		f.report("database", err)
		if err == nil {
			f.players, f.readAt = players, now
		}
	}
	if f.readAt.IsZero() {
		return // nothing known yet: whatever the last run wrote stays in force
	}
	out := buildPresence(f.players, f.rules, f.kicks, f.readAt).encode()
	if bytes.Equal(out, f.lastOut) {
		return
	}
	err := writeFileAtomic(f.outPath, out, 0o600)
	f.report("output", err)
	if err == nil {
		f.lastOut = out
	}
}

func runFeed() {
	f := newFeed(envOr("VOICE_PRESENCE_RULES_DIR", "/run/voice-moderation"),
		filepath.Join(envOr("VOICE_PRESENCE_OUT_DIR", "/run/voice-presence"), "state.tsv"), queryPlayers, log.Printf)
	log.Printf("voice presence feed %s starting (database every %s)", version, feedDBEvery)
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT)
	t := time.NewTicker(feedFileEvery)
	for {
		f.step()
		select {
		case <-sig:
			log.Printf("voice presence feed stopping")
			return
		case <-t.C:
		}
	}
}

// feedHealthy: the state file was written from a recent database read.
func feedHealthy(path string) bool {
	b, err := readIfSmall(path)
	if err != nil || b == nil {
		return false
	}
	p, err := parsePresence(b)
	return err == nil && time.Now().Unix()-p.readAt <= int64(presenceFresh/time.Second)
}
