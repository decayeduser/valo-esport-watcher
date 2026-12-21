from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import os
from pathlib import Path
import sys


@dataclass(frozen=True, slots=True)
class DataPaths:
    root: Path
    db_path: Path
    videos_dir: Path
    thumbnails_dir: Path
    apk_dir: Path
    logs_dir: Path

    def ensure_dirs(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.videos_dir.mkdir(parents=True, exist_ok=True)
        self.thumbnails_dir.mkdir(parents=True, exist_ok=True)
        self.apk_dir.mkdir(parents=True, exist_ok=True)
        self.logs_dir.mkdir(parents=True, exist_ok=True)


def resolve_data_dir(
    env: Mapping[str, str] | None = None,
    platform_name: str | None = None,
) -> DataPaths:
    active_env = os.environ if env is None else env
    active_platform = sys.platform if platform_name is None else platform_name

    override = (active_env.get("VALO_UNIVR_DATA_DIR") or "").strip()
    if override:
        root = Path(override).expanduser()
    elif active_platform == "win32":
        local_app_data = (active_env.get("LOCALAPPDATA") or "").strip()
        if local_app_data:
            root = Path(local_app_data) / "valo-univr"
        else:
            root = Path.home() / "AppData" / "Local" / "valo-univr"
    else:
        xdg_data_home = (active_env.get("XDG_DATA_HOME") or "").strip()
        if xdg_data_home:
            root = Path(xdg_data_home).expanduser() / "valo-univr"
        else:
            root = Path.home() / ".local" / "share" / "valo-univr"

    return DataPaths(
        root=root,
        db_path=root / "db" / "library.sqlite",
        videos_dir=root / "videos",
        thumbnails_dir=root / "thumbnails",
        apk_dir=root / "apk-releases",
        logs_dir=root / "logs",
    )
