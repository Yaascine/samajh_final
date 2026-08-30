#!/usr/bin/env python3
"""Install, launch, health-check, and stop the local Samajh application.

This controller intentionally uses only the Python standard library so it can
perform first-run setup before the project virtual environment exists.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import webbrowser

VERSION = "1.0.0-rc1"
MODEL = "qwen3-vl:8b"
MIN_PYTHON = (3, 11)
MAX_PYTHON = (3, 13)
MIN_NODE = (20, 9)
ROOT = Path(__file__).resolve().parents[1]


class LaunchError(RuntimeError):
    """A safe, user-actionable launcher failure."""


def app_data_dir() -> Path:
    configured = os.environ.get("SAMAJH_DATA_DIR")
    if configured:
        return Path(configured).expanduser().resolve()
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "Samajh"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Samajh"
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "samajh"


def runtime_paths(data_dir: Path) -> dict[str, Path]:
    runtime = data_dir / "runtime"
    return {
        "runtime": runtime,
        "logs": data_dir / "logs",
        "state": runtime / "launcher-state.json",
        "setup": runtime / "setup-state.json",
    }


def heading(message: str) -> None:
    print(f"\n== {message} ==", flush=True)


def command_text(command: list[str]) -> str:
    return " ".join(command)


def run(
    command: list[str],
    *,
    env: dict[str, str] | None = None,
    check: bool = True,
) -> subprocess.CompletedProcess:
    print(f"  > {command_text(command)}", flush=True)
    return subprocess.run(command, cwd=ROOT, env=env, check=check)


def capture(command: list[str], *, timeout: float = 15) -> str:
    result = subprocess.run(
        command,
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=timeout,
        check=False,
    )
    return result.stdout.strip()


def version_tuple(value: str) -> tuple[int, ...]:
    parts: list[int] = []
    for piece in value.strip().lstrip("v").split("."):
        digits = "".join(char for char in piece if char.isdigit())
        if not digits:
            break
        parts.append(int(digits))
    return tuple(parts)


def candidate_python_commands() -> list[list[str]]:
    commands: list[list[str]] = []
    if sys.platform == "win32" and shutil.which("py"):
        commands.extend([["py", "-3.13"], ["py", "-3.12"], ["py", "-3.11"]])
    for name in ("python3.13", "python3.12", "python3.11"):
        path = shutil.which(name)
        if path:
            commands.append([path])
    commands.append([str(Path(sys.executable).resolve())])
    generic = shutil.which("python3") or shutil.which("python")
    if generic:
        commands.append([generic])
    unique: list[list[str]] = []
    for item in commands:
        if item not in unique:
            unique.append(item)
    return unique


def supported_python(command: list[str]) -> bool:
    result = subprocess.run(
        command + ["-c", "import sys; print('.'.join(map(str, sys.version_info[:3])))"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        check=False,
    )
    version = version_tuple(result.stdout)
    return result.returncode == 0 and MIN_PYTHON <= version[:2] <= MAX_PYTHON


def find_python() -> list[str]:
    project_python = venv_python()
    if project_python.is_file() and supported_python([str(project_python)]):
        return [str(project_python)]
    for command in candidate_python_commands():
        if supported_python(command):
            return command
    raise LaunchError(
        "Python 3.11, 3.12, or 3.13 is required.\n"
        "  macOS:  brew install python@3.13\n"
        "  Windows: install Python 3.13 from https://python.org/downloads/\n"
        "  Linux: install Python 3.11+ using your distribution package manager."
    )


def find_pnpm() -> list[str]:
    pnpm = shutil.which("pnpm.cmd" if sys.platform == "win32" else "pnpm")
    if pnpm:
        return [pnpm]
    corepack = shutil.which("corepack.cmd" if sys.platform == "win32" else "corepack")
    if corepack:
        probe = subprocess.run(
            [corepack, "pnpm", "--version"],
            cwd=ROOT,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if probe.returncode == 0:
            return [corepack, "pnpm"]
    raise LaunchError(
        "pnpm is unavailable. Run 'corepack enable', then launch Samajh again."
    )


def validate_node() -> None:
    node = shutil.which("node.exe" if sys.platform == "win32" else "node")
    if not node:
        raise LaunchError(
            "Node.js 20.9 or newer is required. Install Node.js 22 LTS from https://nodejs.org/"
        )
    version = version_tuple(capture([node, "--version"]))
    if version < MIN_NODE:
        found = ".".join(map(str, version)) or "unknown"
        raise LaunchError(f"Node.js 20.9+ is required; found {found}.")


def digest_files(paths: list[Path]) -> str:
    digest = hashlib.sha256()
    for path in sorted(paths):
        if not path.is_file():
            continue
        digest.update(str(path.relative_to(ROOT)).encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()


def web_source_hash() -> str:
    paths = [ROOT / "pnpm-lock.yaml", ROOT / "package.json"]
    for folder in (
        ROOT / "apps/web",
        ROOT / "packages/scanner-core",
        ROOT / "packages/ticket-templates",
    ):
        paths.extend(
            path
            for path in folder.rglob("*")
            if path.is_file()
            and not any(part in {".next", "node_modules"} for part in path.parts)
        )
    return digest_files(paths)


def load_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    temporary.replace(path)


def project_environment(data_dir: Path, api_port: int, instance_id: str = "") -> dict[str, str]:
    env = os.environ.copy()
    env["SAMAJH_DATA_DIR"] = str(data_dir)
    env["SAMAJH_API_INTERNAL_URL"] = f"http://127.0.0.1:{api_port}"
    env["SAMAJH_INSTANCE_ID"] = instance_id
    env.setdefault("PYTHONUNBUFFERED", "1")
    return env


def private_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))
            return str(probe.getsockname()[0])
    except OSError:
        return "127.0.0.1"


def venv_python() -> Path:
    return ROOT / ".venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")


def ensure_environment(data_dir: Path, api_port: int) -> tuple[Path, list[str]]:
    paths = runtime_paths(data_dir)
    paths["runtime"].mkdir(parents=True, exist_ok=True)
    paths["logs"].mkdir(parents=True, exist_ok=True)
    validate_node()
    pnpm = find_pnpm()
    selected = find_python()
    python = venv_python()
    if not python.is_file() or not supported_python([str(python)]):
        if (ROOT / ".venv").exists():
            backup = ROOT / f".venv.unsupported-{int(time.time())}"
            print(f"Preserving unsupported virtual environment as {backup.name}.")
            (ROOT / ".venv").replace(backup)
        heading("Creating the Python environment")
        run(selected + ["-m", "venv", str(ROOT / ".venv")])
    if not python.is_file():
        raise LaunchError("The Python virtual environment could not be created.")

    state = load_json(paths["setup"])
    requirements_hash = digest_files([ROOT / "apps/api/requirements.txt"])
    if state.get("requirements_hash") != requirements_hash:
        heading("Installing backend dependencies")
        run([str(python), "-m", "pip", "install", "--upgrade", "pip"])
        run([str(python), "-m", "pip", "install", "-r", str(ROOT / "apps/api/requirements.txt")])

    lock_hash = digest_files(
        [ROOT / "pnpm-lock.yaml", ROOT / "package.json", ROOT / "apps/web/package.json"]
    )
    if state.get("lock_hash") != lock_hash or not (ROOT / "node_modules").exists():
        heading("Installing web dependencies")
        run(pnpm + ["install", "--frozen-lockfile"])

    if not (ROOT / ".env").exists():
        shutil.copyfile(ROOT / ".env.example", ROOT / ".env")
        print("Created local .env configuration.")

    heading("Checking the database")
    env = project_environment(data_dir, api_port)
    run([str(python), str(ROOT / "scripts/migrate.py")], env=env)

    source_hash = web_source_hash()
    build_id = ROOT / "apps/web/.next/BUILD_ID"
    if (
        state.get("web_source_hash") != source_hash
        or state.get("api_port") != api_port
        or not build_id.is_file()
    ):
        heading("Building the production web application")
        run(pnpm + ["--filter", "@samajh/web", "build"], env=env)

    node = shutil.which("node.exe" if sys.platform == "win32" else "node") or "node"
    write_json(
        paths["setup"],
        {
            "version": VERSION,
            "python": capture([str(python), "--version"]),
            "node": capture([node, "--version"]),
            "api_port": api_port,
            "requirements_hash": requirements_hash,
            "lock_hash": lock_hash,
            "web_source_hash": source_hash,
            "completed_at": int(time.time()),
        },
    )
    return python, pnpm


def migrate_legacy_repo_data(data_dir: Path) -> None:
    """Copy an older in-repository installation into private app storage once."""
    source_database = ROOT / "data" / "samajh.db"
    target_database = data_dir / "samajh.db"
    if target_database.exists() or not source_database.is_file():
        return
    heading("Preserving data from the earlier repository-local installation")
    data_dir.mkdir(parents=True, exist_ok=True)
    try:
        with sqlite3.connect(source_database) as source, sqlite3.connect(target_database) as target:
            source.backup(target)
        for name in ("uploads", "corrected", "evidence", "batches", "demo"):
            old = ROOT / "data" / name
            if old.is_dir():
                shutil.copytree(old, data_dir / name, dirs_exist_ok=True)
        print("Existing database and local images were copied; the originals were left untouched.")
    except (OSError, sqlite3.Error) as exc:
        target_database.unlink(missing_ok=True)
        raise LaunchError(f"Existing local data could not be preserved: {exc}") from exc


def http_json(url: str, timeout: float = 3) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            if response.status != 200:
                return None
            value = json.loads(response.read().decode("utf-8"))
            return value if isinstance(value, dict) else None
    except (OSError, ValueError, urllib.error.URLError):
        return None


def http_body(url: str, timeout: float = 3) -> bytes | None:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            return response.read(250_000) if response.status == 200 else None
    except (OSError, urllib.error.URLError):
        return None


def web_is_samajh(url: str) -> bool:
    body = http_body(url)
    return bool(body and b"Samajh" in body)


def port_free(port: int, host: str = "127.0.0.1") -> bool:
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
            return True
        except OSError:
            return False


def wait_for(check, *, seconds: int, label: str, process: subprocess.Popen | None = None) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return True
        if process is not None and process.poll() is not None:
            return False
        time.sleep(0.5)
    print(f"Timed out waiting for {label}.")
    return False


def ollama_models() -> set[str] | None:
    payload = http_json("http://127.0.0.1:11434/api/tags", timeout=3)
    if payload is None:
        return None
    return {
        str(row.get("name", ""))
        for row in payload.get("models", [])
        if isinstance(row, dict)
    }


def start_process(
    command: list[str], *, env: dict[str, str], log_path: Path
) -> tuple[subprocess.Popen, object]:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    handle = log_path.open("a", encoding="utf-8")
    handle.write(f"\n--- {time.strftime('%Y-%m-%d %H:%M:%S')} {command_text(command)} ---\n")
    handle.flush()
    kwargs: dict = {
        "cwd": ROOT,
        "env": env,
        "stdout": handle,
        "stderr": subprocess.STDOUT,
    }
    if sys.platform == "win32":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    return subprocess.Popen(command, **kwargs), handle


def ensure_ollama(
    paths: dict[str, Path], *, interactive: bool, skip_model: bool
) -> tuple[dict, list[tuple[subprocess.Popen, object]]]:
    owned: list[tuple[subprocess.Popen, object]] = []
    cli = shutil.which("ollama.exe" if sys.platform == "win32" else "ollama")
    if not cli:
        print("\n[AI unavailable] Ollama is not installed. Samajh will still start in review/Demo Mode.")
        print("Install it later from https://ollama.com/download")
        return {"running": False, "model_ready": False, "owned_pid": None}, owned

    models = ollama_models()
    if models is None:
        heading("Starting local Ollama")
        process, handle = start_process(
            [cli, "serve"], env=os.environ.copy(), log_path=paths["logs"] / "ollama.log"
        )
        owned.append((process, handle))
        if wait_for(
            lambda: ollama_models() is not None,
            seconds=20,
            label="Ollama",
            process=process,
        ):
            models = ollama_models()
        else:
            print(f"[AI unavailable] Ollama did not start. See {paths['logs'] / 'ollama.log'}")
            return {"running": False, "model_ready": False, "owned_pid": process.pid}, owned

    model_ready = MODEL in (models or set())
    if not model_ready and not skip_model:
        download = interactive
        if interactive:
            answer = input(f"\nThe local model {MODEL} is missing. Download it now? [Y/n] ").strip().lower()
            download = answer in {"", "y", "yes"}
        if download:
            heading(f"Downloading {MODEL} (this can take a while)")
            result = run([cli, "pull", MODEL], check=False)
            model_ready = result.returncode == 0 and MODEL in (ollama_models() or set())
        else:
            print("Skipping model download. Real captures will wait for review; Demo Mode remains available.")
    if not model_ready:
        print(f"[AI unavailable] {MODEL} is missing. Run: ollama pull {MODEL}")
    else:
        print(f"[OK] Ollama and {MODEL} are ready.")
    return {
        "running": True,
        "model_ready": model_ready,
        "owned_pid": owned[0][0].pid if owned else None,
    }, owned


def tail(path: Path, lines: int = 30) -> str:
    try:
        return "\n".join(path.read_text(encoding="utf-8", errors="replace").splitlines()[-lines:])
    except OSError:
        return "(log unavailable)"


def setup_required(web_port: int) -> bool:
    state = http_json(f"http://127.0.0.1:{web_port}/api/setup/status", timeout=5)
    return bool(state and state.get("required"))


def process_command(pid: int) -> str:
    if pid <= 0:
        return ""
    if sys.platform != "win32":
        return capture(["ps", "-p", str(pid), "-o", "command="], timeout=5)
    powershell = shutil.which("powershell.exe")
    if powershell:
        return capture(
            [
                powershell,
                "-NoLogo",
                "-NoProfile",
                "-Command",
                f'(Get-CimInstance Win32_Process -Filter "ProcessId={pid}").CommandLine',
            ],
            timeout=8,
        )
    return ""


def terminate_pid(pid: int, *, expected: str, trusted: bool) -> bool:
    if pid <= 0:
        return False
    command = process_command(pid)
    if not trusted and expected not in command:
        print(f"Refusing to stop PID {pid}: it is not recognisably a Samajh {expected} process.")
        return False
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T"],
                check=False,
                stdout=subprocess.DEVNULL,
            )
        else:
            os.killpg(pid, signal.SIGTERM)
        return True
    except (OSError, ProcessLookupError):
        return False


def stop_from_state(data_dir: Path) -> int:
    paths = runtime_paths(data_dir)
    state = load_json(paths["state"])
    if not state:
        print("Samajh is not running (no launcher state file).")
        return 0
    api_port = int(state.get("api_port", 8000))
    live = http_json(f"http://127.0.0.1:{api_port}/health/live", timeout=2)
    trusted = bool(live and live.get("instance_id") == state.get("instance_id"))
    # Tell the foreground controller this is an intentional external stop
    # before child termination can wake its monitor loop.
    paths["state"].unlink(missing_ok=True)
    stopped = False
    for key, expected in (
        ("web_pid", "next"),
        ("api_pid", "uvicorn"),
        ("ollama_pid", "ollama"),
    ):
        value = state.get(key)
        if isinstance(value, int) and value:
            stopped = terminate_pid(value, expected=expected, trusted=trusted) or stopped
    if stopped:
        print("Stopping Samajh-owned processes…")
        time.sleep(1)
    print("Samajh stopped.")
    return 0


def launch(args: argparse.Namespace) -> int:
    data_dir = (
        Path(args.data_dir).expanduser().resolve() if args.data_dir else app_data_dir()
    )
    os.environ["SAMAJH_DATA_DIR"] = str(data_dir)
    paths = runtime_paths(data_dir)
    print(f"Samajh {VERSION}")
    print(f"Project: {ROOT}")
    print(f"Local data: {data_dir}")

    if args.stop:
        return stop_from_state(data_dir)

    if not args.data_dir:
        migrate_legacy_repo_data(data_dir)
    python, pnpm = ensure_environment(data_dir, args.api_port)
    if args.setup_only:
        print("\nSetup complete. Launch Samajh with the platform start file.")
        return 0

    interactive = sys.stdin.isatty() and not args.non_interactive
    ai, ollama_owned = ensure_ollama(
        paths, interactive=interactive, skip_model=args.skip_model
    )
    instance_id = uuid.uuid4().hex
    env = project_environment(data_dir, args.api_port, instance_id)
    env["SAMAJH_WEB_PORT"] = str(args.web_port)
    owned: list[tuple[subprocess.Popen, object]] = list(ollama_owned)
    api_process: subprocess.Popen | None = None
    web_process: subprocess.Popen | None = None
    api_log = paths["logs"] / "api.log"
    web_log = paths["logs"] / "web.log"

    live_url = f"http://127.0.0.1:{args.api_port}/health/live"
    existing_api = http_json(live_url, timeout=2)
    if existing_api and existing_api.get("service") == "samajh-api":
        print(f"[OK] Reusing Samajh API already running on port {args.api_port}.")
    else:
        if not port_free(args.api_port):
            raise LaunchError(
                f"API port {args.api_port} is used by another program. Set SAMAJH_API_PORT to a free port."
            )
        heading("Starting the Samajh API")
        api_process, handle = start_process(
            [
                str(python),
                "-m",
                "uvicorn",
                "samajh_api.main:app",
                "--app-dir",
                str(ROOT / "apps/api"),
                "--host",
                "127.0.0.1",
                "--port",
                str(args.api_port),
                "--no-access-log",
            ],
            env=env,
            log_path=api_log,
        )
        owned.append((api_process, handle))
        if not wait_for(
            lambda: bool(
                (
                    http_json(
                        f"http://127.0.0.1:{args.api_port}/health/ready", timeout=3
                    )
                    or {}
                ).get("ready")
            ),
            seconds=45,
            label="API readiness",
            process=api_process,
        ):
            raise LaunchError(f"The API did not become ready.\n\n{tail(api_log)}")

    web_url = f"http://127.0.0.1:{args.web_port}"
    if web_is_samajh(web_url):
        print(f"[OK] Reusing Samajh web already running on port {args.web_port}.")
    else:
        if not port_free(args.web_port, "0.0.0.0"):
            raise LaunchError(
                f"Web port {args.web_port} is used by another program. Set SAMAJH_WEB_PORT to a free port."
            )
        heading("Starting the production web application")
        web_process, handle = start_process(
            pnpm
            + [
                "--filter",
                "@samajh/web",
                "exec",
                "next",
                "start",
                "-H",
                "0.0.0.0",
                "-p",
                str(args.web_port),
            ],
            env=env,
            log_path=web_log,
        )
        owned.append((web_process, handle))
        if not wait_for(
            lambda: web_is_samajh(web_url),
            seconds=45,
            label="web application",
            process=web_process,
        ):
            raise LaunchError(f"The web application did not become ready.\n\n{tail(web_log)}")

    write_json(
        paths["state"],
        {
            "version": VERSION,
            "instance_id": instance_id,
            "api_port": args.api_port,
            "web_port": args.web_port,
            "api_pid": api_process.pid if api_process else None,
            "web_pid": web_process.pid if web_process else None,
            "ollama_pid": ai.get("owned_pid"),
            "started_at": int(time.time()),
        },
    )
    destination = (
        f"{web_url}/setup" if setup_required(args.web_port) else f"{web_url}/login"
    )
    print("\nSamajh is ready.")
    print(f"Dashboard: {destination}")
    print(f"Logs: {paths['logs']}")
    if not ai.get("model_ready"):
        print("Local AI: unavailable — Demo Mode and review-safe uploads remain usable.")
    if not args.no_browser:
        webbrowser.open(destination)
    print("\nKeep this window open. Press Ctrl+C to stop Samajh.")

    try:
        while True:
            for process, _ in owned:
                if process.poll() is not None and process in {api_process, web_process}:
                    if not paths["state"].exists():
                        raise KeyboardInterrupt
                    raise LaunchError(
                        f"A Samajh service stopped unexpectedly. See {paths['logs']}."
                    )
            time.sleep(1)
    except KeyboardInterrupt:
        print("\nStopping Samajh…")
    finally:
        for process, _ in reversed(owned):
            if process.poll() is None:
                expected = (
                    "uvicorn"
                    if process is api_process
                    else "next"
                    if process is web_process
                    else "ollama"
                )
                terminate_pid(process.pid, expected=expected, trusted=True)
        for process, handle in owned:
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                try:
                    process.kill()
                except OSError:
                    pass
            handle.close()
        paths["state"].unlink(missing_ok=True)
    print("Samajh stopped cleanly.")
    return 0


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument(
        "--api-port", type=int, default=int(os.environ.get("SAMAJH_API_PORT", "8000"))
    )
    result.add_argument(
        "--web-port", type=int, default=int(os.environ.get("SAMAJH_WEB_PORT", "3000"))
    )
    result.add_argument("--data-dir", default=os.environ.get("SAMAJH_DATA_DIR"))
    result.add_argument("--setup-only", action="store_true")
    result.add_argument("--stop", action="store_true")
    result.add_argument("--no-browser", action="store_true")
    result.add_argument("--non-interactive", action="store_true")
    result.add_argument("--skip-model", action="store_true")
    return result


def main() -> int:
    try:
        return launch(parser().parse_args())
    except LaunchError as exc:
        print(f"\nSamajh could not start:\n{exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
