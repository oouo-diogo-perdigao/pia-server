"""Mesa nova, sem áudio publicado, começa em S01E01."""

import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "vendor/pia-podcast"
sys.path[:0] = [str(ROOT / "src"), str(VENDOR / "Plugins/Apps/podcast_automation/src"), str(VENDOR)]
try:
    from podcast_automation import server_worker
    from podcast_automation.audioManager import AudioManager
except ImportError as exc:
    raise unittest.SkipTest(f"podcast dependencies unavailable: {exc}")

RSS = "campaigns/Mesa/rss.xml"
TABLE = {"Mestre": {"Campanha": "Mesa", "rss_key": RSS, "players": {}}}


class Storage:
    def __init__(self, objects=()):
        self.objects = list(objects)

    def getObject(self, key):
        raise FileNotFoundError(key)

    def list_objects(self, prefix):
        return [item for item in self.objects if item["Key"].startswith(prefix)]


class Test(unittest.TestCase):
    def prepare(self, storage):
        folder = Path(tempfile.mkdtemp())
        data = folder / "pia_data"
        data.mkdir()
        (data / "mestre_disc.flac").write_bytes(b"x")
        build = getattr(server_worker, "_SessionAudio", AudioManager)
        return build(
            "20261227003906000-x.aup.zip",
            str(folder),
            {"mestre_disc": "Mestre"},
            TABLE,
            storage,
            recording_metadata={},
        )

    def test_empty_table_starts_at_first_episode(self):
        storage = Storage()
        self.assertEqual(server_worker._PublicationFeed(RSS, storage).next_number(False), (1, 1))
        self.assertEqual(server_worker._PublicationFeed(RSS, storage).next_number(True), (1, 1))
        audio = self.prepare(storage)
        self.assertEqual((audio.session, audio.episode), (1, 1))

    def test_published_episode_keeps_the_next_number(self):
        storage = Storage([{"Key": "campaigns/Mesa/2026-01-02 - S01E01 - Inicio.mp3"}])
        audio = self.prepare(storage)
        self.assertEqual((audio.session, audio.episode), (1, 2))
        self.assertEqual(server_worker._PublicationFeed(RSS, storage).next_number(False), (1, 2))

    def test_audio_without_number_still_fails(self):
        storage = Storage([{"Key": "campaigns/Mesa/avulso.mp3"}])
        with self.assertRaises(RuntimeError):
            self.prepare(storage)
        with self.assertRaises(server_worker.WorkerError):
            server_worker._PublicationFeed(RSS, storage).next_number(False)


if __name__ == "__main__":
    unittest.main()
