#!/usr/bin/env python3
"""Field ids must be unique across the sources the Maps modifier editor shows
together.

The console's Interactive Modifiers editor merges UserEngine, UserGame (or a
partition's UserGame), Custom Settings and Spice Field settings into one list
keyed by field id (MapsPanel.tsx, modifierSourceById). If an id appears in
two of those sources, the editor keeps the first and the second setting
silently disappears from the UI. This test runs the real `metadata` command
and fails as soon as two sources that are shown together share an id.

Run directly:
    python3 runtime/scripts/test_modifier_field_ids_unique.py
"""
from __future__ import annotations

import json
import subprocess
import sys
import unittest
from collections import Counter
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "usersettings.py"

# Scopes the editor shows together for each kind of "Applies To" target:
# Global, a map, and a Sietch partition. Spice Field settings are part of the
# game/partition scope, so they are covered by it.
COMBINATIONS = {
    "global": ("engine", "game", "serverCustom"),
    "map": ("mapEngine", "game", "serverCustom"),
    "partition": ("partitionEngine", "partition", "serverCustom"),
}


class ModifierFieldIdTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "metadata"],
            capture_output=True,
            text=True,
            check=True,
        )
        cls.schema = json.loads(result.stdout)

    def test_ids_unique_within_each_scope(self):
        for scope, fields in self.schema.items():
            duplicates = sorted(field_id for field_id, count in Counter(field["id"] for field in fields).items() if count > 1)
            self.assertEqual(duplicates, [], f"duplicate field ids in {scope}: {duplicates}")

    def test_ids_unique_across_sources_shown_together(self):
        for target, scopes in COMBINATIONS.items():
            owner: dict[str, str] = {}
            clashes = []
            for scope in scopes:
                for field in self.schema[scope]:
                    previous = owner.setdefault(field["id"], scope)
                    if previous != scope:
                        clashes.append(f"{field['id']} ({previous} and {scope})")
            self.assertEqual(clashes, [], f"field ids shared by sources of a {target} target: {clashes}")


if __name__ == "__main__":
    unittest.main()
