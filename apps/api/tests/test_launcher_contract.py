"""Cross-platform contract checks for the source-distribution launcher."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
SPEC = importlib.util.spec_from_file_location("samajh_launcher", ROOT / "scripts/launcher.py")
assert SPEC and SPEC.loader
launcher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(launcher)


@pytest.mark.parametrize(
    ("platform", "environment", "suffix"),
    [
        ("darwin", {}, "Library/Application Support/Samajh"),
        ("win32", {"LOCALAPPDATA": "C:/Users/Judge/AppData/Local"}, "AppData/Local/Samajh"),
        ("linux", {"XDG_DATA_HOME": "/tmp/judge-data"}, "tmp/judge-data/samajh"),
    ],
)
def test_platform_app_data_paths(monkeypatch, platform, environment, suffix):
    monkeypatch.delenv("SAMAJH_DATA_DIR", raising=False)
    monkeypatch.delenv("LOCALAPPDATA", raising=False)
    monkeypatch.delenv("XDG_DATA_HOME", raising=False)
    for key, value in environment.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(launcher.sys, "platform", platform)
    assert launcher.app_data_dir().as_posix().endswith(suffix)


def test_explicit_data_dir_is_portable(monkeypatch, tmp_path):
    chosen = tmp_path / "portable data"
    monkeypatch.setenv("SAMAJH_DATA_DIR", str(chosen))
    assert launcher.app_data_dir() == chosen.resolve()


@pytest.mark.parametrize(
    "filename",
    [
        "Start-Samajh.command",
        "start-samajh.sh",
        "Start-Samajh.bat",
        "Stop-Samajh.command",
        "stop-samajh.sh",
        "Stop-Samajh.bat",
    ],
)
def test_platform_entrypoints_delegate_to_the_owned_launcher(filename):
    content = (ROOT / filename).read_text(encoding="utf-8")
    assert "launcher.py" in content
    assert "rm -rf" not in content
    assert "taskkill /f" not in content.lower()


def test_windows_entrypoints_do_not_depend_on_bash():
    start = (ROOT / "Start-Samajh.bat").read_text(encoding="utf-8").lower()
    stop = (ROOT / "Stop-Samajh.bat").read_text(encoding="utf-8").lower()
    assert "py.exe" in start and "python.exe" in start
    assert "py.exe" in stop and "python.exe" in stop
    assert "bash" not in start + stop


def test_web_build_cache_tracks_the_api_proxy_port():
    source = (ROOT / "scripts/launcher.py").read_text(encoding="utf-8")
    assert 'state.get("api_port") != api_port' in source
    assert '"api_port": api_port' in source
