"""Rebuild campaign feeds and transcripts pages from the files in the bucket.

Moved or renamed episodes keep their files. The page follows the saved moves: the episode
leaves the old campaign and appears in the new one with its current number and title.
"""
import contextlib
import json
import re
import sys
from pathlib import PurePosixPath
from urllib.parse import unquote, urlsplit

from podcast_automation import rssTranscriptionUpdate as rss
from podcast_automation.server_worker import AccountObjectStorage

ATTEMPTS = 3
PAGE = "transcripts.html"
CODE = re.compile(r"S(\d+)E(\d+)", re.I)
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


class Memory:
    """Feed cache that lasts for this process. An empty cache forces the first rebuild."""

    def __init__(self, _scope):
        self.data = {"folders": {}, "durations": {}}

    def save(self):
        pass


def label(stem, move):
    """Name shown on the page: date, current code and current title."""
    found = CODE.search(stem)
    date = DATE.match(stem)
    title = stem[found.end():] if found else stem[date.end():] if date else stem
    code = f"S{move['season']:02d}E{move['episode']:02d}"
    title = move.get("title") or title.strip(" -–—:")
    return " - ".join(part for part in (date and date[0], code, title) if part)


def order(episode):
    found = CODE.search(episode["title"])
    return (0, int(found[1]), int(found[2]), episode["title"]) if found else (1, 0, 0, episode["title"])


class Updater(rss.RssTranscriptionUpdater):
    def __init__(self, storage, moves):
        super().__init__(storage)
        self.moves = {}
        base = unquote(urlsplit(storage.public_url("")).path).strip("/")
        for move in moves:
            key = unquote(urlsplit(move["audio"]).path).strip("/")
            key = key[len(base):].strip("/") if base else key
            self.moves[str(PurePosixPath(key).with_suffix(""))] = move

    def build_feed_html(self, episodes, cover, details):
        folder = details["rss_key"].rsplit("/", 1)[0]
        listed = []
        for episode in episodes:
            move = self.moves.get(folder + "/" + episode["title"])
            if not move:
                listed.append(episode)
            elif move["target"] == details["rss_key"]:
                listed.append({**episode, "title": label(episode["title"], move)})
        for stem, move in self.moves.items():
            source, name = stem.rsplit("/", 1)
            if source == folder or move["target"] != details["rss_key"]:
                continue
            text = self.obj_storage.getObjectIfExists(stem + ".txt")
            if text is not None:
                listed.append({"title": label(name, move), "content": text.decode("utf-8")})
        if self.moves:
            listed.sort(key=order)
        return super().build_feed_html(listed, cover, details)

    def write_page(self, table, objects):
        folder = table["rss_key"].rsplit("/", 1)[0]
        details = {**table, "title": table.get("title") or table["Campanha"]}
        texts = sorted((o for o in objects if o["Key"].lower().endswith(".txt")), key=lambda o: o["Key"])
        html = self.build_feed_html([self.build_transcription(o) for o in texts], self.find_cover(objects), details)
        self.obj_storage.putObject(f"{folder}/{PAGE}", html.encode("utf-8"), content_type="text/html; charset=utf-8")

    def write_empty_feed(self, table, objects):
        details = {**table, "title": table.get("title") or table["Campanha"]}
        xml = self.build_feed_xml([], self.find_cover(objects), details)
        self.obj_storage.putObject(table["rss_key"], xml.encode("utf-8"), content_type="application/rss+xml")


def etags(objects):
    return {o["Key"]: o["ETag"] for o in objects}


def create(config, storage, moves):
    options = config.get("options") or {}
    rss.get_config = lambda: config
    rss.option = lambda name, default=None: options.get(name, default)
    rss.env_bool = lambda _name, default=False: default
    rss.FeedCache = Memory
    return Updater(storage, moves)


def ensure(updater, table, page):
    """Create what is missing and refresh an outdated page. Returns the page version."""
    folder = table["rss_key"].rsplit("/", 1)[0]
    key = f"{folder}/{PAGE}"
    objects = updater.folder_objects(folder)
    found = etags(objects)
    feed = updater.obj_storage.getObjectIfExists(table["rss_key"]) if table["rss_key"] in found and not page else b"<item>"
    # An empty feed is written again when the cover or the campaign details change.
    if table["rss_key"] not in found or b"<item" not in feed:
        updater.write_empty_feed(table, objects)
    # The publisher does not know about moves, so a page it replaced must be written again.
    involved = any(m["target"] == table["rss_key"] or table["rss_key"] in m["origins"] for m in updater.moves.values())
    if key in found and page and (page == found[key] or not involved):
        return page
    updater.write_page(table, objects)
    return etags(updater.folder_objects(folder))[key]


def rebuild(config, storage, folder, moves=()):
    updater = create(config, storage, moves)
    table = next(t for t in config["campaign_details"].values() if t["rss_key"] == folder + "/rss.xml")
    before = etags(updater.folder_objects(folder))
    for _ in range(ATTEMPTS):
        updater.rebuild_podcast_feed(folder)
        # The updater only keeps the folder in its cache when no source file changed meanwhile.
        if folder in updater.cache.data["folders"]:
            break
    else:
        raise RuntimeError("unstable")
    objects = updater.folder_objects(folder)
    # The updater writes no page without a TXT in the folder, even when moved episodes have one.
    page = ensure(updater, table, None if not any(k.lower().endswith(".txt") for k in etags(objects))
                  else etags(objects).get(f"{folder}/{PAGE}"))
    after = etags(updater.folder_objects(folder))
    return {"changed": before != after, "page": page}


def pages(config, storage, items, moves):
    updater = create(config, storage, moves)
    return {"pages": {i["table"]["rss_key"]: ensure(updater, i["table"], i["page"]) for i in items}}


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    with contextlib.redirect_stdout(sys.stderr):
        storage = AccountObjectStorage(payload["storage"], payload["config"]["publication"]["brand"])
        if payload["action"] == "pages":
            result = pages(payload["config"], storage, payload["items"], payload["moves"])
        else:
            result = rebuild(payload["config"], storage, payload["folder"], payload["moves"])
    print(json.dumps(result))
