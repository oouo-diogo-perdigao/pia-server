"""Controlled RSS operations on the enrolled bucket. No media objects are written."""
import base64
import json
import re
import sys
from urllib.parse import quote, unquote, urlsplit
from xml.dom import minidom

ITUNES = "http://www.itunes.com/dtds/podcast-1.0.dtd"
FEED = re.compile(r"campaigns/[^/]+/rss\.xml")
# Published names are "2026-01-02 - S01E02 - Title" or "Campaign - S01E02 - Title".
CODE = re.compile(r"^(?:.{1,250}? - )??S\d+E\d+\s*[-–—:]\s*", re.I)
DATE = re.compile(r"^\d{4}-\d\d-\d\d - ")


def children(node, name):
    return [n for n in node.childNodes if n.nodeType == n.ELEMENT_NODE and n.tagName == name]


def field(node, name):
    return next(iter(children(node, name)), None)


def text(node, name):
    child = field(node, name)
    return "".join(n.data for n in child.childNodes if n.nodeType in (3, 4)).strip() if child else ""


def put(node, name, value):
    child = field(node, name)
    if child and text(node, name) == value:
        return
    if not child:
        child = node.ownerDocument.createElement(name)
        node.appendChild(child)
    for n in list(child.childNodes):
        child.removeChild(n)
    child.appendChild(node.ownerDocument.createTextNode(value))


def parse(data):
    if len(data) > 8_000_000 or b"<!DOCTYPE" in data.upper():
        raise ValueError("invalid feed")
    doc = minidom.parseString(data.decode("utf8"))
    if doc.documentElement.tagName != "rss" or len(children(doc.documentElement, "channel")) != 1:
        raise ValueError("invalid channel")
    return field(doc.documentElement, "channel")


def metadata(ch):
    return dict(title=text(ch, "title"), description=text(ch, "itunes:summary") or text(ch, "description"),
                author=text(ch, "itunes:author"), link=text(ch, "link"),
                explicit=text(ch, "itunes:explicit").lower() in ("true", "yes", "1"))


def edit(ch, data):
    root = ch.ownerDocument.documentElement
    root.setAttribute("xmlns:itunes", ITUNES)
    for tag, value in {"title": data["title"], "itunes:subtitle": data["title"],
                       "description": data["description"], "itunes:summary": data["description"],
                       "itunes:author": data["author"], "link": data["link"],
                       "itunes:explicit": "yes" if data["explicit"] else "no"}.items():
        put(ch, tag, value)
    image = field(ch, "image")
    if image:
        put(image, "title", data["title"])
        put(image, "link", data["link"])


def set_owner(ch, email):
    ch.ownerDocument.documentElement.setAttribute("xmlns:itunes", ITUNES)
    owner = field(ch, "itunes:owner")
    if not owner:
        owner = ch.insertBefore(ch.ownerDocument.createElement("itunes:owner"), field(ch, "item"))
        put(owner, "itunes:name", text(ch, "itunes:author") or text(ch, "title"))
    put(owner, "itunes:email", email)


def media_id(url):
    parsed = urlsplit(url)
    return (parsed.hostname, unquote(parsed.path))


def by_audio(ch, audio):
    hits = [i for i in children(ch, "item") if field(i, "enclosure") and
            media_id(field(i, "enclosure").getAttribute("url")) == media_id(audio)]
    if len(hits) > 1:
        raise ValueError("ambiguous")
    return hits[0] if hits else None


def plain_title(xml):
    return CODE.sub("", text(minidom.parseString(xml).documentElement, "title"))


def snapshot(item):
    if not text(item, "guid"):
        raise ValueError("guid")
    copy = item.cloneNode(True)
    for key, value in item.ownerDocument.documentElement.attributes.items():
        if key.startswith("xmlns:"):
            copy.setAttribute(key, value)
    return copy.toxml()


def adopt(ch, item):
    """A moved episode shows the author and the cover of the campaign it is in now."""
    author, cover = text(ch, "itunes:author"), field(ch, "itunes:image")
    if author:
        put(item, "itunes:author", author)
    image = field(item, "itunes:image")
    if cover and image and re.search(r"/cover[.](?:jpg|png)$", image.getAttribute("href"), re.I):
        image.setAttribute("href", cover.getAttribute("href"))


def prepare_destination(ch, move):
    audio, season, episode = move["audio"], move["season"], move["episode"]
    crossed = any(origin != move["target"] for origin in move.get("origins", []))
    xml = move["item"]
    if "<!DOCTYPE" in xml.upper():
        raise ValueError("xml")
    saved = minidom.parseString(xml).documentElement
    if media_id(field(saved, "enclosure").getAttribute("url")) != media_id(audio):
        raise ValueError("audio")
    current = by_audio(ch, audio)
    if current and text(current, "guid") != text(saved, "guid"):
        raise ValueError("guid")
    for other in children(ch, "item"):
        if other is current:
            continue
        if text(other, "guid") == text(saved, "guid"):
            raise ValueError("guid")
        if (text(other, "itunes:season").lstrip("0"), text(other, "itunes:episode").lstrip("0")) == (str(season), str(episode)):
            raise ValueError("conflict")
    if not current:
        current = ch.ownerDocument.importNode(saved, True)
        ch.appendChild(current)
    elif crossed:
        # The files stay in the first folder, so a rebuild never refreshes this copy. The saved one is current.
        fresh = ch.ownerDocument.importNode(saved, True)
        ch.replaceChild(fresh, current)
        current = fresh
    elif text(saved, "pubDate"):
        # A rebuild dates the episode by the file, and new tags change the file. The published date stays.
        put(current, "pubDate", text(saved, "pubDate"))
    if crossed:
        adopt(ch, current)
    if move.get("bytes"):
        field(current, "enclosure").setAttribute("length", str(move["bytes"]))
    put(current, "itunes:season", str(season))
    put(current, "itunes:episode", str(episode))
    title = f"S{season:02d}E{episode:02d} - " + (move.get("title") or CODE.sub("", text(current, "title")))
    subtitle = text(current, "itunes:subtitle")
    date = DATE.match(subtitle)
    if CODE.match(subtitle) or subtitle == text(current, "title"):
        put(current, "itunes:subtitle", (date[0] if date else "") + title)
    for tag in ("title", "itunes:title"):
        put(current, tag, title)


class Bucket:
    def __init__(self, storage):
        import boto3
        from botocore.config import Config
        self.name = storage["bucket"]
        self.public_url = storage["publicUrl"]
        self.client = boto3.client("s3", endpoint_url=storage["endpoint"], region_name=storage.get("region") or "auto",
                                   aws_access_key_id=storage["accessKeyId"], aws_secret_access_key=storage["secretAccessKey"],
                                   config=Config(connect_timeout=5, read_timeout=12, retries={"max_attempts": 2}))
        self.cache = {}

    def read(self, key):
        if not FEED.fullmatch(key) or key.split("/")[1] in (".", ".."):
            raise ValueError("key")
        if key not in self.cache:
            obj = self.client.get_object(Bucket=self.name, Key=key)
            ch = parse(obj["Body"].read(8_000_001))
            self.cache[key] = [ch, obj, ch.ownerDocument.toxml(encoding="utf-8")]
        return self.cache[key][0]

    def exists(self, key):
        if key in self.cache:
            return True
        from botocore.exceptions import ClientError
        try:
            self.client.head_object(Bucket=self.name, Key=key)
            return True
        except ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
                return False
            raise

    def copy(self, source, target):
        self.client.copy_object(Bucket=self.name, Key=target, CopySource={"Bucket": self.name, "Key": source})

    def write(self, key, data, content_type):
        self.client.put_object(Bucket=self.name, Key=key, Body=data, ContentType=content_type, CacheControl="public, max-age=300")

    def save(self, key):
        ch, obj, before = self.cache[key]
        data = ch.ownerDocument.toxml(encoding="utf-8")
        if before == data:
            return
        parse(data)
        attrs = {k: obj[k] for k in ("ContentType", "CacheControl", "ContentDisposition", "Metadata") if k in obj}
        response = self.client.put_object(Bucket=self.name, Key=key, IfMatch=obj["ETag"], Body=data, **attrs)
        obj["ETag"] = response["ETag"]
        self.cache[key][2] = data


def save_cover(bucket, key, data):
    """Replace cover.jpg in the campaign folder and keep the previous image as cover-anterior.jpg."""
    if not FEED.fullmatch(key) or key.split("/")[1] in (".", ".."):
        raise ValueError("key")
    if not data.startswith(b"\xff\xd8\xff") or len(data) > 5_000_000:
        raise ValueError("image")
    folder = key.rsplit("/", 1)[0]
    target = folder + "/cover.jpg"
    if bucket.exists(target):
        bucket.copy(target, folder + "/cover-anterior.jpg")
    bucket.write(target, data, "image/jpeg")
    return bucket.public_url.rstrip("/") + "/" + quote(target)


def execute(bucket, job):
    if job["action"] == "cover":
        return {"cover": save_cover(bucket, job["key"], base64.b64decode(job["image"], validate=True))}
    if job["action"] in ("preview", "remove"):
        from session_removal import plan
        return plan(bucket, job, bucket.public_url)
    if job["action"] in ("files", "tags"):
        import episode_files
        return (episode_files.correct if job["action"] == "files" else episode_files.retag)(bucket, job)
    if job["action"] == "import":
        return {k: metadata(bucket.read(k)) for k in job["keys"]}
    if job["action"] == "check":
        item = by_audio(bucket.read(job["source"]), job["audio"])
        if not item:
            raise ValueError("missing")
        job["item"] = snapshot(item)
        prepare_destination(bucket.read(job["target"]), job)
        return {"item": job["item"]}
    if job["action"] != "apply":
        raise ValueError("action")
    for details in job["edits"]:
        key = details["rss_key"]
        # A new campaign has no feed until the first episode. The publisher uses the saved details.
        if not bucket.exists(key):
            continue
        edit(bucket.read(key), details)
        bucket.save(key)
    for key in job.get("owners", []):
        if bucket.exists(key):
            set_owner(bucket.read(key), job["email"])
            bucket.save(key)
    for move in job["moves"]:
        target = move["target"]
        prepare_destination(bucket.read(target), move)
        # A failed second write may leave two copies. Never remove the only copy.
        bucket.save(target)
        for old in move["origins"]:
            if old == target:
                continue
            channel = bucket.read(old)
            item = by_audio(channel, move["audio"])
            if item:
                channel.removeChild(item)
                bucket.save(old)
    return {"ok": True}


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    try:
        print(json.dumps(execute(Bucket(payload["storage"]), payload["job"])))
    except ValueError as exc:
        print(json.dumps({"error": str(exc) if str(exc) in ("conflict", "missing", "guid") else "invalid"}))
