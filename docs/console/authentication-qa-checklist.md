# QA checklist: password + authenticator sign-in

**Purpose.** A manual, end-user test plan for the console's two-factor sign-in,
to be executed by a person in a real browser with a real phone, against a
deployed build. Automated tests cover the API; this covers what a human sees
and whether they can get through it without getting stuck.

**Who.** One QA engineer (any operator can run it). Budget about 90 minutes
for Parts 1–7 (the core cases T01–T16 take about 45).

**Result rule.** A case passes only if *every* expected line is observed. If a
screen, message, or button differs from what is written here, that is a
finding even when the flow still works — record the exact text you saw.

---

## Environment (fill in before starting)

| Item | Value |
|---|---|
| Console URL used in the browser | `https://________________` (must be the URL you normally sign in with; if the install sets `ADMIN_SECURE_COOKIES=1` — recommended behind HTTPS — a plain `http://host:port` URL will never keep you signed in, because the session cookie is `Secure`) |
| Build under test | commit `________` (e.g. `git rev-parse --short HEAD` on the host) |
| Admin password | held by tester, **not** written here |
| Phone with an authenticator app | app name: `________` |
| Second browser or private window | for "other sessions" checks |
| Somewhere to record recovery codes | password manager entry / paper |
| Host access (SSH) for T17–T20 and T24 | tester: `________` or a named proxy who has it |
| Starting state | **A — no two-factor state on the host and `CONSOLE_TOTP_ENABLED` unset.** This is what every operator upgrading from the previous release has, so it is the only valid start for a release test. (B — an authenticator already enrolled — is for re-testing an install that has already been through this checklist once; it is not a release test.) |

**Host paths referenced below** (relative to the repository root on the host):
`.env`, `runtime/generated/console-second-factor.json`,
`runtime/generated/console-second-factor.json.watermark`,
`runtime/generated/web-admin-audit.jsonl`. Restart with `dune console restart`.

**Use an isolated test install with test credentials.** These checks change
authentication settings and deliberately roll back state. For starting state A,
use a fresh install with `CONSOLE_TOTP_ENABLED` unset and no existing pairing.
Verify you can sign in with the password alone and Settings has no Two-Factor
section (T01). Never delete a live watermark to prepare a test.

---

## How to record results

For each case: **Pass / Fail / Blocked**, plus evidence — a screenshot of the
decisive screen, and the exact on-screen text for any message. Keep the
completed results table at the end with your test records for the build.

---

## Part 1 — Baseline with the feature off

### T01 · Password-only sign-in is unchanged
*Host:* `CONSOLE_TOTP_ENABLED` unset or `=0`; `dune console restart`.
1. Open the console URL. Enter the admin password. Sign In.
2. Open **Settings**.

**Expected**
- Signed in with password alone; no code was requested at any point.
- Settings shows a **Login Password** section and **no** "Two-Factor Authentication" section.

### T02 · Wrong password
1. Sign out. Enter a wrong password.

**Expected**
- Message: *Incorrect password. Please try again!* — still on the sign-in page, no code field appears.

---

## Part 2 — Turning it on and enrolling (starting state A)

Run Parts 1 and 2 in order — this is the path every upgrading operator takes. (Only an install in state B skips to Part 3; see the Environment table.)

### T03 · Enabling the flag changes nothing until sign-in
*Host:* set `CONSOLE_TOTP_ENABLED=1` in `.env`; `dune console restart`.
1. Reload the sign-in page.

**Expected**
- Sign-in page looks the same: one password field, one Sign In button.
- Signing in with the password alone still works and lands in the console.
  Setting the flag only makes two-factor *available*; it never forces setup.
- Settings → **Two-Factor Authentication** now exists, collapsed, with the
  text *Off by default…* when expanded.

### T04 · Enrollment starts from Settings, in a focused dialog
1. Settings → **Two-Factor Authentication** → expand.
2. Enter the Console password under *Password (to confirm it's you)*. The
   **Enable Two-Factor Authentication** button stays disabled until you type it.
   Click it.

**Expected**
- A modal dialog titled **Enable 2FA** opens over Settings, with a QR code,
  the text secret under *Can't scan? Enter this code manually:*, a 6-digit
  *Authenticator Code* field, a **Confirm** button, and **Cancel** (also an
  X button labelled *Cancel 2FA setup*).
- Focus moves into the dialog. **Escape** behaves like Cancel (see T10).
- You are still signed in; nothing is enforced yet. Tab cycles within the
  dialog only (focus does not escape to the page behind it).

### T05 · Real phone scan
1. Scan the QR with the authenticator app on the phone.

**Expected**
- The app adds an entry named for this console and starts showing 6-digit
  codes that change every 30 seconds. Record the entry name: `________`.

### T06 · Manual entry works (no camera)
1. Read the text secret shown under *Can't scan? Enter this code manually:*.
2. On the phone, add a second entry by typing that secret (or use a second
   phone/desktop authenticator).

**Expected**
- A text code is shown and is accepted by the app; both entries show the
  **same** 6-digit code at the same time.

### T07 · Wrong confirmation code
1. Enter a made-up 6-digit code. **Confirm**.

**Expected**
- Message: *That code was not accepted. Check your device's clock and enter the current code.* Still on the setup screen; the QR is unchanged.

### T08 · Correct confirmation → recovery codes, shown once
1. Enter the code the phone shows now. **Confirm**.

**Expected**
- Screen headed *Save your recovery codes* with **exactly 10** codes and the
  text that they are shown once.
- An acknowledgement checkbox and a **Done** button.
2. Click **Done** **without** ticking the box.

**Expected**
- Nothing happens (button disabled or a prompt) — you cannot skip the acknowledgement.
3. Record all 10 codes in your chosen place. Tick the box. Continue.

**Expected**
- The dialog closes and you are **back in Settings, still signed in**, now
  showing two-factor as enabled. You are not sent to the sign-in page.
- Your **other** browser sessions (the private window from the environment
  table) are signed out. Reload there: it asks for sign-in.
- Setup is not repeated.

### T09 · The confirmation code cannot be reused to sign in
1. Password + **the same code you just used to confirm**. Sign In.

**Expected**
- Rejected with a message about the code not being accepted. You are *not* signed in.
2. Wait for the phone to show the next code. Password + that code. Sign In.

**Expected**
- Signed in. Console loads.

### T10 · Cancelled or abandoned setup restarts with a fresh QR
*Host:* remove `runtime/generated/console-second-factor.json` (this is the
break-glass reset, see T17) and `dune console restart`, so setup can run again.
Sign in with the password only.
1. Settings → Two-Factor Authentication → password → **Enable**. **Do not
   scan.** Click **Cancel** (or press Escape).

**Expected**
- The dialog closes and you are back in Settings, still signed in, with
  two-factor **not** enabled. Signing out and in again needs the password only.
2. Enable again (password → **Enable**).

**Expected**
- The QR / manual code is **different** from the first one (compare the manual
  code text). The dialog says: *Replace any authenticator entry from an earlier
  setup attempt with the QR code shown here.*
3. Scan the **new** one, confirm, save codes, press **Done**, then sign out and
   sign in with password + next code.

**Expected**
- Signed in. The phone entry from step 1 (if you scanned it) does **not** work.
4. Also try: double-click **Confirm** quickly, and open Settings in a second
   tab, start setup in both, and confirm in one.

**Expected**
- Exactly one factor is created. The other tab's attempt must end in a message
  that says what to do next, not a stuck dialog — record the exact text.
5. On the **recovery-codes** screen (after a correct Confirm), press **Escape**
   and click outside the dialog.

**Expected**
- The codes stay on screen until you tick the box and press **Done**. If
  Escape or an outside click closes the dialog and the codes are gone, that is
  a finding: the codes are shown only once.

---

## Part 3 — Day-to-day sign-in (starting state B or after Part 2)

### T11 · Password alone is no longer enough
1. Sign out. Password only. Sign In.

**Expected**
- Not signed in. The page now shows an **Authenticator code** field and a
  *Lost access to your authenticator?* link, with a message asking for the code.

### T12 · Wrong code, then replay, then success
1. Enter a made-up code. Sign In.

**Expected**
- Message that the code was not accepted. Still on sign-in.
2. Enter the current phone code. Sign In. → Signed in.
3. Sign out. Password + **the same code again**. Sign In.

**Expected**
- Rejected (a code works once). Wait for the next code → signed in.

### T13 · Too many wrong attempts
Two separate limits apply; test both. (Use a fresh browser that is not behind a
proxy, and do T13b last: it blocks your address for 15 minutes.)

**T13a · Authenticator-code lock (per account)**
1. Sign out. Password + a wrong code, **5 times** in a row.

**Expected**
- On the 5th wrong code, and for any attempt during the lock: *Too many
  incorrect authenticator codes. Wait 30 seconds, then try again. A recovery
  code also works.* Correct password + correct code is **also** refused during
  the lock.
2. Wait the 30 seconds. Password + a wrong code once more.

**Expected**
- Locked again, now for 1 minute. Each further wrong code doubles the wait, up
  to 15 minutes.
3. After the wait, password + current code.

**Expected**
- Signed in; the count is cleared. (The count survives a console restart, and
  recovery codes are not affected by the lock.)

**T13b · Per-address sign-in limit**
1. Sign out. Enter a wrong password **8 times** in a row from the same address
   (wrong codes and abandoned password-only attempts also count).

**Expected**
- On the 8th failure the console answers *Too many sign-in attempts. Try again
  shortly.* Correct credentials are **also** refused from this address during
  the block.
2. Wait 15 minutes. Password (+ current code).

**Expected**
- Signed in.

---

## Part 4 — Settings

### T14 · Changing the password now needs a code
1. Settings → **Login Password**. Fill current password, a new valid password,
   confirmation. Leave the **Authenticator Code** field empty.

**Expected**
- The Change Password button is disabled, or the form refuses with a message
  asking for the current authenticator code.
2. Enter a wrong code. Change Password.

**Expected**
- Failure message; the code field is cleared.
3. Enter the current phone code. Change Password.

**Expected**
- Success message; you are signed out shortly after.
- Old password + code → rejected. New password + code → signed in.
- **Second browser** that was signed in before the change: on its next click it
  is signed out (session expired message).
4. Change the password back the same way.

### T15 · Regenerate recovery codes
1. Settings → **Two-Factor Authentication** → expand.

**Expected**
- Explains that you get 10 new codes, your authenticator is unchanged, and
  existing codes stop working.
2. Enter password, leave code empty → button disabled. Enter password + current code → **Regenerate Recovery Codes**.

**Expected**
- A *Save your new recovery codes* panel with 10 codes, an acknowledgement box, and *Done*.
3. **Before clicking Done**, click the page's Refresh control (if present) or
   navigate within Settings.

**Expected**
- The 10 codes are still on screen — nothing on the page destroys them before you acknowledge.
4. Record the codes. Done.
5. Sign out. Password + **one of the OLD codes** (from T08/T10) via *Lost access to your authenticator?*.

**Expected**
- Rejected: old codes no longer work.

---

## Part 5 — Losing the phone

### T16 · Recovery code sign-in forces a new setup
1. Sign out. Click *Lost access to your authenticator?*.

**Expected**
- The code field becomes a **Recovery code** field; the link now reads
  *Use your authenticator instead*.
2. Password + one **unused** recovery code. Sign In.

**Expected**
- You land on the **setup screen** (new QR), not the console. Message context
  makes clear this is a re-setup.
3. **Without finishing setup**, try to reach the console (type a console URL, or use Back).

**Expected**
- Blocked with a message like *Finish setting up two-factor authentication before using the console.*
4. Scan the new QR (delete the old entry on the phone first), **Confirm**, save
   the **new** 10 codes, tick the box, *Continue to sign in*, then sign in with
   password + new-phone code.

**Expected**
- Signed in.
5. Sign out. Try the recovery code you used in step 2 again, and any code from
   the previous set.

**Expected**
- All rejected.

### T16b · An interrupted re-setup can be restarted
1. Sign out. *Lost access to your authenticator?* → password + an unused code.
   On the setup screen, read the sign-out warning, then click *Back to sign in*.
2. Password + current authenticator code. Sign In.

**Expected**
- Refused as mid-recovery, with the time left and how to restart.
3. *Lost access…* → password + the **same** recovery code as in step 1.

**Expected**
- The setup screen again. Finish it as in T16 step 4.

---

## Part 6 — Host-side cases (need SSH)

### T17 · Break-glass: lost phone AND codes (upgrade guide, Case 3)
*Host:* `dune console` stop is not required; do:
```bash
rm runtime/generated/console-second-factor.json     # leave the .watermark file alone
dune console restart
```
1. Enable from Settings (as T04). Complete setup: scan, confirm, **save the 10 codes**, press **Done**, then sign out and sign in with password + code.
2. Sign out. *Lost access to your authenticator?* → password + one of the codes you just saved.

**Expected**
- Accepted: you reach the re-setup screen. (This is the case where freshly
  issued codes must actually work.) Complete re-setup and sign in.

### T18 · Console rolled back below the state file's version
*Host:* with the console **stopped**, edit the state file and change `"version": 1` to `"version": 99`; start the console.
1. Password + current code. Sign In.

**Expected**
- Sign-in refused with a message saying the two-factor state was written by a
  **newer** console version and to **upgrade the console — do not delete** the file.
- The message does **not** suggest removing the file to re-enroll.
*Host:* restore `"version": 1`; restart.

### T19 · Unreadable state file
*Host:* stop the test console and save a private copy of its current JSON state
file. Leave the watermark in place. Replace the JSON with `{ not json` and
restart the test console.
1. Password. Sign In.

**Expected**
- Refused with a message that the state is unreadable and how to recover
  (restore from backup, or remove it to set up again). No session is created.
*Host:* stop the test console, restore only the JSON saved at the start of
T19 with its original permissions and restart.

### T20 · Restored older backup is detected
*Host:* copy the current state file to `~/qa-old.json`. In the browser, use one
recovery code (T16 step 2 path), finish re-setup. *Host:* stop the console, copy
`~/qa-old.json` back over the state file (leave the watermark), start.
1. Sign out. *Lost access…* → password + a code from the **old** set.

**Expected**
- Refused with a message that the state appears restored from an older backup
  and all recovery codes were invalidated; told to sign in with the
  authenticator and regenerate codes.
2. Password + authenticator code (the phone entry that matches the restored file).

**Expected**
- Signed in. Settings → Regenerate works and yields a working set.

---

## Part 7 — Turning it off, proxies, and the guide itself

### T21 · Flag off and on again
*Host:* `CONSOLE_TOTP_ENABLED=0`; restart.
1. Password only → signed in; Settings has no Two-Factor section.
*Host:* `=1`; restart.
2. Password + current phone code → signed in **without** any new setup.

### T22 · Behind a reverse proxy (only if one exists)
**Needs a real reverse proxy that adds the client address in an `X-Forwarded-For`
header** (nginx with `proxy_add_x_forwarded_for`, Caddy, a cloud load balancer).
A plain port forward (router NAT, an SSH tunnel, a TCP relay) adds no header, so
the console sees the forwarder's address for every device and the "set" case
below cannot be shown: record T22 as **Blocked** in that setup.

This tests the **per-address** sign-in limit (T13b), not the per-account code
lock of T13a, which locks every device regardless of the proxy setting.

*Host:* with `CONSOLE_TRUSTED_PROXY_IPS` **unset**, from two different client
devices behind the proxy, enter wrong passwords on device A until blocked
(8 failures).

**Expected (unset)**: device B is also blocked (shared address): *Too many
sign-in attempts. Try again shortly.*
*Host:* set `CONSOLE_TRUSTED_PROXY_IPS=<proxy IP>`; restart; wait out the block (15 minutes) or restart again;
repeat.

**Expected (set)**: device B is **not** blocked by A's attempts.

### T23 · Keyboard and small screen
1. Repeat T04→T09 using **keyboard only** (Tab/Enter).
2. Repeat T11–T12 in a phone-width browser window.

**Expected**
- Every field reachable and every button activatable by keyboard; nothing
  clipped or unreadable at phone width; the QR is fully visible.

### T24 · Audit trail and no secrets on disk
*Host:*
```bash
tail -30 runtime/generated/web-admin-audit.jsonl | grep -oE '"action":"[^"]+"' | sort | uniq -c
grep -cE '"(totpCode|recoveryCode|secret)":"[^"]' runtime/generated/web-admin-audit.jsonl
stat -c %a runtime/generated/console-second-factor.json runtime/generated/web-admin-audit.jsonl
```

**Expected**
- Actions seen for this session include `auth.login`, `auth.2fa.setup`,
  `auth.2fa.confirm`, `settings.totp-setup`, `auth.recovery-code-consumed`,
  `settings.recovery-codes-regenerated`, `settings.change-admin-password`.
- The grep count is **0**. Both files are mode `600`.

### T25 · Follow the operator guide literally
1. Hand `docs/console/authentication-upgrade-guide.md` to someone who has
   **not** read this checklist. Ask them to follow it on a fresh state (T17 reset).

**Expected**
- They finish without asking a question. Every heading, link text, and message
  in the guide matches the screen. Record every mismatch, however small.

---

## Results

| Case | Result | Evidence / exact text seen | Notes |
|---|---|---|---|
| T01 | | | |
| T02 | | | |
| T03 | | | |
| T04 | | | |
| T05 | | | |
| T06 | | | |
| T07 | | | |
| T08 | | | |
| T09 | | | |
| T10 | | | |
| T11 | | | |
| T12 | | | |
| T13 | | | |
| T14 | | | |
| T15 | | | |
| T16 | | | |
| T17 | | | |
| T18 | | | |
| T19 | | | |
| T20 | | | |
| T21 | | | |
| T22 | | | |
| T23 | | | |
| T24 | | | |
| T25 | | | |

**Tester:** ______  **Date:** ______  **Build:** ______
**Verdict:** ☐ all pass  ☐ pass with findings filed: ______  ☐ blocked

**After the run**, discard the test install and its private state copies.
Restoring both files from an old snapshot can revive spent recovery codes.
For a real recovery, follow the [backup restore steps](authentication-upgrade-guide.md#backups).
