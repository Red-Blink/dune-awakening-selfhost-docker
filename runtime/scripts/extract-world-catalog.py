"""Read Funcom's world template and its separate 1.6 map upgrade declarations."""

import json
import re
import sys
from copy import deepcopy
from pathlib import Path

EXPANSION_MAPS = ("PolarCap_1", "CB_Dungeon_TheFacility")
EXPANSION_FIRST_BUILD = 2194562


def apply_expansion_maps(partitions, sets, version, upgrade_script):
    match = re.fullmatch(r"(\d+)-\d+-shipping", version.strip())
    if not match or int(match.group(1)) < EXPANSION_FIRST_BUILD:
        return
    # The shipping bundle leaves these two maps out of the base template.
    # Read its add_map declarations as data. The upstream script is for
    # Kubernetes and also includes a seasonal map we do not re-enable here.
    if not re.search(r"^PolarCap_1=ClassicalInstancing\s*$", upgrade_script, re.M):
        return
    declared = dict(re.findall(r'^\s*\["([A-Za-z0-9_]+)"\]="([1-9][0-9]*Gi)"\s*$', upgrade_script, re.M))
    source = next((entry for entry in sets if entry.get("map") == "DLC_Story_LostHarvest_EcolabB"), None)
    if not source or not set(EXPANSION_MAPS).issubset(declared):
        return
    for name in EXPANSION_MAPS:
        if not any(row.get("map") == name for row in partitions):
            partitions.append({"map": name, "partitions": [
                {"id": None, "dimension": 0, "disable": False, "minX": 0, "minY": 0, "maxX": 1, "maxY": 1},
            ]})
        official = next((entry for entry in sets if entry.get("map") == name), None)
        if official is not None:
            if name == "PolarCap_1":
                official["dedicatedScaling"] = False
            continue
        entry = deepcopy(source)
        entry.pop("name", None)
        entry.pop("metadata", None)
        entry.update(map=name, replicas=0, dedicatedScaling=name != "PolarCap_1")
        entry.setdefault("resources", {}).setdefault("limits", {})["memory"] = declared[name]
        sets.append(entry)


def extract(template, version, upgrade_script, kind):
    import yaml

    # Replace Funcom placeholders before parsing the shipping YAML.
    spec = yaml.safe_load(re.sub(r"\{([A-Z0-9_]+)\}", r"PLACEHOLDER_\1", template))["spec"]
    partitions = spec["database"]["template"]["spec"]["deployment"]["spec"]["worldPartitions"]
    sets = spec["serverGroup"]["template"]["spec"]["sets"]
    apply_expansion_maps(partitions, sets, version, upgrade_script)
    if kind == "partitions":
        fields = ("id", "dimension", "disable", "minX", "minY", "maxX", "maxY")
        return [{"map": world.get("map"), **{field: row.get(field) for field in fields}}
                for world in partitions for row in world.get("partitions", ())]
    if kind == "servers":
        return [{
            "index": index,
            "name": entry.get("name") or entry.get("metadata", {}).get("name") or f"server-set-{index}",
            "map": entry.get("map"),
            "image": entry.get("image"),
            "args": entry.get("args") or entry.get("command") or [],
            "env": entry.get("env") or entry.get("envVars") or [],
            "resources": entry.get("resources") or {},
            "raw": entry,
        } for index, entry in enumerate(sets)]
    raise ValueError(f"Unknown catalog: {kind}")


def optional_text(path):
    return path.read_text() if path.is_file() else ""


def main():
    kind = sys.argv[1]
    root = Path("/srv/dune/server")
    rows = extract(
        (root / "scripts/setup/templates/world-template.yaml").read_text(),
        optional_text(root / "images/battlegroup/version.txt"),
        optional_text(root / "scripts/setup/update_maps.sh"),
        kind,
    )
    if not rows:
        raise ValueError(f"The generated {kind} catalog is empty.")
    json.dump(rows, sys.stdout, indent=2)
    sys.stdout.write("\n")
    print(f"{kind}: {len(rows)}", file=sys.stderr)


if __name__ == "__main__":
    main()
