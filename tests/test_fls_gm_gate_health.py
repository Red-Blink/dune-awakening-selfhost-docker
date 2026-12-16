import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    'gate_health', ROOT / 'patches/fls-gm-gate/check-dune-fls-gm-gate-health.py')
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)

OK_LINE = ('[FLS-GM-Gate] Source=offsets.conf | Build=auto:834ff7eeb118 (id=834ff7eeb118) | '
           'Hooks: TryElevate=OK, CanExec=OK, CanServerExec=1/1, CheatExec=OK, PowerCost=2/2, '
           'StaminaCost=4/4, AttrClamp=3/3, Helpers=9/9 | Structs: PrivComp=0xc70 FLS=0xa28 '
           'Cheats=0x1050 (base=0x63a6f39d3000)')
AUTO = '[FLS-GM-Gate] Running live auto-resolver for build_id=5084bf6342d8f15b (force=0)...'
UNSUPPORTED = ('[FLS-GM-Gate] Unsupported server build (build_id=5084bf6342d8f15b, base=0x1) - '
               'build guard skipped all hooks safely.')
LONG_AGO = 10_000


class EvaluateTests(unittest.TestCase):
    def state(self, lines, uptime=LONG_AGO):
        return health.evaluate_gate_lines(lines, uptime)

    def test_full_summary_is_ok(self):
        result = self.state(['[2026.12.16] LogInit: boot', OK_LINE,
                             '[FLS-GM-Gate] EXEC allowed=1 FLS=X priv=0xff cheats=1 cmd=god'])
        self.assertEqual(result['state'], 'OK')
        self.assertEqual(result['source'], 'offsets.conf')
        self.assertEqual(result['buildId'], '834ff7eeb118')
        self.assertEqual(result['hooks']['StaminaCost'], '4/4')

    def test_missing_output_is_pending_then_not_loaded(self):
        self.assertEqual(self.state([], uptime=30)['state'], 'PENDING')
        self.assertEqual(self.state([])['state'], 'NOT_LOADED')

    def test_missing_optional_hooks_are_degraded(self):
        line = OK_LINE.replace('PowerCost=2/2', 'PowerCost=0/2').replace('Helpers=9/9', 'Helpers=8/9')
        result = self.state([AUTO, line.replace('Source=offsets.conf', 'Source=auto-resolved')])
        self.assertEqual(result['state'], 'DEGRADED')
        self.assertIn('PowerCost', result['reason'])
        self.assertIn('Helpers', result['reason'])

    def test_missing_core_hook_fails(self):
        self.assertEqual(self.state([OK_LINE.replace('CheatExec=OK', 'CheatExec=SKIP')])['state'], 'FAILED')

    def test_unsupported_build(self):
        result = self.state([AUTO, '[FLS-GM-Gate] Auto-resolve failed: core vtable symbol missing.', UNSUPPORTED])
        self.assertEqual(result['state'], 'UNSUPPORTED')
        self.assertEqual(result['buildId'], '5084bf6342d8f15b')

    def test_tryelevate_mismatch_without_summary_fails(self):
        mismatch = '[FLS-GM-Gate] Build mismatch at slot 0x15e79790: got 0x1, expected 0x2. Skipped.'
        self.assertEqual(self.state([mismatch])['state'], 'FAILED')

    def test_only_the_start_up_block_is_rated(self):
        later = OK_LINE.replace('CheatExec=OK', 'CheatExec=SKIP')
        self.assertEqual(self.state([OK_LINE, later])['state'], 'OK')

    def test_server_exec_hook_on_one_vtable_is_enough_for_gm(self):
        result = self.state([OK_LINE.replace('CanServerExec=1/1', 'CanServerExec=0/1')])
        self.assertEqual(result['state'], 'DEGRADED')
        self.assertEqual(self.state([OK_LINE.replace('CanServerExec=1/1', 'CanServerExec=0/0')])['state'], 'FAILED')


class CacheTests(unittest.TestCase):
    CONF = ('# head\n[build:aaaa11112222]\nx=1\n\n'
            '# Auto-resolved by libdune_fls_gm_gate.so (Option C Hybrid)\n'
            '[build:bbbb33334444ffff]\ny=2\n[build:cccc]\nz=3\n')

    def test_drop_build_section_keeps_other_builds(self):
        text = health.without_build_section(self.CONF, 'bbbb33334444')
        self.assertNotIn('bbbb', text)
        self.assertNotIn('y=2', text)
        self.assertNotIn('Auto-resolved', text)
        self.assertIn('x=1', text)
        self.assertIn('z=3', text)
        self.assertIsNone(health.without_build_section(self.CONF, 'dddd'))

    def test_drop_build_section_rewrites_file_but_skips_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, 'offsets.conf')
            path.write_text(self.CONF)
            link = Path(directory, 'linked.conf')
            link.symlink_to(path)
            with patch.object(health, 'log'):
                health.drop_build_section(str(link), 'bbbb')
                self.assertIn('bbbb', path.read_text())
                health.drop_build_section(str(path), 'bbbb')
            self.assertNotIn('bbbb', path.read_text())
            self.assertFalse(path.is_symlink())


class RepairTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        runtime = Path(self.directory.name)
        (runtime / 'libdune_fls_gm_gate.so').write_bytes(b'so')
        self.run_server = runtime / 'run-server.sh'
        self.run_server.write_text("printf 'export LD_PRELOAD=/opt/dune-local/libdune_fls_gm_gate.so'\n")
        for target, value in (('RUNTIME', str(runtime)), ('PATCHES', str(runtime / 'none'))):
            patcher = patch.object(health, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.restarts = []
        self.saved = []
        for target, fake in (('restart_container', lambda name, why: self.restarts.append(name)),
                             ('save_state', lambda state: self.saved.append(len(self.restarts)))):
            patcher = patch.object(health, target, fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(self.directory.cleanup)

    def repair(self, state, source=None, uptime=LONG_AGO, memory=None):
        entry = {'uptimeSeconds': uptime}
        entry.update(state=state, source=source, buildId='834ff7eeb118')
        memory = {} if memory is None else memory
        with patch.object(health, 'purge_offset_cache') as purge:
            health.decide_and_repair('dune-server-survival-1', {'Image': 'sha256:1'}, entry, memory)
        return entry, purge, memory

    def test_not_loaded_restarts_once_per_run_server_version(self):
        memory = {}
        self.repair('NOT_LOADED', memory=memory)
        self.repair('NOT_LOADED', memory=memory)
        self.assertEqual(len(self.restarts), 1)
        self.run_server.write_text(self.run_server.read_text() + '# repaired\n')
        self.repair('NOT_LOADED', memory=memory)
        self.assertEqual(len(self.restarts), 2)

    def test_repair_is_saved_before_the_restart(self):
        self.repair('NOT_LOADED')
        self.assertEqual(self.saved, [0])

    def test_not_loaded_after_its_restart_points_at_the_loader_not_the_source(self):
        memory = {}
        self.repair('NOT_LOADED', memory=memory)
        entry, _, _ = self.repair('NOT_LOADED', memory=memory)
        self.assertTrue(entry['final'])
        self.assertIn('loader error', entry['nextStep'])

    def test_not_loaded_waits_for_the_guard_when_loader_line_is_missing(self):
        self.run_server.write_text("printf 'exec '\n")
        entry, _, _ = self.repair('NOT_LOADED')
        self.assertEqual(self.restarts, [])
        self.assertIn('loader line', entry['nextStep'])

    def test_young_server_is_not_restarted(self):
        self.repair('NOT_LOADED', uptime=30)
        self.assertEqual(self.restarts, [])

    def test_cached_offsets_are_dropped_once(self):
        memory = {}
        entry, purge, _ = self.repair('FAILED', source='offsets.conf', memory=memory)
        purge.assert_called_once()
        self.assertEqual(self.restarts, ['dune-server-survival-1'])
        entry, purge, _ = self.repair('FAILED', source='offsets.conf', memory=memory)
        purge.assert_not_called()
        self.assertTrue(entry['final'])

    def test_unsupported_build_is_reported_not_restarted(self):
        entry, purge, _ = self.repair('UNSUPPORTED')
        purge.assert_not_called()
        self.assertEqual(self.restarts, [])
        self.assertTrue(entry['final'])
        self.assertIn('gate source', entry['nextStep'])


class LoaderTests(unittest.TestCase):
    UPSTREAM = ("    {\n        printf '#!/bin/bash\\n'\n        printf 'exec '\n    } > x\n")

    def test_loader_line_goes_after_the_launch_shebang(self):
        fixed = health.with_loader_line(self.UPSTREAM)
        lines = fixed.splitlines()
        self.assertEqual(lines[1], "        printf '#!/bin/bash\\n'")
        self.assertIn('LD_PRELOAD=/opt/dune-local/libdune_fls_gm_gate.so', lines[2])
        self.assertTrue(lines[2].startswith("        printf 'if [ -f"))
        self.assertIsNone(health.with_loader_line("printf 'exec '\n"))

    def test_repair_loader_rewrites_once_and_keeps_mode(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, 'run-server.sh')
            path.write_text(self.UPSTREAM)
            path.chmod(0o755)
            with patch.object(health, 'log'), patch.object(os, 'fchown'):
                self.assertEqual(health.repair_loader(str(path)), 0)
                once = path.read_text()
                self.assertEqual(health.repair_loader(str(path)), 0)
            self.assertEqual(path.read_text(), once)
            self.assertEqual(once.count('libdune_fls_gm_gate.so'), 2)
            self.assertEqual(oct(path.stat().st_mode & 0o777), '0o755')

    def test_missing_anchor_is_logged_once_per_run_server_version(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, 'run-server.sh')
            path.write_text("printf 'exec '\n")
            with patch.object(health, 'STATE_DIR', directory), \
                    patch.object(health, 'LOADER_ERROR_MARKER', os.path.join(directory, 'marker')), \
                    patch.object(health, 'log') as log:
                self.assertEqual(health.repair_loader(str(path)), 1)
                self.assertEqual(health.repair_loader(str(path)), 1)
                self.assertEqual(log.call_count, 1)
                path.write_text("printf 'exec x'\n")
                health.repair_loader(str(path))
                self.assertEqual(log.call_count, 2)

    def test_upstream_run_server_matches_the_pr_after_repair(self):
        pr = (ROOT / 'runtime/container/run-server.sh').read_text()
        upstream = ''.join(l for l in pr.splitlines(keepends=True)
                           if 'libdune_fls_gm_gate' not in l and 'Optional FLS GM gate' not in l)
        repaired = health.with_loader_line(upstream)
        self.assertEqual([l for l in repaired.splitlines() if 'Optional FLS GM gate' not in l],
                         [l for l in pr.splitlines() if 'Optional FLS GM gate' not in l])


class FileTests(unittest.TestCase):
    def test_write_json_is_atomic_and_world_readable(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, 'sub', 'health.json')
            st = os.stat(directory)
            with patch.object(os, 'fchown') as fchown:
                health.write_json(path, {'overall': 'OK'})
            fchown.assert_called_once()
            self.assertEqual(oct(os.stat(path).st_mode & 0o777), '0o644')
            self.assertEqual(sorted(os.listdir(os.path.dirname(path))), ['health.json'])
            self.assertEqual(st.st_uid, os.stat(directory).st_uid)

    def test_timed_out_command_does_not_raise(self):
        result = health.run(['sleep', '5'], timeout=0.1)
        self.assertEqual(result.returncode, 124)

    def test_docker_time_with_nanoseconds(self):
        self.assertAlmostEqual(health.docker_time_epoch('2026-12-15T05:04:41.464989852Z') % 60, 41.464989852, 5)
        self.assertEqual(health.docker_time_epoch('2026-12-15T05:04:41Z') % 60, 41)


if __name__ == '__main__':
    unittest.main()
