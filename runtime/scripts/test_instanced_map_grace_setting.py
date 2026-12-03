#!/usr/bin/env python3
"""Coverage for the Instanced Map Return Grace Period setting (game build 1.6.0.1).

Funcom's 1.6.0.1 server reads `m_InstancedMapReturnGracePeriodSeconds` from
[/Script/DuneSandbox.PlayerOnlineStateSettings] (stock value 1800). This checks
that usersettings.py lists it in the game scope with the stock default and that
saving a value writes the section into the server's UserGame.ini.

Run directly:
    python3 runtime/scripts/test_instanced_map_grace_setting.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "usersettings.py"
FIELD_ID = "instanced_map_return_grace_period_seconds"
SECTION = "/Script/DuneSandbox.PlayerOnlineStateSettings"
KEY = "m_InstancedMapReturnGracePeriodSeconds"


def run(env: dict[str, str], *args: str) -> str:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, check=True, env=env).stdout


class InstancedMapGraceSettingTests(unittest.TestCase):
    def test_metadata_lists_the_field_with_the_stock_default(self):
        schema = json.loads(run(dict(os.environ), "metadata"))
        fields = [field for field in schema["game"] if field["id"] == FIELD_ID]
        self.assertEqual(len(fields), 1)
        field = fields[0]
        self.assertEqual((field["section"], field["key"], field["default"], field["type"]), (SECTION, KEY, "1800", "integer"))
        self.assertTrue(field["label"])
        self.assertIn("1.6.0.1", field["description"])

    def test_saved_value_reaches_the_server_user_game_ini(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            saved = root / "survival-1" / "Saved"
            (saved / "UserSettings").mkdir(parents=True)
            env = dict(os.environ)
            env.update({
                "DUNE_USERSETTINGS_GAME_ROOT": str(root),
                "DUNE_USERSETTINGS_CONFIG": str(root / "usersettings.json"),
                "DUNE_GAMEPLAY_PROFILE": str(root / "gameplay-profile.ini"),
            })
            run(env, "materialize", "Survival_1", str(saved), "1")
            run(env, "map-set", "Global", FIELD_ID, "900")
            # The server's file is written when the map starts or restarts, which is `materialize`.
            run(env, "materialize", "Survival_1", str(saved), "1")
            ini = (saved / "UserSettings" / "UserGame.ini").read_text(encoding="utf-8")
            self.assertIn(f"[{SECTION}]", ini)
            self.assertIn(f"{KEY}=900", ini)


if __name__ == "__main__":
    unittest.main()
