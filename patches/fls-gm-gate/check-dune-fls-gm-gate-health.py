#!/usr/bin/env python3
"""Hook health check for the FLS-GM-Gate on every running map server.

Each time a map server starts, the gate prints one start-up summary, e.g.

  [FLS-GM-Gate] Source=offsets.conf | Build=auto:834ff7eeb118 (id=834ff7eeb118) |
  Hooks: TryElevate=OK, CanExec=OK, CanServerExec=1/1, CheatExec=OK, PowerCost=2/2,
  StaminaCost=4/4, AttrClamp=3/3, Helpers=9/9 | ...

or "Unsupported server build" when it found no matching vtable slots, which is
what a Funcom server update can cause. This script rates that output for every
map server, writes runtime/generated/fls-gm-gate-health.json (shown by
`dune gm-console status` and the Console) and applies the fixes that can be
automated, each at most once per map container and server image:

  NOT_LOADED         the map server started without the gate: restart it once
                     (once more after the file guard repairs run-server.sh)
  DEGRADED / FAILED  the offsets came from the offsets.conf cache: drop that
                     build's cache section and restart once, so the gate
                     resolves its vtable slots from scratch
  anything else      report only; the gate source needs an update

It runs as root from dune-fls-gm-gate-guard.service, after the file guard.
Options: --dry-run (decide and print, change nothing), --status,
--repair-loader <run-server.sh> (used by the file guard).
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import syslog
import tempfile
import time
from datetime import datetime, timezone

STACK = os.environ.get("DUNE_STACK_DIR", "/home/dune/dune-awakening-selfhost-docker")
VAULT = "/opt/dune-fls-gm-gate"
RUNTIME = os.path.join(STACK, "runtime/container")
PATCHES = os.path.join(STACK, "patches/fls-gm-gate")
STATUS_FILE = os.path.join(STACK, "runtime/generated/fls-gm-gate-health.json")
STATE_DIR = "/var/lib/dune-fls-gm-gate"
STATE_FILE = os.path.join(STATE_DIR, "health-state.json")
LOADER_ERROR_MARKER = os.path.join(STATE_DIR, "loader-anchor-missing")
SAVED_MOUNT_DEST = "/home/dune/server/DuneSandbox/Saved"
SAVED_OFFSETS_NAME = "fls-gm-offsets.conf"
GATE_SO = "libdune_fls_gm_gate.so"
LAUNCH_ANCHOR = "printf '#!/bin/bash\\n'\n"
LOADER_LINE = ("printf 'if [ -f /opt/dune-local/libdune_fls_gm_gate.so ]; then "
               "export LD_PRELOAD=/opt/dune-local/libdune_fls_gm_gate.so; fi\\n'\n")

# Map servers run ".../seabass-server:<tag>" (not -gateway, -bg-director, ...).
GAME_IMAGE_RE = re.compile(r"/seabass-server:[^/]+$")
STARTUP_GRACE_S = 300          # how long the start-up summary may still be missing
MIN_UPTIME_FOR_RESTART_S = 120  # never restart a map server younger than this

TAG = "[FLS-GM-Gate]"
SUMMARY_RE = re.compile(r"Source=(?P<source>[\w.-]+) \| Build=\S+ \(id=(?P<id>[0-9a-fA-F]*|unknown)\) \| "
                        r"Hooks: (?P<hooks>[^|]+)")
HOOK_RE = re.compile(r"(\w+)=(OK|SKIP|\d+/\d+)")
CORE_HOOKS = ("TryElevate", "CanExec", "CheatExec")
UNSUPPORTED_RE = re.compile(r"Unsupported server build \(build_id=(?P<id>[0-9a-fA-F]+|unknown)")
AUTORESOLVE_RE = re.compile(r"Running live auto-resolver for build_id=(?P<id>[0-9a-fA-F]+|unknown)")
# Start-up output; everything else the gate prints (EXEC, GRANTED, ...) is runtime.
INIT_MARKERS = ("Running live auto-resolver", "Auto-resolve failed", "Unsupported server build",
                "Build mismatch at slot", "Source=", "Could not determine PIE base", "mprotect(RW) failed")
BLOCK_END_MARKERS = ("Source=", "Unsupported server build", "Could not determine PIE base")
SEVERITY = ("UNSUPPORTED", "FAILED", "NOT_LOADED", "DEGRADED", "PENDING")
BAD_STATES = set(SEVERITY) - {"PENDING"}

DRY_RUN = False


def now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def log(msg, level="info"):
    syslog.syslog({"warn": syslog.LOG_WARNING, "err": syslog.LOG_ERR}.get(level, syslog.LOG_INFO), msg)
    if DRY_RUN or sys.stdout.isatty():
        print(f"[dune-fls-gm-gate-health] {msg}", flush=True)


def run(cmd, timeout=60):
    try:
        return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                              errors="replace", timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(cmd, 124, stdout=f"timed out after {timeout}s")


# --------------------------------------------------------------------------- rating

def startup_block(lines):
    """The gate's start-up lines, up to and including its closing line."""
    block = []
    for raw in lines:
        if TAG not in raw:
            continue
        line = raw[raw.index(TAG):].strip()
        if any(m in line for m in INIT_MARKERS):
            block.append(line)
            if any(m in line for m in BLOCK_END_MARKERS):
                break
    return block


def hook_complete(name, value):
    """OK, a full "found/total" count, or for CanServerExec both of its two vtables."""
    if value in ("OK", "SKIP"):
        return value == "OK"
    found, other = value.split("/")
    return found == other == "1" if name == "CanServerExec" else found == other


def evaluate_gate_lines(lines, uptime_s):
    """Rate the gate's start-up output of one map container.

    run-server.sh ends the container when the game process exits, so each
    container start holds exactly one gate start-up block.
    """
    result = {"state": None, "source": None, "buildId": None, "hooks": None, "line": None, "reason": ""}
    block = startup_block(lines)
    if not block:
        if uptime_s < STARTUP_GRACE_S:
            result.update(state="PENDING", reason="map server is still starting, no gate output yet")
        else:
            result.update(state="NOT_LOADED", reason="no gate start-up output since the container started")
        return result

    for line in block:
        m = AUTORESOLVE_RE.search(line)
        if m:
            result["buildId"] = m.group("id")
    last = result["line"] = block[-1]

    m = SUMMARY_RE.search(last)
    if m:
        hooks = dict(HOOK_RE.findall(m.group("hooks")))
        result.update(source=m.group("source"), buildId=m.group("id") or result["buildId"], hooks=hooks)
        missing = [k for k, v in hooks.items() if not hook_complete(k, v)]
        core_ok = (all(hooks.get(k) == "OK" for k in CORE_HOOKS)
                   and "1" in hooks.get("CanServerExec", "0/0").split("/"))
        if not missing:
            result.update(state="OK", reason="all vtable slots and helpers found")
        elif core_ok:
            result.update(state="DEGRADED", reason="GM works, but not found: " + ", ".join(missing))
        else:
            result.update(state="FAILED", reason="GM core hooks not found: " + ", ".join(missing))
        return result

    m = UNSUPPORTED_RE.search(last)
    if m:
        result.update(state="UNSUPPORTED", buildId=m.group("id"),
                      reason="no vtable slots matched this server build; the gate skipped all hooks")
    elif "Could not determine PIE base" in last:
        result.update(state="FAILED", reason="the gate could not locate the server binary in memory")
    # No closing summary: the gate gives up without one when TryElevate does not match.
    elif any("Build mismatch at slot" in l or "Auto-resolve failed" in l for l in block):
        result.update(state="FAILED", reason="TryElevate vtable slot did not match this build")
    elif uptime_s < STARTUP_GRACE_S:
        result.update(state="PENDING", reason="gate start-up still in progress")
    else:
        result.update(state="FAILED", reason="gate start-up output is incomplete")
    return result


# --------------------------------------------------------------------------- docker

def running_maps():
    """docker inspect data of every running map server, in one call each for ps and inspect."""
    names = run(["docker", "ps", "--filter", "name=^dune-server-", "--format", "{{.Names}}"]).stdout.split()
    if not names:
        return []
    try:
        infos = json.loads(run(["docker", "inspect", *names]).stdout)
    except ValueError:
        return []
    return sorted((i for i in infos if i.get("State", {}).get("Running")
                   and GAME_IMAGE_RE.search(i.get("Config", {}).get("Image", ""))),
                  key=lambda i: i["Name"])


def docker_time_epoch(value):
    # 2026-12-15T05:04:41.464989852Z (nanoseconds) -> epoch seconds
    head, _, frac = value.rstrip("Z").partition(".")
    base = datetime.strptime(head, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp()
    return base + (float("0." + frac) if frac.isdigit() else 0.0)


def gate_log_lines(name, started_at):
    """Gate lines of this container start, streamed until the start-up block closes.

    The gate prints its start-up block within seconds, so only the first minutes
    after the start are read, never the whole log of a long-running map."""
    until = datetime.fromtimestamp(docker_time_epoch(started_at) + STARTUP_GRACE_S + 60, timezone.utc)
    lines = []
    with subprocess.Popen(["docker", "logs", "--since", started_at,
                           "--until", until.strftime("%Y-%m-%dT%H:%M:%SZ"), name], stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, errors="replace") as proc:
        try:
            for line in proc.stdout:
                if TAG in line:
                    lines.append(line)
                    if any(m in line for m in BLOCK_END_MARKERS):
                        break
        finally:
            proc.kill()
    return lines


def restart_container(name, why):
    if DRY_RUN:
        log(f"[dry-run] would restart {name}: {why}", "warn")
        return
    log(f"Restarting {name}: {why}", "warn")
    proc = run(["docker", "restart", name], timeout=300)
    if proc.returncode != 0:
        log(f"Restart of {name} failed: {proc.stdout.strip()}", "err")


# --------------------------------------------------------------------------- files

def replace_file(path, text, mode, uid, gid):
    """Atomically replace `path`; ownership is set on the open descriptor so a
    file swapped in under a user-writable folder can never be chowned."""
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".fls-gm-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            os.fchmod(fh.fileno(), mode)
            os.fchown(fh.fileno(), uid, gid)
        os.replace(tmp, path)
    except BaseException:
        if os.path.lexists(tmp):
            os.unlink(tmp)
        raise


def regular_file(path):
    return os.path.isfile(path) and not os.path.islink(path)


def read_text(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        return fh.read()


def rewrite_in_place(path, text):
    st = os.lstat(path)
    replace_file(path, text, st.st_mode & 0o777, st.st_uid, st.st_gid)


def without_build_section(text, build_prefix):
    """`text` without the [build:<id>] sections whose id starts with build_prefix."""
    out, skipping, removed = [], False, False
    for line in text.splitlines(keepends=True):
        s = line.strip()
        if s.startswith("[") and s.endswith("]"):
            skipping = s.lower().startswith(f"[build:{build_prefix.lower()}")
            if skipping:
                removed = True
                # the comment the gate writes right above a section it cached
                if out and out[-1].strip().startswith("# Auto-resolved by libdune_fls_gm_gate.so"):
                    out.pop()
                continue
        if not skipping:
            out.append(line)
    return "".join(out) if removed else None


def drop_build_section(path, build_prefix):
    if not build_prefix or not regular_file(path):
        return
    text = without_build_section(read_text(path), build_prefix)
    if text is None:
        return
    if DRY_RUN:
        log(f"[dry-run] would drop cached offsets [build:{build_prefix}...] from {path}", "warn")
        return
    rewrite_in_place(path, text)
    log(f"Dropped cached offsets [build:{build_prefix}...] from {path}", "warn")


def purge_offset_cache(info, build_prefix):
    # Vault and runtime copies change together, otherwise the file guard puts
    # the stale section straight back.
    paths = [os.path.join(VAULT, "offsets.conf"), os.path.join(RUNTIME, "offsets.conf")]
    for m in info.get("Mounts", []):
        if m.get("Destination") == SAVED_MOUNT_DEST and m.get("Source"):
            paths.append(os.path.join(m["Source"], SAVED_OFFSETS_NAME))
    for p in paths:
        drop_build_section(p, build_prefix)


def with_loader_line(text):
    """run-server.sh text with the gate's LD_PRELOAD line after the launch-script
    shebang, or None when that launch-script block is not there."""
    at = text.find(LAUNCH_ANCHOR)
    if at < 0:
        return None
    indent = text[text.rfind("\n", 0, at) + 1:at]
    end = at + len(LAUNCH_ANCHOR)
    return text[:end] + indent + LOADER_LINE + text[end:]


def repair_loader(path):
    """Put the gate loader line back into run-server.sh. Stopgap for stack
    releases that ship run-server.sh without it; returns 0 when the line is there."""
    if not regular_file(path):
        return 1
    text = read_text(path)
    if GATE_SO in text:
        return 0
    fixed = with_loader_line(text)
    if fixed is None:
        # Reported once per run-server.sh version, not on every guard run.
        digest = file_digest(path)
        if read_marker(LOADER_ERROR_MARKER) != digest:
            log(f"{path} has no gate LD_PRELOAD line and its launch-script block was not found; "
                "add the line by hand (see patches/fls-gm-gate/README.md)", "err")
            os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
            with open(LOADER_ERROR_MARKER, "w", encoding="utf-8") as fh:
                fh.write(digest)
        return 1
    rewrite_in_place(path, fixed)
    log(f"Re-added the gate LD_PRELOAD line to {path}", "warn")
    return 0


def read_marker(path):
    try:
        return read_text(path).strip()
    except OSError:
        return None


def file_digest(path):
    if not regular_file(path):
        return "none"
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()[:12]


def newer_gate_source_available():
    source = os.path.join(PATCHES, "fls_gm_gate.c")
    return regular_file(source) and file_digest(source) != file_digest(os.path.join(VAULT, "fls_gm_gate.c"))


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def save_state(state):
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    write_json(STATE_FILE, state)


def write_json(path, data, owner_dir=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    st = os.stat(owner_dir or os.path.dirname(path))
    replace_file(path, json.dumps(data, indent=2, sort_keys=True) + "\n", 0o644, st.st_uid, st.st_gid)


# --------------------------------------------------------------------------- repairs

def decide_and_repair(name, info, entry, state):
    """Apply at most one repair; each runs once per map container and image."""
    done = state.setdefault("repairs", {}).setdefault(f'{name}@{info.get("Image", "")}', [])
    st = entry["state"]

    def take(action):
        if action in done:
            return False
        if not DRY_RUN:
            done.append(action)
            # Saved before acting, so a run that dies mid-repair never repeats it.
            save_state(state)
        entry.setdefault("actions", []).append({"action": action, "at": now_iso(), "dryRun": DRY_RUN})
        return True

    if st == "OK":
        entry["final"] = True
        return
    if st not in BAD_STATES:
        return
    if entry["uptimeSeconds"] < MIN_UPTIME_FOR_RESTART_S:
        entry["nextStep"] = "waiting for the map server to settle before repairing"
        return

    if st == "NOT_LOADED":
        run_server = os.path.join(RUNTIME, "run-server.sh")
        if not regular_file(os.path.join(RUNTIME, GATE_SO)):
            entry["nextStep"] = "gate library missing in runtime/container; the file guard restores it"
            return
        if not regular_file(run_server) or GATE_SO not in read_text(run_server):
            entry["nextStep"] = ("run-server.sh lacks the gate loader line; the file guard re-adds it "
                                 "(if this persists, see journalctl -t dune-fls-gm-gate-health)")
            return
        # One restart per run-server.sh version: a repaired loader line earns another.
        if take("restart-not-loaded:" + file_digest(run_server)):
            restart_container(name, "the gate was not loaded")
            entry["nextStep"] = "restarted; checking again after start-up"
            return

    if st == "NOT_LOADED":
        entry["final"] = True
        entry["nextStep"] = ("still not loaded after a restart: check the map's docker logs for a "
                             "loader error and that runtime/container/run-server.sh sets LD_PRELOAD")
        return

    if st in ("DEGRADED", "FAILED") and entry["source"] in ("offsets.conf", "saved-offsets.conf") \
            and entry["buildId"] and take("drop-offsets-cache"):
        purge_offset_cache(info, entry["buildId"])
        restart_container(name, "cached offsets do not fit this build; resolving them again")
        entry["nextStep"] = "cache dropped and map server restarted; checking again after start-up"
        return

    entry["final"] = True
    if newer_gate_source_available():
        entry["nextStep"] = ("patches/fls-gm-gate has a newer gate source: run build-and-stage.sh and "
                             "install-safeguard.sh as root, then restart the map servers")
    elif st == "DEGRADED":
        entry["nextStep"] = "GM works; the missing hooks need a gate source update for this build"
    else:
        entry["nextStep"] = "no automatic fix left: the gate source needs an update for this server build"


# --------------------------------------------------------------------------- main

def check(state):
    cache = state.setdefault("containers", {})
    report = {"checkedAt": now_iso(), "dryRun": DRY_RUN, "overall": "NO_SERVERS", "servers": {}}
    for info in running_maps():
        name = info["Name"].lstrip("/")
        started = info["State"]["StartedAt"]
        uptime = int(time.time() - docker_time_epoch(started))
        prev = cache.get(name, {})
        if prev.get("startedAt") == started and prev.get("final") and not DRY_RUN:
            entry = dict(prev, uptimeSeconds=uptime)
        else:
            result = evaluate_gate_lines(gate_log_lines(name, started), uptime)
            entry = {"startedAt": started, "image": info.get("Config", {}).get("Image"),
                     "uptimeSeconds": uptime, **result}
            if prev.get("startedAt") != started or prev.get("state") != result["state"]:
                level = {"OK": "info", "PENDING": "info", "DEGRADED": "warn"}.get(result["state"], "err")
                log(f'{name}: {result["state"]} - {result["reason"]}', level)
            decide_and_repair(name, info, entry, state)
        cache[name] = entry
        report["servers"][name] = entry
    for gone in set(cache) - set(report["servers"]):
        del cache[gone]
    states = {e["state"] for e in report["servers"].values()}
    if states:
        report["overall"] = next((s for s in SEVERITY if s in states), "OK")
    return report


def main(argv):
    global DRY_RUN
    syslog.openlog("dune-fls-gm-gate-health")
    if "--status" in argv:
        print(json.dumps(load_json(STATUS_FILE, {}), indent=2))
        return 0
    if argv[:1] == ["--repair-loader"] and len(argv) == 2:
        return repair_loader(argv[1])
    DRY_RUN = "--dry-run" in argv
    if not os.path.isdir(RUNTIME):
        return 0
    state = load_json(STATE_FILE, {})
    report = check(state)
    if DRY_RUN:
        print(json.dumps(report, indent=2))
        return 0
    save_state(state)
    write_json(STATUS_FILE, report, owner_dir=RUNTIME)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
