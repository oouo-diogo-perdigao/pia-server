"""Histórico local de publicações e mesclagem com o histórico da conta pareada."""

import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from src.user_paths import user_path

HISTORY_LIMIT = 100


def history_file_path():
    return user_path("apps/podcast_automation") / "processed-sessions.json"


def load_local_history(path=None):
    path = Path(path) if path is not None else history_file_path()
    try:
        items = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    if not isinstance(items, list):
        raise ValueError("Histórico local inválido.")
    return merge_processed_sessions(items, [])[:HISTORY_LIMIT]


def _text(value):
    return value.strip() if isinstance(value, str) else ""


def _number(value):
    if type(value) is int and value >= 0:
        return value
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,16}", value.strip()):
        return int(value)
    return None


def _http_url(value):
    url = _text(value)
    if not re.match(r"^https?://", url, flags=re.IGNORECASE):
        return ""
    try:
        parts = urlsplit(url)
        if parts.hostname and not parts.username and not parts.password:
            return url
    except ValueError:
        pass
    return ""


def _entry(item, source):
    if not isinstance(item, dict):
        return None
    title = _text(item.get("title")) or _text(item.get("winnerTitle"))
    if not title:
        return None
    supplied_links = item.get("links")
    links = {}
    if isinstance(supplied_links, dict):
        for name, value in supplied_links.items():
            url = _http_url(value)
            if url:
                links[name] = url
    return {
        "id": _text(item.get("id")),
        "title": title,
        "campaign": _text(item.get("campaign")),
        "season": _number(item.get("season")),
        "episode": _number(item.get("episode")),
        "source": source,
        "destination": _text(item.get("destination")),
        "rssKey": _text(item.get("rssKey")),
        "links": links,
        "publishedAt": _text(item.get("publishedAt")),
    }


def _timestamp(item):
    try:
        value = datetime.fromisoformat(item["publishedAt"].replace("Z", "+00:00"))
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)


def _identities(item):
    keys = set()
    if item["id"]:
        keys.add(("id", item["id"]))
    mp3 = item["links"].get("MP3") or item["links"].get("mp3")
    if mp3:
        keys.add(("mp3", mp3))
    if item["campaign"] and item["season"] is not None and item["episode"] is not None:
        keys.add((
            "episode",
            item["campaign"].casefold(),
            item["season"],
            item["episode"],
            item["title"].casefold(),
        ))
    return keys


def merge_processed_sessions(local_items, remote_items):
    entries = [
        entry
        for items, source in ((remote_items, "server"), (local_items, "local"))
        for item in items
        if (entry := _entry(item, source)) is not None
    ]
    groups = []
    for entry in sorted(entries, key=_timestamp, reverse=True):
        keys = _identities(entry)
        matching = [(old, aliases) for old, aliases in groups if keys & aliases]
        if not matching:
            groups.append((entry, keys))
            continue

        # Uma publicação pode conectar IDs antigos pelo MP3 ou pelo episódio.
        merged, aliases = matching[0]
        for other, other_keys in (*matching[1:], (entry, keys)):
            aliases.update(other_keys)
            for key, value in other.items():
                if key == "links":
                    merged["links"] = {**value, **merged["links"]}
                elif merged[key] in ("", None):
                    merged[key] = value
        for duplicate in matching[1:]:
            groups.remove(duplicate)
    return [entry for entry, _ in groups]


def record_processed_session(entry, path=None):
    from src.instance import InstanceLock

    path = Path(path) if path is not None else history_file_path()
    lock = InstanceLock(path.with_suffix(".lock"))
    deadline = time.monotonic() + 5
    while not lock.acquire():
        if time.monotonic() >= deadline:
            raise TimeoutError("Não foi possível gravar o histórico de sessões.")
        time.sleep(0.02)
    try:
        items = merge_processed_sessions([entry, *load_local_history(path)], [])
        temporary = path.with_suffix(path.suffix + ".tmp")
        temporary.write_text(
            json.dumps(items[:HISTORY_LIMIT], ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(temporary, path)
    finally:
        lock.close()
