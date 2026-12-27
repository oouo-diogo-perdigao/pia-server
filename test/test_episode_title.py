"""O título no RSS começa em SxxExx, sem o nome da campanha."""
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

VENDOR = Path(__file__).resolve().parents[1] / "vendor/pia-podcast"
sys.path[:0] = [str(VENDOR / "Plugins/Apps/podcast_automation/src"), str(VENDOR)]
try:
    from podcast_automation.rssTranscriptionUpdate import RssTranscriptionUpdater
except ImportError as exc:
    raise unittest.SkipTest(f"podcast dependencies unavailable: {exc}")


class Storage:
    def public_url(self, key):
        return "https://x.org/" + key

    def getObjectIfExists(self, key):
        return None


class Test(unittest.TestCase):
    def test_title_starts_at_the_code(self):
        updater = object.__new__(RssTranscriptionUpdater)
        updater.obj_storage = Storage()
        updater.cached_audio_duration = lambda file, url: 1
        for name, title, subtitle in [
            ("Origem e Destructo - S02E36 - Admirável Mundo Novo", "S02E36 - Admirável Mundo Novo", "S02E36 - Admirável Mundo Novo"),
            ("2026-01-02 - Mesa - S01E02 - Nome", "S01E02 - Nome", "2026-01-02 - S01E02 - Nome"),
            ("2026-01-02 - S01E02 - Nome", "S01E02 - Nome", "2026-01-02 - S01E02 - Nome"),
            ("S01E02 - Antes - S01E01 - Depois", "S01E02 - Antes - S01E01 - Depois", "S01E02 - Antes - S01E01 - Depois"),
            ("Mesa - Especial", "Mesa - Especial", "Mesa - Especial"),
        ]:
            with self.subTest(name):
                file = {"Key": f"campaigns/Mesa/{name}.mp3", "Size": 1, "LastModified": datetime(2026, 1, 2, tzinfo=timezone.utc)}
                episode = updater.build_episode(file, {}, None, {"title": "Mesa"})
                self.assertEqual((episode["title"], episode["itunes"]["title"], episode["itunes"]["subtitle"]), (title, title, subtitle))
                self.assertEqual(episode["guid"], f"https://x.org/campaigns/Mesa/{name}.mp3")


if __name__ == "__main__":
    unittest.main()
