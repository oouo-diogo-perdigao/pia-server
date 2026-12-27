"""Rebuild one campaign feed and its transcripts page from the files in the bucket."""
import contextlib
import json
import sys

from podcast_automation import rssTranscriptionUpdate as rss
from podcast_automation.server_worker import AccountObjectStorage

ATTEMPTS = 3


class Memory:
    """Feed cache that lasts for this process. An empty cache forces the first rebuild."""

    def __init__(self, _scope):
        self.data = {"folders": {}, "durations": {}}

    def save(self):
        pass


def rebuild(config, storage, folder):
    options = config.get("options") or {}
    rss.get_config = lambda: config
    rss.option = lambda name, default=None: options.get(name, default)
    rss.env_bool = lambda _name, default=False: default
    rss.FeedCache = Memory
    updater = rss.RssTranscriptionUpdater(storage)
    changed = False
    for _ in range(ATTEMPTS):
        result = updater.rebuild_podcast_feed(folder)
        changed = changed or result["rss_updated"] or result["transcripts_updated"]
        # The updater only keeps the folder in its cache when no source file changed meanwhile.
        if folder in updater.cache.data["folders"]:
            return changed
    raise RuntimeError("unstable")


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    with contextlib.redirect_stdout(sys.stderr):
        storage = AccountObjectStorage(payload["storage"], payload["config"]["publication"]["brand"])
        changed = rebuild(payload["config"], storage, payload["folder"])
    print(json.dumps({"changed": changed}))
