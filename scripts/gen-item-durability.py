#!/usr/bin/env python3
"""Write runtime/data/item-durability.json from the game's item tables.

Every row of DT_BaseItems_*.json has StackAndDurability.MaxDurability. In the
shipped game it is only ever 100 (the item has durability), 0 (none) or -1 (an
augment). The Console gives a new item durability 100/100/100 when its row says
100, and an empty durability record otherwise. Only ids of the Console's own catalog are
listed (an id outside it, such as a retired item, falls back to a guess on its name).

usage: gen-item-durability.py --tables <folder with the DT_BaseItems_*.json dump> --build 1.6.0.1
"""
import argparse, glob, json, os, sys

ap = argparse.ArgumentParser()
ap.add_argument("--tables", required=True)
ap.add_argument("--build", required=True)
ap.add_argument("--catalog", default=os.path.join(os.path.dirname(__file__), "..", "runtime", "data", "admin-items.json"),
                help="only ids of this catalog are listed: retired items stay out of every bundled data file")
ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "runtime", "data", "item-durability.json"))
a = ap.parse_args()

entries = json.load(open(a.catalog, encoding="utf-8"))
catalog = {item["id"] for item in entries}
aliases = {item["grantId"]: item["id"] for item in entries if item.get("grantId")}
durable, seen, odd, covered = set(), 0, [], set()
for path in sorted(glob.glob(os.path.join(a.tables, "*DT_BaseItems_*.json"))):
    data = json.load(open(path, encoding="utf-8"))
    rows = next(e["Rows"] for e in data if isinstance(e, dict) and "Rows" in e) if isinstance(data, list) else data["Rows"]
    for item_id, row in rows.items():
        seen += 1
        item_id = aliases.get(item_id, item_id)
        covered.add(item_id)
        value = (row.get("StackAndDurability") or {}).get("MaxDurability")
        if value == 100:
            if item_id in catalog:
                durable.add(item_id)
        elif value not in (0, -1):
            odd.append((item_id, value))
if not durable or not catalog.issubset(covered):
    sys.exit("Incomplete tables: %d catalog ids not covered. Output unchanged." % len(catalog - covered))
if odd:
    sys.exit("MaxDurability other than 100, 0 or -1, the rule needs a second look: %r" % odd[:10])
out = {
    "build": a.build,
    "rule": "A new item is stored with CurrentDurability, MaxDurability and DecayedMaxDurability 100 when its id is listed; other catalog items keep an empty durability record.",
    "source": "StackAndDurability.MaxDurability of every DT_BaseItems_* row",
    "itemsSeen": seen,
    "durableCount": len(durable),
    "durable": sorted(durable),
}
with open(a.out, "w", encoding="utf-8", newline="\n") as fh:
    json.dump(out, fh, indent=0)
    fh.write("\n")
print("rows %d, with durability %d -> %s" % (seen, len(durable), a.out))
