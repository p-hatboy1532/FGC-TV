"""Smoke tests for lightweight FGC TV (500 latest non-Short uploads from @TampaNeverSleeps)."""

import sys

from app import POOL_SIZE, app, fetch_channel_videos, parse_iso_duration_seconds


def test_duration_parser() -> None:
    assert parse_iso_duration_seconds("PT45S") == 45
    assert parse_iso_duration_seconds("PT1M5S") == 65
    assert parse_iso_duration_seconds("PT1H2M3S") == 3723
    print("[PASS] ISO-8601 duration parser verified")


def test_fetch_500_non_shorts() -> None:
    videos = fetch_channel_videos(POOL_SIZE)
    assert len(videos) == POOL_SIZE, f"Expected {POOL_SIZE} videos, got {len(videos)}"
    ids = [v["id"] for v in videos]
    assert len(set(ids)) == POOL_SIZE, "Expected all 500 video IDs to be unique"
    for v in videos:
        assert v.get("id") and v.get("title")
        assert "/shorts/" not in v.get("url", ""), f"Short leaked into pool: {v}"
    print(f"[PASS] Fetched {len(videos)} unique non-Short videos (latest: '{videos[0]['title'][:60]}')")


def test_flask_endpoints() -> None:
    client = app.test_client()
    health = client.get("/health")
    assert health.status_code == 200
    resp = client.get("/api/videos")
    assert resp.status_code == 200, f"Expected 200, got {resp.status_code}"
    payload = resp.get_json()
    assert payload["count"] == POOL_SIZE
    assert len(payload["videos"]) == POOL_SIZE
    print(f"[PASS] GET /health and GET /api/videos ({payload['count']} videos) succeeded")


def main() -> int:
    test_duration_parser()
    test_fetch_500_non_shorts()
    test_flask_endpoints()
    print("\nAll FGC TV smoke checks passed!")
    return 0


if __name__ == "__main__":
    sys.exit(main())
