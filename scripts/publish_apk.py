#!/usr/bin/env python3
"""Publish a built Android APK into the Valo Univr PC Hub apk-releases directory."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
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
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        meta, dest_apk_path, latest_path = publish_apk(
            args.apk,
            version_code=args.version_code,
            version_name=args.version_name,
            release_notes=args.release_notes,
            data_dir=args.data_dir,
        )
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    print(
        f"Published {meta.file_name} (version_code={meta.version_code}, "
        f"version_name={meta.version_name}, file_size={meta.file_size}, "
        f"sha256={meta.sha256}) -> {dest_apk_path} (metadata: {latest_path})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
