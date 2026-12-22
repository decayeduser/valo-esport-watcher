from __future__ import annotations

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient
import pytest

from valo_hub.app import create_app
from valo_hub.config import DataPaths
from valo_hub.db.repository import HubRepository
from valo_hub.models.schemas import PlayerStatItem


def _make_paths(tmp_path: Path) -> DataPaths:
    root = tmp_path / "data"
    return DataPaths(
        root=root,
        db_path=root / "db" / "library.sqlite",
        videos_dir=root / "videos",
        thumbnails_dir=root / "thumbnails",
        apk_dir=root / "apk-releases",
        logs_dir=root / "logs",
    )


def _seed_series_and_map(
    repo: HubRepository,
    *,
    map_id: str = "261220140001",
    pc_file_name: str | None = "261220140001_pc.mp4",
    mobile_file_name: str | None = None,
    thumbnail_file_name: str | None = "261220140001.jpg",
    status: str = "ready",
    updated_at: str = "2026-12-20T12:00:00Z",
    deleted_at: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    series = repo.upsert_series(
        {
            "vlr_match_id": "900100",
            "vlr_url": "https://www.vlr.gg/900100/fnatic-vs-sentinels",
            "title": "Fnatic vs Sentinels",
            "tournament": "VCT Masters 2026",
            "stage": "Grand Final",
            "match_date": "2026-12-20",
            "format": "BO3",
            "team_a_name": "Fnatic",
            "team_a_tag": "FNC",
            "team_b_name": "Sentinels",
            "team_b_tag": "SEN",
            "team_a_series_score": 2,
            "team_b_series_score": 1,
        }
    )
    map_row = repo.create_map_video(
        {
            "id": map_id,
            "series_id": series["id"],
            "map_number": 1,
            "map_name": "Ascent",
            "title": "Fnatic vs Sentinels - Ascent",
            "team_a_score": 13,
            "team_b_score": 9,
            "pc_file_name": pc_file_name,
            "pc_file_size": 100,
            "mobile_file_name": mobile_file_name,
            "mobile_file_size": 50 if mobile_file_name else None,
            "thumbnail_file_name": thumbnail_file_name,
            "status": status,
            "created_at": updated_at,
            "updated_at": updated_at,
            "deleted_at": deleted_at,
        }
    )
    stats = [
        PlayerStatItem(
            team_side="A" if i < 5 else "B",
            slot_order=(i % 5) + 1,
            player_name=f"Player{i + 1}",
            agent_name=["Jett", "Omen", "Killjoy", "Sova", "KAY/O"][i % 5],
            kills=15,
            deaths=10,
            assists=5,
            kd_diff=5,
        )
        for i in range(10)
    ]
    repo.replace_player_stats(map_row["id"], stats)
    return series, map_row


@pytest.fixture
def hub_env(tmp_path: Path):
    paths = _make_paths(tmp_path)
    app = create_app(data_paths=paths, enable_mdns=False)
    with TestClient(app) as client:
        yield SimpleNamespace(app=app, client=client, paths=paths, repo=app.state.repo)


@pytest.fixture
def seeded_video_file(hub_env):
    pc_bytes = bytes(range(256)) * 1024  # 256 KB (> 64 KB chunk size)
    mobile_bytes = b"MOBILE-PAYLOAD-" * 100
    thumb_bytes = b"\xff\xd8\xff\xe0THUMB-JPEG-BYTES"

    pc_name = "261220140001_pc.mp4"
    mobile_name = "261220140002_mobile.mp4"
    thumb_name = "261220140001.jpg"

    (hub_env.paths.videos_dir / pc_name).write_bytes(pc_bytes)
    (hub_env.paths.videos_dir / mobile_name).write_bytes(mobile_bytes)
    (hub_env.paths.thumbnails_dir / thumb_name).write_bytes(thumb_bytes)

    series, map_fallback = _seed_series_and_map(
        hub_env.repo,
        map_id="261220140001",
        pc_file_name=pc_name,
        mobile_file_name=None,
        thumbnail_file_name=thumb_name,
    )
    map_with_mobile = hub_env.repo.create_map_video(
        {
            "id": "261220140002",
            "series_id": series["id"],
            "map_number": 2,
            "map_name": "Haven",
            "title": "Fnatic vs Sentinels - Haven",
            "pc_file_name": pc_name,
            "pc_file_size": len(pc_bytes),
            "mobile_file_name": mobile_name,
            "mobile_file_size": len(mobile_bytes),
            "thumbnail_file_name": thumb_name,
            "status": "ready",
        }
    )
    return SimpleNamespace(
        map_fallback_id=map_fallback["id"],
        map_with_mobile_id=map_with_mobile["id"],
        pc_bytes=pc_bytes,
        mobile_bytes=mobile_bytes,
        thumb_bytes=thumb_bytes,
    )


@pytest.fixture
def seeded_apk_release(hub_env):
    apk_bytes = b"PK\x03\x04VALO-UNIVR-APK-BYTES" * 4096
    sha256 = hashlib.sha256(apk_bytes).hexdigest()
    file_name = "valo-univr-1.2.3.apk"
    (hub_env.paths.apk_dir / file_name).write_bytes(apk_bytes)
    meta = {
        "version_code": 123,
        "version_name": "1.2.3",
        "file_name": file_name,
        "sha256": sha256,
        "release_notes": "Initial LAN sync build",
    }
    (hub_env.paths.apk_dir / "latest.json").write_text(json.dumps(meta), encoding="utf-8")
    return SimpleNamespace(meta=meta, apk_bytes=apk_bytes, sha256=sha256, file_name=file_name)


def test_lan_auth_blocks_unauthenticated_and_pin_pairing_rate_limits(hub_env):
    settings = hub_env.repo.get_settings()
    expected_token = settings["pair_token"]
    expected_pin = settings["pair_pin"]

    # Loopback gets full pair info including canonical qr_payload
    info_resp = hub_env.client.get("/api/pair/info")
    assert info_resp.status_code == 200
    info = info_resp.json()
    assert set(info.keys()) == {
        "base_url",
        "host",
        "port",
        "token",
        "pin",
        "hub_name",
        "qr_payload",
        "firewall_active",
        "firewall_command",
    }
    assert info["token"] == expected_token
    assert info["pin"] == expected_pin
    assert info["port"] == int(settings["hub_port"])
    assert info["base_url"] == f"http://{info['host']}:{info['port']}"
    qr = json.loads(info["qr_payload"])
    assert qr == {
        "base_url": info["base_url"],
        "host": info["host"],
        "port": info["port"],
        "token": expected_token,
        "name": info["hub_name"],
    }

    # Non-loopback LAN client is blocked without token
    lan_ok = TestClient(hub_env.app, client=("192.168.1.50", 54321))
    assert lan_ok.get("/api/pair/info").status_code == 401
    assert lan_ok.get("/api/sync/manifest").status_code == 401
    assert lan_ok.post("/api/sync/progress", json={"items": []}).status_code == 401
    assert lan_ok.get("/api/media/261220140001/video").status_code == 401
    assert lan_ok.get("/api/media/261220140001/thumbnail").status_code == 401
    assert lan_ok.get("/api/app/apk/latest").status_code == 401
    assert lan_ok.get("/api/app/apk/download").status_code == 401
    assert (
        lan_ok.get(
            "/api/sync/manifest", headers={"X-ValoUnivr-Token": "wrong-token"}
        ).status_code
        == 401
    )

    # Valid PIN succeeds and returns pair token
    pair_resp = lan_ok.post("/api/pair/pin", json={"pin": expected_pin})
    assert pair_resp.status_code == 200
    assert pair_resp.json() == {"token": expected_token, "hub_name": info["hub_name"]}

    # Returned token unlocks protected LAN endpoints
    authed = lan_ok.get(
        "/api/sync/manifest", headers={"X-ValoUnivr-Token": expected_token}
    )
    assert authed.status_code == 200

    # Separate LAN IP: 5 wrong attempts -> 401; 6th attempt (even with valid PIN!) -> 429
    lan_limited = TestClient(hub_env.app, client=("192.168.1.51", 55000))
    for _ in range(5):
        r = lan_limited.post(
            "/api/pair/pin",
            json={"pin": "000000" if expected_pin != "000000" else "999999"},
        )
        assert r.status_code == 401
    r_sixth = lan_limited.post("/api/pair/pin", json={"pin": expected_pin})
    assert r_sixth.status_code == 429


def test_pin_rate_limiter_sliding_window():
    from valo_hub.discovery.lan import PinRateLimiter

    now = [100.0]
    limiter = PinRateLimiter(max_attempts=5, window_sec=60.0, clock=lambda: now[0])

    for _ in range(5):
        assert limiter.allow("10.0.0.2") is True
    assert limiter.allow("10.0.0.2") is False
    # Independent client IP is unaffected
    assert limiter.allow("10.0.0.3") is True

    # Still within 60s window
    now[0] = 159.9
    assert limiter.allow("10.0.0.2") is False

    # Window expired
    now[0] = 160.1
    assert limiter.allow("10.0.0.2") is True


def test_detect_lan_ip_and_mdns_broadcaster(monkeypatch, tmp_path: Path):
    import socket

    from valo_hub.discovery import lan

    class _FakeOkSocket:
        def connect(self, _addr):
            return None

        def getsockname(self):
            return ("192.168.1.42", 0)

        def close(self):
            return None

    with monkeypatch.context() as mp:
        mp.setattr(socket, "socket", lambda *_args, **_kwargs: _FakeOkSocket())
        assert lan.detect_lan_ip() == "192.168.1.42"

    class _FakeFailSocket:
        def connect(self, _addr):
            raise OSError("no route")

        def close(self):
            return None

    with monkeypatch.context() as mp:
        mp.setattr(socket, "socket", lambda *_args, **_kwargs: _FakeFailSocket())
        assert lan.detect_lan_ip() == "127.0.0.1"

    # MdnsBroadcaster registers and unregisters cleanly
    events: list[tuple[str, Any]] = []

    class _FakeZeroconf:
        def __init__(self):
            events.append(("init", None))

        def register_service(self, info):
            events.append(("register", info))

        def unregister_service(self, info):
            events.append(("unregister", info))

        def close(self):
            events.append(("close", None))

    monkeypatch.setattr(lan, "Zeroconf", _FakeZeroconf)
    bc = lan.MdnsBroadcaster(port=8742, hub_name="my.gaming.pc")
    bc.start()
    bc.stop()

    assert events[0][0] == "init"
    assert events[1][0] == "register"
    info = events[1][1]
    assert info.type == "_valounivr._tcp.local."
    assert info.port == 8742
    assert events[2][0] == "unregister"
    assert events[3][0] == "close"

    # Non-fatal failure if multicast / Zeroconf fails during startup
    class _BrokenZeroconf:
        def __init__(self):
            raise OSError("multicast unavailable")

    monkeypatch.setattr(lan, "Zeroconf", _BrokenZeroconf)
    app = create_app(data_paths=_make_paths(tmp_path), enable_mdns=True)
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200


def test_media_video_http_range_and_mobile_fallback(hub_env, seeded_video_file):
    mid = seeded_video_file.map_fallback_id
    pc = seeded_video_file.pc_bytes
    total = len(pc)

    # Full 200 response
    full = hub_env.client.get(f"/api/media/{mid}/video")
    assert full.status_code == 200
    assert full.headers["accept-ranges"] == "bytes"
    assert "etag" in full.headers
    assert int(full.headers["content-length"]) == total
    assert full.content == pc

    # Explicit byte slice
    r1 = hub_env.client.get(f"/api/media/{mid}/video", headers={"Range": "bytes=0-9"})
    assert r1.status_code == 206
    assert r1.headers["content-range"] == f"bytes 0-9/{total}"
    assert int(r1.headers["content-length"]) == 10
    assert r1.content == pc[:10]

    # Open-ended slice
    r2 = hub_env.client.get(f"/api/media/{mid}/video", headers={"Range": "bytes=10-"})
    assert r2.status_code == 206
    assert r2.headers["content-range"] == f"bytes 10-{total - 1}/{total}"
    assert r2.content == pc[10:]

    # Suffix slice
    r3 = hub_env.client.get(f"/api/media/{mid}/video", headers={"Range": "bytes=-16"})
    assert r3.status_code == 206
    assert r3.headers["content-range"] == f"bytes {total - 16}-{total - 1}/{total}"
    assert r3.content == pc[-16:]

    # End past EOF clamps cleanly
    r_clamp = hub_env.client.get(f"/api/media/{mid}/video", headers={"Range": "bytes=0-99999999"})
    assert r_clamp.status_code == 206
    assert r_clamp.headers["content-range"] == f"bytes 0-{total - 1}/{total}"
    assert r_clamp.content == pc

    # Out-of-bounds and malformed ranges -> 416
    for bad_range in ("bytes=99999999-", "bytes=20-10", "bytes=0-1,2-3", "items=0-5", "bytes=-0"):
        bad = hub_env.client.get(f"/api/media/{mid}/video", headers={"Range": bad_range})
        assert bad.status_code == 416, f"Expected 416 for Range: {bad_range}"
        assert bad.headers["content-range"] == f"bytes */{total}"

    # Mobile fallback when mobile_file_name is None -> serves pc_file_name
    fallback = hub_env.client.get(f"/api/media/{mid}/video?variant=mobile")
    assert fallback.status_code == 200
    assert fallback.content == pc

    # Mobile variant when mobile_file_name IS set -> serves mobile file
    mob_id = seeded_video_file.map_with_mobile_id
    mob = hub_env.client.get(f"/api/media/{mob_id}/video?variant=mobile")
    assert mob.status_code == 200
    assert mob.content == seeded_video_file.mobile_bytes

    orig = hub_env.client.get(f"/api/media/{mob_id}/video?variant=original")
    assert orig.status_code == 200
    assert orig.content == pc

    # Thumbnail endpoint
    thumb = hub_env.client.get(f"/api/media/{mid}/thumbnail")
    assert thumb.status_code == 200
    assert thumb.headers["content-type"].startswith("image/")
    assert thumb.content == seeded_video_file.thumb_bytes

    # Unknown valid ID -> 404
    assert hub_env.client.get("/api/media/999999999999/video").status_code == 404


def test_media_and_apk_reject_path_traversal(hub_env, tmp_path: Path):
    # Path traversal in map_id
    assert hub_env.client.get("/api/media/..%2F..%2Fetc/video").status_code in (400, 404)
    assert hub_env.client.get("/api/media/invalid-id/video").status_code == 400
    assert hub_env.client.get("/api/media/invalid-id/thumbnail").status_code == 400

    # Secret file outside data dirs
    secret_file = tmp_path / "secret.txt"
    secret_file.write_text("TOP-SECRET", encoding="utf-8")

    # Traversal in DB mobile_file_name must return 400 and NOT fall back to pc_file_name
    (hub_env.paths.videos_dir / "safe.mp4").write_bytes(b"SAFE")
    _seed_series_and_map(
        hub_env.repo,
        map_id="261220140099",
        pc_file_name="safe.mp4",
        mobile_file_name="../../secret.txt",
        thumbnail_file_name="../../secret.txt",
    )
    assert hub_env.client.get("/api/media/261220140099/video?variant=mobile").status_code == 400
    assert hub_env.client.get("/api/media/261220140099/thumbnail").status_code == 400

    # Symlink escaping videos_dir must also be rejected (guard for unprivileged Windows CI)
    escape_link = hub_env.paths.videos_dir / "escape.mp4"
    try:
        escape_link.symlink_to(secret_file)
    except (OSError, NotImplementedError):
        pass
    else:
        hub_env.repo.update_map_media("261220140099", mobile_file_name="escape.mp4")
        assert hub_env.client.get("/api/media/261220140099/video?variant=mobile").status_code == 400

    # Missing APK latest.json -> null on /latest, 404 on /download
    assert hub_env.client.get("/api/app/apk/latest").status_code == 200
    assert hub_env.client.get("/api/app/apk/latest").json() is None
    assert hub_env.client.get("/api/app/apk/download").status_code == 404

    # Bad APK latest.json entries with traversal / separators
    for bad_name in ("../evil.apk", "sub/evil.apk", "sub\\evil.apk", "bad..apk"):
        bad_meta = {
            "version_code": 1,
            "version_name": "0.0.1",
            "file_name": bad_name,
            "sha256": "0" * 64,
            "release_notes": "",
        }
        (hub_env.paths.apk_dir / "latest.json").write_text(
            json.dumps(bad_meta), encoding="utf-8"
        )
        assert hub_env.client.get("/api/app/apk/latest").status_code == 400
        assert hub_env.client.get("/api/app/apk/download").status_code == 400
        # Sync manifest gracefully degrades latest_apk to None
        manifest = hub_env.client.get("/api/sync/manifest")
        assert manifest.status_code == 200
        assert manifest.json()["latest_apk"] is None


def test_sync_manifest_progress_merge_and_apk_download(hub_env, seeded_apk_release):
    series, map_active = _seed_series_and_map(
        hub_env.repo,
        map_id="261220140010",
        updated_at="2026-12-20T12:00:00Z",
    )
    map_deleted = hub_env.repo.create_map_video(
        {
            "id": "261220140011",
            "series_id": series["id"],
            "map_number": 2,
            "map_name": "Bind",
            "title": "Fnatic vs Sentinels - Bind",
            "status": "ready",
            "created_at": "2026-12-20T11:00:00Z",
            "updated_at": "2026-12-20T11:00:00Z",
        }
    )
    hub_env.repo.soft_delete_map(map_deleted["id"])

    # LWW watch progress merge
    p1 = hub_env.client.post(
        "/api/sync/progress",
        json={
            "items": [
                {
                    "map_video_id": map_active["id"],
                    "position_sec": 320.5,
                    "completed": False,
                    "updated_at": "2026-12-20T14:00:00Z",
                }
            ]
        },
    )
    assert p1.status_code == 200
    assert p1.json()["merged"][0]["position_sec"] == 320.5

    # Older timestamp does not overwrite newer state
    p2 = hub_env.client.post(
        "/api/sync/progress",
        json={
            "items": [
                {
                    "map_video_id": map_active["id"],
                    "position_sec": 50.0,
                    "completed": False,
                    "updated_at": "2026-12-20T13:00:00Z",
                }
            ]
        },
    )
    assert p2.status_code == 200
    assert p2.json()["merged"][0]["position_sec"] == 320.5

    # Newer timestamp wins
    p3 = hub_env.client.post(
        "/api/sync/progress",
        json={
            "items": [
                {
                    "map_video_id": map_active["id"],
                    "position_sec": 1800.0,
                    "completed": True,
                    "updated_at": "2026-12-20T15:00:00Z",
                }
            ]
        },
    )
    assert p3.status_code == 200
    assert p3.json()["merged"][0]["completed"] is True

    # Bad timestamp -> 400
    assert (
        hub_env.client.post(
            "/api/sync/progress",
            json={"items": [{"map_video_id": map_active["id"], "position_sec": 1.0, "updated_at": "bad-ts"}]},
        ).status_code
        == 400
    )
    assert hub_env.client.get("/api/sync/manifest?since=not-a-timestamp").status_code == 400

    # Full manifest includes series, map_videos, player_stats, deleted_ids, latest_apk
    manifest_resp = hub_env.client.get("/api/sync/manifest")
    assert manifest_resp.status_code == 200
    manifest = manifest_resp.json()
    assert len(manifest["series"]) == 1
    assert [m["id"] for m in manifest["map_videos"]] == [map_active["id"]]
    assert len(manifest["player_stats"][map_active["id"]]) == 10
    assert manifest["deleted_ids"] == [map_deleted["id"]]
    assert manifest["latest_apk"]["version_code"] == 123
    assert manifest["latest_apk"]["sha256"] == seeded_apk_release.sha256
    assert manifest["latest_apk"]["file_size"] == len(seeded_apk_release.apk_bytes)

    # Incremental manifest with future `since` excludes older map_video
    future = hub_env.client.get("/api/sync/manifest?since=2099-01-01T00:00:00Z")
    assert future.status_code == 200
    assert future.json()["map_videos"] == []
    assert future.json()["deleted_ids"] == []
    assert future.json()["latest_apk"]["sha256"] == seeded_apk_release.sha256

    # APK metadata endpoint
    latest = hub_env.client.get("/api/app/apk/latest")
    assert latest.status_code == 200
    assert latest.json()["file_name"] == seeded_apk_release.file_name
    assert latest.json()["sha256"] == seeded_apk_release.sha256
    assert latest.json()["file_size"] == len(seeded_apk_release.apk_bytes)

    # APK full download matches SHA-256 and exact MIME type
    dl = hub_env.client.get("/api/app/apk/download")
    assert dl.status_code == 200
    assert dl.headers["content-type"] == "application/vnd.android.package-archive"
    assert dl.headers["accept-ranges"] == "bytes"
    assert hashlib.sha256(dl.content).hexdigest() == seeded_apk_release.sha256

    # APK Range download
    dl_range = hub_env.client.get(
        "/api/app/apk/download", headers={"Range": "bytes=0-31"}
    )
    assert dl_range.status_code == 206
    assert dl_range.headers["content-range"] == f"bytes 0-31/{len(seeded_apk_release.apk_bytes)}"
    assert dl_range.content == seeded_apk_release.apk_bytes[:32]


def test_lifespan_stops_worker_if_startup_fails_after_worker_start(monkeypatch, tmp_path: Path):
    app = create_app(data_paths=_make_paths(tmp_path), enable_mdns=True)
    stop_calls = 0
    real_stop = app.state.worker.stop

    async def _tracking_stop() -> None:
        nonlocal stop_calls
        stop_calls += 1
        await real_stop()

    def _boom():
        raise RuntimeError("settings read failed")

    monkeypatch.setattr(app.state.worker, "stop", _tracking_stop)
    monkeypatch.setattr(app.state.repo, "get_settings", _boom)

    with pytest.raises(RuntimeError, match="settings read failed"):
        with TestClient(app):
            pass

    assert stop_calls == 1


def test_cors_private_network_access_preflight_and_response(hub_env):
    preflight = hub_env.client.options(
        "/api/pair/pin",
        headers={
            "Origin": "https://localhost",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
            "Access-Control-Request-Private-Network": "true",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == "https://localhost"
    assert preflight.headers.get("access-control-allow-private-network") == "true"

    health = hub_env.client.get(
        "/api/health",
        headers={
            "Origin": "http://localhost",
            "Access-Control-Request-Private-Network": "true",
        },
    )
    assert health.status_code == 200
    assert health.headers.get("access-control-allow-origin") == "http://localhost"
    assert health.headers.get("access-control-allow-private-network") == "true"


def test_udp_lan_discovery_responder_replies_with_hub_metadata():
    import socket as _socket
    from valo_hub.discovery.lan import DISCOVERY_MAGIC, LanDiscoveryResponder

    responder = LanDiscoveryResponder(
        hub_port=8742,
        hub_name="TEST-PC",
        listen_port=0,
        ip_provider=lambda: "192.168.1.147",
    )
    responder.start()
    try:
        assert responder.bound_port is not None and responder.bound_port > 0
        with _socket.socket(_socket.AF_INET, _socket.SOCK_DGRAM) as client:
            client.settimeout(2.0)
            client.sendto(DISCOVERY_MAGIC, ("127.0.0.1", responder.bound_port))
            raw, _ = client.recvfrom(4096)
        payload = json.loads(raw.decode("utf-8"))
        assert payload["app"] == "valo-univr"
        assert payload["name"] == "TEST-PC"
        assert payload["host"] == "192.168.1.147"
        assert payload["port"] == 8742
    finally:
        responder.stop()


def test_mdns_broadcaster_allows_name_change_and_reregisters_on_ip_change(monkeypatch):
    from valo_hub.discovery import lan

    registered: list[tuple[str, bool, bytes]] = []
    closed = 0

    class FakeZeroconf:
        def register_service(self, info, allow_name_change: bool = False):
            registered.append((info.name, allow_name_change, info.addresses[0]))

        def unregister_service(self, _info):
            pass

        def close(self):
            nonlocal closed
            closed += 1

    current_ip = ["192.168.1.163"]
    monkeypatch.setattr(lan, "Zeroconf", FakeZeroconf)
    monkeypatch.setattr(lan, "detect_lan_ip", lambda: current_ip[0])

    broadcaster = lan.MdnsBroadcaster(port=8742, hub_name="valo-desk", refresh_interval_sec=0.05)
    broadcaster.start()
    try:
        assert len(registered) == 1
        assert registered[0][1] is True
        assert registered[0][2] == b"\xc0\xa8\x01\xa3"

        # Simulate DHCP IP change (192.168.1.163 -> 192.168.1.147)
        current_ip[0] = "192.168.1.147"
        broadcaster.refresh_if_ip_changed()

        assert len(registered) == 2
        assert registered[1][2] == b"\xc0\xa8\x01\x93"
        assert closed >= 1
    finally:
        broadcaster.stop()


def test_pair_info_includes_firewall_guidance(hub_env):
    resp = hub_env.client.get("/api/pair/info")
    assert resp.status_code == 200
    data = resp.json()
    assert "firewall_command" in data
    assert str(data["port"]) in data["firewall_command"]
    assert "firewall_active" in data
