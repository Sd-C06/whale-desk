"""Synthetic pg0 layout; all process lookups and pg_ctl calls are mocked."""

import importlib.util
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("hindsight_service", Path(__file__).resolve().parents[3] / "scripts/hindsight-service.py")
service = importlib.util.module_from_spec(spec)
spec.loader.exec_module(service)

with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    pg0 = home / "pg0-root"
    pg0.mkdir()
    alias = home / ".pg0"
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(pg0), str(alias))
    else:
        alias.symlink_to(pg0, target_is_directory=True)
    data = pg0 / "instances/dafeiyu2/data"
    data.mkdir(parents=True)
    postgres = pg0 / "installation/18.1.0/bin/postgres.exe"
    postgres.parent.mkdir(parents=True)
    ctl = postgres.with_name("pg_ctl.exe")
    ctl.touch()
    process = Mock()
    logical_data = alias / "instances/dafeiyu2/data"
    process.exe.return_value = str(alias / postgres.relative_to(pg0))
    process.cmdline.return_value = [str(postgres), "-D", str(logical_data), "-p", "5434"]
    processes = Mock()
    processes.Process.return_value = process
    with (patch.object(Path, "home", return_value=home), patch.dict(sys.modules, psutil=processes),
          patch.object(subprocess, "run") as run, patch.object(subprocess, "CREATE_NO_WINDOW", 0, create=True)):
        service.stop_database()
        processes.Process.assert_not_called()
        run.assert_not_called()
        (data / "postmaster.pid").write_text(f"12345\n{logical_data}\n", encoding="utf-8")
        service.stop_database()
        assert run.call_args.args[0] == [str(ctl), "stop", "-D", str(data), "-m", "fast", "-w", "-t", "5"]
        process.wait.assert_called_once_with(timeout=1)
        other = pg0 / "instances/other/data"
        for exe, actual, recorded in [
            (postgres, data, other),
            (postgres, other, data),
            (home / "other/bin/postgres.exe", data, data),
        ]:
            run.reset_mock()
            process.exe.return_value = str(exe)
            process.cmdline.return_value = [str(exe), "-D", str(actual)]
            (data / "postmaster.pid").write_text(f"12345\n{recorded}\n", encoding="utf-8")
            try:
                service.stop_database()
                raise AssertionError("Accepted a mismatched pg0 instance")
            except RuntimeError:
                pass
            run.assert_not_called()
