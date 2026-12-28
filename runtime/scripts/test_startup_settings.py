#!/usr/bin/env python3
import importlib.util
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import stat
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("usersettings", Path(__file__).with_name("usersettings.py"))
settings = importlib.util.module_from_spec(spec)
spec.loader.exec_module(settings)


class StartupSettingsTest(unittest.TestCase):
    def test_identical_bytes_skip_fsync_but_permissions_are_repaired(self):
        with tempfile.TemporaryDirectory() as root:
            p = Path(root) / "fixture.ini"
            text = "[Fixture]\nResource=5\n"
            settings.atomic_write_text(p, text)
            inode = p.stat().st_ino
            p.chmod(0o644)
            with patch.object(settings.os, "fsync", wraps=os.fsync) as sync:
                settings.atomic_write_text(p, text)
                self.assertEqual(sync.call_count, 0)
                self.assertEqual(p.stat().st_ino, inode)
                self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o600)
                p.write_bytes(b"\xff")
                settings.atomic_write_text(p, text)
                self.assertEqual(sync.call_count, 1)
                self.assertEqual(p.read_bytes(), text.encode())
            other = Path(root) / "other.ini"
            other.write_text(text)
            p.unlink()
            p.symlink_to(other)
            settings.atomic_write_text(p, text)
            self.assertFalse(p.is_symlink())
            self.assertEqual(other.read_text(), text)

    def test_batch_preserves_unmanaged_values_and_writes_once(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "fixture.ini"
            original = "[Managed]\n; Keep this comment\nUnknown=keep\nFirst=1\n[Manual]\nSetting=unchanged\n"
            path.write_text(original)
            updates = [("Managed","First","2",""), ("Managed","Second","3",""), ("Other","Array","4","+")]
            with patch.object(settings.os, "fsync", wraps=os.fsync) as sync:
                settings.update_ini_keys(path, updates)
                self.assertEqual(sync.call_count, 1)
                settings.update_ini_keys(path, updates)
                self.assertEqual(sync.call_count, 1)
            sequential = Path(root) / "sequential.ini"
            sequential.write_text(original)
            for update in updates:
                settings.update_ini_key(sequential, *update)
            self.assertEqual(path.read_bytes(), sequential.read_bytes())
            self.assertIn("Unknown=keep\n", path.read_text())
            self.assertIn("Setting=unchanged\n", path.read_text())

    def test_materialization_lock_stays_outside_game_owned_saved(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            saved = root / "survival-1" / "Saved"
            saved.mkdir(parents=True)
            legacy_lock = saved / ".dune-materialize.lock"
            legacy_lock.write_text("legacy")
            legacy_lock.chmod(0)
            profile = root / "profile.ini"
            profile.write_text("")
            with patch.object(settings, "PROFILE_PATH", profile), \
                 patch.object(settings, "SIETCH_CONFIG_PATH", root / "sietches.json"), \
                 patch.object(settings, "CONFIG_PATH", root / "settings.json"):
                self.assertEqual(settings.materialize("Survival_1", str(saved), "1"), 0)
                lock = saved.parent / ".Saved.dune-materialize.lock"
                self.assertTrue(lock.is_file())
                self.assertEqual(stat.S_IMODE(lock.stat().st_mode), 0o600)
                inode = lock.stat().st_ino
                self.assertEqual(settings.materialize("Survival_1", str(saved), "1"), 0)
                self.assertEqual(lock.stat().st_ino, inode)
            self.assertEqual(stat.S_IMODE(legacy_lock.stat().st_mode), 0)
            legacy_lock.chmod(0o600)
            self.assertEqual(legacy_lock.read_text(), "legacy")

    def test_full_materialization_excludes_a_new_sietch_until_cleanup_finishes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            game = root / "game"
            profile = root / "profile.ini"
            profile.write_text("[PartitionEngine:Survival_1:31:ConsoleVariables]\nBgd.ServerDisplayName=Fixture Sietch\n")
            (game / "survival-1" / "Saved").mkdir(parents=True)
            new = game / "survival-1-31" / "Saved"
            full_started, release_full, single_started = threading.Event(), threading.Event(), threading.Event()
            actual = settings.write_compiled_userengine

            def interleave(path, selected_profile, map_name, partition_id=None):
                if str(partition_id) == "1":
                    full_started.set()
                    if not release_full.wait(5):
                        raise TimeoutError("fixture did not release full materialization")
                if str(partition_id) == "31":
                    single_started.set()
                actual(path, selected_profile, map_name, partition_id)

            with patch.dict(os.environ, {"DUNE_USERSETTINGS_GAME_ROOT": str(game)}), \
                 patch.object(settings, "PROFILE_PATH", profile), \
                 patch.object(settings, "SIETCH_CONFIG_PATH", root / "sietches.json"), \
                 patch.object(settings, "CONFIG_PATH", root / "settings.json"), \
                 patch.object(settings, "write_compiled_userengine", interleave), \
                 ThreadPoolExecutor(max_workers=2) as pool:
                full = pool.submit(settings.materialize_current_runtime_files)
                self.assertTrue(full_started.wait(5))
                single = pool.submit(settings.materialize, "Survival_1", str(new), "31")
                try:
                    self.assertFalse(single_started.wait(0.15), "single-map write must wait for full cleanup")
                finally:
                    release_full.set()
                self.assertEqual(full.result(timeout=5), 0)
                self.assertEqual(single.result(timeout=5), 0)
            dest = new / "UserSettings" / "UserEngine.ini"
            self.assertEqual(settings.read_ini_value(dest, "ConsoleVariables", "Bgd.ServerDisplayName"), "Fixture Sietch")
    def test_distinct_maps_can_materialize_while_same_directory_is_locked(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profile = root / "profile.ini"
            profile.write_text("")
            active = root / "one" / "Saved"
            second = root / "two" / "Saved"
            first_started = threading.Event()
            release_first = threading.Event()
            second_started = threading.Event()
            same_started = threading.Event()
            starts = 0
            actual = settings.write_compiled_userengine

            def interleave(path, selected_profile, map_name, partition_id=None):
                nonlocal starts
                if str(partition_id) == "31":
                    starts += 1
                    if starts == 1:
                        first_started.set()
                        if not release_first.wait(5):
                            raise TimeoutError("fixture did not release first materialization")
                    else:
                        same_started.set()
                else:
                    second_started.set()
                actual(path, selected_profile, map_name, partition_id)

            with patch.dict(os.environ, {"DUNE_USERSETTINGS_GAME_ROOT": str(root)}), \
                 patch.object(settings, "PROFILE_PATH", profile), \
                 patch.object(settings, "SIETCH_CONFIG_PATH", root / "sietches.json"), \
                 patch.object(settings, "CONFIG_PATH", root / "settings.json"), \
                 patch.object(settings, "write_compiled_userengine", interleave), \
                 ThreadPoolExecutor(max_workers=3) as pool:
                first = pool.submit(settings.materialize, "Survival_1", str(active), "31")
                self.assertTrue(first_started.wait(5))
                same = pool.submit(settings.materialize, "Survival_1", str(active), "31")
                distinct = pool.submit(settings.materialize, "Survival_1", str(second), "32")
                try:
                    self.assertTrue(second_started.wait(5))
                    self.assertFalse(same_started.wait(0.15))
                finally:
                    release_first.set()
                self.assertEqual(first.result(timeout=5), 0)
                self.assertEqual(same.result(timeout=5), 0)
                self.assertEqual(distinct.result(timeout=5), 0)
            self.assertTrue(same_started.is_set())


if __name__ == "__main__":
    unittest.main()
