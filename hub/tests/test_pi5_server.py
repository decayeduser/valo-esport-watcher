from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest

from valo_hub.app import create_app
from valo_hub.config import DataPaths
from valo_hub.db.repository import HubRepository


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


def _seed_ready_map(repo: HubRepository, paths: DataPaths) -> str:
    paths.ensure_dirs()
    series = repo.upsert_series(
        {
            "vlr_match_id": "990001",
            "vlr_url": "https://www.vlr.gg/990001/fnc-vs-sen",
            "title": "FNATIC vs Sentinels",
            "tournament": "VCT Champions 2026",
            "stage": "Grand Final",
            "match_date": "2026-10-18",
            "format": "BO3",
            "team_a_name": "FNATIC",
            "team_a_tag": "FNC",
            "team_b_name": "Sentinels",
            "team_b_tag": "SEN",
            "team_a_series_score": 2,
            "team_b_series_score": 1,
        }
    )
    map_id = "261222120001"
    (paths.videos_dir / f"{map_id}_pc.mp4").write_bytes(b"FAKE-MP4-DATA-0123456789")
    (paths.thumbnails_dir / f"{map_id}.jpg").write_bytes(b"\xff\xd8\xff\xe0THUMB")
    repo.create_map_video(
        {
            "id": map_id,
            "series_id": series["id"],
            "map_number": 1,
            "map_name": "Lotus",
            "title": "FNATIC vs Sentinels - Lotus",
            "team_a_score": 13,
            "team_b_score": 9,
            "pc_file_name": f"{map_id}_pc.mp4",
            "pc_file_size": 24,
            "mobile_file_name": f"{map_id}_pc.mp4",
            "mobile_file_size": 24,
            "thumbnail_file_name": f"{map_id}.jpg",
            "status": "ready",
        }
    )
    return map_id


@pytest.fixture
def pi5_env(tmp_path: Path):
    paths = _make_paths(tmp_path)
    app = create_app(data_paths=paths, enable_mdns=False)
    map_id = _seed_ready_map(app.state.repo, paths)
    with TestClient(app) as client:
        yield SimpleNamespace(app=app, client=client, paths=paths, repo=app.state.repo, map_id=map_id)


def test_proxied_loopback_cannot_bypass_auth(pi5_env):
    token = pi5_env.repo.get_settings()["pair_token"]
    proxied = TestClient(pi5_env.app, client=("127.0.0.1", 50000))

    for proxy_headers in (
        {"X-Forwarded-For": "100.64.0.5"},
        {"Tailscale-User-Login": "player@example.com"},
        {"Forwarded": "for=100.64.0.5;proto=https"},
        {"X-Real-IP": "100.64.0.5"},
    ):
        assert proxied.get("/api/catalog/feed", headers=proxy_headers).status_code == 401
        assert proxied.get("/api/settings", headers=proxy_headers).status_code == 401
        assert proxied.get("/api/pair/info", headers=proxy_headers).status_code == 401
        assert (
            proxied.get(f"/api/media/{pi5_env.map_id}/thumbnail", headers=proxy_headers).status_code
            == 401
        )
        authed = {**proxy_headers, "X-ValoUnivr-Token": token}
        assert proxied.get("/api/catalog/feed", headers=authed).status_code == 200
        assert proxied.get("/api/pair/info", headers=authed).status_code == 200


def test_server_mode_requires_auth_even_on_direct_loopback(pi5_env):
    pi5_env.app.state.server_mode = True
    direct = TestClient(pi5_env.app, client=("127.0.0.1", 50001))

    assert direct.get("/api/catalog/feed").status_code == 401
    status_resp = direct.get("/api/pair/status")
    assert status_resp.status_code == 200
    status_data = status_resp.json()
    assert status_data["auth_required"] is True
    assert status_data["authenticated"] is False
    assert status_data["server_mode"] is True


def test_pin_sets_httponly_cookie_and_rotation_invalidates_cookie(pi5_env):
    pi5_env.app.state.server_mode = True
    pin = pi5_env.repo.get_settings()["pair_pin"]
    client = TestClient(
        pi5_env.app,
        base_url="https://testserver",
        client=("100.64.0.12", 52000),
    )

    pair_resp = client.post(
        "/api/pair/pin",
        json={"pin": pin},
        headers={"X-Forwarded-Proto": "https"},
    )
    assert pair_resp.status_code == 200
    set_cookie = pair_resp.headers.get("set-cookie", "")
    assert "valo_univr_session=" in set_cookie
    assert "httponly" in set_cookie.lower()
    assert "samesite=lax" in set_cookie.lower()
    assert "secure" in set_cookie.lower()

    # Cookie unlocks API, media, and status
    assert client.get("/api/catalog/feed").status_code == 200
    assert client.get(f"/api/media/{pi5_env.map_id}/thumbnail").status_code == 200
    assert client.get("/api/pair/status").json()["authenticated"] is True

    # Rotating pair_token immediately invalidates previously issued cookie
    pi5_env.repo.update_settings({"pair_token": "b" * 32})
    assert client.get("/api/catalog/feed").status_code == 401
    assert client.get("/api/pair/status").json()["authenticated"] is False

    # Re-pair and test logout clears cookie
    assert client.post("/api/pair/pin", json={"pin": pin}).status_code == 200
    assert client.get("/api/catalog/feed").status_code == 200
    logout_resp = client.post("/api/pair/logout")
    assert logout_resp.status_code == 200
    assert client.get("/api/catalog/feed").status_code == 401


def test_query_token_only_allowed_on_media_get(pi5_env):
    pi5_env.app.state.server_mode = True
    token = pi5_env.repo.get_settings()["pair_token"]
    remote = TestClient(pi5_env.app, client=("100.64.0.22", 52000))

    # Allowed on GET /api/media/*
    assert remote.get(f"/api/media/{pi5_env.map_id}/thumbnail?token={token}").status_code == 200
    assert remote.get(f"/api/media/{pi5_env.map_id}/video?variant=original&token={token}").status_code == 200
    assert remote.get(f"/api/media/{pi5_env.map_id}/thumbnail?token=wrong").status_code == 401

    # Strictly rejected on non-media endpoints
    assert remote.get(f"/api/catalog/feed?token={token}").status_code == 401
    assert remote.get(f"/api/settings?token={token}").status_code == 401
    assert remote.get(f"/api/pair/info?token={token}").status_code == 401


def test_pair_info_emits_base_url_from_public_url_or_forwarded_headers(pi5_env):
    token = pi5_env.repo.get_settings()["pair_token"]
    remote = TestClient(pi5_env.app, client=("100.64.0.99", 53000))

    # 1. Explicit public_url wins
    pi5_env.app.state.public_url = "https://valo-pi.tail1234.ts.net/"
    r1 = remote.get("/api/pair/info", headers={"X-ValoUnivr-Token": token})
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["base_url"] == "https://valo-pi.tail1234.ts.net"
    qr1 = json.loads(d1["qr_payload"])
    assert qr1["base_url"] == "https://valo-pi.tail1234.ts.net"
    assert qr1["token"] == token

    # 2. Forwarded proxy headers fallback when public_url is unset
    pi5_env.app.state.public_url = None
    r2 = remote.get(
        "/api/pair/info",
        headers={
            "X-ValoUnivr-Token": token,
            "X-Forwarded-Proto": "https",
            "X-Forwarded-Host": "pi5.tailnet.ts.net",
        },
    )
    assert r2.status_code == 200
    assert r2.json()["base_url"] == "https://pi5.tailnet.ts.net"

    # 3. Direct LAN fallback
    r3 = remote.get("/api/pair/info", headers={"X-ValoUnivr-Token": token})
    assert r3.status_code == 200
    d3 = r3.json()
    assert d3["base_url"] == f"http://{d3['host']}:{d3['port']}"


def test_local_import_blocked_in_server_mode_without_import_dir(pi5_env, tmp_path: Path):
    pi5_env.app.state.server_mode = True
    token = pi5_env.repo.get_settings()["pair_token"]
    remote = TestClient(pi5_env.app, client=("100.64.0.55", 54000))

    outside_file = tmp_path / "outside.mp4"
    outside_file.write_bytes(b"fake")
    payload = {
        "source_path": str(outside_file),
        "title": "A vs B",
        "tournament": "Test",
        "match_date": "2026-12-22",
        "format": "BO1",
        "team_a_name": "A",
        "team_a_tag": "A",
        "team_b_name": "B",
        "team_b_tag": "B",
        "map_name": "Lotus",
    }

    # Blocked without import_dir
    pi5_env.app.state.import_dir = None
    assert (
        remote.post("/api/ingest/local", json=payload, headers={"X-ValoUnivr-Token": token}).status_code
        == 403
    )

    # Configured import_dir still blocks files outside import_dir
    import_dir = tmp_path / "imports"
    import_dir.mkdir()
    pi5_env.app.state.import_dir = import_dir
    assert (
        remote.post("/api/ingest/local", json=payload, headers={"X-ValoUnivr-Token": token}).status_code
        == 403
    )

    # File inside import_dir passes containment gate
    inside_file = import_dir / "vod.mp4"
    inside_file.write_bytes(b"fake")
    pi5_env.app.state.worker.import_local_file = lambda map_id, _src: pi5_env.repo.update_map_status(
        map_id, "ready"
    )
    ok_payload = {**payload, "source_path": str(inside_file)}
    ok_resp = remote.post("/api/ingest/local", json=ok_payload, headers={"X-ValoUnivr-Token": token})
    assert ok_resp.status_code == 200
    assert ok_resp.json()["status"] == "ready"


def test_static_ui_dist_serves_spa_and_preserves_api_404_and_blocks_traversal(tmp_path: Path):
    paths = _make_paths(tmp_path)
    ui_dist = tmp_path / "ui-dist"
    (ui_dist / "assets").mkdir(parents=True)
    (ui_dist / "index.html").write_text("<html><body>VALO_SPA_INDEX</body></html>", encoding="utf-8")
    (ui_dist / "assets" / "app.js").write_text("console.log('valo');", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("TOP_SECRET", encoding="utf-8")

    app = create_app(data_paths=paths, enable_mdns=False, ui_dist=ui_dist)
    with TestClient(app) as client:
        root_resp = client.get("/")
        assert root_resp.status_code == 200
        assert "VALO_SPA_INDEX" in root_resp.text

        spa_resp = client.get("/series/123")
        assert spa_resp.status_code == 200
        assert "VALO_SPA_INDEX" in spa_resp.text

        asset_resp = client.get("/assets/app.js")
        assert asset_resp.status_code == 200
        assert "console.log('valo')" in asset_resp.text

        api_missing = client.get("/api/does-not-exist")
        assert api_missing.status_code == 404
        assert "VALO_SPA_INDEX" not in api_missing.text
        assert api_missing.headers.get("content-type", "").startswith("application/json")

        traversal = client.get("/%2e%2e/secret.txt")
        assert traversal.status_code in (400, 404)
        assert "TOP_SECRET" not in traversal.text


def test_default_mobile_quality_is_original_single_1080p_file(pi5_env):
    from valo_hub.db.schema import default_settings

    assert default_settings()["mobile_quality"] == "original"
    settings = pi5_env.client.get("/api/settings").json()
    assert settings["mobile_quality"] == "original"
    assert settings["pc_max_height"] == "1080"


def test_cli_pair_info_prints_pin_url_and_supports_rotation(tmp_path: Path, capsys):
    from valo_hub.app import run_pair_info_command

    paths = _make_paths(tmp_path)
    paths.ensure_dirs()
    repo = HubRepository(paths.db_path)
    repo.init_db()
    before = repo.get_settings()

    info = run_pair_info_command(
        paths,
        public_url="https://valo-pi.tail.ts.net",
        rotate_pin=True,
        rotate_token=True,
    )
    after = repo.get_settings()
    out = capsys.readouterr().out

    assert info["base_url"] == "https://valo-pi.tail.ts.net"
    assert after["pair_token"] != before["pair_token"]
    assert len(after["pair_pin"]) == 6 and after["pair_pin"].isdigit()
    assert info["pin"] == after["pair_pin"]
    assert info["token"] == after["pair_token"]
    assert "https://valo-pi.tail.ts.net" in out
    assert after["pair_pin"] in out
    assert '"base_url":"https://valo-pi.tail.ts.net"' in out


def test_cors_allows_tailscale_https_and_custom_origins(tmp_path: Path):
    paths = _make_paths(tmp_path)
    app = create_app(
        data_paths=paths,
        enable_mdns=False,
        cors_origins=["https://valo.custom.example"],
    )
    with TestClient(app) as client:
        ts_preflight = client.options(
            "/api/pair/pin",
            headers={
                "Origin": "https://valo-pi.tail1234.ts.net",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,x-valounivr-token",
            },
        )
        assert ts_preflight.status_code == 200
        assert ts_preflight.headers.get("access-control-allow-origin") == "https://valo-pi.tail1234.ts.net"
        assert ts_preflight.headers.get("access-control-allow-credentials") == "true"

        custom_preflight = client.options(
            "/api/health",
            headers={
                "Origin": "https://valo.custom.example",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert custom_preflight.status_code == 200
        assert custom_preflight.headers.get("access-control-allow-origin") == "https://valo.custom.example"


def test_pin_rate_limit_ignores_spoofed_xff_and_uses_rightmost_for_loopback_proxy(
    tmp_path: Path,
):
    paths = _make_paths(tmp_path)
    app = create_app(data_paths=paths, enable_mdns=False, server_mode=True)
    with TestClient(app, client=("192.168.1.99", 41000)) as lan_client:
        for idx in range(5):
            resp = lan_client.post(
                "/api/pair/pin",
                json={"pin": "000000"},
                headers={"X-Forwarded-For": f"203.0.113.{idx + 1}"},
            )
            assert resp.status_code == 401
        blocked = lan_client.post(
            "/api/pair/pin",
            json={"pin": "000000"},
            headers={"X-Forwarded-For": "203.0.113.99"},
        )
        assert blocked.status_code == 429

    # Loopback proxy: spoofing the leftmost XFF entry must not bypass rate limit
    app_proxy = create_app(data_paths=paths, enable_mdns=False, server_mode=True)
    with TestClient(app_proxy, client=("127.0.0.1", 41001)) as proxy_client:
        for idx in range(5):
            resp = proxy_client.post(
                "/api/pair/pin",
                json={"pin": "000000"},
                headers={"X-Forwarded-For": f"198.51.100.{idx + 1}, 100.64.0.55"},
            )
            assert resp.status_code == 401
        blocked_proxy = proxy_client.post(
            "/api/pair/pin",
            json={"pin": "000000"},
            headers={"X-Forwarded-For": "198.51.100.99, 100.64.0.55"},
        )
        assert blocked_proxy.status_code == 429


def test_migrate_from_pc_sqlite_block_succeeds_on_real_schema(tmp_path: Path):
    import re
    import subprocess
    import sys

    script_path = Path(__file__).resolve().parents[2] / "deploy" / "pi5" / "migrate-from-pc.sh"
    script_text = script_path.read_text(encoding="utf-8")
    match = re.search(r"<<'PY'\n(.*?)\nPY", script_text, flags=re.DOTALL)
    assert match is not None, "Expected inline Python migration block in migrate-from-pc.sh"
    py_code = match.group(1)

    paths = _make_paths(tmp_path)
    paths.ensure_dirs()
    repo = HubRepository(paths.db_path)
    repo.init_db()
    repo.update_settings({"mobile_quality": "720p_mobile"})
    assert repo.get_settings()["mobile_quality"] == "720p_mobile"

    proc = subprocess.run(
        [sys.executable, "-c", py_code, str(paths.root), "0"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"stderr: {proc.stderr}\nstdout: {proc.stdout}"
    assert repo.get_settings()["mobile_quality"] == "original"

