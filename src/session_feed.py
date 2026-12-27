"""Read the public Atom feed, without credentials or video downloads."""
import json
import re
import sys
from urllib.request import urlopen
from xml.etree import ElementTree

ATOM = "{http://www.w3.org/2005/Atom}"
YT = "{http://www.youtube.com/xml/schemas/2015}"


def parse_feed(payload, channel):
    root = ElementTree.fromstring(payload)
    if root.findtext(YT + "channelId") not in (channel, channel[2:]):
        raise ValueError("Canal inesperado")
    videos = {}
    for entry in root.findall(ATOM + "entry"):
        vid = entry.findtext(YT + "videoId", "")
        title = entry.findtext(ATOM + "title", "").strip()
        if entry.findtext(YT + "channelId") == channel and title and re.fullmatch(r"[\w-]{11}", vid, re.ASCII):
            videos[vid] = title
    return videos


if __name__ == "__main__":
    channel = sys.argv[1]
    if not re.fullmatch(r"UC[\w-]{22}", channel, re.ASCII):
        raise ValueError("Canal inválido")
    with urlopen("https://www.youtube.com/feeds/videos.xml?channel_id=" + channel, timeout=12) as response:
        print(json.dumps(parse_feed(response.read(2_000_000), channel)))
