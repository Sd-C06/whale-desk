"""Run the Dafeiyu 2 Hindsight API against its own persistent pg0 cluster."""

import os
import re
import subprocess
import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path


def stop_database():
    """Stop only the postmaster whose pg0 executable AND data directory match."""
    import psutil

    pg0 = (Path.home() / ".pg0").resolve()
    data = pg0 / "instances" / "dafeiyu2" / "data"
    pid_file = data / "postmaster.pid"
    if data.resolve() != data or pid_file.resolve() != pid_file:
        raise RuntimeError("专用数据库目录或 PID 文件指向其他位置")
    try:
        identity = pid_file.read_text(encoding="utf-8").splitlines()[:2]
    except FileNotFoundError:
        return
    if len(identity) != 2 or not identity[0].isdigit() or Path(identity[1]).resolve() != data:
        raise RuntimeError("无法核实专用 PostgreSQL 的 PID 与数据目录")

    proc = psutil.Process(int(identity[0]))
    exe = Path(proc.exe()).resolve()
    # pg0 installs each binary distribution under installation/<version>/bin.
    if (exe.name.lower() != "postgres.exe" or exe.parent.name.lower() != "bin"
            or exe.parents[2] != pg0 / "installation"
            or not re.fullmatch(r"\d+(?:\.\d+){1,3}", exe.parents[1].name)):
        raise RuntimeError("数据库进程与 pg0 安装目录不匹配")
    args = proc.cmdline()
    if args.count("-D") != 1 or args[-1] == "-D" or Path(args[args.index("-D") + 1]).resolve() != data:
        raise RuntimeError("PostgreSQL 的 -D 参数与专用数据目录不符")
    ctl = exe.with_name("pg_ctl.exe")
    if ctl.resolve() != ctl or not ctl.is_file() or not proc.is_running():
        raise RuntimeError("专用数据库控制程序或进程已变化")
    # pg_ctl reads postmaster.pid itself. Verify it is still the same instance.
    if pid_file.read_text(encoding="utf-8").splitlines()[:2] != identity:
        raise RuntimeError("专用数据库实例已变化")
    subprocess.run([str(ctl), "stop", "-D", str(data), "-m", "fast", "-w", "-t", "5"],
                   check=True, timeout=7, stdout=subprocess.DEVNULL,
                   creationflags=subprocess.CREATE_NO_WINDOW)
    proc.wait(timeout=1)


def main():
    try:
        installed = version("hindsight-api-slim")
    except PackageNotFoundError:
        installed = None
    if installed != "1.1.0":
        raise SystemExit("需要本地 Hindsight API 1.1.0 环境")
    if sys.argv[1:] == ["--check"]:
        return
    if sys.argv[1:] == ["--stop-db"]:
        stop_database()
        return
    if sys.argv[1:]:
        raise SystemExit("不支持自定义参数")

    # The embedded backend persists named instances between server restarts.
    # Use a distinct cluster as well as the plugin's dedicated active bank.
    runtime = Path(sys.prefix).parent
    os.environ.update(
        HINDSIGHT_API_DATABASE_URL="pg0://dafeiyu2?listen_addresses=127.0.0.1",
        HINDSIGHT_API_LLM_PROVIDER="openai",
        HINDSIGHT_API_LLM_BASE_URL="http://127.0.0.1:47322/v1",
        HINDSIGHT_API_LLM_MODEL="qwen2.5-vl-3b",
        HINDSIGHT_API_LLM_API_KEY="local",
        HINDSIGHT_API_EMBEDDINGS_PROVIDER="local",
        HINDSIGHT_API_EMBEDDINGS_LOCAL_MODEL="BAAI/bge-small-zh-v1.5",
        HINDSIGHT_API_RERANKER_PROVIDER="rrf",
        HF_HOME=str(runtime / "hf"),
        HF_HUB_OFFLINE="1",
    )
    from hindsight_api.main import main as serve

    sys.argv[1:] = ["--host", "127.0.0.1", "--port", "18965"]
    serve()


if __name__ == "__main__":
    main()
