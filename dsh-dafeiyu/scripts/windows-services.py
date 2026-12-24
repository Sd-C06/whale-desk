"""Inspect only the local Dafeiyu services. No command or path comes from the panel."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import timezone
from pathlib import Path

import psutil

IDS = ('astrbot', 'qq_onebot', 'wechat', 'phone_adapter', 'hindsight')
ROOT = Path(__file__).resolve().parents[2]
LOCAL = Path(os.environ['LOCALAPPDATA']) / 'Dafeiyu'
ASTR_PY = Path(os.environ['APPDATA']) / 'uv/tools/astrbot/Scripts/python.exe'


@dataclass
class Spec:
    exe: Path
    args: list
    cwd: Path
    required: tuple = ()
    port: int = 0
    python: Path | None = None


def manifest():
    astr = Path.home() / '.local/bin/astrbot.exe'
    qq = LOCAL / 'qq-astrbot'
    snow = Path(os.environ.get('DAFEIYU_SNOWLOMA_DIR') or r'D:\QQBot\SnowLuma')
    specs = {
        'astrbot': Spec(astr, ['run'], qq, (qq / 'data/cmd_config.json',
                       qq / 'data/plugins/astrbot_plugin_dafeiyu_qq/main.py',
                       qq / 'data/plugins/astrbot_plugin_dafeiyu_clawbot/main.py'), 6200, ASTR_PY),
        'qq_onebot': Spec(snow / 'node.exe', ['index.mjs'], snow, (snow / 'index.mjs',)),
    }
    for key, folder, script, port in [('wechat', 'wechat', 'collector.py', 0),
                                      ('phone_adapter', 'phone', 'server.py', 47325)]:
        work = Path(os.environ.get(f'DAFEIYU_{folder.upper()}_DIR') or LOCAL / folder)
        entry = ROOT / (folder + '-adapter') / script
        config = work / 'config.json'
        py = work / 'venv/Scripts/python.exe'
        specs[key] = Spec(py, ['-u', '-X', 'utf8', str(entry), str(config)], entry.parent,
                          (entry, config), port, py)
    py = Path(os.environ.get('DAFEIYU_HINDSIGHT_PYTHON') or r'E:\Hindsight\venv\Scripts\python.exe')
    script = ROOT / 'dsh-dafeiyu/scripts/hindsight-service.py'
    specs['hindsight'] = Spec(py, ['-u', '-X', 'utf8', str(script)], LOCAL / 'hindsight',
                              (script,), 18965, py)
    return specs


def norm(value):
    return os.path.normcase(os.path.normpath(value)) if value else ''


def base_python(py):
    if not py:
        return ''
    try:
        entries = dict(line.split(' = ', 1) for line in
                       (py.parents[1] / 'pyvenv.cfg').read_text(encoding='utf-8-sig').splitlines()
                       if ' = ' in line)
        return norm(entries.get('executable') or str(Path(entries['home']) / 'python.exe'))
    except (OSError, KeyError):
        return ''


@dataclass(frozen=True)
class Proc:
    pid: int
    ppid: int
    born: float
    exe: str
    args: tuple
    cwd: str


def python_entry(args):
    # start.ps1 -Action run invokes the same entry without unbuffered/UTF-8
    # flags. Preserve those foreground launches as one instance as well.
    for prefix in (('-u', '-X', 'utf8'), ('-X', 'utf8'), ('-u',)):
        if tuple(args[:len(prefix)]) == prefix:
            args = args[len(prefix):]
            break
    return tuple(norm(a) if os.path.isabs(a) else a for a in args)


def processes(specs=None):
    rows = []
    me = psutil.Process()
    user = me.username()
    names = {spec.exe.name.lower() for spec in (specs or manifest()).values()}
    if specs is None or 'astrbot' in specs:
        names.add('python.exe')
    # On Windows each Process.ppid() enumerates the whole process table.
    # Reuse one map within this inventory only. New processes need a fresh lookup.
    read_parents = getattr(getattr(psutil, '_psplatform', None), 'ppid_map', None)
    sampled_at = time.time()
    parents = read_parents() if read_parents else {}
    for proc in psutil.process_iter(['name']):
        if (proc.info['name'] or '').lower() not in names:
            continue
        try:
            with proc.oneshot():
                if proc.username() != user:
                    continue
                born = proc.create_time()
                parent = parents.get(proc.pid) if born < sampled_at else None
                rows.append(Proc(proc.pid, parent if parent is not None else proc.ppid(), born, norm(proc.exe()),
                                 tuple(proc.cmdline()[1:]), norm(proc.cwd())))
        except (psutil.AccessDenied, psutil.NoSuchProcess):
            continue
    return rows


def owned(key, spec, rows):
    exe, cwd = norm(spec.exe), norm(spec.cwd)
    base = base_python(spec.python)
    args = tuple(norm(a) if os.path.isabs(a) else a for a in spec.args)
    found = {}
    candidates = {}
    wrappers = {}
    launch_identity = {}
    if key == 'astrbot':
        try:
            launch_identity = read_json(spec.cwd / 'astrbot.launch.json')
        except (ValueError, OSError):
            pass
    workdirs = {cwd}
    if key == 'phone_adapter':
        # The original start.ps1 -Action ensure inherited System32 from logon.
        workdirs.update([norm(ROOT), norm(Path(spec.args[-1]).parent), norm(Path(os.environ['SystemRoot']) / 'System32')])
    if key == 'wechat':
        workdirs.update([norm(ROOT), norm(Path(spec.args[-1]).parent)])
    for row in rows:
        actual = tuple(norm(a) if os.path.isabs(a) else a for a in row.args)
        if key == 'astrbot':
            if row.exe == exe and actual == args:
                wrappers[row.pid] = row
                if row.cwd == cwd or launch_identity == {'pid': row.pid, 'born': row.born}:
                    found[row.pid] = row
            if row.exe in {norm(spec.python), base} and actual == (exe, 'run') and row.cwd == cwd:
                found[row.pid] = row
        elif key == 'qq_onebot':
            if row.exe == exe and row.cwd == cwd and actual in (args, (norm(spec.cwd / 'index.mjs'),)):
                found[row.pid] = row
        elif python_entry(actual) == python_entry(args) and row.exe == exe and row.cwd in workdirs:
            found[row.pid] = row
        elif python_entry(actual) == python_entry(args) and row.exe == base and row.cwd in workdirs:
            candidates[row.pid] = row
    # A Windows venv launcher delegates to base Python. The base interpreter alone
    # does not establish ownership. A uv launcher can move to TEMP after startup.
    for row in candidates.values():
        parent = found.get(row.ppid)
        if parent and parent.born <= row.born:
            found[row.pid] = row
    for child in list(found.values()):
        parent = wrappers.get(child.ppid)
        if parent and parent.born <= child.born:
            found[parent.pid] = parent
    return found


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def probe(key, spec, group, sockets):
    pids = set(group)
    if key == 'astrbot' and any(c.status == 'LISTEN' and c.laddr.port == 6201
                                and c.pid not in pids for c in sockets):
        return dict(status='failed', running=False, detail='主号端口 6201 被未核实的进程占用')
    listeners = {c.pid for c in sockets if c.status == 'LISTEN' and c.laddr.port == spec.port}
    if spec.port and listeners - pids:
        return dict(status='failed', running=False, detail=f'端口 {spec.port} 被未核实的进程占用')
    if not pids:
        ready = all(p.is_file() for p in (spec.exe, *spec.required))
        return dict(status='stopped' if ready else 'unconfigured', running=False,
                    detail='未运行' if ready else '缺少本机运行环境或配置')
    pid = min(listeners or pids)
    if key == 'wechat':
        status_file = Path(spec.args[-1]).with_suffix('.status.json')
        try:
            beat = read_json(status_file)
            stamp = status_file.stat().st_mtime
            pid = int(beat['pid'])
            if pid in group and group[pid].born <= stamp and abs(time.time() - stamp) < 55:
                state = str(beat.get('status', ''))
                return dict(status='running', running=True, pid=pid, detail='采集器心跳正常（' + state[:40] + '）')
        except (ValueError, OSError, KeyError, TypeError):
            pass
        return dict(status='starting', running=False, pid=min(pids), detail='进程存在，等待采集器心跳')
    if key == 'qq_onebot':
        ports = sorted({c.raddr.port for c in sockets if c.pid in pids and c.status == 'ESTABLISHED'
                        and c.raddr and c.raddr.ip == '127.0.0.1' and c.raddr.port in (6200, 6201)})
        detail = '，'.join(f'{name} {port} ' + ('已连接' if port in ports else '未连接')
                          for name, port in [('主号', 6201), ('接收号', 6200)])
        # Keep the owned PID so ensure() waits for reconnection instead of spawning another bridge.
        ready = len(ports) == 2
        return dict(status='running' if ready else 'starting', running=ready, pid=pid, detail=detail,
                    qq_ports={'main': 6201 in ports, 'receiver': 6200 in ports})
    elif key == 'astrbot':
        detail = 'OneBot 正在监听 6200' if listeners else '等待 OneBot 监听 6200'
    else:
        detail = '等待服务健康检查'
    ready = bool(listeners)
    return dict(status='running' if ready else 'starting', running=ready, pid=pid, detail=detail)


def hindsight_db_pending():
    return (Path.home() / '.pg0/instances/dafeiyu2/data/postmaster.pid').is_file()


def logon_id():
    # The interactive logon SID survives process restarts, but changes at next sign-in.
    import win32api
    import win32security as security
    token = security.OpenProcessToken(win32api.GetCurrentProcess(), 8)
    try:
        groups = security.GetTokenInformation(token, security.TokenGroups)
        return next(s for s in (security.ConvertSidToStringSid(g) for g, _ in groups)
                    if s.startswith('S-1-5-5-'))
    finally:
        token.Close()


def stop_marker(key):
    return LOCAL / 'service-control' / (key + '.stopped')


def manually_stopped(key):
    marker = stop_marker(key)
    try:
        return marker.read_text(encoding='ascii') == logon_id()
    except FileNotFoundError:
        return False


def snapshot(specs):
    rows = processes(specs)
    sockets = psutil.net_connections(kind='tcp') if 'qq_onebot' in specs or any(s.port for s in specs.values()) else []
    groups = {key: owned(key, spec, rows) for key, spec in specs.items()}
    result = {key: probe(key, spec, groups[key], sockets) for key, spec in specs.items()}
    for key in specs:
        if manually_stopped(key):
            result[key]['manual_stop'] = True
    for key in ('wechat', 'phone_adapter', 'hindsight'):
        if key not in specs:
            continue
        # Never launch a duplicate if the same script/config is already running
        # from an unknown interpreter, orphaned launcher or unrecognized cwd.
        spec = specs[key]
        args = python_entry(spec.args)
        if any(row.pid not in groups[key] and python_entry(row.args) == args for row in rows):
            result[key] = dict(status='failed', running=False, detail='相同入口已在其他运行环境中启动，请核实进程归属')
    if 'hindsight' in specs:
        result['hindsight']['cleanup_pending'] = hindsight_db_pending()
    return groups, result


def maintenance(spec, action, timeout):
    run = subprocess.run([str(spec.exe), '-I', '-X', 'utf8', spec.args[-1], action],
                         cwd=spec.cwd, creationflags=subprocess.CREATE_NO_WINDOW, timeout=timeout,
                         capture_output=True, encoding='utf-8', errors='replace')
    if run.returncode:
        raise RuntimeError(run.stderr.strip().splitlines()[-1] if run.stderr.strip() else 'Hindsight 管理命令失败')


def launch(key, spec):
    if key == 'wechat':
        import win32api
        import win32service
        import win32ts
        station = win32service.GetProcessWindowStation()
        desktop = win32service.GetThreadDesktop(win32api.GetCurrentThreadId())
        names = [win32service.GetUserObjectInformation(obj, win32service.UOI_NAME).lower()
                 for obj in (station, desktop)]
        if names != ['winsta0', 'default']:
            raise RuntimeError('微信采集器需要从 WinSta0\\Default 交互桌面启动')
        session = win32ts.ProcessIdToSessionId(os.getpid())
        if not session or win32ts.WTSQuerySessionInformation(None, session, win32ts.WTSConnectState) != win32ts.WTSActive:
            raise RuntimeError('需要在当前已登录的 Windows 交互桌面启动采集器')
        if read_json(Path(spec.args[-1])).get('conversation_id') in ('', None, 'my-wechat-contact'):
            raise RuntimeError('微信采集器尚未校准')
    if key == 'phone_adapter':
        cfg = read_json(Path(spec.args[-1]))
        if cfg.get('host', '127.0.0.1') != '127.0.0.1' or cfg.get('port', 47325) != 47325:
            raise RuntimeError('手机适配器须绑定 127.0.0.1:47325')
    spec.cwd.mkdir(parents=True, exist_ok=True)
    if key == 'hindsight':
        maintenance(spec, '--check', 7)
    env = dict(os.environ, PYTHONUTF8='1', PYTHONIOENCODING='utf-8')
    # Inherit the verified desktop. Popen restricts inherited handles to the three
    # redirected streams, including when the Python launcher holds extra pipe copies.
    si = subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW, wShowWindow=0)
    logdir = LOCAL / ('qq-astrbot' if key == 'astrbot' else 'service-logs')
    logdir.mkdir(parents=True, exist_ok=True)
    with (open(logdir / (key + '.out.log'), 'ab') as out,
          open(logdir / (key + '.err.log'), 'ab') as err):
        child = subprocess.Popen([str(spec.exe), *spec.args], cwd=spec.cwd, env=env, startupinfo=si,
                                 creationflags=subprocess.CREATE_NEW_CONSOLE, close_fds=True,
                                 stdin=subprocess.DEVNULL, stdout=out, stderr=err)
    if key == 'astrbot':
        # uv may change its cwd to TEMP before its Python worker appears.
        identity = {'pid': child.pid, 'born': psutil.Process(child.pid).create_time()}
        record = spec.cwd / 'astrbot.launch.tmp'
        record.write_text(json.dumps(identity), encoding='utf-8')
        record.replace(spec.cwd / 'astrbot.launch.json')
        record.write_text(str(child.pid), encoding='utf-8')
        record.replace(spec.cwd / 'astrbot.pid')


def request_exit(group):
    import win32api
    import win32console
    import win32con
    import win32gui
    import win32process

    def close_window(hwnd, _):
        if win32process.GetWindowThreadProcessId(hwnd)[1] in group:
            win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
        return True

    try:
        win32console.FreeConsole()
    except win32console.error:
        pass
    for pid in group:
        try:
            win32console.AttachConsole(pid)
        except win32console.error:
            continue
        try:
            # Never broadcast to an interactive shell or an unrelated console app.
            members = set(win32console.GetConsoleProcessList())
            if members and members <= (set(group) | {os.getpid()}):
                win32api.SetConsoleCtrlHandler(None, True)
                win32api.GenerateConsoleCtrlEvent(win32con.CTRL_C_EVENT, 0)
                # Delivery is asynchronous. Disconnecting immediately can cancel
                # the control event before Python/Node dispatches its handler.
                time.sleep(.2)
                return
        finally:
            win32console.FreeConsole()
        break
    try:
        win32gui.EnumWindows(close_window, None)
    except win32gui.error:
        pass


def stop_owned(key, spec, group):
    import win32api
    import win32con

    # Pin process handles before rechecking identities; a recycled PID can
    # never redirect force termination to a different process.
    handles = {}
    try:
        for row in group.values():
            try:
                handle = win32api.OpenProcess(win32con.PROCESS_TERMINATE | win32con.SYNCHRONIZE, False, row.pid)
            except win32api.error as err:
                if err.winerror == 87:
                    continue
                raise
            handles[row.pid] = handle
        current = owned(key, spec, processes({key: spec}))
        verified = {p: row for p, row in group.items() if p in handles and current.get(p) == row}
        if len(verified) != len(current):
            raise RuntimeError('服务进程发生变化，请刷新后重试')
        if not verified:
            return
        request_exit(verified)
        import win32event
        deadline = time.monotonic() + 1.5
        for pid in sorted(verified, key=lambda p: verified[p].born, reverse=True):
            handle = handles[pid]
            win32event.WaitForSingleObject(handle, max(0, int((deadline - time.monotonic()) * 1000)))
            if win32event.WaitForSingleObject(handle, 0) == win32event.WAIT_TIMEOUT:
                win32api.TerminateProcess(handle, 1)
                win32event.WaitForSingleObject(handle, 750)
    finally:
        for handle in handles.values():
            handle.Close()


def logon_status(folder, error):
    # Task Scheduler reports local wall time, even when pywin32 tags it as UTC.
    try:
        enabled = bool(folder.GetTask('Dafeiyu-QQ-Logon').Enabled)
    except error:
        enabled = None
    try:
        task = folder.GetTask('Dafeiyu-QQ-Logon-Recheck')
        delay = task.Definition.Triggers.Item(1).Delay
        parts = re.fullmatch(r'P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?', delay or '')
        minutes = None
        if parts and any(parts.groups()):
            days, hours, mins, secs = map(float, parts.groups('0'))
            minutes = days * 1440 + hours * 60 + mins + secs / 60
        last = task.LastRunTime
        ran = last and last.year > 2000
        at = last.replace(tzinfo=None).astimezone(timezone.utc) if ran else None
        recheck = dict(enabled=bool(task.Enabled), delay_minutes=minutes,
                       last_run_at=at.isoformat(timespec='milliseconds').replace('+00:00', 'Z') if at else None,
                       last_result=task.LastTaskResult if ran else None)
    except error:
        recheck = None
    return dict(autostartEnabled=enabled, recheck=recheck)


def main(args):
    if args == ['logon']:
        import pywintypes
        import win32com.client
        service = win32com.client.Dispatch('Schedule.Service')
        service.Connect()
        return logon_status(service.GetFolder('\\'), pywintypes.com_error)
    if args == ['inspect']:
        return snapshot(manifest())[1]
    if len(args) == 2 and args[0] == 'inspect' and args[1] in IDS:
        key = args[1]
        return snapshot({key: manifest()[key]})[1]
    if len(args) != 2 or args[0] not in ('start', 'repair', 'stop') or args[1] not in IDS:
        raise ValueError('未知服务或操作')
    import win32event
    action, key = args
    spec = manifest()[key]
    lock = win32event.CreateMutex(None, False, 'Local\\Dafeiyu.Service.' + key)
    acquired = win32event.WaitForSingleObject(lock, 8000)
    if acquired not in (win32event.WAIT_OBJECT_0, win32event.WAIT_ABANDONED):
        raise RuntimeError('服务正执行其他启停操作')
    try:
        groups, result = snapshot({key: spec})
        if result[key]['status'] == 'failed' or (action != 'stop' and result[key]['status'] == 'unconfigured'):
            raise RuntimeError(result[key]['detail'])
        # Recheck under the same mutex as a panel stop, even after an earlier inspect.
        marker = stop_marker(key)
        if action == 'repair' and manually_stopped(key):
            return {}
        if action == 'stop':
            marker.parent.mkdir(parents=True, exist_ok=True)
            pending = marker.with_suffix('.tmp')
            pending.write_text(logon_id(), encoding='ascii')
            pending.replace(marker)
        if action != 'stop' and not groups[key]:
            launch(key, spec)
        if action == 'start':
            marker.unlink(missing_ok=True)
        if action == 'stop' and groups[key]:
            stop_owned(key, spec, groups[key])
        if action == 'stop' and key == 'hindsight' and hindsight_db_pending():
            if owned(key, spec, processes({key: spec})):
                raise RuntimeError('Hindsight API 尚在退出，稍后重试')
            maintenance(spec, '--stop-db', 9)
        return {}
    finally:
        win32event.ReleaseMutex(lock)
        lock.Close()


if __name__ == '__main__':
    try:
        print(json.dumps(main(sys.argv[1:]), ensure_ascii=False))
    except Exception as err:
        print(str(err), file=sys.stderr)
        sys.exit(1)
