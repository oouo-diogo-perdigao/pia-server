import io
import sys
import unittest
from pathlib import Path
from urllib.parse import quote
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from campaign_rss import parse
from session_removal import plan

BASE = "https://example.org"
FOLDER = "campaigns/RPG Tést/"
GONE, KEPT = FOLDER+"Tést - S01E02 - A Porta", FOLDER+"Tést - S01E03 - O Rio"


def item(stem):
    return f'<item><title>x</title><guid>{BASE}/{stem}.mp3</guid><enclosure url="{BASE}/{stem}.mp3"/></item>'


class Client:
    def __init__(self):
        self.docs = {s+x: b"x" for s in (GONE, KEPT) for x in (".mp3", ".txt", ".srt", ".vtt", ".resumo.json")}
        self.docs[FOLDER+"transcripts.html"] = "".join(
            f'<section id="session-{i}"><h2>{Path(s).name}</h2></section>' for i, s in enumerate((GONE, KEPT))).encode()
        self.docs[FOLDER+"rss.xml"] = ("<rss><channel>"+item(GONE)+item(KEPT)+"</channel></rss>").encode()

    def get_paginator(self, _):
        return self

    def paginate(self, Bucket, Prefix):
        return [{"Contents": [{"Key": k, "ETag": str(hash(v))} for k, v in self.docs.items() if k.startswith(Prefix)]}]

    def get_object(self, Bucket, Key):
        v = self.docs[Key]
        return {"Body": io.BytesIO(v), "ContentLength": len(v), "ETag": str(hash(v))}

    def put_object(self, Bucket, Key, Body, **_):
        self.docs[Key] = Body

    def delete_object(self, Bucket, Key, **_):
        del self.docs[Key]


class Bucket:
    name = "b"

    def __init__(self):
        self.client, self.cache = Client(), {}

    def read(self, key):
        return self.cache.setdefault(key, parse(self.client.docs[key]))

    def save(self, key):
        self.client.docs[key] = self.cache[key].ownerDocument.toxml(encoding="utf-8")


class RemovalTest(unittest.TestCase):
    def job(self, audio, **extra):
        return dict(stem=GONE, audio=audio, feeds=[FOLDER+"rss.xml"], action="preview", **extra)

    def test_raw_and_encoded_urls_select_the_same_session(self):
        for audio in (f"{BASE}/{GONE}.mp3", f"{BASE}/{quote(GONE)}.mp3"):
            with self.subTest(audio):
                bucket = Bucket()
                before = dict(bucket.client.docs)
                preview = plan(bucket, self.job(audio), BASE)
                self.assertEqual(before, bucket.client.docs)
                self.assertEqual(preview["objects"], sorted(k for k in before if k.startswith(GONE)))
                self.assertEqual(preview["feeds"], [FOLDER+"rss.xml"])
                plan(bucket, {**self.job(audio), "action": "remove", "fingerprint": preview["fingerprint"]}, BASE)
                docs = bucket.client.docs
                self.assertFalse([k for k in docs if k.startswith(GONE)])
                self.assertEqual({k: v for k, v in docs.items() if k.startswith(KEPT)},
                                 {k: v for k, v in before.items() if k.startswith(KEPT)})
                for shared in ("rss.xml", "transcripts.html"):
                    text = docs[FOLDER+shared].decode()
                    self.assertNotIn("A Porta", text)
                    self.assertIn("O Rio", text)

    def test_other_audio_is_refused(self):
        for audio in (f"{BASE}/{KEPT}.mp3", f"https://other.example/{GONE}.mp3", None):
            with self.subTest(audio), self.assertRaisesRegex(ValueError, "missing"):
                plan(Bucket(), self.job(audio), BASE)


if __name__ == "__main__":
    unittest.main()
