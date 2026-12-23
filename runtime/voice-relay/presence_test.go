package main

import (
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const presenceRoom = "bg_0_Survival_1"

func setPresence(s *server, clk *testClock, voice string, r presenceRow) {
	s.presence = &presence{readAt: clk.t.Unix(), rows: map[string]presenceRow{voice: r}}
}

func tokenAt(t *testing.T, voice string, issued time.Time, ttl time.Duration) string {
	t.Helper()
	b, err := mintToken([]byte(testAppKey), 1000000001, voice, presenceRoom, issued, ttl, nil)
	if err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

// authReply logs in on a new session and returns the relay's first answer.
func authReply(t *testing.T, s *server, fc *fakeConn, voice, tok string) (*testClient, []byte) {
	t.Helper()
	c := newClient(t, s, fc)
	c.sendInner(authMsg(voice, presenceRoom, tok))
	m := c.inbox()
	if len(m) != 1 {
		t.Fatalf("expected one reply, got %v", m)
	}
	return c, m[0]
}

func wantEnded(t *testing.T, s *server, c *testClient, name string) {
	t.Helper()
	s.tick()
	for _, m := range c.inbox() {
		if m[0] == mReject && m[1] == rejectExpired && s.sessions[c.session] == nil {
			return
		}
	}
	t.Fatalf("%s: session not ended", name)
}

func TestEndedTokens(t *testing.T) {
	for _, tc := range []struct {
		name  string
		row   func(issued int64) presenceRow
		ended bool
	}{
		{"no marks", func(i int64) presenceRow { return presenceRow{online: true} }, false},
		{"offline alone ends nothing", func(i int64) presenceRow { return presenceRow{online: false} }, false},
		{"kicked after the token", func(i int64) presenceRow { return presenceRow{online: true, kickedAt: i + 1} }, true},
		{"kicked in the same second", func(i int64) presenceRow { return presenceRow{online: true, kickedAt: i} }, true},
		{"kicked before the token", func(i int64) presenceRow { return presenceRow{online: true, kickedAt: i - 1} }, false},
		{"disconnected within the allowance", func(i int64) presenceRow { return presenceRow{disconnectedAt: i + 30} }, false},
		{"disconnected past the allowance", func(i int64) presenceRow { return presenceRow{disconnectedAt: i + 31} }, true},
		{"old disconnect while online again", func(i int64) presenceRow { return presenceRow{online: true, disconnectedAt: i + 31} }, true},
		{"refused until later", func(i int64) presenceRow { return presenceRow{online: true, denyUntil: i + 101} }, true},
		{"refusal over", func(i int64) presenceRow { return presenceRow{online: true, denyUntil: i + 100} }, false},
		{"refused until removed", func(i int64) presenceRow { return presenceRow{denyUntil: presenceForever} }, true},
		{"voice blocked isn't ended", func(i int64) presenceRow { return presenceRow{online: true, muteUntil: presenceForever} }, false},
	} {
		for _, stale := range []bool{false, true} {
			s, fc, clk := newTestServer(t)
			issued := clk.t
			c := join(t, s, fc, "10005", presenceRoom, 0, 0)
			clk.t = issued.Add(100 * time.Second)
			c.sendInner(stateMsg(0, 0, 0, 10000)) // alive, so it isn't dropped as idle
			setPresence(s, clk, "10005", tc.row(issued.Unix()))
			if stale {
				s.presence.readAt = 0
			}
			name := fmt.Sprintf("%s (stale %v)", tc.name, stale)
			if tc.ended {
				wantEnded(t, s, c, name)
				if _, m := authReply(t, s, fc, "10005", token(t, "10005", presenceRoom)); m[0] != mReject || m[1] != rejectExpired {
					t.Fatalf("%s: rejoined: %v", name, m)
				}
				if len(s.fails) != 0 {
					t.Fatalf("%s: a genuine token counted as a failed login", name)
				}
				if !strings.Contains(string(s.sessionReport()), "10005\t1800000100\trefused\n") {
					t.Fatalf("%s: report %q", name, s.sessionReport())
				}
				continue
			}
			s.tick()
			if s.byVoice["10005"] == nil {
				t.Fatalf("%s: session ended", name)
			}
		}
	}
}

func TestOtherPlayersUnaffectedAndReloginWorks(t *testing.T) {
	s, fc, clk := newTestServer(t)
	start := clk.t
	a := join(t, s, fc, "10005", presenceRoom, 0, 0)
	join(t, s, fc, "13628", presenceRoom, 100, 0)
	setPresence(s, clk, "10005", presenceRow{online: true, kickedAt: start.Unix()})
	wantEnded(t, s, a, "kick")
	if s.byVoice["13628"] == nil {
		t.Fatal("the kick ended someone else's session")
	}
	if _, m := authReply(t, s, fc, "10005", token(t, "10005", presenceRoom)); m[0] != mReject || len(s.refused) != 1 {
		t.Fatalf("the old token: %v, %d refused", m, len(s.refused))
	}
	clk.t = start.Add(5 * time.Second)
	if _, m := authReply(t, s, fc, "10005", tokenAt(t, "10005", clk.t, 24*time.Hour)); m[0] != mWelcome {
		t.Fatalf("a token issued after the kick was refused: %v", m)
	}
	s.tick()
	if s.byVoice["10005"] == nil {
		t.Fatal("the old kick ended the new session")
	}
	if len(s.refused) != 0 {
		t.Fatal("still reported as refused after joining")
	}
}

func TestOnlineKeepsExpiredToken(t *testing.T) {
	for _, tc := range []struct {
		name   string
		after  time.Duration // since the token was issued
		row    presenceRow
		age    time.Duration // of the feed's last database read
		listed bool
		keep   bool
	}{
		{"online", 25 * time.Hour, presenceRow{online: true}, 0, true, true},
		{"online, feed just fresh", 25 * time.Hour, presenceRow{online: true}, 30 * time.Second, true, true},
		{"online, feed stale", 25 * time.Hour, presenceRow{online: true}, 31 * time.Second, true, false},
		{"offline", 25 * time.Hour, presenceRow{}, 0, true, false},
		{"not listed", 25 * time.Hour, presenceRow{}, 0, false, false},
		{"just under 168 h", 168*time.Hour - time.Second, presenceRow{online: true}, 0, true, true},
		{"168 h", 168 * time.Hour, presenceRow{online: true}, 0, true, false},
		{"online but kicked", 25 * time.Hour, presenceRow{online: true, kickedAt: 1_800_000_001}, 0, true, false},
	} {
		s, fc, clk := newTestServer(t)
		issued := clk.t
		c := join(t, s, fc, "10005", presenceRoom, 0, 0)
		clk.t = issued.Add(tc.after)
		c.sendInner(stateMsg(0, 0, 0, 10000))
		voice := "10005"
		if !tc.listed {
			voice = "99999"
		}
		setPresence(s, clk, voice, tc.row)
		s.presence.readAt = clk.t.Add(-tc.age).Unix()
		s.tick()
		if kept := s.byVoice["10005"] != nil; kept != tc.keep {
			t.Fatalf("%s: session kept = %v", tc.name, kept)
		}
		if s.byVoice["10005"] != nil {
			c.sendInner([]byte{mBye})
		}
		_, m := authReply(t, s, fc, "10005", token(t, "10005", presenceRoom))
		if (m[0] == mWelcome) != tc.keep {
			t.Fatalf("%s: login reply %v", tc.name, m)
		}
	}
	// Being online never helps a token that isn't this player's, for this room, or genuine.
	s, fc, clk := newTestServer(t)
	tok := token(t, "10005", presenceRoom)
	clk.t = clk.t.Add(25 * time.Hour)
	s.presence = &presence{readAt: clk.t.Unix(), rows: map[string]presenceRow{"10005": {online: true}, "13628": {online: true}}}
	for name, msg := range map[string][]byte{
		"other voice": authMsg("13628", presenceRoom, tok),
		"other room":  authMsg("10005", "bg_0_Overmap", tok),
		"tampered":    authMsg("10005", presenceRoom, tok[:len(tok)-1]+map[bool]string{true: "1", false: "0"}[tok[len(tok)-1] == '0']),
	} {
		c := newClient(t, s, fc)
		c.sendInner(msg)
		if m := c.inbox(); len(m) != 1 || m[0][0] != mReject {
			t.Fatalf("%s accepted: %v", name, m)
		}
	}
	if len(s.byVoice) != 0 {
		t.Fatal("a session was made")
	}
}

func TestVoiceBlock(t *testing.T) {
	s, fc, clk := newTestServer(t)
	var lines []string
	s.logf = func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	a := join(t, s, fc, "10005", presenceRoom, 0, 0)
	b := join(t, s, fc, "13628", presenceRoom, 100, 0)
	start := clk.t
	setPresence(s, clk, "10005", presenceRow{online: true, muteUntil: start.Unix() + 60})
	s.tick()
	a.inbox()
	if ids, _ := peersIn(b.inbox()); fmt.Sprint(ids) != "[10005]" {
		t.Fatalf("a blocked player left the peer list: %v", ids)
	}
	a.sendInner(audioMsg(1, "bad"))
	b.sendInner(audioMsg(1, "hi"))
	if got := audioIn(b.inbox()); len(got) != 0 {
		t.Fatalf("blocked voice heard: %v", got)
	}
	if got := audioIn(a.inbox()); fmt.Sprint(got) != "[13628#1:hi]" {
		t.Fatalf("a blocked player can't hear: %v", got)
	}
	if s.stats.framesBlocked != 1 || s.stats.framesIn != 2 {
		t.Fatalf("stats %+v", s.stats)
	}
	// A new login doesn't get round it, even before the next tick.
	a.sendInner([]byte{mBye})
	a = join(t, s, fc, "10005", presenceRoom, 0, 0)
	a.sendInner(audioMsg(2, "bad"))
	if got := audioIn(b.inbox()); len(got) != 0 {
		t.Fatalf("heard after a new login: %v", got)
	}
	// It runs out by itself, even with the feed stopped.
	clk.t = start.Add(60 * time.Second)
	a.sendInner(stateMsg(0, 0, 0, 10000))
	b.sendInner(stateMsg(100, 0, 0, 10000))
	s.tick()
	a.sendInner(audioMsg(3, "ok"))
	if got := audioIn(b.inbox()); fmt.Sprint(got) != "[10005#3:ok]" {
		t.Fatalf("still blocked: %v", got)
	}
	all := strings.Join(lines, "\n")
	if strings.Count(all, `voice blocked voiceId="10005"`) != 2 || strings.Count(all, `voice unblocked voiceId="10005"`) != 1 {
		t.Fatalf("logs:\n%s", all)
	}
}

// A session that changes to another voice ID doesn't keep, or lose, the first one's block.
func TestVoiceBlockFollowsVoiceID(t *testing.T) {
	s, fc, clk := newTestServer(t)
	setPresence(s, clk, "10005", presenceRow{online: true, muteUntil: presenceForever})
	var lines []string
	s.logf = func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	a := join(t, s, fc, "13628", presenceRoom, 0, 0)
	a.sendInner(authMsg("10005", presenceRoom, token(t, "10005", presenceRoom)))
	if !s.byVoice["10005"].muted {
		t.Fatal("block missed after a voice ID change")
	}
	a.sendInner(authMsg("13628", presenceRoom, token(t, "13628", presenceRoom)))
	if s.byVoice["13628"].muted {
		t.Fatal("block carried to another voice ID")
	}
	if strings.Contains(strings.Join(lines, "\n"), "unblocked") {
		t.Fatalf("another voice ID logged as unblocked: %v", lines)
	}
}

func TestSessionReport(t *testing.T) {
	s, fc, clk := newTestServer(t)
	join(t, s, fc, "10005", presenceRoom, 0, 0)
	for i, voice := range []string{"13628", "x\n9"} {
		c := newClient(t, s, fc)
		tok := "00112233445566778899aabbccddeeff" // not genuine: not reported
		if i == 0 {
			tok = hex.EncodeToString(mustMint(t, "13628", clk.t.Add(-2*time.Hour), time.Hour))
		}
		c.sendInner(authMsg(voice, presenceRoom, tok))
	}
	if got := string(s.sessionReport()); got != "DVS1\t1800000000\n10005\t1800000000\tjoined\n13628\t1800000000\trefused\n" {
		t.Fatalf("report %q", got)
	}
	clk.t = clk.t.Add(refusedKeep + time.Second)
	if got := string(s.sessionReport()); strings.Contains(got, "13628") {
		t.Fatalf("refusal kept: %q", got)
	}
	for i := 0; i < refusedMax+10; i++ {
		s.noteRefused(fmt.Sprint(i))
	}
	if len(s.refused) > refusedMax {
		t.Fatalf("%d refusals kept", len(s.refused))
	}
}

func mustMint(t *testing.T, voice string, issued time.Time, ttl time.Duration) []byte {
	b, err := hex.DecodeString(tokenAt(t, voice, issued, ttl))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestParsePresence(t *testing.T) {
	good := "DVP1\t1800000000\n10005\t1\t5\t6\t7\t4294967295\n13628\t0\t0\t0\t0\t0\n"
	p, err := parsePresence([]byte(good))
	if err != nil || p.readAt != 1800000000 || p.rows["10005"] != (presenceRow{true, 5, 6, 7, presenceForever}) || len(p.rows) != 2 {
		t.Fatalf("%+v %v", p, err)
	}
	if string(p.encode()) != good {
		t.Fatalf("round trip: %q", p.encode())
	}
	for name, bad := range map[string]string{
		"empty": "", "no newline": strings.TrimSuffix(good, "\n"), "cut off": good[:40], "magic": strings.Replace(good, "DVP1", "DVP2", 1),
		"extra field": "DVP1\t1\n1\t1\t0\t0\t0\t0\t0\n", "missing field": "DVP1\t1\n1\t1\t0\t0\t0\n", "negative": "DVP1\t1\n1\t1\t-1\t0\t0\t0\n",
		"too late": "DVP1\t1\n1\t1\t4294967296\t0\t0\t0\n", "online": "DVP1\t1\n1\t2\t0\t0\t0\t0\n", "voice": "DVP1\t1\nabc\t1\t0\t0\t0\t0\n",
		"duplicate": "DVP1\t1\n1\t1\t0\t0\t0\t0\n1\t1\t0\t0\t0\t0\n", "blank line": "DVP1\t1\n\n", "header": "DVP1\n", "huge": strings.Repeat("x", presenceMaxFile+1),
	} {
		if _, err := parsePresence([]byte(bad)); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestLoaderKeepsLastGood(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.tsv")
	var logs []string
	logf := func(f string, a ...any) { logs = append(logs, fmt.Sprintf(f, a...)) }
	l := &presenceLoader{path: path}
	if l.poll(logf) != nil || len(logs) != 0 {
		t.Fatal("a missing file isn't a problem")
	}
	write := func(body string, at int64) {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, time.Unix(at, 0), time.Unix(at, 0)); err != nil {
			t.Fatal(err)
		}
	}
	write("DVP1\t1\n10005\t1\t0\t0\t0\t0\n", 1000)
	if p := l.poll(logf); p == nil || !p.rows["10005"].online {
		t.Fatal("not loaded")
	}
	if l.poll(logf) != nil {
		t.Fatal("reloaded without a change")
	}
	write("garbage", 2000)
	if l.poll(logf) != nil || l.poll(logf) != nil || len(logs) != 1 {
		t.Fatalf("bad file: %v", logs)
	}
	write("DVP1\t2\n10005\t0\t0\t0\t0\t0\n", 3000)
	if p := l.poll(logf); p == nil || p.rows["10005"].online {
		t.Fatal("didn't recover")
	}
}

func FuzzParsePresence(f *testing.F) {
	f.Add([]byte("DVP1\t1800000000\n10005\t1\t5\t6\t7\t4294967295\n"))
	f.Fuzz(func(t *testing.T, b []byte) {
		p, err := parsePresence(b)
		if err != nil {
			return
		}
		q, err := parsePresence(p.encode())
		if err != nil || len(q.rows) != len(p.rows) || q.readAt != p.readAt {
			t.Fatalf("round trip: %v", err)
		}
	})
}
