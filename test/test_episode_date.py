"""Data impossível no nome do episódio não derruba o feed do servidor."""

import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "vendor/pia-podcast"
sys.path[:0] = [str(ROOT / "src"), str(VENDOR / "Plugins/Apps/podcast_automation/src"), str(VENDOR)]
try:
    from podcast_automation.rssTranscriptionUpdate import RssTranscriptionUpdater
except ImportError as exc:
    raise unittest.SkipTest(f"podcast dependencies unavailable: {exc}")

MODIFIED = datetime(2026, 3, 4, 15, 0, tzinfo=timezone.utc)


class Storage:
    identity = {"bucket": "b"}

    def public_url(self, key):
        return "https://x.org/" + key

    def getObjectIfExists(self, key):
        return None


class Test(unittest.TestCase):
    def setUp(self):
        self.updater = RssTranscriptionUpdater(Storage())
        self.updater.cached_audio_duration = lambda file, url: 1

    def episode(self, name, modified=MODIFIED):
        file = {"Key": "campaigns/Mesa/" + name, "Size": 1}
        if modified is not None:
            file["LastModified"] = modified
        return self.updater.build_episode(file, {}, None, {"title": "Mesa", "link": ""})

    def test_real_date_keeps_publication_time(self):
        episode = self.episode("2026-12-01 - Mesa.mp3")
        self.assertEqual(episode["title"], "Mesa")
        self.assertEqual(episode["date"], datetime(2026, 12, 1, 23, 0, tzinfo=timezone.utc))

    def test_impossible_dates_fall_back_to_last_modified(self):
        for name in ("2026-13-01 - Mesa.mp3", "2026-02-31 - Mesa.mp3"):
            episode = self.episode(name)
            self.assertEqual(episode["title"], "Mesa")
            self.assertEqual(episode["date"], MODIFIED)

    def test_impossible_date_without_last_modified_uses_now(self):
        before = datetime.now(timezone.utc)
        episode = self.episode("2026-02-31 - Mesa.mp3", modified=None)
        after = datetime.now(timezone.utc)
        self.assertEqual(episode["title"], "Mesa")
        self.assertGreaterEqual(episode["date"], before)
        self.assertLessEqual(episode["date"], after)


if __name__ == "__main__":
    unittest.main()
