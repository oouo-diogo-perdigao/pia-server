import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from session_feed import parse_feed


class FeedTest(unittest.TestCase):
    def test_short_channel_id_and_wrong_entries(self):
        feed = """<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
        <yt:channelId>abc</yt:channelId>
        <entry><yt:channelId>UCabc</yt:channelId><yt:videoId>01234567890</yt:videoId><title>A &amp; B</title></entry>
        <entry><yt:channelId>UCdef</yt:channelId><yt:videoId>01234567891</yt:videoId><title>C</title></entry>
        </feed>"""
        self.assertEqual(parse_feed(feed, "UCabc"), {"01234567890": "A & B"})
        with self.assertRaises(ValueError):
            parse_feed(feed, "UCdef")
