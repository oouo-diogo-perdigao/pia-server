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
        return [{"Key": k, "Size": len(v), "ETag": str(hash(v)), "LastModified": "2026-01-02"} for k, v in self.files.items() if k.startswith(prefix)]

    def getObject(self, key):
        return self.files[key]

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
        self.assertTrue(feed_rebuild.rebuild(CONFIG, storage, FOLDER)["changed"])
        xml = storage.files[FOLDER + "/rss.xml"].decode()
        self.assertIn("dono@example.org", xml)
        self.assertIn("Inicio", xml)
        self.assertFalse(feed_rebuild.rebuild(CONFIG, storage, FOLDER)["changed"])

    def test_episode_published_during_rebuild_is_kept(self):
        storage = Storage(unstable=1)
        self.assertTrue(feed_rebuild.rebuild(CONFIG, storage, FOLDER)["changed"])
        self.assertIn("Novo", storage.files[FOLDER + "/rss.xml"].decode())

    def test_new_campaign_gets_empty_feed_and_page_then_a_cover(self):
        storage = Storage()
        storage.files = {}
        table = CONFIG["campaign_details"]["Ana"]
        first = feed_rebuild.pages(CONFIG, storage, [{"table": table, "page": None}], [])["pages"][table["rss_key"]]
        self.assertNotIn("<item", storage.files[table["rss_key"]].decode())
        self.assertIn("Nenhuma transcrição", storage.files[FOLDER + "/transcripts.html"].decode())
        storage.files[FOLDER + "/cover.jpg"] = b"img"
        feed_rebuild.pages(CONFIG, storage, [{"table": table, "page": None}], [])
        self.assertIn("cover.jpg", storage.files[table["rss_key"]].decode())
        self.assertTrue(first)

    def test_page_follows_moved_and_renamed_episodes(self):
        other = {**CONFIG["campaign_details"]["Ana"], "Campanha": "Gatos", "title": "Gatos", "rss_key": "campaigns/Gatos/rss.xml"}
        config = {**CONFIG, "campaign_details": {**CONFIG["campaign_details"], "Bia": other}}
        storage = Storage()
        storage.files.update({FOLDER + "/2026-01-02 - S01E01 - Inicio.txt": b"fala um", FOLDER + "/Mesa - S01E03 - Queijo & Cia.txt": b"fala tres",
                              FOLDER + "/2026-01-05 - S01E04 - Fim.txt": b"fala quatro"})
        url = "https://x.org/campaigns/Mesa/"
        moves = [{"audio": url + "Mesa - S01E03 - Queijo & Cia.mp3", "target": "campaigns/Gatos/rss.xml", "season": 1, "episode": 1,
                  "origins": [FOLDER + "/rss.xml"], "title": None},
                 {"audio": url + "2026-01-05%20-%20S01E04%20-%20Fim.mp3", "target": FOLDER + "/rss.xml", "season": 2, "episode": 1,
                  "origins": [FOLDER + "/rss.xml"], "title": "Recomeço"}]
        result = feed_rebuild.rebuild(config, storage, "campaigns/Gatos", moves)
        page = storage.files["campaigns/Gatos/transcripts.html"].decode()
        self.assertIn(">S01E01 - Queijo &amp; Cia<", page)
        self.assertIn("fala tres", page)
        self.assertIn("campaigns/Gatos/rss.xml", storage.files)
        feed_rebuild.rebuild(config, storage, FOLDER, moves)
        page = storage.files[FOLDER + "/transcripts.html"].decode()
        self.assertNotIn("fala tres", page)
        self.assertIn("2026-01-05 - S02E01 - Recomeço", page)
        # The publisher replaced the page: it is written again only where there are moves.
        storage.files["campaigns/Gatos/transcripts.html"] = b"publisher"
        items = [{"table": other, "page": result["page"]}]
        feed_rebuild.pages(config, storage, items, moves)
        self.assertIn("fala tres", storage.files["campaigns/Gatos/transcripts.html"].decode())
        storage.files["campaigns/Gatos/transcripts.html"] = b"publisher"
        feed_rebuild.pages(config, storage, items, [])
        self.assertEqual(b"publisher", storage.files["campaigns/Gatos/transcripts.html"])


if __name__ == "__main__":
    unittest.main()
