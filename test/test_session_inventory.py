import unittest
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from session_inventory import inventory


class InventoryTest(unittest.TestCase):
    def test_links_and_title_variants(self):
        stem = "campaigns/Céu/2026-01-02 - S01E02 - "
        keys = {stem+"A #1.mp3",stem+"B.vtt",stem+"A #1.resumo.json",
                "campaigns/Céu/rss.xml","musics/Tema.mp3","Jogos Arquivados/C/Antigo.mp3"}
        rows = inventory(keys,"https://example.org")
        self.assertEqual(len(rows),1)
        self.assertNotIn("Jogos Arquivados/C/Antigo",rows)
        row = rows[stem+"A #1"]
        self.assertEqual(set(row["links"]),{"MP3","VTT","Resumo","RSS"})
        self.assertIn("%231",row["links"]["MP3"])
        self.assertEqual(row["date"],"2026-01-02")

    def test_ambiguous_material_stays_separate(self):
        stem = "campaigns/X/2026-01-02 - S01E02 - "
        rows = inventory({stem+"A.mp3",stem+"B.mp3",stem+"C.srt"},"https://example.org")
        self.assertEqual(len(rows),3)
        self.assertEqual(rows[stem+"C"]["status"],"Material avulso")

    def test_covers_and_closed_campaigns(self):
        keys = {"campaigns/A/cover.jpg","campaigns/A/One.mp3","campaigns/B/Two.mp3",
                "Jogos Arquivados/C/Folder.jpg","Jogos Arquivados/C/Three.mp3"}
        rows = inventory(keys,"https://example.org",["campaigns/A/rss.xml"])
        self.assertEqual(rows["campaigns/A/One"]["cover"],"https://example.org/campaigns/A/cover.jpg")
        self.assertTrue(rows["campaigns/A/One"]["closed"])
        self.assertFalse(rows["campaigns/B/Two"]["closed"])
        self.assertNotIn("cover",rows["campaigns/B/Two"])
        self.assertNotIn("Jogos Arquivados/C/Three",rows)

    def test_closure_only_applies_to_campaigns(self):
        rows = inventory({"Ainda sem feed/A/Test.mp3", "Jogos Arquivados/B/Never.txt"},
                         "https://example.org", ["Ainda sem feed/A/rss.xml"])
        self.assertEqual(list(rows), ["Ainda sem feed/A/Test"])
        self.assertFalse(rows["Ainda sem feed/A/Test"]["closed"])
