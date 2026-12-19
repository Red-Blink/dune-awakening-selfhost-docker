#!/usr/bin/env python3
"""Unit tests for the Global -> Map -> Partition (UserGame) and
Global -> Map -> Partition (UserEngine, internally Engine -> MapEngine ->
PartitionEngine) override-precedence chains in usersettings.py.

Each tier's merge function only overlays a value when that tier actually has
one stored -- an unset tier must fall through to the next broader tier's
value (or the schema default if nothing is set anywhere). These tests pin
that behavior down directly against the merge functions
(profile_global_values/profile_map_values/profile_partition_values and
profile_engine_values/profile_map_engine_values/profile_partition_engine_values),
then confirm the same precedence survives into the actually-deployed
compiled_usergame_ini()/compiled_userengine_ini() output.

Before this file, override precedence was only exercised by
profile_selftest() -- a manual CLI self-test, not run in CI -- and even
that only covered Global->Map for UserGame and both UserEngine hops; a
UserGame Partition override winning over a Map override was never verified
anywhere.

Run directly:
    python3 runtime/scripts/test_profile_override_precedence.py

Or via unittest discovery:
    python3 -m unittest discover -s runtime/scripts -p "test_*.py"
"""
from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from pathlib import Path
from threading import Event
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import usersettings  # noqa: E402

MAP_NAME = "Survival_1"
PARTITION_ID = "3"
OTHER_PARTITION_ID = "7"


def _encode_bulk_save_payload(values: dict) -> str:
    return b64encode(json.dumps(values).encode("utf-8")).decode("ascii")


class ProfilePathTestCase(unittest.TestCase):
    """Shared PROFILE_PATH redirection so these tests never touch
    runtime/generated/gameplay-profile.ini, regardless of where this file is
    run from -- matching ProfileEngineTextTests in
    test_userengine_ini_comments.py. Only usersettings.write_profile() /
    read_profile() consult PROFILE_PATH; the merge functions used below take
    a profile dict directly and need no redirection, but write_profile() is
    used to prove a real save/reload round trip preserves precedence too."""

    def setUp(self):
        import tempfile
        self._tmpdir = tempfile.TemporaryDirectory()
        self._original_path = usersettings.PROFILE_PATH
        usersettings.PROFILE_PATH = Path(self._tmpdir.name) / "gameplay-profile.ini"

    def tearDown(self):
        usersettings.PROFILE_PATH = self._original_path
        self._tmpdir.cleanup()


class GameFieldOverridePrecedenceTests(ProfilePathTestCase):
    """UserGame.ini's Global -> Map -> Partition chain."""

    FIELD_ID = "default_reconnect_grace_period_seconds"

    def test_spice_addiction_modifier_warns_about_food_and_the_third_ability_slot(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.metadata(), 0)
        payload = json.loads(output.getvalue())

        for scope in ("game", "partition"):
            with self.subTest(scope=scope):
                field = next(row for row in payload[scope] if row["id"] == "spice_addiction_enabled")
                self.assertEqual((field["key"], field["type"], field["default"]), ("m_bIsSpiceAddictionEnabled", "boolean", "True"))
                self.assertEqual(
                    field["description"],
                    "Turning this off prevents players from eating spiced food and disables the third ability slot.",
                )

    def test_concurrent_usergame_and_spice_saves_keep_both_changes(self):
        usersettings.write_profile(usersettings.empty_profile())
        read_profile = usersettings.read_profile
        first_read = Event()
        second_read = Event()

        def read_with_overlap():
            profile = read_profile()
            if first_read.is_set():
                second_read.set()
            else:
                first_read.set()
                # Without a lock the second save reads the old profile here.
                second_read.wait(timeout=0.25)
            return profile

        with patch.object(usersettings, "read_profile", read_with_overlap):
            with ThreadPoolExecutor(max_workers=2) as pool:
                game = pool.submit(
                    usersettings.bulk_save, "global", MAP_NAME, "",
                    _encode_bulk_save_payload({"global_harvest_amount_multiplier": "2.5"}),
                )
                self.assertTrue(first_read.wait(timeout=5))
                spice = pool.submit(
                    usersettings.bulk_save, "global", MAP_NAME, "",
                    _encode_bulk_save_payload({"spice_prime_rate_seconds": "120"}),
                )
                self.assertEqual(game.result(timeout=5), 0)
                self.assertEqual(spice.result(timeout=5), 0)

        values = usersettings.profile_global_values(read_profile())
        self.assertEqual(float(values["global_harvest_amount_multiplier"]), 2.5)
        self.assertEqual(float(values["spice_prime_rate_seconds"]), 120)

    def _spec(self):
        return usersettings.MAP_FIELDS[self.FIELD_ID]

    def test_unset_field_falls_through_to_schema_default_at_every_tier(self):
        _section, _key, default = self._spec()
        profile = usersettings.empty_profile()
        self.assertEqual(usersettings.profile_global_values(profile)[self.FIELD_ID], default)
        self.assertEqual(usersettings.profile_map_values(profile, MAP_NAME)[self.FIELD_ID], default)
        self.assertEqual(usersettings.profile_partition_values(profile, MAP_NAME, PARTITION_ID)[self.FIELD_ID], default)

    def test_map_overrides_global_but_not_a_different_map(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "global", section, key, "2.0")
        self.assertEqual(usersettings.profile_map_values(profile, MAP_NAME)[self.FIELD_ID], "2.0")

        usersettings.profile_set_key(profile, "map", section, key, "3.0", MAP_NAME)
        self.assertEqual(usersettings.profile_map_values(profile, MAP_NAME)[self.FIELD_ID], "3.0")
        # A sibling map with no override of its own still sees the Global value.
        self.assertEqual(usersettings.profile_map_values(profile, "Survival_2")[self.FIELD_ID], "2.0")
        self.assertEqual(usersettings.profile_global_values(profile)[self.FIELD_ID], "2.0")

    def test_partition_overrides_map_but_not_a_sibling_partition(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "global", section, key, "2.0")
        usersettings.profile_set_key(profile, "map", section, key, "3.0", MAP_NAME)

        # Before any Partition override, both partitions inherit the Map value.
        self.assertEqual(usersettings.profile_partition_values(profile, MAP_NAME, PARTITION_ID)[self.FIELD_ID], "3.0")
        self.assertEqual(usersettings.profile_partition_values(profile, MAP_NAME, OTHER_PARTITION_ID)[self.FIELD_ID], "3.0")

        usersettings.profile_set_key(profile, "partition", section, key, "4.0", MAP_NAME, PARTITION_ID)
        self.assertEqual(usersettings.profile_partition_values(profile, MAP_NAME, PARTITION_ID)[self.FIELD_ID], "4.0")
        # The sibling partition and the map itself are unaffected.
        self.assertEqual(usersettings.profile_partition_values(profile, MAP_NAME, OTHER_PARTITION_ID)[self.FIELD_ID], "3.0")
        self.assertEqual(usersettings.profile_map_values(profile, MAP_NAME)[self.FIELD_ID], "3.0")

    def test_compiled_ini_reflects_the_winning_tier_at_each_level(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "global", section, key, "2.0")
        usersettings.profile_set_key(profile, "map", section, key, "3.0", MAP_NAME)
        usersettings.profile_set_key(profile, "partition", section, key, "4.0", MAP_NAME, PARTITION_ID)

        compiled_map_only = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        self.assertIn(f"{key}=3.0", compiled_map_only)
        self.assertNotIn(f"{key}=2.0", compiled_map_only)
        self.assertNotIn(f"{key}=4.0", compiled_map_only)

        compiled_partition = usersettings.compiled_usergame_ini(profile, MAP_NAME, PARTITION_ID)
        self.assertIn(f"{key}=4.0", compiled_partition)
        self.assertNotIn(f"{key}=3.0", compiled_partition)

        compiled_sibling_partition = usersettings.compiled_usergame_ini(profile, MAP_NAME, OTHER_PARTITION_ID)
        self.assertIn(f"{key}=3.0", compiled_sibling_partition)
        self.assertNotIn(f"{key}=4.0", compiled_sibling_partition)

    def test_materialize_writes_native_building_restriction_setting_after_patch_1_5(self):
        section, key, _default = usersettings.SERVER_CUSTOM_FIELDS["building_restriction_limits_enabled"]
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "server_custom_global", section, key, "False")

        with tempfile.TemporaryDirectory() as directory:
            saved_dir = Path(directory) / "Saved"
            custom_path = saved_dir / "Config" / "LinuxServer" / "ServerCustomSettings.ini"
            custom_path.parent.mkdir(parents=True)
            custom_path.write_text(
                f"[{usersettings.SERVER_CUSTOM_SETTINGS_SECTION}]\n"
                "DifficultyLevel=Medium\n"
                "GatheringAmount=2.000000\n"
                "bIsBuildingRestrictionsEnabled=True\n",
                encoding="utf-8",
            )

            usersettings.write_server_custom_settings(saved_dir, profile, MAP_NAME, PARTITION_ID)
            rendered = custom_path.read_text(encoding="utf-8")

        self.assertIn("DifficultyLevel=Custom", rendered)
        self.assertIn("bIsBuildingRestrictionsEnabled=False", rendered)
        self.assertIn("GatheringAmount=2.000000", rendered)
        self.assertNotIn("DifficultyLevel=Medium", rendered)

    def test_server_custom_settings_are_not_written_to_server_usergame(self):
        section, key, _default = usersettings.SERVER_CUSTOM_FIELDS["gathering_amount"]
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "server_custom_global", section, key, "2.500000")
        self.assertNotIn(key, usersettings.compiled_usergame_ini(profile, MAP_NAME, PARTITION_ID))

    def test_server_custom_bulk_save_uses_dedicated_profile_scope(self):
        self.assertEqual(usersettings.bulk_save("serverCustomPartition", MAP_NAME, PARTITION_ID, _encode_bulk_save_payload({"gathering_amount": "2.500000"})), 0)
        saved = usersettings.PROFILE_PATH.read_text(encoding="utf-8")
        self.assertIn(f"[ServerCustomPartition:{MAP_NAME}:{PARTITION_ID}:{usersettings.SERVER_CUSTOM_SETTINGS_SECTION}]", saved)
        self.assertIn("GatheringAmount=2.500000", saved)
        self.assertNotIn("GatheringAmount", usersettings.profile_game_text())

    def test_server_custom_materialization_preserves_unmanaged_values(self):
        profile = usersettings.empty_profile()
        section, managed_key, _default = usersettings.SERVER_CUSTOM_FIELDS["gathering_amount"]
        usersettings.profile_set_key(profile, "server_custom_partition", section, managed_key, "3.000000", MAP_NAME, PARTITION_ID)
        with tempfile.TemporaryDirectory() as directory:
            saved_dir = Path(directory) / "Saved"
            custom_path = saved_dir / "Config" / "LinuxServer" / "ServerCustomSettings.ini"
            custom_path.parent.mkdir(parents=True)
            custom_path.write_text(f"[{section}]\nGatheringAmount=1.000000\nFutureFuncomSetting=keep\n", encoding="utf-8")
            usersettings.write_server_custom_settings(saved_dir, profile, MAP_NAME, PARTITION_ID)
            rendered = custom_path.read_text(encoding="utf-8")
        self.assertIn("GatheringAmount=3.000000", rendered)
        self.assertIn("FutureFuncomSetting=keep", rendered)

    def test_server_custom_schema_matches_funcom_1_5_3_1_template(self):
        official_defaults = {
            "PVPMode": "Limited",
            "GatheringAmount": "1.000000",
            "CraftingCost": "1.000000",
            "WaterExtractionRate": "1.000000",
            "CraftingTimeMultiplier": "1.000000",
            "LootRespawnSpeed": "1.000000",
            "BuildingCostMultiplier": "1.000000",
            "ResourceRespawnSpeed": "1.000000",
            "FuelBurnTimeMultiplier": "1.000000",
            "InventoryVolumeMultiplier": "1.000000",
            "PlayerDamageToPlayer": "1.000000",
            "PlayerDamageToNPC": "1.000000",
            "PlayerDamageToVehicle": "1.000000",
            "NPCHealth": "1.000000",
            "NPCDamageToPlayer": "1.000000",
            "NPCDamageToNPC": "1.000000",
            "NPCRespawnMultiplier": "1.000000",
            "PVPDamageStructures": "1.000000",
            "GlobalXpMultiplier": "1.000000",
            "CombatXp": "1.000000",
            "GatheringXp": "1.000000",
            "MissionXp": "1.000000",
            "ItemDurabilityDrainMultiplier": "1.000000",
            "bEnableItemMaxDurabilityLoss": "True",
            "PlayerStaminaDrain": "1.000000",
            "IntelPointsGainMultiplier": "1.000000",
            "PlayerShieldDamageAbsorptionMultiplier": "1.000000",
            "NPCShieldDamageAbsorptionMultiplier": "1.000000",
            "HeatBuildupRate": "1.000000",
            "ColdBuildupRate": "1.000000",
            "ThirstMultiplier": "1.000000",
            "DropEquipmentOnDeath": "Default",
            "bAllowDynamicBuildingDamage": "True",
            "bAllowSandstorms": "True",
            "bAllowSandworms": "True",
            "SandwormConsequences": "All",
            "PlayerDeathLootRule": "DependsOnSecurityZone",
            "bIsBuildingRestrictionsEnabled": "True",
            "LandsraadContributionMultiplier": "1.000000",
            "LandsraadSpecializationXpMultiplier": "1.000000",
            "LandsraadFactionStandingMultiplier": "1.000000",
            "bLandsraadDisableDecreeRerollLimit": "False",
            "FiefdomLimit": "3",
            "bOverrideFiefdomMapLimits": "False",
            "BuildingPieceLimitMultiplier": "1.000000",
            "bBuildingInfiniteStability": "False",
            "BaseBackupToolTimeRestriction": "16.000000",
        }
        project_defaults = {
            key: str(default)
            for _field_id, (_section, key, default) in usersettings.SERVER_CUSTOM_FIELDS.items()
        }
        self.assertEqual(project_defaults, official_defaults)

    def test_server_custom_metadata_exposes_funcom_choices_and_bounds(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.metadata(), 0)
        fields = {field["id"]: field for field in json.loads(output.getvalue())["serverCustom"]}

        self.assertEqual(fields["pvp_mode"]["options"], ["NoPVP", "Limited", "FullPVP"])
        self.assertEqual(fields["drop_equipment_on_death"]["options"], ["All", "Backpack", "Default", "None"])
        self.assertEqual((fields["gathering_amount"]["minimum"], fields["gathering_amount"]["maximum"]), (0.1, 10.0))
        self.assertEqual((fields["crafting_time_multiplier"]["minimum"], fields["crafting_time_multiplier"]["maximum"]), (0.0, 5.0))
        self.assertEqual(fields["fiefdom_limit"]["type"], "integer")

        self.assertEqual((fields["fiefdom_limit"]["minimum"], fields["fiefdom_limit"]["maximum"]), (0, 10))
        self.assertEqual(
            (fields["building_piece_limit_multiplier"]["minimum"], fields["building_piece_limit_multiplier"]["maximum"]),
            (0.1, None),
        )
        self.assertEqual(
            (
                fields["building_piece_limit_multiplier"]["recommendedMinimum"],
                fields["building_piece_limit_multiplier"]["recommendedMaximum"],
            ),
            (0.1, 10.0),
        )

    def test_cold_buildup_help_says_zero_also_stops_frostbite(self):
        text = usersettings.FIELD_DESCRIPTIONS["cold_buildup_rate"]
        self.assertIn("Set to 0 to disable cold buildup", text)
        self.assertIn("frostbite", text.lower())
        self.assertIn("fatal", text.lower())

    def test_blood_and_ice_fields_are_gated_and_preserve_configured_fief_limits(self):
        profile = usersettings.empty_profile()
        with patch.object(usersettings, "blood_and_ice_settings_supported", return_value=False):
            self.assertNotIn("cold_buildup_rate", usersettings.enabled_server_custom_fields())
            self.assertNotIn("override_fiefdom_map_limits", usersettings.enabled_server_custom_fields())
        with patch.object(usersettings, "blood_and_ice_settings_supported", return_value=True):
            self.assertIn("cold_buildup_rate", usersettings.enabled_server_custom_fields())
            self.assertEqual(usersettings.SERVER_CUSTOM_NUMERIC_BOUNDS["cold_buildup_rate"], (0, 10))

            def values():
                return usersettings.server_custom_values(profile, MAP_NAME, include_materialized=False)

            self.assertEqual(values()["override_fiefdom_map_limits"], "False")
            usersettings.set_profile_field(profile, "server_custom_global", "", "", "fiefdom_limit", "8")
            self.assertEqual(values()["override_fiefdom_map_limits"], "True")
            usersettings.set_profile_field(profile, "server_custom_global", "", "", "override_fiefdom_map_limits", "False")
            self.assertEqual(values()["override_fiefdom_map_limits"], "False")

    def test_server_custom_bulk_save_validates_and_canonicalizes_values(self):
        payload = {
            "pvp_mode": "fullpvp",
            "gathering_amount": "0.1",
            "crafting_time_multiplier": "5",
            "fiefdom_limit": "10",
            "building_piece_limit_multiplier": "20",
            "allow_dynamic_building_damage": "false",
        }
        self.assertEqual(usersettings.bulk_save("serverCustomMap", MAP_NAME, "", _encode_bulk_save_payload(payload)), 0)
        saved = usersettings.PROFILE_PATH.read_text(encoding="utf-8")
        self.assertIn("PVPMode=FullPVP", saved)
        self.assertIn("GatheringAmount=0.1", saved)
        self.assertIn("CraftingTimeMultiplier=5", saved)
        self.assertIn("FiefdomLimit=10", saved)
        self.assertIn("BuildingPieceLimitMultiplier=20", saved)
        self.assertIn("bAllowDynamicBuildingDamage=False", saved)

    def test_invalid_server_custom_values_are_rejected_before_profile_write(self):
        usersettings.bulk_save(
            "serverCustomMap",
            MAP_NAME,
            "",
            _encode_bulk_save_payload({"gathering_amount": "2.0"}),
        )
        original = usersettings.PROFILE_PATH.read_bytes()
        invalid_values = {
            "pvp_mode": "Sometimes",
            "gathering_amount": "0.09",
            "building_piece_limit_multiplier": "0.09",
            "crafting_time_multiplier": "5.1",
            "fiefdom_limit": "3.5",
            "allow_dynamic_building_damage": "maybe",
            "base_backup_tool_time_restriction": "NaN",
        }
        for field_id, value in invalid_values.items():
            with self.subTest(field_id=field_id), self.assertRaises(SystemExit):
                usersettings.bulk_save(
                    "serverCustomMap",
                    MAP_NAME,
                    "",
                    _encode_bulk_save_payload({field_id: value}),
                )
            self.assertEqual(usersettings.PROFILE_PATH.read_bytes(), original)


class RetiredModifierAndCoriolisMetadataTests(ProfilePathTestCase):
    RETIRED_IDS = {
        "global_xp_multiplier",
        "global_fame_multiplier",
        "global_progression_speed_multiplier",
        "global_harvest_health_multiplier",
        "cutteray_hem_multiplier_per_node_tier_table",
        "global_damage_to_npcs_multiplier",
        "base_backup_tool_time_restriction_seconds",
    }

    def test_retired_controls_are_absent_from_schema_and_generated_ini(self):
        self.assertTrue(self.RETIRED_IDS.isdisjoint(usersettings.MAP_FIELDS))
        profile = usersettings.parse_profile_text(
            "[Global:/Script/DuneSandbox.DuneGameMode]\n"
            "m_GlobalXPMultiplier=100.0\n"
            "m_GlobalDamageToNpcsMultiplier=1000.0\n"
            "UnknownCommunitySetting=keep\n"
        )
        compiled = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        client = usersettings.client_game_ini(profile, MAP_NAME)
        for retired in ("m_GlobalXPMultiplier", "m_GlobalDamageToNpcsMultiplier"):
            self.assertNotIn(retired, compiled)
            self.assertNotIn(retired, client)
        self.assertIn("UnknownCommunitySetting=keep", compiled)
        self.assertNotIn("UnknownCommunitySetting=keep", client)

    def test_saving_profile_removes_only_retired_keys(self):
        profile = usersettings.parse_profile_text(
            "[Global:/Script/DuneSandbox.DuneGameMode]\n"
            "m_GlobalFameMultiplier=3.0\n"
            "m_DefaultReconnectGracePeriodSeconds=600\n"
        )
        usersettings.write_profile(profile)
        saved = usersettings.PROFILE_PATH.read_text(encoding="utf-8")
        self.assertNotIn("m_GlobalFameMultiplier", saved)
        self.assertIn("m_DefaultReconnectGracePeriodSeconds=600", saved)

    def test_legacy_base_backup_cooldown_is_migrated_to_native_hours(self):
        profile = usersettings.parse_profile_text(
            f"[Global:{usersettings.BUILDING_SETTINGS_SECTION}]\n"
            "m_BaseBackupToolTimeRestrictionInSeconds=7200\n"
        )

        usersettings.migrate_legacy_base_backup_cooldown(profile)
        values = usersettings.server_custom_values(profile, MAP_NAME, include_materialized=False)
        self.assertEqual(values["base_backup_tool_time_restriction"], "2")
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=7200", usersettings.compiled_usergame_ini(profile, MAP_NAME))
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=7200", usersettings.client_game_ini(profile, MAP_NAME))

        usersettings.write_profile(profile)
        saved = usersettings.PROFILE_PATH.read_text(encoding="utf-8")
        self.assertNotIn("m_BaseBackupToolTimeRestrictionInSeconds", saved)
        self.assertIn("BaseBackupToolTimeRestriction=2", saved)

    def test_legacy_base_backup_cooldown_is_clamped_to_the_game_minimum(self):
        profile = usersettings.parse_profile_text(
            f"[Global:{usersettings.BUILDING_SETTINGS_SECTION}]\n"
            "m_BaseBackupToolTimeRestrictionInSeconds=60\n"
        )

        usersettings.migrate_legacy_base_backup_cooldown(profile)
        values = usersettings.server_custom_values(profile, MAP_NAME, include_materialized=False)
        self.assertEqual(values["base_backup_tool_time_restriction"], "0.2")

    def test_explicit_native_base_backup_cooldown_wins_over_legacy_value(self):
        profile = usersettings.parse_profile_text(
            f"[Global:{usersettings.BUILDING_SETTINGS_SECTION}]\n"
            "m_BaseBackupToolTimeRestrictionInSeconds=7200\n"
            f"\n[ServerCustomGlobal:{usersettings.SERVER_CUSTOM_SETTINGS_SECTION}]\n"
            "BaseBackupToolTimeRestriction=3\n"
        )

        usersettings.migrate_legacy_base_backup_cooldown(profile)
        values = usersettings.server_custom_values(profile, MAP_NAME, include_materialized=False)
        self.assertEqual(values["base_backup_tool_time_restriction"], "3")
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=10800", usersettings.compiled_usergame_ini(profile, MAP_NAME))

    def test_native_base_backup_cooldown_mirrors_only_explicit_scoped_values(self):
        profile = usersettings.empty_profile()
        self.assertNotIn("m_BaseBackupToolTimeRestrictionInSeconds", usersettings.compiled_usergame_ini(profile, MAP_NAME))
        self.assertNotIn("m_BaseBackupToolTimeRestrictionInSeconds", usersettings.client_game_ini(profile, MAP_NAME))

        section = usersettings.SERVER_CUSTOM_SETTINGS_SECTION
        usersettings.profile_set_key(profile, "server_custom_global", section, "BaseBackupToolTimeRestriction", "0.2")
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=720", usersettings.compiled_usergame_ini(profile, MAP_NAME))
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=720", usersettings.client_game_ini(profile, MAP_NAME))
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=720", usersettings.client_game_ini(profile, ""))

        usersettings.profile_set_key(profile, "server_custom_map", section, "BaseBackupToolTimeRestriction", "2", MAP_NAME)
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=7200", usersettings.compiled_usergame_ini(profile, MAP_NAME))
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=7200", usersettings.client_game_ini(profile, MAP_NAME))
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=720", usersettings.client_game_ini(profile, ""))

        usersettings.profile_set_key(profile, "server_custom_partition", section, "BaseBackupToolTimeRestriction", "0.5", MAP_NAME, "3")
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=1800", usersettings.compiled_usergame_ini(profile, MAP_NAME, "3"))
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=1800", usersettings.client_game_ini(profile, MAP_NAME, "3"))
        self.assertIn("m_BaseBackupToolTimeRestrictionInSeconds=7200", usersettings.client_game_ini(profile, MAP_NAME, "4"))

    def test_native_base_backup_cooldown_metadata_exposes_hours_and_minimum(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.metadata(), 0)
        payload = json.loads(output.getvalue())
        game_ids = {row["id"] for row in payload["game"]}
        field = next(row for row in payload["serverCustom"] if row["id"] == "base_backup_tool_time_restriction")

        self.assertNotIn("base_backup_tool_time_restriction_seconds", game_ids)
        self.assertEqual(field["label"], "Base Reconstruction Cooldown (Hours)")
        self.assertEqual((field["minimum"], field["maximum"]), (0.2, None))
        self.assertEqual(field["clientFile"], "Game.ini")
        self.assertIn("12 minutes", field["description"])

    def test_native_base_backup_cooldown_rejects_values_below_game_minimum(self):
        with self.assertRaises(SystemExit):
            usersettings.bulk_save(
                "serverCustomGlobal",
                "",
                "",
                _encode_bulk_save_payload({"base_backup_tool_time_restriction": "0"}),
            )
        self.assertFalse(usersettings.PROFILE_PATH.exists())

    def test_coriolis_native_sections_and_defaults_for_multiplayer(self):
        shared = "/Script/DuneSandbox.CoriolisStormConfig"
        multiplayer = shared + "Multiplayer"
        # DefaultGame.ini, dedicated server 2205802. Stage 3 onward omits "In".
        expected = {
            "m_bCoriolisAutoSpawnEnabled": (shared, "True"),
            "m_bCoriolisTriggerShiftingSands": (shared, "False"),
            "m_CoriolisSpawnWarningsDurationInHours": (multiplayer, "6"),
            "m_CoriolisStage1DurationInSeconds": (multiplayer, "32400.000000"),
            "m_CoriolisStage2DurationInSeconds": (multiplayer, "3540.000000"),
            "m_CoriolisStage3DurationSeconds": (multiplayer, "60.000000"),
            "m_CoriolisStage4DurationSeconds": (multiplayer, "60.000000"),
            "m_CoriolisStage5DurationSeconds": (multiplayer, "1740.000000"),
            "m_CoriolisSandstormSpawnPreventionSeconds": (multiplayer, "600.000000"),
            "m_bCoriolisDoesDamage": (multiplayer, "False"),
            "m_CoriolisLightDamage": (multiplayer, "5.000000"),
            "m_CoriolisHeavyDamage": (multiplayer, "5000.000000"),
        }
        output = io.StringIO()
        with redirect_stdout(output):
            usersettings.metadata()
        metadata = json.loads(output.getvalue())
        for group in ("game", "partition"):
            fields = [f for f in metadata[group] if f.get("key") in expected]
            self.assertEqual({f["key"]: (f["section"], f["default"]) for f in fields}, expected)
        overrides = {key: ("False" if default == "True" else "True" if default == "False" else "12")
                     for key, (_, default) in expected.items()}
        legacy = "[Global:/Script/DuneSandbox.SandStormConfig]\n"
        legacy += "\n".join(f"{key}={value}" for key, value in overrides.items())
        profile = usersettings.parse_profile_text(legacy)
        path = usersettings.PROFILE_PATH.parent / "UserGame.ini"
        usersettings.write_compiled_usergame(path, profile, "DeepDesert_1", "8")
        for key, value in overrides.items():
            self.assertEqual(usersettings.read_ini_value(path, expected[key][0], key), value)
            self.assertIsNone(usersettings.read_ini_value(path, "/Script/DuneSandbox.SandStormConfig", key))
        self.assertNotIn("CoriolisStormConfigSingleplayer", path.read_text())

    def test_legacy_coriolis_migration_preserves_scope_and_unmanaged_settings(self):
        old = "/Script/DuneSandbox.SandStormConfig"
        new = "/Script/DuneSandbox.CoriolisStormConfig"
        original = f"""[Global:{new}]
m_bCoriolisTriggerShiftingSands=True
[Global:{old}]
; Keep this comment
m_bCoriolisTriggerShiftingSands=False
m_bAutoSpawnEnabled=False
m_CustomWeatherSetting=75
[Map:DeepDesert_1:{old}]
m_bCoriolisTriggerShiftingSands=True
m_bCoriolisTriggerShiftingSands=False
m_bCoriolisDoesDamage=True
[Map:DeepDesert_1:{new}Multiplayer]
m_bCoriolisDoesDamage=False
m_TotemShortCircuitTimeAfterCoriolis=250
[Partition:DeepDesert_1:8:{old}]
m_bCoriolisDoesDamage=True
[Global:{new}Singleplayer]
m_bCoriolisDoesDamage=False
[Engine:{old}]
m_bCoriolisAutoSpawnEnabled=False
"""
        usersettings.PROFILE_PATH.write_text(original)
        profile = usersettings.read_profile()
        self.assertEqual(usersettings.PROFILE_PATH.read_text(), original)
        self.assertEqual(usersettings.profile_global_values(profile)["coriolis_trigger_shifting_sands"], "True")
        values = usersettings.profile_map_values(profile, "DeepDesert_1")
        self.assertEqual(values["coriolis_trigger_shifting_sands"], "False")
        self.assertEqual(values["coriolis_does_damage"], "False")
        self.assertEqual(usersettings.profile_partition_values(profile, "DeepDesert_1", "8")["coriolis_does_damage"], "True")
        usersettings.write_profile(profile)
        migrated = usersettings.PROFILE_PATH.read_text()
        for line in ("; Keep this comment", "m_bAutoSpawnEnabled=False", "m_CustomWeatherSetting=75",
                     "m_TotemShortCircuitTimeAfterCoriolis=250", f"[Global:{new}Singleplayer]",
                     f"[Engine:{old}]", "m_bCoriolisAutoSpawnEnabled=False"):
            self.assertIn(line, migrated)
        usersettings.write_profile(usersettings.read_profile())
        self.assertEqual(usersettings.PROFILE_PATH.read_text(), migrated)
        usersettings.bulk_save("partition", "DeepDesert_1", "8", _encode_bulk_save_payload({"coriolis_does_damage": "False"}))
        self.assertNotIn("m_bCoriolisDoesDamage=True", usersettings.PROFILE_PATH.read_text())

    def test_coriolis_advanced_import_keeps_wipe_independent_of_shifting_and_damage(self):
        content = ("[/Script/DuneSandbox.SandStormConfig]\nm_bCoriolisTriggerShiftingSands=True\n"
                   "[/Script/DuneSandbox.CoriolisSubsystem]\nm_bIsDbWipeEnabled=False\n")
        usersettings.profile_game_write_encoded(b64encode(content.encode()).decode())
        profile = usersettings.read_profile()
        ini = usersettings.compiled_usergame_ini(profile, "DeepDesert_1", "8")
        self.assertIn("[/Script/DuneSandbox.CoriolisStormConfig]\nm_bCoriolisTriggerShiftingSands=True", ini)
        self.assertEqual(ini.count("m_bIsDbWipeEnabled=False"), 2)
        self.assertNotIn("m_bCoriolisDoesDamage=", ini)
        self.assertNotIn("m_bCoriolisTriggerShiftingSands", usersettings.client_game_ini(profile, "DeepDesert_1", "8"))

    def test_coriolis_restart_metadata_names_its_map_process_scope(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.metadata(), 0)
        payload = json.loads(output.getvalue())
        field = next(row for row in payload["game"] if row["id"] == "restart_server_on_coriolis_cycle_end")
        self.assertEqual(field["label"], "Restart Game Farm At Coriolis Cycle End")
        self.assertIn("all processes load the same new cycle seed", field["description"])
        self.assertIn("PostgreSQL", field["description"])

    def test_coriolis_cycle_start_fields_are_exposed_with_bounds_and_context(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.metadata(), 0)
        payload = json.loads(output.getvalue())
        fields = {row["id"]: row for row in payload["game"]}
        expected = {
            "coriolis_cycle_start_year": ("m_CycleStartYear", "2024", 1, 9999),
            "coriolis_cycle_start_month": ("m_CycleStartMonth", "12", 1, 12),
            "coriolis_cycle_start_day": ("m_CycleStartDay", "3", 1, 31),
            "coriolis_cycle_start_hour": ("m_CycleStartHour", "5", 0, 23),
            "coriolis_cycle_start_minute": ("m_CycleStartMinute", "0", 0, 59),
        }
        for field_id, (key, default, minimum, maximum) in expected.items():
            with self.subTest(field_id=field_id):
                field = fields[field_id]
                self.assertEqual(field["section"], usersettings.CORIOLIS_SUBSYSTEM_SECTION)
                self.assertEqual(field["key"], key)
                self.assertEqual(field["default"], default)
                self.assertEqual(field["type"], "integer")
                self.assertEqual(field["minimum"], minimum)
                self.assertEqual(field["maximum"], maximum)
        self.assertIn("calendar day of the month", fields["coriolis_cycle_start_day"]["description"])
        self.assertIn("UTC hour", fields["coriolis_cycle_start_hour"]["description"])
        self.assertEqual(fields["coriolis_cycle_start_seed_index"]["key"], "m_CycleStartSeedIndex")
        self.assertEqual(fields["coriolis_cycle_start_seed_index"]["type"], "integer")

    def test_coriolis_region_hours_match_field_description(self):
        # CORIOLIS_REGION_HOURS is the authoritative table (used by
        # migrate_coriolis_region_fields); the field's own description is the text an
        # admin actually reads. Parse the description independently of the dict's own
        # construction, so a typo in either place is a real test failure instead of the
        # same mistake checking itself.
        description = usersettings.FIELD_DESCRIPTIONS["coriolis_cycle_start_hour"]
        segment = description.split(":", 1)[1].strip().rstrip(".")
        described = {}
        for chunk in segment.split(","):
            chunk = chunk.strip()
            if chunk.startswith("and "):
                chunk = chunk[4:]
            region, hour = chunk.rsplit(" ", 1)
            described[region] = int(hour)
        self.assertEqual(described, usersettings.CORIOLIS_REGION_HOURS)

    def test_coriolis_region_hours_match_the_console_frontend_table(self):
        # console/web/src/features/maps/MapsPanel.tsx keeps its own copy (documented as
        # such at CORIOLIS_REGION_HOURS's definition here) because the toggle's
        # inference renders without a round trip; only the migration write is
        # server-side. Parse the frontend's literal object directly so the two tables
        # cannot drift without a test noticing.
        import re
        frontend_path = Path(__file__).resolve().parents[2] / "console" / "web" / "src" / "features" / "maps" / "MapsPanel.tsx"
        text = frontend_path.read_text(encoding="utf-8")
        match = re.search(r"CORIOLIS_REGION_HOURS: Record<string, number> = \{(.*?)\};", text, re.DOTALL)
        self.assertIsNotNone(match, "CORIOLIS_REGION_HOURS literal not found in MapsPanel.tsx -- update this test's pattern if it was reshaped")
        frontend_table = {region: int(hour) for region, hour in re.findall(r'"([^"]+)":\s*(\d+)', match.group(1))}
        self.assertEqual(frontend_table, usersettings.CORIOLIS_REGION_HOURS)

    def test_coriolis_region_days_match_field_description(self):
        # Keep the user-facing description honest about the two regional anchor
        # dates. Table parity with the frontend is checked independently below.
        description = usersettings.FIELD_DESCRIPTIONS["coriolis_cycle_start_day"]
        self.assertIn("Europe, North America, and South America use day 3", description)
        self.assertIn("Asia and Oceania use day 2", description)

    def test_coriolis_region_days_match_the_console_frontend_table(self):
        import re
        frontend_path = Path(__file__).resolve().parents[2] / "console" / "web" / "src" / "features" / "maps" / "MapsPanel.tsx"
        text = frontend_path.read_text(encoding="utf-8")
        match = re.search(r"CORIOLIS_REGION_DAYS: Record<string, number> = \{(.*?)\};", text, re.DOTALL)
        self.assertIsNotNone(match, "CORIOLIS_REGION_DAYS literal not found in MapsPanel.tsx -- update this test's pattern if it was reshaped")
        frontend_table = {region: int(day) for region, day in re.findall(r'"([^"]+)":\s*(\d+)', match.group(1))}
        self.assertEqual(frontend_table, usersettings.CORIOLIS_REGION_DAYS)

    def test_coriolis_cycle_start_components_are_validated(self):
        profile = usersettings.empty_profile()
        for field_id, value in (
            ("coriolis_cycle_start_year", "0"),
            ("coriolis_cycle_start_month", "13"),
            ("coriolis_cycle_start_day", "32"),
            ("coriolis_cycle_start_hour", "24"),
            ("coriolis_cycle_start_minute", "60"),
            ("coriolis_cycle_start_minute", "1.5"),
        ):
            with self.subTest(field_id=field_id, value=value), self.assertRaises(SystemExit):
                usersettings.set_profile_field(profile, "global", "", "", field_id, value)

    def test_coriolis_cycle_start_values_compile_into_usergame(self):
        profile = usersettings.empty_profile()
        usersettings.set_profile_field(profile, "global", "", "", "coriolis_cycle_start_hour", "22")
        usersettings.set_profile_field(profile, "global", "", "", "coriolis_cycle_start_minute", "30")
        rendered = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        self.assertIn("m_CycleStartHour=22", rendered)
        self.assertIn("m_CycleStartMinute=30", rendered)

    def test_legacy_dunegamemode_cycle_and_wipe_fields_are_hidden_behind_coriolis(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.metadata(), 0)
        payload = json.loads(output.getvalue())
        ids = {row["id"] for row in payload["game"]}
        self.assertNotIn("cycle_duration_in_days", ids)
        self.assertNotIn("db_wipe_enabled", ids)
        fields = {row["id"]: row for row in payload["game"]}
        self.assertEqual(fields["coriolis_cycle_duration_days"]["label"], "Cycle Duration Days")
        self.assertEqual(fields["coriolis_db_wipe_enabled"]["label"], "Db Wipe Enabled")

    def test_saving_the_canonical_coriolis_field_compiles_into_both_sections(self):
        # cycle_duration_in_days (legacy DuneGameMode) is hidden from the editor,
        # but compiled_usergame_ini still writes it alongside the canonical
        # CoriolisSubsystem key -- via sync_legacy_values() backfilling
        # profile_map_values(), not by mirroring the raw saved profile -- so any
        # code path still reading the legacy key keeps seeing the new value.
        profile = usersettings.empty_profile()
        usersettings.set_profile_field(profile, "global", "", "", "coriolis_cycle_duration_days", "3")
        rendered = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        self.assertIn(f"[{usersettings.CORIOLIS_SUBSYSTEM_SECTION}]\nm_CycleDurationInDays=3", rendered)
        self.assertIn("[/Script/DuneSandbox.DuneGameMode]\nm_CycleDurationInDays=3", rendered)

    def test_an_existing_legacy_only_value_still_surfaces_through_the_canonical_field(self):
        legacy_section, legacy_key, _default = usersettings.MAP_FIELDS["db_wipe_enabled"]
        profile = usersettings.parse_profile_text(
            f"[Global:{legacy_section}]\n{legacy_key}=False\n"
        )
        values = usersettings.profile_map_values(profile, MAP_NAME)
        self.assertEqual(values["coriolis_db_wipe_enabled"], "False")

    def _assert_explicit_canonical_save_wins_over_stale_legacy(self, legacy_field, canonical_field, stale_legacy_value):
        # Presence, not a value-vs-default comparison, must decide the winner: a stale
        # legacy value must never outrank a canonical value the admin explicitly saved,
        # even when that explicit save happens to equal the canonical schema default --
        # sync_legacy_values() used to read that case as "canonical was never touched"
        # and let the legacy value silently win.
        legacy_section, legacy_key, legacy_default = usersettings.MAP_FIELDS[legacy_field]
        _canonical_section, _canonical_key, canonical_default = usersettings.MAP_FIELDS[canonical_field]
        self.assertNotEqual(stale_legacy_value, legacy_default, "the injected legacy value must be non-default to represent a real explicit legacy override")
        profile = usersettings.parse_profile_text(f"[Global:{legacy_section}]\n{legacy_key}={stale_legacy_value}\n")
        usersettings.set_profile_field(profile, "global", "", "", canonical_field, canonical_default)
        values = usersettings.profile_global_values(profile)
        self.assertEqual(values[canonical_field], canonical_default)
        rendered = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        self.assertNotIn(f"{legacy_key}={stale_legacy_value}", rendered)

    def test_explicit_canonical_save_wins_over_stale_legacy_coriolis_value(self):
        # db_wipe_enabled's canonical default is "True"; give the profile a stale
        # explicit legacy value ("False") and an explicit canonical save that equals
        # the canonical default ("True") -- the exact production shape from the PR
        # review's H5 repro.
        self._assert_explicit_canonical_save_wins_over_stale_legacy("db_wipe_enabled", "coriolis_db_wipe_enabled", "False")

    def test_explicit_canonical_save_wins_over_stale_legacy_guild_value(self):
        # Same bug, pre-existing on the guild aliases before this branch touched them --
        # see the PR callout: a deployment with a stale legacy guild cap silently
        # overriding an explicit canonical save sees its effective cap change once this
        # lands, and that is the intended fix, not a regression.
        self._assert_explicit_canonical_save_wins_over_stale_legacy("max_guild_members_allowed", "guild_settings_max_guild_members_allowed", "20")

    def test_conflicting_legacy_and_canonical_values_both_present_resolve_to_canonical_and_warn(self):
        legacy_section, legacy_key, _legacy_default = usersettings.MAP_FIELDS["cycle_duration_in_days"]
        profile = usersettings.parse_profile_text(f"[Global:{legacy_section}]\n{legacy_key}=3\n")
        usersettings.set_profile_field(profile, "global", "", "", "coriolis_cycle_duration_days", "14")
        values = usersettings.profile_global_values(profile)
        self.assertEqual(values["coriolis_cycle_duration_days"], "14")
        rendered = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        self.assertIn(f"{legacy_key}=14", rendered)
        self.assertNotIn(f"{legacy_key}=3\n", rendered)
        warnings = usersettings.legacy_alias_conflict_warnings(profile, "global")
        self.assertEqual(len(warnings), 1)
        self.assertIn("m_CycleDurationInDays=3", warnings[0])
        self.assertIn("m_CycleDurationInDays=14", warnings[0])
        # Both sides share the same ini key name -- the section is what actually tells an
        # admin which block to go edit; without it "m_CycleDurationInDays=3" vs "=14" reads
        # as two values for the same setting with no way to tell them apart.
        self.assertIn(legacy_section, warnings[0])
        self.assertIn(usersettings.CORIOLIS_SUBSYSTEM_SECTION, warnings[0])

    def test_raw_editor_legacy_conflict_warning_names_both_sections(self):
        # _advanced_editor_legacy_field_warnings is the raw/Advanced-editor counterpart to
        # legacy_alias_conflict_warnings above -- previously only run manually via
        # profile_selftest(), not CI. Both sides share the same ini key name (the whole
        # reason they're aliased), so the section is what actually tells an admin which
        # block to go edit; pin that it's present, not just the key/value pair.
        sections = usersettings.parse_profile_text(
            "[Global:/Script/DuneSandbox.DuneGameMode]\nm_MaxGuildMembersAllowed=5\n"
            "[Global:/Script/DuneSandbox.GuildSettings]\nm_MaxGuildMembersAllowed=32\n"
        ).get("sections", [])
        warnings = usersettings._advanced_editor_legacy_field_warnings(sections)
        self.assertEqual(len(warnings), 1)
        self.assertIn("m_MaxGuildMembersAllowed=5", warnings[0])
        self.assertIn("m_MaxGuildMembersAllowed=32", warnings[0])
        self.assertIn("/Script/DuneSandbox.DuneGameMode", warnings[0])
        self.assertIn("/Script/DuneSandbox.GuildSettings", warnings[0])

    def test_bulk_save_prints_a_warning_for_a_legacy_canonical_conflict(self):
        legacy_section, legacy_key, _legacy_default = usersettings.MAP_FIELDS["cycle_duration_in_days"]
        usersettings.write_profile(usersettings.parse_profile_text(f"[Global:{legacy_section}]\n{legacy_key}=3\n"))
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.bulk_save("global", MAP_NAME, "", _encode_bulk_save_payload({"coriolis_cycle_duration_days": "14"})), 0)
        self.assertIn("USERSETTINGS_WARNING:", output.getvalue())
        self.assertIn("m_CycleDurationInDays", output.getvalue())

    def test_bulk_save_prints_no_warning_when_only_the_canonical_field_is_saved(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(usersettings.bulk_save("global", MAP_NAME, "", _encode_bulk_save_payload({"coriolis_cycle_duration_days": "14"})), 0)
        self.assertNotIn("USERSETTINGS_WARNING:", output.getvalue())

    def test_migrate_coriolis_region_fields_is_a_noop_for_an_unmapped_region(self):
        self.assertEqual(usersettings.migrate_coriolis_region_fields("Atlantis"), "skip:unmapped-region")
        values = usersettings.profile_global_values(usersettings.read_profile())
        self.assertEqual(values["coriolis_cycle_start_hour"], usersettings.MAP_FIELDS["coriolis_cycle_start_hour"][2])
        self.assertEqual(values["coriolis_cycle_start_day"], usersettings.MAP_FIELDS["coriolis_cycle_start_day"][2])

    def test_migrate_coriolis_region_fields_migrates_both_fields_once(self):
        self.assertEqual(usersettings.migrate_coriolis_region_fields("North America"), "migrated:coriolis_cycle_start_hour=10,coriolis_cycle_start_day=3")
        values = usersettings.profile_global_values(usersettings.read_profile())
        self.assertEqual(values["coriolis_cycle_start_hour"], "10")
        self.assertEqual(values["coriolis_cycle_start_day"], "3")
        # Idempotent by presence, not value -- a second call must be a true
        # no-op regardless of what either field now holds.
        self.assertEqual(usersettings.migrate_coriolis_region_fields("North America"), "skip:already-present")

    def test_migrate_coriolis_region_fields_never_loops_when_the_regions_day_equals_its_default(self):
        # coriolis_cycle_start_day's schema default is "3", which is ALSO the
        # region value for Europe, North America, and South America -- three of
        # the five regions, not a one-region edge case like the hour's Europe
        # (whose region value, 5, also equals the hour default). This is the
        # direct regression guard for the "value equals default" bug class the
        # server-side migration exists to make structurally impossible: presence,
        # not value, must be what stops it, or this majority case would still
        # write on every single startup.
        for region in ("Europe", "North America", "South America"):
            with self.subTest(region=region):
                usersettings.write_profile(usersettings.empty_profile())
                first = usersettings.migrate_coriolis_region_fields(region)
                self.assertTrue(first.startswith("migrated:"), f"{region} did not migrate on first call: {first}")
                for attempt in range(3):
                    with self.subTest(attempt=attempt):
                        self.assertEqual(usersettings.migrate_coriolis_region_fields(region), "skip:already-present")
                values = usersettings.profile_global_values(usersettings.read_profile())
                self.assertEqual(values["coriolis_cycle_start_day"], "3")

    def test_migrate_coriolis_region_fields_only_writes_the_field_not_already_present(self):
        # An admin who already saved the hour explicitly (to any value, even a
        # non-region one) must keep it untouched -- only the still-unset day
        # field should be written, and in the same profile pass as the presence
        # check, not a second read-modify-write cycle that could race it.
        profile = usersettings.empty_profile()
        # 11 was the former North America preset. Its presence must still be
        # respected after the regional default changes to 10; an upgrade must
        # never silently rewrite a value already saved by an administrator.
        usersettings.set_profile_field(profile, "global", "", "", "coriolis_cycle_start_hour", "11")
        usersettings.write_profile(profile)
        self.assertEqual(usersettings.migrate_coriolis_region_fields("North America"), "migrated:coriolis_cycle_start_day=3")
        values = usersettings.profile_global_values(usersettings.read_profile())
        self.assertEqual(values["coriolis_cycle_start_hour"], "11")
        self.assertEqual(values["coriolis_cycle_start_day"], "3")


class ClientGameIniAllowlistTests(ProfilePathTestCase):
    def test_engine_export_targets_retail_windows_config(self):
        profile = usersettings.empty_profile()
        rendered = usersettings.client_engine_ini(profile)

        self.assertIn("Saved/Config/Windows/Engine.ini", rendered)
        self.assertNotIn("Saved/Config/WindowsClient/Engine.ini", rendered)

    def test_exports_only_nondefault_client_required_fields(self):
        profile = usersettings.parse_profile_text(
            "[Global:/Script/DuneSandbox.DuneGameMode]\n"
            "m_WaterConsumptionRate=2.0\n"
            "m_DefaultReconnectGracePeriodSeconds=900\n"
            "UnknownCommunitySetting=keep-server-only\n\n"
            f"[Global:{usersettings.LANDSRAAD_SETTINGS_SECTION}]\n"
            f"{usersettings.LANDSRAAD_DATA_KEY}={usersettings.LANDSRAAD_DATA_TEMPLATE}\n\n"
            f"[Global:{usersettings.DEEPDESERT_MATCHMAKER_SECTION}]\n"
            f"+{usersettings.DEEPDESERT_MATCHMAKER_KEY}=2.000000\n\n"
            f"[Global:{usersettings.BUILDING_SETTINGS_SECTION}]\n"
            "m_MaxNumLandclaimSegments=20\n"
            "m_bBuildingRestrictionLimitsEnabled=False\n"
            "m_BaseBackupToolTimeRestrictionInSeconds=60\n"
            "m_StakingUnitExtensionDefaultTimes=2\n"
        )

        rendered = usersettings.client_game_ini(profile, MAP_NAME)

        self.assertIn("Saved/Config/Windows/Game.ini", rendered)
        self.assertNotIn("Saved/Config/WindowsClient/Game.ini", rendered)
        self.assertIn("m_WaterConsumptionRate=2.0", rendered)
        self.assertIn("m_MaxNumLandclaimSegments=20", rendered)
        self.assertIn("m_bBuildingRestrictionLimitsEnabled=False", rendered)
        self.assertNotIn("m_BaseBackupToolTimeRestrictionInSeconds", rendered)
        self.assertNotIn("m_DefaultReconnectGracePeriodSeconds", rendered)
        self.assertNotIn("UnknownCommunitySetting", rendered)
        self.assertNotIn(usersettings.LANDSRAAD_SETTINGS_SECTION, rendered)
        self.assertNotIn(usersettings.DEEPDESERT_MATCHMAKER_SECTION, rendered)
        self.assertNotIn("m_StakingUnitExtensionDefaultTimes", rendered)

    def test_uses_winning_map_and_partition_values_for_required_fields(self):
        section, key, _default = usersettings.MAP_FIELDS["water_consumption_rate"]
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "global", section, key, "2.0")
        usersettings.profile_set_key(profile, "map", section, key, "3.0", MAP_NAME)
        usersettings.profile_set_key(profile, "partition", section, key, "4.0", MAP_NAME, PARTITION_ID)

        self.assertIn(f"{key}=2.0", usersettings.client_game_ini(profile, ""))
        self.assertIn(f"{key}=3.0", usersettings.client_game_ini(profile, MAP_NAME))
        self.assertIn(f"{key}=4.0", usersettings.client_game_ini(profile, MAP_NAME, PARTITION_ID))
        self.assertNotIn(f"{key}=4.0", usersettings.client_game_ini(profile, MAP_NAME, OTHER_PARTITION_ID))

    def test_omits_client_required_fields_at_their_defaults(self):
        rendered = usersettings.client_game_ini(usersettings.empty_profile(), MAP_NAME)
        for field_id, filename in usersettings.CLIENT_FILE_REQUIRED.items():
            if filename != "Game.ini":
                continue
            if field_id == "building_restriction_limits_enabled":
                key = "m_bBuildingRestrictionLimitsEnabled"
            elif field_id == "base_backup_tool_time_restriction":
                key = "m_BaseBackupToolTimeRestrictionInSeconds"
            else:
                _section, key, _default = usersettings.MAP_FIELDS[field_id]
            self.assertNotIn(f"{key}=", rendered)


class LandsraadDedicatedSettingsTests(ProfilePathTestCase):
    def native_data(self):
        fixture = Path(__file__).resolve().parents[1] / "tests/fixtures/landsraad-2156652.ini"
        return next(line.split("=", 1)[1] for line in fixture.read_text().splitlines() if line.startswith("DedicatedServerData="))

    def test_independent_cycle_and_linked_schedule_survive_real_materialization(self):
        root = Path(self._tmpdir.name)
        marker = root / "restart"
        with patch.object(usersettings, "LANDSRAAD_RESTART_MARKER_PATH", marker):
            usersettings.bulk_save("global", "", "", _encode_bulk_save_payload({
                "landsraad_cycle_duration_seconds": "864000",
                "landsraad_voting_period_seconds": "117900",
                "landsraad_suspended_period_seconds": "720",
                "coriolis_cycle_duration_days": "9",
            }))
            self.assertTrue(marker.exists())
            profile = usersettings.read_profile()
            values = usersettings.profile_global_values(profile)
            self.assertEqual(values["landsraad_cycle_duration_seconds"], "864000")
            self.assertEqual(values["landsraad_follow_coriolis"], "False")
            for name, partition in (("Overmap", "2"), ("DeepDesert_1", "8"), ("Survival_1", "1")):
                saved = root / name / "Saved"
                usersettings.materialize(name, str(saved), partition)
                custom = (saved / "Config/LinuxServer/ServerCustomSettings.ini").read_text()
                self.assertIn("m_LandsraadCycleDurationInHoursDedicatedServer=240", custom)
                game = (saved / "UserSettings/UserGame.ini").read_text()
                self.assertIn("m_CycleDurationInDays=9", game)
                self.assertIn("bUseCoriolisReferenceDate=False", game)
                self.assertIn("m_LandsraadVotingPeriodDurationInSec=117900", game)
                self.assertIn("m_LandsraadSuspendedPeriodDurationInSeconds=720", game)
                self.assertNotIn("m_LandsraadCycleDuration", game)
                self.assertNotIn("m_VotingPeriodStartBeforeCoriolisCycleInSec", game)
            usersettings.bulk_save("global", "", "", _encode_bulk_save_payload({"landsraad_follow_coriolis": "True"}))
            linked = usersettings.read_profile()
            self.assertIn("bUseCoriolisReferenceDate=True", usersettings.compiled_usergame_ini(linked, "Overmap"))
            self.assertEqual(usersettings.landsraad_hours(linked), "240")

    def test_legacy_schedule_converts_without_losing_native_members(self):
        for key in ("DedicatedServerData", "Data"):
            old = ('(m_LandsraadCycleDurationInSeconds=864000,m_VotingPeriodStartBeforeCoriolisCycleInSec=122400,'
                   'bUseCoriolisReferenceDate=True,m_LandsraadVotingPeriodDurationInSec=118500,'
                   'm_LandsraadSuspendedPeriodDurationInSeconds=300,Future=(A="a,b",B=2))')
            profile = usersettings.parse_profile_text(f"[Global:{usersettings.LANDSRAAD_SETTINGS_SECTION}]\n{key}={old}\n")
            for field in (None, "landsraad_task_goal_amount"):
                if field:
                    usersettings.set_profile_field(profile, "global", "", "", field, "120")
                    profile = usersettings.parse_profile_text(usersettings.serialize_profile(profile))
                data = usersettings.compiled_usergame_ini(profile, "Overmap")
                self.assertIn('Future=(A="a,b",B=2)', data)
                self.assertIn("m_LandsraadVotingPeriodDurationInSec=122100", data)
                self.assertIn("bUseCoriolisReferenceDate=False", data)
                self.assertNotIn("m_VotingPeriodStartBeforeCoriolis", data)
                self.assertNotIn("m_LandsraadCycleDurationInSeconds", data)
                self.assertEqual(usersettings.landsraad_schedule(profile)[1], "240")

    def test_injected_defaults_and_old_offsets_do_not_override_native_timers(self):
        data = "(m_LandsraadCycleDurationInSeconds=604800,m_VotingPeriodStartBeforeCoriolisCycleInSec=118800)"
        profile = usersettings.parse_profile_text(f"[Global:{usersettings.LANDSRAAD_SETTINGS_SECTION}]\nData={data}\n")
        self.assertEqual(usersettings.profile_global_values(profile)["landsraad_follow_coriolis"], "True")
        self.assertIsNone(usersettings.landsraad_schedule(profile)[1])
        saved = Path(self._tmpdir.name) / "Saved"
        path = saved / "Config/LinuxServer/ServerCustomSettings.ini"
        path.parent.mkdir(parents=True)
        path.write_text("[/Script/DuneSandbox.UserServerCustomSettings]\nm_LandsraadCycleDurationInHoursDedicatedServer=264\nKeepMe=Yes\n")
        usersettings.write_server_custom_settings(saved, profile, "Overmap")
        self.assertIn("m_LandsraadCycleDurationInHoursDedicatedServer=264", path.read_text())
        self.assertIn("KeepMe=Yes", path.read_text())
        data = "(m_LandsraadCycleDurationInSeconds=864000,m_VotingPeriodStartBeforeCoriolisCycleInSec=122400,m_LandsraadVotingPeriodDurationInSec=900)"
        clean, hours = usersettings.native_landsraad_data(data, "264")
        self.assertEqual(hours, "264")
        self.assertEqual(clean, "(m_LandsraadVotingPeriodDurationInSec=900)")

    def test_invalid_schedule_is_rejected_before_saving(self):
        for changes in ({"landsraad_cycle_duration_seconds": "604801"},
                        {"landsraad_cycle_duration_seconds": "864000", "landsraad_follow_coriolis": "True"},
                        {"landsraad_cycle_duration_seconds": "172800", "landsraad_voting_period_seconds": "172500"}):
            with self.assertRaises(SystemExit):
                usersettings.bulk_save("global", "", "", _encode_bulk_save_payload(changes))
        self.assertFalse(usersettings.PROFILE_PATH.exists())

    def test_abandon_cooldown_bulk_save_targets_native_struct_and_survives_reload(self):
        marker = usersettings.LANDSRAAD_RESTART_MARKER_PATH
        usersettings.LANDSRAAD_RESTART_MARKER_PATH = Path(self._tmpdir.name) / "restart-required"
        try:
            usersettings.bulk_save("global", "", "", _encode_bulk_save_payload({"landsraad_contract_abandon_cooldown_seconds": "1"}))
            profile = usersettings.read_profile()
            self.assertEqual(usersettings.profile_global_values(profile)["landsraad_contract_abandon_cooldown_seconds"], "1")
            self.assertTrue(usersettings.LANDSRAAD_RESTART_MARKER_PATH.exists())
            for map_name in ("Survival_1", "DeepDesert_1", "Arrakeen"):
                lines = usersettings.compiled_usergame_ini(profile, map_name).splitlines()
                dedicated = [line for line in lines if line.startswith("DedicatedServerData=")]
                self.assertEqual(len(dedicated), 1)
                self.assertIn("m_LandsraadContractsAbandonCooldownSeconds=1,", dedicated[0])
                self.assertFalse(any(line.startswith("Data=") for line in lines))
        finally:
            usersettings.LANDSRAAD_RESTART_MARKER_PATH = marker

    def test_native_advanced_struct_is_edited_without_replacing_other_members(self):
        native = self.native_data()
        profile = usersettings.parse_profile_text(f"[Global:{usersettings.LANDSRAAD_SETTINGS_SECTION}]\nDedicatedServerData={native}\nData=(m_LandsraadContractsAbandonCooldownSeconds=99)\n")
        self.assertEqual(usersettings.profile_global_values(profile)["landsraad_contract_abandon_cooldown_seconds"], "3600")
        usersettings.set_profile_field(profile, "global", "", "", "landsraad_contract_abandon_cooldown_seconds", "1")
        result = usersettings.landsraad_data_override(profile, "global")
        expected = usersettings.unreal_struct_values(native)
        expected["m_LandsraadContractsAbandonCooldownSeconds"] = "1"
        self.assertEqual(usersettings.unreal_struct_values(result), expected)
        self.assertIsNone(usersettings.profile_get_key(profile, "global", usersettings.LANDSRAAD_SETTINGS_SECTION, "Data"))

    def test_legacy_console_struct_keeps_custom_members_and_compiles_under_native_key(self):
        legacy = '(m_LandsraadContractsAbandonCooldownSeconds=7,FutureMember=(Path="custom,a",Values=(1,2)),m_TaskGoalAmount=12345)'
        profile = usersettings.parse_profile_text(f"[Global:{usersettings.LANDSRAAD_SETTINGS_SECTION}]\nData={legacy}\n[Global:Other.Settings]\nData=keep\n")
        self.assertEqual(usersettings.profile_global_values(profile)["landsraad_contract_abandon_cooldown_seconds"], "7")
        rendered = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        self.assertIn(f"DedicatedServerData={legacy}", rendered)
        self.assertIn("[Other.Settings]\nData=keep", rendered)
        usersettings.set_profile_field(profile, "global", "", "", "landsraad_contract_abandon_cooldown_seconds", "1")
        actual = usersettings.unreal_struct_values(usersettings.landsraad_data_override(profile, "global"))
        expected = usersettings.unreal_struct_values(legacy)
        expected["m_LandsraadContractsAbandonCooldownSeconds"] = "1"
        self.assertEqual(actual, expected)

    def test_new_override_and_display_defaults_match_packaged_dedicated_settings(self):
        expected = usersettings.unreal_struct_values(self.native_data())
        values = usersettings.profile_global_values(usersettings.empty_profile())
        for field_id, (member, _default, *_rest) in usersettings.LANDSRAAD_DATA_FIELDS.items():
            if member in expected:
                self.assertEqual(values[field_id], expected[member], field_id)
        profile = usersettings.empty_profile()
        usersettings.set_profile_field(profile, "global", "", "", "landsraad_contract_abandon_cooldown_seconds", "1")
        actual = usersettings.unreal_struct_values(usersettings.landsraad_data_override(profile, "global"))
        expected["m_LandsraadContractsAbandonCooldownSeconds"] = "1"
        for member, value in expected.items():
            self.assertEqual(actual[member], value, member)
        self.assertNotIn("DedicatedServerData=", usersettings.compiled_usergame_ini(usersettings.empty_profile(), MAP_NAME))

    def test_more_specific_native_override_wins_over_legacy_global_struct(self):
        profile = usersettings.parse_profile_text(f"[Global:{usersettings.LANDSRAAD_SETTINGS_SECTION}]\nData=(m_LandsraadContractsAbandonCooldownSeconds=7)\n[Map:{MAP_NAME}:{usersettings.LANDSRAAD_SETTINGS_SECTION}]\nDedicatedServerData=(m_LandsraadContractsAbandonCooldownSeconds=3)\n")
        rendered = usersettings.compiled_usergame_ini(profile, MAP_NAME)
        self.assertEqual(rendered.count("DedicatedServerData="), 1)
        self.assertIn("DedicatedServerData=(m_LandsraadContractsAbandonCooldownSeconds=3)", rendered)


class StakingExtensionArrayTests(ProfilePathTestCase):
    """Staking timers are ten-element native arrays, exposed as one safe scalar."""

    FIELD_ID = "staking_unit_extension_default_times"
    KEY = "m_StakingUnitExtensionDefaultTimes"

    def assert_complete_array(self, rendered: str, value: str):
        lines = rendered.splitlines()
        self.assertEqual(lines.count(f"!{self.KEY}=ClearArray"), 1)
        self.assertEqual(lines.count(f".{self.KEY}={value}"), usersettings.STAKING_EXTENSION_ARRAY_LENGTH)
        self.assertFalse(any(line.startswith((f"{self.KEY}=", f"+{self.KEY}=", f"-{self.KEY}=")) for line in lines))

    def test_blank_value_preserves_funcom_packaged_defaults(self):
        rendered = usersettings.compiled_usergame_ini(usersettings.empty_profile(), MAP_NAME)
        self.assertNotIn(self.KEY, rendered)

    def test_scalar_is_compiled_as_a_complete_duplicate_preserving_array(self):
        profile = usersettings.empty_profile()
        usersettings.set_profile_field(profile, "global", "", "", self.FIELD_ID, "2")
        self.assert_complete_array(usersettings.compiled_usergame_ini(profile, MAP_NAME), "2.000000")
        self.assertNotIn(self.KEY, usersettings.client_game_ini(profile, MAP_NAME))

    def test_map_and_partition_precedence_selects_one_complete_array(self):
        profile = usersettings.empty_profile()
        usersettings.set_profile_field(profile, "global", "", "", self.FIELD_ID, "2")
        usersettings.set_profile_field(profile, "map", MAP_NAME, "", self.FIELD_ID, "3")
        usersettings.set_profile_field(profile, "partition", MAP_NAME, PARTITION_ID, self.FIELD_ID, "4")
        self.assert_complete_array(usersettings.compiled_usergame_ini(profile, MAP_NAME), "3.000000")
        self.assert_complete_array(usersettings.compiled_usergame_ini(profile, MAP_NAME, PARTITION_ID), "4.000000")
        self.assert_complete_array(usersettings.compiled_usergame_ini(profile, MAP_NAME, OTHER_PARTITION_ID), "3.000000")

    def test_saving_cleans_legacy_array_fragments(self):
        profile = usersettings.parse_profile_text(
            f"[Global:{usersettings.BUILDING_SETTINGS_SECTION}]\n"
            f"{self.KEY}=1\n-{self.KEY}=60.000000\n.{self.KEY}=120.000000\n"
        )
        usersettings.set_profile_field(profile, "global", "", "", self.FIELD_ID, "2")
        self.assertEqual(profile["sections"][0]["lines"], [f"{self.KEY}=2.000000"])
        self.assert_complete_array(usersettings.compiled_usergame_ini(profile, MAP_NAME), "2.000000")

    def test_invalid_or_dangerously_extreme_values_are_rejected(self):
        for value in ("0", "nan", "604801"):
            with self.subTest(value=value), self.assertRaises(SystemExit):
                usersettings.normalize_staking_extension_seconds(value)

    def test_reported_advanced_override_rebuilds_both_ten_level_arrays(self):
        lines = [f"[Global:{usersettings.BUILDING_SETTINGS_SECTION}]"]
        for key in usersettings.STAKING_EXTENSION_FIELDS.values():
            lines.append(f"{key}=1")
            lines.extend(f"-{key}={60 * 2 ** level:.6f}" for level in range(10))
        profile = usersettings.parse_profile_text("\n".join(lines))
        rendered = usersettings.compiled_usergame_ini(profile, MAP_NAME).splitlines()
        for key in usersettings.STAKING_EXTENSION_FIELDS.values():
            self.assertEqual(rendered.count(f"!{key}=ClearArray"), 1)
            self.assertEqual(rendered.count(f".{key}=1.000000"), 10)
            self.assertFalse(any(line.startswith((f"-{key}=", f"{key}=", f"+{key}=")) for line in rendered))

    def test_clearing_override_restores_inherited_array_and_exposes_clear_controls(self):
        profile = usersettings.empty_profile()
        usersettings.set_profile_field(profile, "global", "", "", self.FIELD_ID, "1")
        usersettings.set_profile_field(profile, "map", MAP_NAME, "", self.FIELD_ID, "3")
        usersettings.set_profile_field(profile, "map", MAP_NAME, "", self.FIELD_ID, "")
        self.assert_complete_array(usersettings.compiled_usergame_ini(profile, MAP_NAME), "1.000000")
        usersettings.set_profile_field(profile, "global", "", "", self.FIELD_ID, "")
        self.assertNotIn(self.KEY, usersettings.compiled_usergame_ini(profile, MAP_NAME))
        output = io.StringIO()
        with redirect_stdout(output):
            usersettings.metadata()
        schema = json.loads(output.getvalue())
        for scope in ("game", "partition"):
            fields = {row["id"]: row for row in schema[scope]}
            for field_id in usersettings.STAKING_EXTENSION_FIELDS:
                field = fields[field_id]
                self.assertIn("Cooldown (Seconds)", field["label"])
                self.assertTrue(field["allowEmpty"])
                self.assertEqual((field["minimum"], field["maximum"]), (0.1, 604800))


class EngineFieldOverridePrecedenceTests(ProfilePathTestCase):
    """UserEngine.ini's Global -> Map -> Partition chain (internally
    Engine -> MapEngine -> PartitionEngine; the Advanced tab displays these
    with the same Global/Map/Partition words UserGame uses, see
    ENGINE_HEADER_DISPLAY_NAMES, but the underlying merge functions below are
    keyed by the internal names)."""

    FIELD_ID = "mining_output_multiplier"

    def _spec(self):
        return usersettings.ENGINE_FIELDS[self.FIELD_ID]

    def test_unset_field_falls_through_to_schema_default_at_every_tier(self):
        _section, _key, default = self._spec()
        profile = usersettings.empty_profile()
        self.assertEqual(usersettings.profile_engine_values(profile)[self.FIELD_ID], default)
        self.assertEqual(usersettings.profile_map_engine_values(profile, MAP_NAME)[self.FIELD_ID], default)
        self.assertEqual(usersettings.profile_partition_engine_values(profile, MAP_NAME, PARTITION_ID)[self.FIELD_ID], default)

    def test_map_overrides_global_but_not_a_different_map(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "engine", section, key, "2.0")
        self.assertEqual(usersettings.profile_map_engine_values(profile, MAP_NAME)[self.FIELD_ID], "2.0")

        usersettings.profile_set_key(profile, "map_engine", section, key, "3.0", MAP_NAME)
        self.assertEqual(usersettings.profile_map_engine_values(profile, MAP_NAME)[self.FIELD_ID], "3.0")
        self.assertEqual(usersettings.profile_map_engine_values(profile, "Survival_2")[self.FIELD_ID], "2.0")
        self.assertEqual(usersettings.profile_engine_values(profile)[self.FIELD_ID], "2.0")

    def test_partition_overrides_map_but_not_a_sibling_partition(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "engine", section, key, "2.0")
        usersettings.profile_set_key(profile, "map_engine", section, key, "3.0", MAP_NAME)

        self.assertEqual(usersettings.profile_partition_engine_values(profile, MAP_NAME, PARTITION_ID)[self.FIELD_ID], "3.0")
        self.assertEqual(usersettings.profile_partition_engine_values(profile, MAP_NAME, OTHER_PARTITION_ID)[self.FIELD_ID], "3.0")

        usersettings.profile_set_key(profile, "partition_engine", section, key, "4.0", MAP_NAME, PARTITION_ID)
        self.assertEqual(usersettings.profile_partition_engine_values(profile, MAP_NAME, PARTITION_ID)[self.FIELD_ID], "4.0")
        self.assertEqual(usersettings.profile_partition_engine_values(profile, MAP_NAME, OTHER_PARTITION_ID)[self.FIELD_ID], "3.0")
        self.assertEqual(usersettings.profile_map_engine_values(profile, MAP_NAME)[self.FIELD_ID], "3.0")

    def test_compiled_ini_reflects_the_winning_tier_at_each_level(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "engine", section, key, "2.0")
        usersettings.profile_set_key(profile, "map_engine", section, key, "3.0", MAP_NAME)
        usersettings.profile_set_key(profile, "partition_engine", section, key, "4.0", MAP_NAME, PARTITION_ID)

        compiled_global = usersettings.compiled_userengine_ini(profile)
        self.assertIn(f"{key}=2.0", compiled_global)

        compiled_map_only = usersettings.compiled_userengine_ini(profile, MAP_NAME)
        self.assertIn(f"{key}=3.0", compiled_map_only)
        self.assertNotIn(f"{key}=2.0", compiled_map_only)
        self.assertNotIn(f"{key}=4.0", compiled_map_only)

        compiled_partition = usersettings.compiled_userengine_ini(profile, MAP_NAME, PARTITION_ID)
        self.assertIn(f"{key}=4.0", compiled_partition)
        self.assertNotIn(f"{key}=3.0", compiled_partition)

        compiled_sibling_partition = usersettings.compiled_userengine_ini(profile, MAP_NAME, OTHER_PARTITION_ID)
        self.assertIn(f"{key}=3.0", compiled_sibling_partition)
        self.assertNotIn(f"{key}=4.0", compiled_sibling_partition)

    def test_precedence_survives_a_real_save_and_reload_round_trip(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "engine", section, key, "2.0")
        usersettings.profile_set_key(profile, "map_engine", section, key, "3.0", MAP_NAME)
        usersettings.profile_set_key(profile, "partition_engine", section, key, "4.0", MAP_NAME, PARTITION_ID)
        usersettings.write_profile(profile)

        reloaded = usersettings.read_profile()
        self.assertEqual(usersettings.profile_engine_values(reloaded)[self.FIELD_ID], "2.0")
        self.assertEqual(usersettings.profile_map_engine_values(reloaded, MAP_NAME)[self.FIELD_ID], "3.0")
        self.assertEqual(usersettings.profile_partition_engine_values(reloaded, MAP_NAME, PARTITION_ID)[self.FIELD_ID], "4.0")


class PartitionEngineValuesManyCommandTests(ProfilePathTestCase):
    """`partition-engine-values-many` backs both sietches.sh's display-name
    resolution (dimensions()/runtime_args()) and the console API's
    resolvePartitionDisplayNamesFromRuntime -- one profile read resolving
    server_display_name (Bgd.ServerDisplayName) for several partitions at
    once. It must apply the exact same partition -> map -> global precedence
    as the singular partition-engine-values command, not a simplified or
    stale copy of it."""

    FIELD_ID = "server_display_name"

    def _spec(self):
        return usersettings.ENGINE_FIELDS[self.FIELD_ID]

    def _run_command(self, map_name, partition_ids):
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            usersettings.partition_engine_values_many_command(map_name, partition_ids)
        return json.loads(buffer.getvalue())

    def test_resolves_distinct_partitions_in_one_call(self):
        # server_display_name is deliberately excluded from SCOPED_ENGINE_FIELDS
        # (see usersettings.py:516-519), so unlike most engine fields it has no
        # per-map override tier -- only global (every Sietch in the battlegroup)
        # and per-partition (the battlegroup editor / "sietches set-display"),
        # matching the UserEngine.ini comment ("Set the name of every Sietch in
        # the battlegroup ... use the battlegroup editor instead" for per-Sietch
        # names). This asserts partition vs. global, not partition vs. map.
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "engine", section, key, "Battlegroup Wide Name")
        usersettings.profile_set_key(profile, "partition_engine", section, key, "Named Sietch", MAP_NAME, PARTITION_ID)
        usersettings.write_profile(profile)

        result = self._run_command(MAP_NAME, [PARTITION_ID, OTHER_PARTITION_ID])

        # The partition with its own override wins over the battlegroup-wide name...
        self.assertEqual(result[PARTITION_ID][self.FIELD_ID], "Named Sietch")
        # ...while its sibling, with no override of its own, still falls
        # through to the global name rather than coming back empty.
        self.assertEqual(result[OTHER_PARTITION_ID][self.FIELD_ID], "Battlegroup Wide Name")

    def test_matches_the_singular_command_for_the_same_partition(self):
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "engine", section, key, "Global Name")
        usersettings.profile_set_key(profile, "partition_engine", section, key, "Partition Name", MAP_NAME, PARTITION_ID)
        usersettings.write_profile(profile)

        result = self._run_command(MAP_NAME, [PARTITION_ID, OTHER_PARTITION_ID])
        reloaded = usersettings.read_profile()

        self.assertEqual(
            result[PARTITION_ID][self.FIELD_ID],
            usersettings.profile_partition_engine_values(reloaded, MAP_NAME, PARTITION_ID)[self.FIELD_ID],
        )
        self.assertEqual(
            result[OTHER_PARTITION_ID][self.FIELD_ID],
            usersettings.profile_partition_engine_values(reloaded, MAP_NAME, OTHER_PARTITION_ID)[self.FIELD_ID],
        )
        # Sanity: the sibling with no partition override actually fell through
        # to the global name, so this isn't trivially true for both sides.
        self.assertEqual(result[OTHER_PARTITION_ID][self.FIELD_ID], "Global Name")

    def test_a_name_set_via_sietches_set_display_is_visible_in_bulk(self):
        # `sietches set-display` writes into this exact field via
        # `usersettings.py partition-engine-set ... server_display_name`
        # (see runtime/scripts/sietches.sh) -- simulate that write directly
        # through the same profile API rather than shelling out.
        section, key, _default = self._spec()
        profile = usersettings.empty_profile()
        usersettings.profile_set_key(profile, "partition_engine", section, key, "The Kulon Show", MAP_NAME, PARTITION_ID)
        usersettings.write_profile(profile)

        result = self._run_command(MAP_NAME, [PARTITION_ID])
        self.assertEqual(result[PARTITION_ID][self.FIELD_ID], "The Kulon Show")


class ProfileBlankLineHygieneTests(ProfilePathTestCase):
    """Blank lines inside a profile block must never accumulate.

    parse_profile_text() attributes the blank line separating a block from the
    next one to that block's own lines. profile_set_key() used to append new
    keys after it, so serialize_profile() wrote a fresh separator and the old
    one stayed trapped inside the block; profile_remove_key() then dropped only
    the key line, leaving the blank behind. Every add/remove cycle on an array
    entry (the PvP/PvE partition selectors, the Deep Desert matchmaker
    override) therefore grew its block by one permanent blank line, and those
    orphans rode through append_profile_unknown_lines() into the deployed INI.
    """

    PVP_SECTION = "/Script/DuneSandbox.PvpPveSettings"
    STORM_SECTION = "/Script/DuneSandbox.SandStormConfig"

    def _save_global(self, values: dict) -> None:
        usersettings.bulk_save("global", MAP_NAME, "", _encode_bulk_save_payload(values))

    def _block_lines(self, scope: str, section: str) -> list[str]:
        """A block's lines with any trailing blank dropped.

        Reading back from disk re-attributes the separator blank before the next
        [Header] to this block, so one trailing blank is normal parse output
        rather than accumulation -- write_profile() strips it again on the next
        write. Accumulation shows up as blanks *between* content lines, which is
        what these assertions pin down.
        """
        block = usersettings.find_profile_section(usersettings.read_profile(), scope, section)
        lines = list(block["lines"]) if block else []
        while lines and not lines[-1].strip():
            lines.pop()
        return lines

    def _global_block_lines(self, section: str) -> list[str]:
        return self._block_lines("global", section)

    def test_appending_a_key_does_not_trap_the_block_separator_blank(self):
        # A block that sorts AFTER this one is what gives it a trailing separator
        # to trip over -- the last block in the file has nothing to trap. Save it
        # first so the separator is already there by the second write.
        self._save_global({"outlaw_criminal_score": "9"})
        self._save_global({"sandstorm_damage_frames_per_overlap_interval": "16"})
        self._save_global({"sandstorm_auto_spawn_enabled": "False"})

        self.assertEqual(self._global_block_lines(self.STORM_SECTION), [
            "m_DamageFramesPerOverlapInterval=16",
            "m_bAutoSpawnEnabled=False",
        ])

    def test_repeated_array_add_and_remove_does_not_grow_the_block(self):
        self._save_global({"guild_creation_cost": "500"})
        self._save_global({"sandstorm_auto_spawn_enabled": "False"})
        self._save_global({"global_pvp_enabled_partition_add": "60"})
        settled = self._global_block_lines(self.PVP_SECTION)

        for _ in range(6):
            self._save_global({"global_pvp_enabled_partition_add": "8"})
            self._save_global({"global_pvp_enabled_partition_remove": "8"})
            # Back to exactly the pre-cycle content, not that content plus a blank.
            self.assertEqual(self._global_block_lines(self.PVP_SECTION), settled)

        self._save_global({"global_pvp_enabled_partition_add": "8"})
        self.assertEqual(self._global_block_lines(self.PVP_SECTION), [
            "+m_PvpEnabledPartitions=60",
            "+m_PvpEnabledPartitions=8",
        ])

    def test_orphan_blank_runs_from_older_releases_are_collapsed_on_write(self):
        # What profiles written before the fix actually look like on disk.
        usersettings.write_profile_text("\n".join([
            "; UserGame.ini managed by Docker.",
            "",
            f"[Global:{self.PVP_SECTION}]",
            "",
            "",
            "+m_PvpEnabledPartitions=60",
            "",
            "",
            "",
            "+m_PvpEnabledPartitions=8",
            "",
            "",
            f"[Global:{self.STORM_SECTION}]",
            "m_bAutoSpawnEnabled=False",
            "",
        ]) + "\n")

        usersettings.write_profile(usersettings.read_profile())

        # The run collapses to the single blank an admin could legitimately have
        # typed there -- normalize_profile_blank_lines() deliberately stops short
        # of removing that last one (see its docstring); what matters is that it
        # can no longer grow, which the add/remove test above covers.
        self.assertEqual(self._global_block_lines(self.PVP_SECTION), [
            "+m_PvpEnabledPartitions=60",
            "",
            "+m_PvpEnabledPartitions=8",
        ])
        self.assertEqual(self._global_block_lines(self.STORM_SECTION), ["m_bAutoSpawnEnabled=False"])
        # Values are untouched: only blank lines were ever removed.
        self.assertEqual(
            usersettings.profile_global_values(usersettings.read_profile())["sandstorm_auto_spawn_enabled"],
            "False",
        )

    def test_a_single_blank_between_comment_paragraphs_survives(self):
        # The UserEngine Advanced tab renders comment paragraphs separated by one
        # blank line; collapsing runs must not flatten that deliberate grouping.
        usersettings.write_profile_text("\n".join([
            "[Engine:ConsoleVariables]",
            "; Mining multipliers",
            "Dune.GlobalMiningOutputMultiplier=2.4",
            "",
            "; Durability damage multiplier for vehicles",
            "dw.VehicleDurabilityDamageMultiplier=0.5",
        ]) + "\n")

        usersettings.write_profile(usersettings.read_profile())

        block = usersettings.find_profile_section(usersettings.read_profile(), "engine", "ConsoleVariables")
        self.assertEqual(block["lines"], [
            "; Mining multipliers",
            "Dune.GlobalMiningOutputMultiplier=2.4",
            "",
            "; Durability damage multiplier for vehicles",
            "dw.VehicleDurabilityDamageMultiplier=0.5",
        ])


if __name__ == "__main__":
    unittest.main()
