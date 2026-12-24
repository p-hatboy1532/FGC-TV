import json
import os
import re
import time
from typing import Any

import requests
from flask import Flask, jsonify, send_from_directory

CHANNEL_VIDEOS_URL = "https://www.youtube.com/@TampaNeverSleeps/videos"
CHANNEL_ID = "UCu6S7Z0ln2llqNTLhRKFxJA"
UPLOADS_PLAYLIST_ID = "UUu6S7Z0ln2llqNTLhRKFxJA"
CHANNEL_NAME = "Tampa Never Sleeps"
POOL_SIZE = 500
MIN_DURATION_SECONDS = 65  # Exclude YouTube Shorts when using YouTube Data API v3
CACHE_TTL_SECONDS = 1800
REQUEST_TIMEOUT = 15

YOUTUBE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}
YOUTUBE_COOKIES = {
    "CONSENT": "YES+cb.20210328-17-p0.en+FX+667",
}

ISO_DURATION_RE = re.compile(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$")

_CACHE: dict[str, Any] = {"fetched_at": 0.0, "videos": []}

app = Flask(__name__, static_folder="static", static_url_path="/static")


def parse_iso_duration_seconds(duration: str) -> int:
    """Parse an ISO-8601 YouTube duration like 'PT12M34S' into total seconds."""
    match = ISO_DURATION_RE.match(duration or "")
    if not match:
        return 0
    hours = int(match.group(1) or 0)
    minutes = int(match.group(2) or 0)
    seconds = int(match.group(3) or 0)
    return hours * 3600 + minutes * 60 + seconds


def _extract_videos_and_token(obj: Any) -> tuple[list[dict[str, str]], str | None]:
    """Walk YouTube InnerTube JSON to collect regular (non-Short) videos and next continuation token."""
    videos: list[dict[str, str]] = []
    token: str | None = None
    stack = [obj]

    while stack:
        cur = stack.pop()
        if isinstance(cur, dict):
            if "lockupViewModel" in cur:
                lm = cur["lockupViewModel"]
                vid = (lm.get("contentId") or "").strip()
                ctype = (lm.get("contentType") or "").upper()
                url_path = (
                    lm.get("rendererContext", {})
                    .get("commandContext", {})
                    .get("onTap", {})
                    .get("innertubeCommand", {})
                    .get("commandMetadata", {})
                    .get("webCommandMetadata", {})
                    .get("url", "")
                )
                if vid and "SHORT" not in ctype and "/shorts/" not in url_path:
                    title = (
                        lm.get("metadata", {})
                        .get("lockupMetadataViewModel", {})
                        .get("title", {})
                        .get("content", "")
                        .strip()
                        or "Untitled Video"
                    )
                    videos.append(
                        {
                            "id": vid,
                            "title": title,
                            "url": f"https://www.youtube.com/watch?v={vid}",
                        }
                    )
            elif "videoRenderer" in cur:
                vr = cur["videoRenderer"]
                vid = (vr.get("videoId") or "").strip()
                nav_url = (
                    vr.get("navigationEndpoint", {})
                    .get("commandMetadata", {})
                    .get("webCommandMetadata", {})
                    .get("url", "")
                )
                if vid and "/shorts/" not in nav_url:
                    runs = vr.get("title", {}).get("runs", [])
                    title = (runs[0].get("text", "") if runs else "").strip() or "Untitled Video"
                    videos.append(
                        {
                            "id": vid,
                            "title": title,
                            "url": f"https://www.youtube.com/watch?v={vid}",
                        }
                    )
            elif "continuationItemRenderer" in cur:
                t = (
                    cur["continuationItemRenderer"]
                    .get("continuationEndpoint", {})
                    .get("continuationCommand", {})
                    .get("token")
                )
                if t:
                    token = t
            else:
                stack.extend(cur.values())
        elif isinstance(cur, list):
            stack.extend(reversed(cur))

    return videos, token


def fetch_channel_videos_direct(limit: int = POOL_SIZE) -> list[dict[str, str]]:
    """Fetch up to `limit` latest non-Short uploads directly from @TampaNeverSleeps's /videos tab."""
    session = requests.Session()
    resp = session.get(
        CHANNEL_VIDEOS_URL,
        headers=YOUTUBE_HEADERS,
        cookies=YOUTUBE_COOKIES,
        timeout=REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    html = resp.text

    key_match = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', html)
    ver_match = re.search(r'"INNERTUBE_CLIENT_VERSION":"([^"]+)"', html)
    data_match = re.search(r"var ytInitialData = (\{.*?\});</script>", html)
    if not (key_match and ver_match and data_match):
        raise RuntimeError("Could not parse YouTube channel videos page.")

    api_key = key_match.group(1)
    client_version = ver_match.group(1)
    vis_match = re.search(r'"VISITOR_DATA":"([^"]+)"', html)
    visitor_data = vis_match.group(1) if vis_match else ""

    initial_data = json.loads(data_match.group(1))
    tabs = (
        initial_data.get("contents", {})
        .get("twoColumnBrowseResultsRenderer", {})
        .get("tabs", [])
    )
    selected_tab = next(
        (t["tabRenderer"] for t in tabs if t.get("tabRenderer", {}).get("selected")),
        initial_data,
    )

    raw_videos, token = _extract_videos_and_token(selected_tab)
    seen: set[str] = set()
    videos: list[dict[str, str]] = []

    def add_unique(batch: list[dict[str, str]]) -> None:
        for item in batch:
            if item["id"] not in seen:
                seen.add(item["id"])
                videos.append(item)
                if len(videos) >= limit:
                    return

    add_unique(raw_videos)

    pages = 1
    max_pages = 30
    while token and len(videos) < limit and pages < max_pages:
        cont_resp = session.post(
            f"https://www.youtube.com/youtubei/v1/browse?key={api_key}",
            headers={**YOUTUBE_HEADERS, "X-Goog-Visitor-Id": visitor_data},
            json={
                "context": {
                    "client": {
                        "clientName": "WEB",
                        "clientVersion": client_version,
                        "visitorData": visitor_data,
                    }
                },
                "continuation": token,
            },
            timeout=REQUEST_TIMEOUT,
        )
        cont_resp.raise_for_status()
        batch, token = _extract_videos_and_token(cont_resp.json())
        if not batch:
            break
        add_unique(batch)
        pages += 1

    return videos[:limit]


def fetch_channel_videos_api(api_key: str, limit: int = POOL_SIZE) -> list[dict[str, str]]:
    """Fetch up to `limit` latest non-Short uploads via YouTube Data API v3 (cloud-IP safe)."""
    session = requests.Session()
    videos: list[dict[str, str]] = []
    seen: set[str] = set()
    page_token: str | None = None
    max_pages = 25
    pages = 0

    while len(videos) < limit and pages < max_pages:
        params: dict[str, Any] = {
            "part": "snippet",
            "playlistId": UPLOADS_PLAYLIST_ID,
            "maxResults": 50,
            "key": api_key,
        }
        if page_token:
            params["pageToken"] = page_token

        pl_resp = session.get(
            "https://www.googleapis.com/youtube/v3/playlistItems",
            params=params,
            timeout=REQUEST_TIMEOUT,
        )
        pl_resp.raise_for_status()
        payload = pl_resp.json()

        candidates: list[dict[str, str]] = []
        for item in payload.get("items", []):
            snippet = item.get("snippet", {})
            vid = (snippet.get("resourceId", {}).get("videoId") or "").strip()
            title = (snippet.get("title") or "").strip()
            if not vid or vid in seen or title in ("Deleted video", "Private video"):
                continue
            if "#shorts" in title.lower():
                continue
            candidates.append(
                {
                    "id": vid,
                    "title": title or "Untitled Video",
                    "url": f"https://www.youtube.com/watch?v={vid}",
                }
            )

        if candidates:
            ids_csv = ",".join(c["id"] for c in candidates)
            dur_resp = session.get(
                "https://www.googleapis.com/youtube/v3/videos",
                params={"part": "contentDetails", "id": ids_csv, "key": api_key},
                timeout=REQUEST_TIMEOUT,
            )
            dur_resp.raise_for_status()
            durations = {
                v["id"]: parse_iso_duration_seconds(
                    v.get("contentDetails", {}).get("duration", "")
                )
                for v in dur_resp.json().get("items", [])
            }

            for cand in candidates:
                if durations.get(cand["id"], 0) >= MIN_DURATION_SECONDS:
                    seen.add(cand["id"])
                    videos.append(cand)
                    if len(videos) >= limit:
                        break

        page_token = payload.get("nextPageToken")
        pages += 1
        if not page_token:
            break

    return videos[:limit]


def fetch_channel_videos(limit: int = POOL_SIZE) -> list[dict[str, str]]:
    """Use YouTube Data API v3 when YOUTUBE_API_KEY is configured, otherwise direct /videos fetch."""
    api_key = (os.environ.get("YOUTUBE_API_KEY") or "").strip()
    if api_key:
        return fetch_channel_videos_api(api_key, limit=limit)
    return fetch_channel_videos_direct(limit=limit)


def get_cached_videos(force_refresh: bool = False) -> list[dict[str, str]]:
    now = time.time()
    if (
        not force_refresh
        and _CACHE["videos"]
        and (now - _CACHE["fetched_at"]) < CACHE_TTL_SECONDS
    ):
        return _CACHE["videos"]

    videos = fetch_channel_videos(POOL_SIZE)
    _CACHE["videos"] = videos
    _CACHE["fetched_at"] = now
    return videos


@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.route("/health")
def health():
    return jsonify({"status": "ok", "cached_videos": len(_CACHE["videos"])})


@app.route("/api/videos")
def api_videos():
    try:
        videos = get_cached_videos()
    except (requests.RequestException, RuntimeError, json.JSONDecodeError) as exc:
        return jsonify({"error": f"Failed to fetch videos: {exc}"}), 502

    if not videos:
        return jsonify({"error": "No videos found for @TampaNeverSleeps."}), 404

    return jsonify(
        {
            "channel": CHANNEL_NAME,
            "count": len(videos),
            "videos": videos,
        }
    )


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    host = "0.0.0.0" if os.environ.get("WEBSITE_HOSTNAME") else "127.0.0.1"
    app.run(host=host, port=port, debug=False)
