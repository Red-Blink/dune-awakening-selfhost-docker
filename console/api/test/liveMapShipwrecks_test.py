"""Synthetic encounter snapshots. No game process or Docker required."""
from pathlib import Path
import runpy
from struct import pack
import tempfile
import unittest
from unittest.mock import patch

reader = runpy.run_path(str(Path(__file__).parents[1] / "src/services/liveMapShipwrecks.py"))
# The names the game's own encounter catalogue uses, read from build 2207598-0.
HAGGA = "DE_Tn_SmallShipwreck_01"
DEEP_DESERT = "DE_120_SmallShipWreck_DeepDesert_01"


class ShipwreckReaderTest(unittest.TestCase):
    def setUp(self):
        self.build(HAGGA)

    def build(self, wreck, instance=None):
        # A miniature object table with one subsystem, one encounter, and a
        # spawner plus its physical wreck. Each field must be requested exactly.
        self.data = {}
        self.put(0x172DEF28, "Q", 100000)
        self.put(0x17389520, "Q8xiiii", 200000, 65536, 1, 1, 1)
        self.put(200000, "Q", 210000)
        self.put(210000, "Q16x", 300000)
        self.put(300000, "QIi", 0x15EE0898, 0, 0)
        self.put(300000, "Q", 0x15EE0898)
        self.put(300000 + 0x288, "Qii", 400000, 1, 1)
        self.put(400000, "Q", 128)
        for i, name in enumerate(["None", wreck, "Instance__" + (instance or wreck) + "__",
                                  "PlaceableActorSpawner", reader["WORLD_WRECK"], "Level", "SceneComponent"]):
            self.put(100000 + i * 256, "H", len(name) << 6)
            self.data[100002 + i * 256, len(name)] = name.encode()
        for offset, start in [(0x4B8, 500000), (0x560, 600000)]:
            self.put(300000 + offset, "Qii24xiiii", start, 1, 1, 1, 128, -1, 0)
            self.put(start, "Q", 256)
        self.put(500008, "B", 0)
        self.put(500000 + 0xF8, "Q", 900000)
        self.put(500000, "QB", 256, 0)
        self.put(600008, "Qii", 700000, 2, 2)
        self.put(700000, "Q", 710000)
        self.put(700008, "Q", 720000)
        for i, obj in enumerate([710000, 720000, 730000, 740000]):
            self.put(obj + 16, "Q", obj + 1000)
            self.put(obj + 1024, "Q", (3 + i) * 128)
        self.put(720008, "I", 0)
        self.put(720032, "Q", 730000)
        self.put(720000 + 0x238, "Q", 740000)
        self.put(740032, "Q", 720000)
        self.put(740000 + 0x190, "3d", 875, -250, 12)
        self.put(740000 + 0x1C8, "2d", 875, -250)

    def put(self, address, fmt, *values):
        record = pack("<" + fmt, *values)
        self.data[address, len(record)] = record

    def sites(self, wreck=HAGGA):
        def read(fd, size, address):
            return self.data[address, size]
        with patch("os.pread", read):
            return reader["inspect_wrecks"](None, 0, wreck)

    def test_physical_location_then_spawner_only(self):
        site, = self.sites()
        self.assertEqual(site[1:], [875, -250, 12])
        self.put(600008, "Qii", 700000, 1, 2)
        self.assertEqual(self.sites(), [])

    def test_deep_desert_encounter(self):
        self.build(DEEP_DESERT)
        site, = self.sites(DEEP_DESERT)
        self.assertEqual(site[1:], [875, -250, 12])

    def test_eaten_deep_desert_wreck(self):
        self.build(DEEP_DESERT)
        self.put(600008, "Qii", 700000, 1, 2)
        self.assertEqual(self.sites(DEEP_DESERT), [])

    def test_each_map_uses_its_own_encounter(self):
        self.assertEqual(reader["WRECKS"], {"Survival_1": HAGGA, "DeepDesert_1": DEEP_DESERT})

    def test_instance_name_case_does_not_matter(self):
        self.build(DEEP_DESERT, DEEP_DESERT.lower())
        self.assertEqual(len(self.sites(DEEP_DESERT)), 1)

    def test_only_the_requested_map_process_is_opened(self):
        find = reader["game_process"]
        with tempfile.TemporaryDirectory() as root:
            binary = Path(root, reader["SERVER"])
            binary.write_bytes(b"not the supported build")
            process = Path(root, "proc", "42")
            process.mkdir(parents=True)
            (process / "exe").symlink_to(binary)
            (process / "cmdline").write_bytes(b"\0".join([b"server", b"DuneSandbox", b"DeepDesert_1", b""]))
            proc = Path(root, "proc")
            with patch.dict(find.__globals__, {"Path": lambda path: proc if path == "/proc" else Path(path)}):
                # Found, then stopped by the build check.
                with self.assertRaises(reader["UnsupportedBuild"]):
                    find("DeepDesert_1")
                with self.assertRaises(ValueError):
                    find("Survival_1")

    def test_unknown_map_is_refused(self):
        with self.assertRaises(KeyError):
            reader["snapshot"]("PolarCap_1")

    def test_expired_encounter_or_missing_actor(self):
        self.put(500008, "B", 1)
        self.assertEqual(self.sites(), [])
        self.put(500008, "B", 0)
        self.put(500000 + 0xF8, "Q", 0)
        self.assertEqual(self.sites(), [])

    def test_mismatched_instance_is_never_paired(self):
        self.put(600000, "Q", 257)
        self.assertEqual(self.sites(), [])

    def test_inconsistent_snapshot_fails_closed(self):
        self.put(500000, "QB", 256, 1)
        with self.assertRaises(ValueError):
            self.sites()

    def test_free_slot_is_not_an_encounter(self):
        self.put(300000 + 0x560, "Qii24xiiii", 600000, 1, 1, 1, 128, 0, 1)
        self.put(600004, "i", -1)
        self.assertEqual(self.sites(), [])


if __name__ == "__main__":
    unittest.main()
