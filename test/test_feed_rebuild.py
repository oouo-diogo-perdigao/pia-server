import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "vendor/pia-podcast"
sys.path[:0] = [str(ROOT / "src"), str(VENDOR / "Plugins/Apps/podcast_automation/src"), str(VENDOR)]
try:
    import feed_rebuild
except ImportError as exc:
    raise unittest.SkipTest(f"podcast dependencies unavailable: {exc}")

FOLDER = "campaigns/Mesa"
CONFIG = {
    "campaign_details": {"Ana": {"Campanha": "Mesa", "rss_key": FOLDER + "/rss.xml", "title": "Mesa", "description": "d",
                                 "link": "https://x.org", "author": "a", "explicit": False, "closed": False, "players": {}}},
    "publication": {"brand": "Marca", "website": "https://x.org", "copyright": "c", "genre": "RPG", "comment": "", "language": "pt-BR"},
    "options": {"OWNER_EMAIL": "dono@example.org"},
}


class Storage:
    identity = {"bucket": "b"}

    def __init__(self, unstable=0):
        self.files = {f"{FOLDER}/2026-01-02 - S01E01 - Inicio.mp3": b"x"}
        self.writes, self.reads, self.unstable = [], 0, unstable

    def list_objects(self, prefix):
        self.reads += 1
        if self.reads % 2 == 0 and self.unstable:
            self.unstable -= 1
            self.files[f"{FOLDER}/2026-01-0{3 + self.unstable} - S01E0{2 + self.unstable} - Novo.mp3"] = b"y"
        return [{"Key": k, "Size": len(v), "ETag": str(hash(v)), "LastModified": "2026-01-02"} for k, v in self.files.items()]

    def getObjectIfExists(self, key):
        return self.files.get(key)

    def putObject(self, key, data, content_type=None):
        self.writes.append(key)
        self.files[key] = data

    def public_url(self, key):
        return "https://x.org/" + key


class Test(unittest.TestCase):
    def setUp(self):
        original = feed_rebuild.rss.RssTranscriptionUpdater.get_audio_duration
        feed_rebuild.rss.RssTranscriptionUpdater.get_audio_duration = staticmethod(lambda url: 60)
        self.addCleanup(setattr, feed_rebuild.rss.RssTranscriptionUpdater, "get_audio_duration", staticmethod(original))

    def test_rebuild_uses_settings_and_is_idempotent(self):
        storage = Storage()
        self.assertTrue(feed_rebuild.rebuild(CONFIG, storage, FOLDER))
        xml = storage.files[FOLDER + "/rss.xml"].decode()
        self.assertIn("dono@example.org", xml)
        self.assertIn("Inicio", xml)
        self.assertFalse(feed_rebuild.rebuild(CONFIG, storage, FOLDER))

    def test_episode_published_during_rebuild_is_kept(self):
        storage = Storage(unstable=1)
        self.assertTrue(feed_rebuild.rebuild(CONFIG, storage, FOLDER))
        self.assertIn("Novo", storage.files[FOLDER + "/rss.xml"].decode())


if __name__ == "__main__":
    unittest.main()
