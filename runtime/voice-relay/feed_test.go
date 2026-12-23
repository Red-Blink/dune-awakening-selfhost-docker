package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	flsA = "AAAAAAAAAAAAAAA1"
	flsB = "BBBBBBBBBBBBBBB2"
)

func TestParsePlayers(t *testing.T) {
	got, err := parsePlayers([]byte("10005\t1\t1\t1800000000\t" + flsA + "\n10006\t0\t0\t0\t" + flsA + "\n10007\t1\t1\t-5\tnot-an-fls\n"))
	want := []feedPlayer{{"10005", true, true, 1800000000, flsA}, {"10006", false, false, 0, flsA}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v %v", got, err)
	}
	if got, err := parsePlayers(nil); err != nil || len(got) != 0 {
		t.Fatalf("no rows: %v %v", got, err)
	}
	for _, bad := range []string{"10005\t1\t1\t0", "x\t1\t1\t0\t" + flsA, "10005\t1\t1\tsoon\t" + flsA, "1\t1\t1\t0\t" + flsA + "\textra", "ERROR: nope"} {
		if _, err := parsePlayers([]byte(bad + "\n")); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestParseRules(t *testing.T) {
	r, err := parseRules([]byte(flsA + "\tmute\t1800000000\n" + flsA + "\tmute\t1700000000\n" + flsB + "\tdeny\t0\n"))
	if err != nil || r.mute[flsA] != 1800000000 || r.deny[flsB] != presenceForever || len(r.mute) != 1 || len(r.deny) != 1 {
		t.Fatalf("%+v %v", r, err)
	}
	if r, err := parseRules(nil); err != nil || len(r.mute)+len(r.deny) != 0 {
		t.Fatalf("empty file: %v", err)
	}
	for _, bad := range []string{flsA + "\tmute\t1", flsA + "\tban\t1\n", "x\tmute\t1\n", flsA + "\tmute\n", flsA + "\tmute\t-1\n", "*\tdeny\t0\n",
		strings.ToLower(flsA) + "\tmute\t1\n", flsA + "\tmute\t1\n\x00\n"} {
		if _, err := parseRules([]byte(bad)); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestParseKicks(t *testing.T) {
	now := time.Unix(1800000000, 0)
	got := parseKicks([]byte(flsA+"\t1799999990\n"+flsA+"\t1799999980\n*\t1799999000\nbad line\n"+flsB+"\t1800000061\n"+flsB+"\t1800000"), now)
	if !reflect.DeepEqual(got, map[string]int64{flsA: 1799999990, "*": 1799999000}) {
		t.Fatalf("%v", got)
	}
}

func TestBuildPresence(t *testing.T) {
	players := []feedPlayer{{"10005", true, true, 50, flsA}, {"10006", true, false, 60, flsA}, {"13628", true, true, 0, flsB}, {"13629", false, true, 0, flsB}}
	rules := feedRules{map[string]int64{flsA: 100}, map[string]int64{flsB: 200}}
	p := buildPresence(players, rules, map[string]int64{flsA: 70, "*": 40}, time.Unix(1000, 0))
	want := map[string]presenceRow{
		"10005": {true, 50, 70, 100, 0}, // rules follow the account: every character
		"10006": {false, 60, 70, 100, 0},
		"13628": {true, 0, 40, 0, 200},
		"13629": {false, 0, 40, 0, presenceForever}, // deleted character
	}
	if !reflect.DeepEqual(p.rows, want) || p.readAt != 1000 {
		t.Fatalf("%+v", p)
	}
	p = buildPresence([]feedPlayer{{"1", true, true, 5, flsA}, {"1", false, true, 9, flsB}}, rules, nil, time.Unix(1, 0))
	if p.rows["1"] != (presenceRow{false, 9, 0, 100, presenceForever}) {
		t.Fatalf("duplicate voice ID: %+v", p.rows["1"])
	}
}

type feedRig struct {
	t       *testing.T
	f       *feed
	dir     string
	out     string
	now     time.Time
	players []feedPlayer
	err     error
	queries int
	logs    []string
}

func newFeedRig(t *testing.T) *feedRig {
	r := &feedRig{t: t, dir: t.TempDir(), now: time.Unix(1800000000, 0), players: []feedPlayer{{"10005", true, true, 0, flsA}}}
	r.out = filepath.Join(t.TempDir(), "state.tsv")
	r.f = newFeed(r.dir, r.out, func() ([]feedPlayer, error) { r.queries++; return r.players, r.err },
		func(f string, a ...any) { r.logs = append(r.logs, fmt.Sprintf(f, a...)) })
	r.f.now = func() time.Time { return r.now }
	return r
}

func (r *feedRig) write(name, body string) {
	if err := os.WriteFile(filepath.Join(r.dir, name), []byte(body), 0o600); err != nil {
		r.t.Fatal(err)
	}
}

func (r *feedRig) step(d time.Duration) *presence {
	r.t.Helper()
	r.now = r.now.Add(d)
	r.f.step()
	b, err := os.ReadFile(r.out)
	if os.IsNotExist(err) {
		return nil
	}
	p, err := parsePresence(b)
	if err != nil {
		r.t.Fatal(err)
	}
	return p
}

func TestFeedReadsDatabaseEveryFiveSecondsAndFilesEverySecond(t *testing.T) {
	r := newFeedRig(t)
	for i := 0; i < 10; i++ {
		r.step(time.Second)
	}
	if r.queries != 2 {
		t.Fatalf("%d database reads in 10 s", r.queries)
	}
	r.write("rules.tsv", flsA+"\tmute\t0\n")
	r.write("kicks.tsv", flsA+"\t1800000010\n")
	if p := r.step(time.Second); p.rows["10005"].muteUntil != presenceForever || p.rows["10005"].kickedAt != 1800000010 {
		t.Fatalf("%+v", p.rows)
	}
	r.write("rules.tsv", "")
	if p := r.step(time.Second); p.rows["10005"].muteUntil != 0 {
		t.Fatal("block not lifted")
	}
}

// A database outage keeps the last players, lets the file go stale, and still applies new rules.
func TestFeedDatabaseOutage(t *testing.T) {
	r := newFeedRig(t)
	first := r.step(0)
	r.err = errors.New("connection refused")
	r.players = nil
	p := r.step(time.Minute)
	if p.readAt != first.readAt || !p.rows["10005"].online {
		t.Fatalf("outage changed the players: %+v", p)
	}
	r.write("kicks.tsv", "*\t1800000050\n")
	r.write("rules.tsv", flsA+"\tdeny\t0\n")
	if p = r.step(time.Second); p.rows["10005"].kickedAt != 1800000050 || p.rows["10005"].denyUntil != presenceForever {
		t.Fatalf("rules not applied during an outage: %+v", p.rows)
	}
	r.step(10 * time.Second)
	if n := strings.Count(strings.Join(r.logs, "\n"), "connection refused"); n != 1 {
		t.Fatalf("outage logged %d times", n)
	}
	r.err, r.players = nil, []feedPlayer{{"10005", true, false, 9, flsA}}
	if p = r.step(10 * time.Second); p.readAt != r.now.Unix() || p.rows["10005"].online {
		t.Fatalf("didn't recover: %+v", p)
	}
	if !strings.Contains(strings.Join(r.logs, "\n"), "database is readable again") {
		t.Fatal("recovery not logged")
	}
}

// Nothing is written until the database has been read once, so a restart doesn't wipe the rules
// the last run left in force.
func TestFeedRestartKeepsOldFile(t *testing.T) {
	r := newFeedRig(t)
	old := []byte("DVP1\t1\n10005\t1\t0\t0\t4294967295\t0\n")
	if err := os.WriteFile(r.out, old, 0o600); err != nil {
		t.Fatal(err)
	}
	r.err = errors.New("down")
	r.step(time.Second)
	if b, _ := os.ReadFile(r.out); string(b) != string(old) {
		t.Fatalf("%q", b)
	}
}

func TestFeedBadOrMissingRulesKeepTheLastOnes(t *testing.T) {
	r := newFeedRig(t)
	r.write("rules.tsv", flsA+"\tmute\t0\n")
	r.step(0)
	for _, change := range []func(){
		func() { r.write("rules.tsv", flsA+"\tmu") },
		func() { r.write("rules.tsv", "junk\n") },
		func() { _ = os.Remove(filepath.Join(r.dir, "rules.tsv")) },
		func() { _ = os.Mkdir(filepath.Join(r.dir, "rules.tsv"), 0o700) },
	} {
		change()
		if p := r.step(time.Second); p.rows["10005"].muteUntil != presenceForever {
			t.Fatal("a bad rules file lifted the block")
		}
	}
}

func TestFeedKicksSurviveTruncationAndAge(t *testing.T) {
	r := newFeedRig(t)
	r.write("kicks.tsv", flsA+"\t1799999999\n")
	r.step(0)
	r.write("kicks.tsv", "")
	if p := r.step(time.Second); p.rows["10005"].kickedAt != 1799999999 {
		t.Fatal("kick forgotten")
	}
	if p := r.step(tokenMaxTTL); p.rows["10005"].kickedAt != 0 {
		t.Fatal("kick kept past the longest token")
	}
}

func TestFeedOutputIsPrivateAndAtomic(t *testing.T) {
	r := newFeedRig(t)
	r.step(0)
	st, err := os.Stat(r.out)
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("%v %v", st, err)
	}
	if entries, _ := os.ReadDir(filepath.Dir(r.out)); len(entries) != 1 {
		t.Fatalf("left behind: %v", entries)
	}
	// A planted link isn't followed.
	victim := filepath.Join(t.TempDir(), "victim")
	_ = os.WriteFile(victim, []byte("keep"), 0o600)
	_ = os.Symlink(victim, filepath.Join(filepath.Dir(r.out), ".state.tsv.tmp"))
	r.step(5 * time.Second)
	if b, _ := os.ReadFile(victim); string(b) != "keep" {
		t.Fatalf("wrote through a link: %q", b)
	}
}

func TestLimitedBuffer(t *testing.T) {
	var b limitedBuffer
	if _, err := b.Write(make([]byte, feedMaxFile)); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Write([]byte("x")); err == nil {
		t.Fatal("grew past the limit")
	}
}

func FuzzFeedFiles(f *testing.F) {
	f.Add([]byte(flsA + "\tmute\t0\n"))
	f.Add([]byte("10005\t1\t1\t0\t" + flsA + "\n"))
	f.Fuzz(func(t *testing.T, b []byte) {
		players, _ := parsePlayers(b)
		rules, err := parseRules(b)
		if err != nil {
			rules = feedRules{}
		}
		kicks := parseKicks(b, time.Unix(1800000000, 0))
		if _, err := parsePresence(buildPresence(players, rules, kicks, time.Unix(1800000000, 0)).encode()); err != nil {
			t.Fatal(err)
		}
	})
}
