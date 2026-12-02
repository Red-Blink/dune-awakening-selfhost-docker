#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"

# Inspect the actual configuration emitted by startup, including appended
# map sections. Do not start Docker or touch the live Director configuration.
python3 - "$repo_root/runtime/scripts/start-director.sh" <<'PY'
import configparser
from pathlib import Path
import re
import sys

script = Path(sys.argv[1]).read_text()
blocks = re.findall(
    r"cat (?:>|>>) runtime/director/config/director_config.ini <<'EOF'\n(.*?)\nEOF",
    script, re.S,
)
assert blocks, "Director startup configuration blocks were not found"
config = configparser.ConfigParser(strict=True)
config.read_string("\n".join(blocks))

# Funcom's 2147284 stock director_config.ini sets both values for these maps.
# Spare partitions do not enforce admission: the Director must not pack the
# second player into the first player's story.
solo_maps = [
    "CB_Story_Hephaestus",
    "CB_Story_Ecolab_Carthag",
    "CB_Story_WaterFatManor",
    "CB_Arrakis_Generic_Sietch_Room",
    "CB_Arrakis_Story_Paranoid_PrayerRoom",
    "CB_Arrakis_Story_Glutton_DiningRoom",
    "CB_Story_DestroyedZanovar",
    "CB_Story_OrbitalMonitor",
]
for map_name in solo_maps:
    cap = config.getint(map_name, "PlayerHardCap", fallback=config.getint("Server", "PlayerHardCap"))
    assert cap == 1, f"{map_name} admits {cap} players instead of the stock solo limit"
    assert config.getboolean(map_name, "KeepPartiesTogether") is False, map_name
    assert config.getint(map_name, "NumExtraServers") == 0, map_name

# Funcom's Steam 26324834 Director defines Halloween as one four-player
# party per classical instance, matching the client FirstOfGroup contract.
event_map = "CB_Halloween_Event_Shipwreck_01"
assert config.get("InstancingModes", event_map, fallback=None) == "ClassicalInstancing", \
    "Halloween must retain the native classical-instancing mode"
assert config.getint(event_map, "PlayerHardCap", fallback=config.getint("Server", "PlayerHardCap")) == 4, \
    "Halloween must admit four players, not inherit the global hard cap"
assert config.getint(event_map, "MaxParties", fallback=0) == 1, \
    "Halloween must isolate parties, not individual party members"
assert config.get(event_map, "QueueFailMap", fallback=None) == "Overmap"
# Neither flag is overridden by the native event section. In particular,
# the global AllowGroupTravel=false also exists in Funcom's co-op config.
assert not config.has_option(event_map, "KeepPartiesTogether")
assert not config.has_option(event_map, "AllowGroupTravel")
assert config.getboolean("Server", "AllowGroupTravel") is False

# Shared maps keep their existing limits and instancing modes.
assert config.getint("Server", "PlayerHardCap") == 40
assert config.getint("Survival_1", "PlayerHardCap") == 60
assert config.getint("DeepDesert_1", "PlayerHardCap") == 80
for map_name in ["SH_Arrakeen", "SH_HarkoVillage"]:
    assert config.getint(map_name, "PlayerHardCap") == 80
# The Facility is a dungeon like the three above and must be configured the
# same way (the Director already groups it as ClassicalInstancing). Its section
# is appended only when the catalog has the map, so read the printf line, and
# make sure no heredoc declares the section twice.
facility = "CB_Dungeon_TheFacility"
assert not config.has_section(facility), "the Facility section must come from the catalog-gated line only"
assert not config.has_option("InstancingModes", facility), "the Director groups the Facility itself"
facility_line = re.search(r"if has_catalog_map CB_Dungeon_TheFacility; then\n(?:[ \t]*#.*\n)*[ \t]*printf '([^']*)'", script)
assert facility_line, "The Facility director section was not found"
facility_text = facility_line.group(1).replace("\\n", "\n")
facility_config = configparser.ConfigParser(strict=True)
facility_config.read_string(facility_text)
assert facility_config.getint(facility, "NumExtraServers") == 0, facility
# Funcom's own 1.6.0 config admits one party of up to four players per copy of
# the Facility (and the same for The Pit and the party-isolated Overland maps).
assert facility_config.getint(facility, "MaxParties") == 1, "The Facility must admit one party per copy"
assert facility_config.getint(facility, "PlayerHardCap") == 4, "The Facility is a four-player copy"
assert facility_config.get(facility, "QueueFailMap") == "Overmap"
assert facility_config.getboolean(facility, "AllowQueueingOnLogin") is False
# The other CB_Dungeon sections follow Funcom's stock admission too: Hephaestus
# and Old Carthag are solo copies, The Pit is one party of up to four.
for dungeon, cap in [("CB_Dungeon_Hephaestus", 1), ("CB_Dungeon_OldCarthag", 1), ("CB_Dungeon_ThePit", 4)]:
    assert config.getint(dungeon, "PlayerHardCap") == cap, dungeon
    assert config.getint(dungeon, "MaxParties") == 1, dungeon
    assert config.getint(dungeon, "NumExtraServers") == 0, dungeon
assert config.get("InstancingModes", "Survival_1") == "Dimension"
assert config.get("InstancingModes", "DeepDesert_1") == "Dimension"
assert not config.has_option("InstancingModes", "PolarCap_1"), "Polar Sink needs a catalog entry"
assert "if has_catalog_map PolarCap_1; then" in script
assert "PolarCap_1=ClassicalInstancing" in script
print("PASS: solo story limits, four-player single-party Halloween admission, and shared maps retain their contracts")

# Every admission value in Funcom's stock director_config.ini (a fixture holding
# only those keys, read from the Director image) must appear in the generated
# configuration (the catalog-gated heredocs are part of it). A difference is
# allowed only when it is listed here with a reason.
DELIBERATE = {
    ("Editor_Default", "playerhardcap"): "editor-only map, never in a server catalog",
}
stock = configparser.ConfigParser(strict=True, interpolation=None)
stock.read(Path(sys.argv[1]).parents[1] / "tests" / "fixtures" / "director-stock-2194562.ini")
generated = {name: dict(config.items(name)) for name in config.sections()}
generated.setdefault(facility, {}).update(dict(facility_config.items(facility)))
server_cap = config.get("Server", "PlayerHardCap")
mismatches = []
for name in stock.sections():
    for key, want in stock.items(name):
        if (name, key) in DELIBERATE:
            continue
        have = generated.get(name, {}).get(key.lower())
        if have is None and key.lower() == "playerhardcap":
            have = server_cap  # a map without its own cap uses the global one
        if have != want:
            mismatches.append(f"{name} {key}: Funcom {want!r}, generated {have!r}")
assert not mismatches, "generated Director config differs from Funcom's stock:\n  " + "\n  ".join(mismatches)
print(f"PASS: all {sum(len(stock.items(n)) for n in stock.sections())} stock admission values are in the generated configuration")
PY

# Host installs have no jq: the catalog check must not depend on it, or the
# Polar Sink and Facility sections are silently dropped.
catalog_root="$(mktemp -d)"
trap 'rm -rf "$catalog_root"' EXIT
mkdir -p "$catalog_root/runtime/generated"
printf '[{"map":"PolarCap_1"},{"map":"CB_Dungeon_TheFacility"},{"map":"Survival_1"}]\n' >"$catalog_root/runtime/generated/server-catalog.json"
python3 - "$repo_root/runtime/scripts/start-director.sh" "$catalog_root/has_catalog_map.sh" <<'PY'
from pathlib import Path
import sys

source = Path(sys.argv[1]).read_text()
start = source.index("has_catalog_map() {")
end = source.index("\n}\n", start) + 3
Path(sys.argv[2]).write_text(source[start:end])
PY
(
  cd "$catalog_root"
  jq() { echo "has_catalog_map must not call jq" >&2; return 99; }
  source ./has_catalog_map.sh
  has_catalog_map CB_Dungeon_TheFacility
  has_catalog_map PolarCap_1
  ! has_catalog_map CB_Dungeon_Missing
  printf 'not json\n' >runtime/generated/server-catalog.json
  ! has_catalog_map PolarCap_1 2>/dev/null
  : >runtime/generated/server-catalog.json
  ! has_catalog_map PolarCap_1
)
echo "PASS: the catalog check works without jq"
