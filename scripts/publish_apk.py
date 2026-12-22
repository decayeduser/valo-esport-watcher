#!/usr/bin/env python3
"""Publish a built Android APK into the Valo Univr PC Hub apk-releases directory."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile

_REPO_ROOT = Path(__file__).resolve().parent.parent
_HUB_SRC = _REPO_ROOT / "hub" / "src"
if str(_HUB_SRC) not in sys.path:
    sys.path.insert(0, str(_HUB_SRC))

from valo_hub.config import resolve_data_dir  # noqa: E402
from valo_hub.models.schemas import ApkMeta  # noqa: E402

CHUNK_SIZE = 64 * 1024
_SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_SAFE_SSH_TARGET_RE = re.compile(r"^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._:-]+)?$")
DEFAULT_REMOTE_DATA_DIR = "/srv/valo-univr"


def _build_safe_file_name(version_name: str, version_code: int) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", version_name.strip())
    cleaned = re.sub(r"\.{2,}", "-", cleaned)
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip(".-")
    if not cleaned:
        cleaned = "release"
    cleaned = cleaned[:64].strip(".-") or "release"
    candidate = f"valo-univr-{cleaned}-v{version_code}.apk"
    if not _SAFE_FILENAME_RE.fullmatch(candidate) or ".." in candidate:
        raise ValueError(f"Generated unsafe APK filename: {candidate!r}")
    return candidate


def _atomic_copy_and_hash(source: Path, dest_dir: Path, file_name: str) -> tuple[Path, int, str]:
    dest_path = dest_dir / file_name
    digest = hashlib.sha256()
    size_bytes = 0
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=dest_dir,
            prefix=f".{file_name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_path = Path(tmp_file.name)
            with source.open("rb") as src:
                while True:
                    chunk = src.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    tmp_file.write(chunk)
                    digest.update(chunk)
                    size_bytes += len(chunk)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.chmod(tmp_path, 0o644)
        os.replace(tmp_path, dest_path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
    return dest_path, size_bytes, digest.hexdigest()


def _atomic_write_json(target: Path, payload: dict[str, object]) -> None:
    tmp_path: Path | None = None
    content = (json.dumps(payload, indent=2) + "\n").encode("utf-8")
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=target.parent,
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_path = Path(tmp_file.name)
            tmp_file.write(content)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.chmod(tmp_path, 0o644)
        os.replace(tmp_path, target)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def publish_apk(
    apk_path: Path,
    *,
    version_code: int,
    version_name: str,
    release_notes: str = "",
    data_dir: Path | None = None,
) -> tuple[ApkMeta, Path, Path]:
    resolved_apk = apk_path.expanduser().resolve()
    if not resolved_apk.is_file():
        raise FileNotFoundError(f"APK file not found: {resolved_apk}")
    if resolved_apk.suffix.lower() != ".apk":
        raise ValueError(f"Expected an .apk file, got: {resolved_apk.name}")
    if version_code < 1:
        raise ValueError(f"--version-code must be >= 1, got: {version_code}")
    normalized_version_name = version_name.strip()
    if not normalized_version_name:
        raise ValueError("--version-name must not be blank")

    if data_dir is not None:
        paths = resolve_data_dir(env={"VALO_UNIVR_DATA_DIR": str(data_dir)})
    else:
        paths = resolve_data_dir()
    apk_dir = paths.apk_dir
    apk_dir.mkdir(parents=True, exist_ok=True)

    safe_file_name = _build_safe_file_name(normalized_version_name, version_code)
    dest_apk_path, size_bytes, sha256_hex = _atomic_copy_and_hash(
        resolved_apk,
        apk_dir,
        safe_file_name,
    )

    meta = ApkMeta(
        version_code=version_code,
        version_name=normalized_version_name,
        file_name=safe_file_name,
        sha256=sha256_hex,
        release_notes=release_notes,
        file_size=size_bytes,
    )
    latest_path = apk_dir / "latest.json"
    _atomic_write_json(latest_path, meta.model_dump())
    return meta, dest_apk_path, latest_path


def _validate_ssh_target(ssh_target: str) -> str:
    cleaned = ssh_target.strip()
    if (
        not cleaned
        or cleaned.startswith("-")
        or not _SAFE_SSH_TARGET_RE.fullmatch(cleaned)
    ):
        raise ValueError(f"Invalid --ssh-target: {ssh_target!r}")
    return cleaned


def _validate_remote_data_dir(remote_data_dir: str) -> str:
    cleaned = remote_data_dir.strip()
    if not cleaned or "\n" in cleaned or "\r" in cleaned or "\x00" in cleaned:
        raise ValueError(f"Invalid --remote-data-dir: {remote_data_dir!r}")
    return cleaned.rstrip("/") or "/"


def push_apk_over_ssh(
    dest_apk_path: Path,
    latest_path: Path,
    *,
    ssh_target: str,
    remote_data_dir: str,
) -> str:
    target = _validate_ssh_target(ssh_target)
    base_dir = _validate_remote_data_dir(remote_data_dir)
    if not _SAFE_FILENAME_RE.fullmatch(dest_apk_path.name) or ".." in dest_apk_path.name:
        raise ValueError(f"Unsafe APK filename: {dest_apk_path.name!r}")

    remote_apk_dir = f"{base_dir}/apk-releases"
    remote_apk_tmp = f"{remote_apk_dir}/.{dest_apk_path.name}.uploading"
    remote_apk_final = f"{remote_apk_dir}/{dest_apk_path.name}"
    remote_latest_tmp = f"{remote_apk_dir}/.latest.json.uploading"
    remote_latest_final = f"{remote_apk_dir}/latest.json"

    # 1. Ensure remote apk-releases directory exists.
    subprocess.run(
        ["ssh", "--", target, f"mkdir -p {shlex.quote(remote_apk_dir)}"],
        check=True,
    )

    # 2. Upload APK first and move into final filename atomically before updating latest.json.
    subprocess.run(
        ["scp", str(dest_apk_path), f"{target}:{remote_apk_tmp}"],
        check=True,
    )
    subprocess.run(
        [
            "ssh",
            "--",
            target,
            f"chmod 0644 {shlex.quote(remote_apk_tmp)} && mv -f {shlex.quote(remote_apk_tmp)} {shlex.quote(remote_apk_final)}",
        ],
        check=True,
    )

    # 3. Upload latest.json second and flip atomically so clients never fetch a partial APK.
    subprocess.run(
        ["scp", str(latest_path), f"{target}:{remote_latest_tmp}"],
        check=True,
    )
    subprocess.run(
        [
            "ssh",
            "--",
            target,
            f"chmod 0644 {shlex.quote(remote_latest_tmp)} && mv -f {shlex.quote(remote_latest_tmp)} {shlex.quote(remote_latest_final)}",
        ],
        check=True,
    )
    return remote_apk_final


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Copy a built APK into <data_dir>/apk-releases and update latest.json.",
    )
    parser.add_argument("--apk", required=True, type=Path, help="Path to the built .apk file.")
    parser.add_argument(
        "--version-code",
        required=True,
        type=int,
        help="Android integer versionCode (must be >= 1).",
    )
    parser.add_argument(
        "--version-name",
        required=True,
        type=str,
        help="Human-readable Android versionName (e.g. 0.1.0).",
    )
    parser.add_argument(
        "--release-notes",
        default="",
        type=str,
        help="Optional release notes displayed in the mobile updater.",
    )
    parser.add_argument(
        "--data-dir",
        default=None,
        type=Path,
        help=(
            "Override the Valo Univr hub data directory (defaults to resolve_data_dir(), "
            "respecting VALO_UNIVR_DATA_DIR)."
        ),
    )
    parser.add_argument(
        "--ssh-target",
        default=None,
        type=str,
        help=(
            "Optional SSH destination (e.g. pi@valo-pi.tail.ts.net) to upload the "
            "published APK and latest.json atomically to a remote Pi 5 server."
        ),
    )
    parser.add_argument(
        "--remote-data-dir",
        default=None,
        type=str,
        help=(
            "Remote VALO_UNIVR_DATA_DIR on the SSH host (defaults to /srv/valo-univr "
            "when --ssh-target is provided)."
        ),
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.remote_data_dir and not args.ssh_target:
        print("error: --remote-data-dir requires --ssh-target", file=sys.stderr)
        return 1

    try:
        meta, dest_apk_path, latest_path = publish_apk(
            args.apk,
            version_code=args.version_code,
            version_name=args.version_name,
            release_notes=args.release_notes,
            data_dir=args.data_dir,
        )
        remote_apk_final: str | None = None
        if args.ssh_target:
            remote_apk_final = push_apk_over_ssh(
                dest_apk_path,
                latest_path,
                ssh_target=args.ssh_target,
                remote_data_dir=args.remote_data_dir or DEFAULT_REMOTE_DATA_DIR,
            )
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    summary = (
        f"Published {meta.file_name} (version_code={meta.version_code}, "
        f"version_name={meta.version_name}, file_size={meta.file_size}, "
        f"sha256={meta.sha256}) -> {dest_apk_path} (metadata: {latest_path})"
    )
    if remote_apk_final:
        summary += f" [remote: {args.ssh_target}:{remote_apk_final}]"
    print(summary)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
