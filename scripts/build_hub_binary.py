#!/usr/bin/env python3
"""Build the Valo Univr PC hub backend into desktop/resources/hub using PyInstaller.

External media tools (`yt-dlp`, `ffmpeg`, `ffprobe`):
- At runtime, `valo_hub.downloader.youtube.resolve_tool_path()` searches:
  1. `Path(sys.executable).parent` (i.e. `resources/hub/` beside `valo-hub`),
  2. the active Python environment's `bin/` or `Scripts/` directory, and
  3. the system `PATH` via `shutil.which()`.
- By default this script omits external tools for lightweight CI builds that rely
  on system-installed `yt-dlp`/`ffmpeg`/`ffprobe` on `PATH`.
- Pass `--bundle-tools` to copy discovered `yt-dlp`, `ffmpeg`, and `ffprobe`
  binaries alongside `valo-hub` inside `desktop/resources/hub/` for standalone
  redistribution.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ENTRY_SHIM_SOURCE = """from __future__ import annotations

import multiprocessing

from valo_hub.app import cli


if __name__ == "__main__":
    multiprocessing.freeze_support()
    cli()
"""

HIDDEN_IMPORTS = [
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan.on",
    "multipart",
    "python_multipart",
]

COLLECT_SUBMODULES = [
    "valo_hub",
    "uvicorn",
    "zeroconf",
    "selectolax",
    "yt_dlp",
    "qrcode",
]

EXTERNAL_TOOLS = ("yt-dlp", "ffmpeg", "ffprobe")


def parse_args() -> argparse.Namespace:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(
        description=(
            "Bundle valo-hub with PyInstaller into main/desktop/resources/hub/. "
            "At runtime, valo_hub resolves yt-dlp/ffmpeg/ffprobe next to valo-hub "
            "first and falls back to system PATH."
        ),
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=repo_root / "desktop" / "resources" / "hub",
        help="Destination directory for the packaged valo-hub onedir bundle.",
    )
    parser.add_argument(
        "--python",
        type=Path,
        default=Path(sys.executable),
        help="Python interpreter with PyInstaller and valo-hub installed.",
    )
    parser.add_argument(
        "--bundle-tools",
        action="store_true",
        help=(
            "Copy discovered yt-dlp, ffmpeg, and ffprobe executables next to "
            "valo-hub inside --output-dir for standalone bundles (default: off; "
            "uses system PATH lookup at runtime)."
        ),
    )
    return parser.parse_args()


def _find_tool(tool_name: str, python_exe: Path) -> Path | None:
    exe_name = f"{tool_name}.exe" if sys.platform == "win32" else tool_name
    # Prefer PATH first so a system binary is chosen over a venv Python wrapper script.
    on_path = shutil.which(tool_name)
    if on_path:
        return Path(on_path)
    venv_candidate = python_exe.resolve().parent / exe_name
    if venv_candidate.is_file():
        return venv_candidate
    return None


def bundle_external_tools(python_exe: Path, output_dir: Path) -> list[Path]:
    """Copy discovered yt-dlp, ffmpeg, and ffprobe binaries alongside valo-hub.

    `valo_hub.downloader.youtube.resolve_tool_path()` checks
    `Path(sys.executable).parent` before system `PATH`, so binaries placed here
    are picked up automatically in packaged desktop builds.
    """
    copied: list[Path] = []
    for tool_name in EXTERNAL_TOOLS:
        exe_name = f"{tool_name}.exe" if sys.platform == "win32" else tool_name
        source = _find_tool(tool_name, python_exe)
        if source is None:
            print(
                f"WARNING: --bundle-tools could not locate '{tool_name}' on PATH "
                f"or next to {python_exe}; runtime will rely on system PATH.",
                file=sys.stderr,
            )
            continue

        dest = output_dir / exe_name
        shutil.copy2(source, dest, follow_symlinks=True)
        # Warn if a POSIX wrapper script embeds a local shebang (not portable).
        if sys.platform != "win32":
            head = dest.read_bytes()[:128]
            if head.startswith(b"#!") and b".venv" in head:
                print(
                    f"WARNING: '{dest}' is a venv wrapper script referencing a local "
                    "interpreter; supply a standalone binary for redistribution.",
                    file=sys.stderr,
                )
        copied.append(dest)
        print(f"Bundled tool: {source} -> {dest}")
    return copied


def build_bundle(
    python_exe: Path,
    output_dir: Path,
    *,
    bundle_tools: bool = False,
) -> Path:
    repo_root = Path(__file__).resolve().parent.parent
    hub_src = repo_root / "hub" / "src"
    if not hub_src.is_dir():
        raise FileNotFoundError(f"Hub source directory not found: {hub_src}")

    output_dir = output_dir.resolve()
    exe_name = "valo-hub.exe" if sys.platform == "win32" else "valo-hub"

    with tempfile.TemporaryDirectory(prefix="valo-hub-pyinstaller-") as tmp_str:
        tmp_dir = Path(tmp_str)
        entry_shim = tmp_dir / "valo_hub_entry.py"
        staging_dist = tmp_dir / "dist"
        work_path = tmp_dir / "build"
        spec_path = tmp_dir / "spec"

        entry_shim.write_text(ENTRY_SHIM_SOURCE, encoding="utf-8")

        cmd: list[str] = [
            str(python_exe),
            "-m",
            "PyInstaller",
            "--onedir",
            "--noconfirm",
            "--clean",
            "--name",
            "valo-hub",
            "--distpath",
            str(staging_dist),
            "--workpath",
            str(work_path),
            "--specpath",
            str(spec_path),
            "--paths",
            str(hub_src),
        ]
        for hidden in HIDDEN_IMPORTS:
            cmd.extend(["--hidden-import", hidden])
        for mod in COLLECT_SUBMODULES:
            cmd.extend(["--collect-submodules", mod])
        cmd.append(str(entry_shim))

        print(f"Running: {' '.join(cmd)}")
        subprocess.run(cmd, check=True)

        built_dir = staging_dist / "valo-hub"
        built_exe = built_dir / exe_name
        if not built_exe.is_file():
            raise RuntimeError(f"PyInstaller did not produce expected binary: {built_exe}")

        output_dir.parent.mkdir(parents=True, exist_ok=True)
        if output_dir.exists():
            shutil.rmtree(output_dir)
        shutil.copytree(built_dir, output_dir, symlinks=True)

    final_exe = output_dir / exe_name
    if not final_exe.is_file():
        raise RuntimeError(f"Packaged binary missing after copy: {final_exe}")

    if bundle_tools:
        bundle_external_tools(python_exe, output_dir)

    print(f"Built valo-hub bundle at: {final_exe}")
    return final_exe


def main() -> int:
    args = parse_args()
    build_bundle(args.python, args.output_dir, bundle_tools=args.bundle_tools)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
