"""Offline Windows process fixtures. No local inventory, connections or control calls."""
import importlib.util
import atexit
import json
import os
import sys
import tempfile
import types
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

root = Path(__file__).resolve().parents[3]
fixture_dir = tempfile.TemporaryDirectory(prefix='dafeiyu-services-')
atexit.register(fixture_dir.cleanup)
for name in ('LOCALAPPDATA', 'APPDATA', 'SystemRoot'):
    os.environ[name] = str(Path(fixture_dir.name) / name)
sys.modules['psutil'] = MagicMock()
loader = importlib.util.spec_from_file_location('managed_fixture', root / 'scripts/windows-services.py')
svc = importlib.util.module_from_spec(loader)
sys.modules[loader.name] = svc
loader.loader.exec_module(svc)


def proc(pid, parent, exe, args, cwd, born=None):
    return svc.Proc(pid, parent, born or float(pid), svc.norm(exe), tuple(args), svc.norm(cwd))


class Services(unittest.TestCase):
    def test_shared_parent_inventory_refreshes_and_new_process_uses_current_parent(self):
        def process(pid, born):
            p = MagicMock(pid=pid, info={'name': 'python.exe'})
            p.username.return_value = 'owner'
            p.create_time.return_value = born
            p.ppid.return_value = 88
            p.exe.return_value = 'python.exe'
            p.cwd.return_value = 'work'
            return p
        old, new = process(11, 10), process(12, 30)
        with patch.object(svc, 'psutil') as ps, patch.object(svc.time, 'time', return_value=20):
            ps.Process.return_value.username.return_value = 'owner'
            ps.process_iter.return_value = [old, new]
            lookup = ps._psplatform.ppid_map
            lookup.side_effect = [{11: 1, 12: 2}, {11: 3}]
            for parent in (1, 3):
                self.assertEqual([p.ppid for p in svc.processes()], [parent, 88])
            self.assertEqual(lookup.call_count, 2)
            old.ppid.assert_not_called()
            ps._psplatform = None
            self.assertEqual([p.ppid for p in svc.processes()], [88, 88])

    def test_logon_tasks_independent_missing_never_ran_and_local_clock(self):
        folder, task = MagicMock(), MagicMock()
        task.Enabled = False
        task.Definition.Triggers.Item.return_value.Delay = 'PT5M'
        task.LastRunTime = datetime(1899, 12, 30)
        folder.GetTask.side_effect = [LookupError(), task]
        self.assertEqual(svc.logon_status(folder, LookupError), dict(autostartEnabled=None, recheck=dict(
            enabled=False, delay_minutes=5, last_run_at=None, last_result=None)))
        folder.GetTask.side_effect = [task, LookupError()]
        self.assertEqual(svc.logon_status(folder, LookupError), dict(autostartEnabled=False, recheck=None))
        local = datetime(2026, 12, 22, 2, 57, 26)
        task.LastRunTime = local.replace(tzinfo=timezone.utc)
        task.LastTaskResult = 0
        task.Definition.Triggers.Item.return_value.Delay = 'PT1H30S'
        folder.GetTask.side_effect = [task, task]
        self.assertEqual(svc.logon_status(folder, LookupError)['recheck'], dict(
            enabled=False, delay_minutes=60.5, last_result=0,
            last_run_at=local.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')))

    def test_onebot_needs_both_owned_connections(self):
        spec = self.specs['qq_onebot']
        group = {20: proc(20, 1, spec.exe, spec.args, spec.cwd)}
        def link(port, pid=20):
            return types.SimpleNamespace(pid=pid, status='ESTABLISHED',
                                         raddr=types.SimpleNamespace(port=port, ip='127.0.0.1'))
        for present, absent in [(6200, 6201), (6201, 6200)]:
            result = svc.probe('qq_onebot', spec, group, [link(present), link(absent, 21)])
            self.assertFalse(result['running'])
            self.assertEqual((result['status'], result['pid']), ('starting', 20))
            self.assertIn(str(absent) + ' 未连接', result['detail'])
            self.assertEqual(result['qq_ports'], {'main': present == 6201, 'receiver': present == 6200})
        self.assertTrue(svc.probe('qq_onebot', spec, group, [link(6200), link(6201)])['running'])

    def test_main_port_conflict_prevents_astrbot_launch(self):
        spec = self.specs['astrbot']
        foreign = types.SimpleNamespace(pid=99, status='LISTEN', laddr=types.SimpleNamespace(port=6201))
        result = svc.probe('astrbot', spec, {}, [foreign])
        self.assertEqual(result['status'], 'failed')
        self.assertIn('6201', result['detail'])

    def setUp(self):
        self.specs = svc.manifest()
        bases = patch.object(svc, 'base_python', return_value='')
        bases.start()
        self.addCleanup(bases.stop)

    def test_wechat_excludes_client_capture_mismatched_venv_cwd_and_recycled_parent(self):
        spec = self.specs['wechat']
        base = str(svc.ROOT / 'base/python.exe')
        rows = [proc(10, 1, spec.exe, spec.args, spec.cwd), proc(11, 10, base, spec.args, spec.cwd),
                proc(12, 1, 'Weixin.exe', spec.args, spec.cwd), proc(13, 1, spec.exe, [*spec.args, '--capture'], spec.cwd),
                proc(14, 10, base, spec.args, spec.cwd, born=3.0), proc(15, 1, spec.exe, spec.args, svc.ROOT / 'foreign'),
                proc(16, 1, base, spec.args, spec.cwd), proc(17, 1, spec.exe, [*spec.args, 'extra'], spec.cwd),
                proc(18, 1, spec.exe, spec.args[3:], svc.ROOT)]
        with patch.object(svc, 'base_python', return_value=svc.norm(base)):
            self.assertEqual(set(svc.owned('wechat', spec, rows)), {10, 11, 18})

    def test_wrappers_and_other_qq_installation(self):
        spec = self.specs['astrbot']
        args = [str(spec.exe), 'run']
        rows = [proc(20, 1, spec.exe, ['run'], 'TEMP'), proc(21, 20, spec.python, args, spec.cwd),
                proc(30, 1, spec.exe, ['run'], 'TEMP'), proc(31, 30, spec.python, args, 'another-instance')]
        self.assertEqual(set(svc.owned('astrbot', spec, rows)), {20, 21})
        spec.cwd.mkdir(parents=True, exist_ok=True)
        (spec.cwd / 'astrbot.launch.json').write_text(json.dumps({'pid': 20, 'born': 20}), encoding='utf-8')
        self.assertEqual(set(svc.owned('astrbot', spec, [rows[0], rows[2]])), {20})
        self.assertFalse(svc.owned('astrbot', spec, [proc(20, 1, spec.exe, ['run'], 'TEMP', born=50)]))
        spec = self.specs['qq_onebot']
        rows = [proc(20, 1, spec.exe, ['index.mjs'], spec.cwd),
                proc(21, 20, spec.exe, [str(spec.cwd / 'index.mjs')], spec.cwd),
                proc(22, 21, spec.cwd / 'QQ.exe', [], spec.cwd),
                proc(23, 1, spec.exe, ['index.mjs'], svc.ROOT)]
        self.assertEqual(set(svc.owned('qq_onebot', spec, rows)), {20, 21})

    def test_hindsight_check_and_foreign_port(self):
        spec = self.specs['hindsight']
        rows = [proc(31, 1, spec.exe, spec.args, spec.cwd), proc(32, 1, spec.exe, [*spec.args, '--check'], spec.cwd)]
        group = svc.owned('hindsight', spec, rows)
        self.assertEqual(set(group), {31})
        foreign_listener = types.SimpleNamespace(status='LISTEN', laddr=types.SimpleNamespace(port=spec.port), pid=90)
        self.assertEqual(svc.probe('hindsight', spec, group, [foreign_listener])['status'], 'failed')

    def test_wechat_heartbeat_correlates_pid_and_age(self):
        with tempfile.TemporaryDirectory() as folder:
            spec = self.specs['wechat']
            spec.args = [*spec.args[:-1], str(Path(folder) / 'config.json')]
            group = {40: proc(40, 1, spec.exe, spec.args, spec.cwd)}
            beat = Path(folder) / 'config.status.json'
            beat.write_text(json.dumps(dict(pid=41, status='waiting')), encoding='utf8')
            self.assertFalse(svc.probe('wechat', spec, group, [])['running'])
            beat.write_text(json.dumps(dict(pid=40, status='waiting')), encoding='utf8')
            self.assertTrue(svc.probe('wechat', spec, group, [])['running'])
            os.utime(beat, (1000, 1000))
            result = svc.probe('wechat', spec, group, [])
            self.assertEqual((result['status'], result['pid']), ('starting', 40))

    def test_orphan_or_different_venv_blocks_duplicate(self):
        spec = self.specs['wechat']
        rows = [proc(15, 1, 'foreign.exe', spec.args, spec.cwd)]
        with patch.object(svc, 'processes', return_value=rows), patch.object(svc.psutil, 'net_connections', return_value=[]):
            groups, result = svc.snapshot({'wechat': spec})
            self.assertFalse(groups['wechat'])
            self.assertEqual(result['wechat']['status'], 'failed')

    def test_unknown_id_and_extra_argument_never_reach_process_layer(self):
        for args in (['stop', 'gateway'], ['start', 'Weixin.exe'], ['stop', 'wechat', 'any-path']):
            with self.assertRaises(ValueError):
                svc.main(args)

    def test_force_only_remaining_pinned_process_after_grace(self):
        api, ev, con = MagicMock(), MagicMock(), MagicMock()
        ev.WAIT_TIMEOUT = 258
        handles = {40: MagicMock(), 41: MagicMock()}
        api.OpenProcess.side_effect = lambda _, __, pid: handles[pid]
        ev.WaitForSingleObject.side_effect = lambda handle, delay: 258 if handle is handles[40] else 0
        spec = self.specs['wechat']
        rows = [proc(40, 1, spec.exe, spec.args, spec.cwd), proc(41, 40, spec.exe, spec.args, spec.cwd)]
        group = {r.pid: r for r in rows}
        with patch.dict(sys.modules, win32api=api, win32event=ev, win32con=con), \
                patch.object(svc, 'processes', return_value=rows), patch.object(svc, 'request_exit') as graceful:
            svc.stop_owned('wechat', spec, group)
        graceful.assert_called_once_with(group)
        api.TerminateProcess.assert_called_once_with(handles[40], 1)
        for handle in handles.values():
            handle.Close.assert_called_once()

    def test_reused_pid_no_signal(self):
        api = MagicMock()
        spec = self.specs['wechat']
        first = proc(40, 1, spec.exe, spec.args, spec.cwd, born=30)
        second = proc(40, 1, spec.exe, spec.args, spec.cwd, born=60)
        with patch.dict(sys.modules, win32api=api, win32con=MagicMock()), \
                patch.object(svc, 'processes', return_value=[second]), patch.object(svc, 'request_exit') as graceful:
            with self.assertRaises(RuntimeError):
                svc.stop_owned('wechat', spec, {40: first})
        graceful.assert_not_called()
        api.TerminateProcess.assert_not_called()

    def test_cleanup_after_api_exit_and_mutex_recheck(self):
        ev = MagicMock()
        ev.WaitForSingleObject.return_value = ev.WAIT_OBJECT_0
        spec = self.specs['hindsight']
        def snapshot_locked(specs):
            self.assertEqual(list(specs), ['hindsight'])
            self.assertGreater(ev.WaitForSingleObject.call_count, ev.ReleaseMutex.call_count)
            return {'hindsight': {}}, {'hindsight': {'status': 'stopped', 'cleanup_pending': True}}
        with patch.dict(sys.modules, win32event=ev), patch.object(svc, 'snapshot', side_effect=snapshot_locked), \
                patch.object(svc, 'processes', return_value=[]), patch.object(svc, 'hindsight_db_pending', return_value=True), \
                patch.object(svc, 'maintenance') as maintenance, patch.object(svc, 'launch') as launch:
            with patch.object(svc, 'logon_id', return_value='session'):
                svc.main(['stop', 'hindsight'])
            maintenance.assert_called_once_with(spec, '--stop-db', 9)
            launch.assert_not_called()
        ev.ReleaseMutex.assert_called_once()


if __name__ == '__main__':
    unittest.main()
