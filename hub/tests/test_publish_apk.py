from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

from fastapi.testclient import TestClient
import pytest

from valo_hub.api.apk import load_latest_apk_meta
from valo_hub.app import create_app
from valo_hub.config import resolve_data_dir
from valo_hub.models.schemas import ApkMeta

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "publish_apk.py"
SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def _run_publish(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT_PATH), *args],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )


def test_publish_apk_writes_valid_meta_and_serves_via_hub_api(tmp_path: Path):
    source_apk = tmp_path / "app-debug.apk"
    apk_bytes = b"PK\x03\x04FAKE-APK-CONTENT-" * 5000
    source_apk.write_bytes(apk_bytes)
    expected_sha256 = hashlib.sha256(apk_bytes).hexdigest()

    data_dir = tmp_path / "hub-data"
    result = _run_publish(
        "--apk",
        str(source_apk),
        "--version-code",
        "7",
        "--version-name",
        "1.2.3",
        "--release-notes",
        "Wi-Fi updater verification build",
        "--data-dir",
        str(data_dir),
    )
    assert result.returncode == 0, f"stderr: {result.stderr}\nstdout: {result.stdout}"

    paths = resolve_data_dir(env={"VALO_UNIVR_DATA_DIR": str(data_dir)})
    latest_path = paths.apk_dir / "latest.json"
    assert latest_path.is_file()

    # No stray temp files left behind.
    leftover_tmp = [p for p in paths.apk_dir.iterdir() if p.name.endswith(".tmp")]
    assert leftover_tmp == []

    raw_meta = json.loads(latest_path.read_text(encoding="utf-8"))
    assert set(raw_meta.keys()) == set(ApkMeta.model_fields.keys())
    assert raw_meta["version_code"] == 7
    assert raw_meta["version_name"] == "1.2.3"
    assert raw_meta["release_notes"] == "Wi-Fi updater verification build"
    assert raw_meta["file_size"] == len(apk_bytes)
    assert raw_meta["sha256"] == expected_sha256
    assert SAFE_FILENAME_RE.fullmatch(raw_meta["file_name"])
    assert ".." not in raw_meta["file_name"]

    loaded = load_latest_apk_meta(paths.apk_dir)
    assert loaded is not None
    loaded_meta, loaded_apk_path = loaded
    assert loaded_meta.model_dump() == raw_meta
    assert loaded_apk_path.read_bytes() == apk_bytes

    app = create_app(data_paths=paths, enable_mdns=False)
    with TestClient(app) as client:
        resp_latest = client.get("/api/app/apk/latest")
        assert resp_latest.status_code == 200
        assert resp_latest.json() == raw_meta

        resp_dl = client.get("/api/app/apk/download")
        assert resp_dl.status_code == 200
        assert resp_dl.content == apk_bytes
        assert f'filename="{raw_meta["file_name"]}"' in resp_dl.headers.get(
            "content-disposition", ""
        )


def test_publish_apk_uses_env_data_dir_by_default_and_sanitizes_version_name(
    tmp_path: Path,
):
    import os

    source_apk = tmp_path / "weird name (1).apk"
    apk_bytes = b"PK\x03\x04SMALL-APK"
    source_apk.write_bytes(apk_bytes)
    data_dir = tmp_path / "env-data"

    env = dict(os.environ)
    env["VALO_UNIVR_DATA_DIR"] = str(data_dir)
    result = _run_publish(
        "--apk",
        str(source_apk),
        "--version-code",
        "12",
        "--version-name",
        "../../1.0 beta (test)",
        env=env,
    )
    assert result.returncode == 0, f"stderr: {result.stderr}\nstdout: {result.stdout}"

    apk_dir = resolve_data_dir(env={"VALO_UNIVR_DATA_DIR": str(data_dir)}).apk_dir
    loaded = load_latest_apk_meta(apk_dir)
    assert loaded is not None
    meta, apk_path = loaded
    assert meta.version_code == 12
    assert meta.version_name == "../../1.0 beta (test)"
    assert meta.release_notes == ""
    assert SAFE_FILENAME_RE.fullmatch(meta.file_name)
    assert ".." not in meta.file_name
    assert apk_path.resolve().parent == apk_dir.resolve()
    assert apk_path.read_bytes() == apk_bytes


@pytest.mark.parametrize(
    ("bad_args", "needs_apk"),
    [
        (["--version-code", "1", "--version-name", "0.1.0"], "missing"),
        (["--version-code", "1", "--version-name", "0.1.0"], "wrong_ext"),
        (["--version-code", "0", "--version-name", "0.1.0"], "valid"),
        (["--version-code", "1", "--version-name", "   "], "valid"),
    ],
)
def test_publish_apk_rejects_invalid_inputs(
    tmp_path: Path,
    bad_args: list[str],
    needs_apk: str,
):
    if needs_apk == "missing":
        apk_path = tmp_path / "does-not-exist.apk"
    elif needs_apk == "wrong_ext":
        apk_path = tmp_path / "not-an-apk.zip"
        apk_path.write_bytes(b"zip")
    else:
        apk_path = tmp_path / "valid.apk"
        apk_path.write_bytes(b"apk")

    result = _run_publish(
        "--apk",
        str(apk_path),
        "--data-dir",
        str(tmp_path / "out"),
        *bad_args,
    )
    assert result.returncode != 0


def test_publish_apk_remote_ssh_pushes_apk_before_latest_json(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    import importlib.util

    spec = importlib.util.spec_from_file_location("publish_apk_mod", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    source_apk = tmp_path / "app-debug.apk"
    apk_bytes = b"PK\x03\x04PI5-APK-PAYLOAD" * 200
    source_apk.write_bytes(apk_bytes)
    local_data_dir = tmp_path / "local-stage"

    calls: list[list[str]] = []

    def fake_run(cmd: list[str], *args, **kwargs):
        calls.append(list(cmd))
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(mod.subprocess, "run", fake_run)

    rc = mod.main(
        [
            "--apk",
            str(source_apk),
            "--version-code",
            "2",
            "--version-name",
            "0.2.0",
            "--release-notes",
            "Pi 5 Tailscale sync",
            "--data-dir",
            str(local_data_dir),
            "--ssh-target",
            "pi@valo-pi.tail123.ts.net",
            "--remote-data-dir",
            "/srv/valo-univr",
        ]
    )
    assert rc == 0
    assert len(calls) >= 3

    # Step 1: ssh creates remote apk-releases directory
    assert calls[0][0] == "ssh"
    assert "pi@valo-pi.tail123.ts.net" in calls[0]
    assert "/srv/valo-univr/apk-releases" in " ".join(calls[0])

    # Step 2+: scp uploads APK BEFORE latest.json
    scp_calls = [c for c in calls if c[0] == "scp"]
    assert len(scp_calls) == 2
    assert scp_calls[0][1].endswith("valo-univr-0.2.0-v2.apk")
    assert scp_calls[0][2].startswith("pi@valo-pi.tail123.ts.net:/srv/valo-univr/apk-releases/")
    assert scp_calls[1][1].endswith("latest.json")
    assert scp_calls[1][2].startswith("pi@valo-pi.tail123.ts.net:/srv/valo-univr/apk-releases/")

    # Ordering guarantee: APK upload precedes latest.json upload (and any atomic rename)
    apk_idx = calls.index(scp_calls[0])
    latest_idx = calls.index(scp_calls[1])
    assert apk_idx < latest_idx


def test_publish_apk_rejects_remote_data_dir_without_ssh_target(tmp_path: Path):
    source_apk = tmp_path / "app-debug.apk"
    source_apk.write_bytes(b"PK\x03\x04TEST")

    result = _run_publish(
        "--apk",
        str(source_apk),
        "--version-code",
        "2",
        "--version-name",
        "0.2.0",
        "--remote-data-dir",
        "/srv/valo-univr",
    )
    assert result.returncode != 0
