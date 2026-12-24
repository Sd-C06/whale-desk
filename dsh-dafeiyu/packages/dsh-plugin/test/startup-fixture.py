"""Exercise the manager's mutex with fixture processes, never the desktop."""
import importlib.util
import os
from pathlib import Path
import sys
import time
from unittest.mock import patch

import win32event

root = Path(sys.argv[1])
action, service = sys.argv[2:]
os.environ.update(LOCALAPPDATA=str(root), APPDATA=str(root), DAFEIYU_WECHAT_DIR=str(root / "wechat"),
                  DAFEIYU_SNOWLOMA_DIR=str(root / "snow"), DAFEIYU_HINDSIGHT_PYTHON=str(root / "hs.exe"))
loader = importlib.util.spec_from_file_location("manager", Path(__file__).resolve().parents[3] / "scripts/windows-services.py")
manager = importlib.util.module_from_spec(loader)
sys.modules[loader.name] = manager
loader.loader.exec_module(manager)
if action == "streams":
    # A manager can inherit more than just fd 1 for the supervisor's stdout pipe.
    duplicate = os.dup(1)
    os.set_inheritable(duplicate, True)
    program = """from pathlib import Path
import time
Path('active').touch()
for _ in range(200):
    if Path('release').exists():
        break
    time.sleep(.05)
"""
    manager.launch("fixture", manager.Spec(Path(sys.executable), ["-B", "-c", program], root))
    os.close(duplicate)
    sys.exit(0)
manifest = manager.manifest()
assert manifest["qq_onebot"].exe == root / "snow/node.exe"
assert manifest["hindsight"].exe == root / "hs.exe"
assert manifest["wechat"].args[-1] == str(root / "wechat/config.json")
marker = root / "collector"
mutex = win32event.CreateMutex


def snapshot(specs):
    assert list(specs) == ["wechat"]
    spec = specs["wechat"]
    rows = [manager.Proc(10, 1, 1, manager.norm(root / "Weixin.exe"), (), manager.norm(root))]
    if marker.exists():
        rows.append(manager.Proc(11, 1, 1, manager.norm(spec.exe), tuple(spec.args), manager.norm(spec.cwd)))
    group = manager.owned("wechat", spec, rows)
    return {"wechat": group}, {"wechat": {"status": "running" if group else "stopped"}}


def launch(key, spec):
    assert key == "wechat" and Path(spec.args[-2]).name == "collector.py"
    time.sleep(.2)
    with (root / "launches").open("a", encoding="utf-8") as log:
        log.write("1")
    marker.touch()


def stop(key, spec, group):
    assert key == "wechat" and set(group) == {11}
    marker.unlink()


with (patch.object(win32event, "CreateMutex", lambda a, b, name: mutex(a, b, name + "." + root.name)),
      patch.object(manager, "snapshot", snapshot), patch.object(manager, "launch", launch),
      patch.object(manager, "stop_owned", stop)):
    manager.main([action, service])
