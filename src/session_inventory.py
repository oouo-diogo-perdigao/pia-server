"""Read media names, RSS durations and transcript headers from the account's enrolled R2 bucket."""
import json
import re
import sys
from pathlib import PurePosixPath
from urllib.parse import quote

ROOTS = {"campaigns": "No acervo", "Ainda sem feed": "Sem feed"}
EPISODE = re.compile(r"^(?:(\d{4}-\d\d-\d\d) - )?(?:(S\d+E\d+) - )?(.+)$", re.I)
TYPES = {".resumo.json": "Resumo", ".txt": "Transcrição", ".srt": "SRT",
         ".vtt": "VTT", ".mp3": "MP3", ".mp4": "Vídeo", ".pdf": "PDF", ".json": "JSON"}


def inventory(keys, base, closed_feeds=()):
    def link(key):
        return base.rstrip("/") + "/" + quote(key)

    rows = {}
    extras = []
    codes = {}
    for key in sorted(keys):
        path = PurePosixPath(key)
        if len(path.parts) != 3 or path.parts[0] not in ROOTS:
            continue
        if str(path) != key or ".." in path.parts:
            continue
        suffix = next((s for s in TYPES if key.lower().endswith(s)), None)
        if not suffix:
            continue
        stem = key[:-len(suffix)]
        date, code, title = EPISODE.fullmatch(path.name[:-len(suffix)]).groups()
        group = (path.parent, date, code)
        if suffix not in (".mp3", ".mp4"):
            extras.append((stem, group, TYPES[suffix], key))
            continue
        if stem not in rows:
            rows[stem] = dict(title=title, campaign=path.parent.name, date=date, code=code,
                              status=ROOTS[path.parts[0]], links={})
            codes.setdefault(group, []).append(stem)
        links = rows[stem]["links"]
        links[TYPES[suffix]] = link(key)
        for name, label in [("rss.xml", "RSS"), ("transcripts.html", "Transcrições gerais")]:
            sibling = str(path.parent / name)
            if sibling in keys:
                links[label] = link(sibling)
    for stem, group, label, key in extras:
        matches = codes.get(group, [])
        if stem not in rows and group[1] and group[2] and len(matches) == 1:
            stem = matches[0]
        if stem not in rows:
            date, code, title = EPISODE.fullmatch(PurePosixPath(stem).name).groups()
            rows[stem] = dict(title=title, campaign=group[0].name, date=date, code=code,
                              status="Material avulso", links={})
        links = rows[stem]["links"]
        links[label if label not in links else PurePosixPath(key).name] = link(key)
    for stem, row in rows.items():
        folder = PurePosixPath(stem).parent
        row["closed"] = folder.parts[0] == "campaigns" and str(folder / "rss.xml") in closed_feeds
        for name in ("cover.jpg", "cover.png", "cover.webp", "cover.jpeg", "Folder.jpg"):
            image = str(folder / name)
            if image in keys:
                row["cover"] = link(image)
                break
    return rows


def enrich(rows, versions, cache, read):
    from urllib.parse import unquote, urlsplit
    from xml.etree import ElementTree as ET
    durations = {}
    for stem, row in rows.items():
        folder = str(PurePosixPath(stem).parent)
        feed = folder + "/rss.xml"
        txt = stem + ".txt"
        version = [versions.get(feed), versions.get(txt)]
        old = cache.get(stem, {})
        if old.get("version") == version:
            row["mediaVersion"] = version
            for key in ("seconds", "people"):
                if old.get(key):
                    row[key] = old[key]
            continue
        try:
            if version[0] and feed not in durations:
                durations[feed] = {}
                root = ET.fromstring(read(feed, 8388608))
                for item in root.iter("item"):
                    enclosure = item.find("enclosure")
                    if enclosure is None:
                        continue
                    path = unquote(urlsplit(enclosure.get("url", "")).path).lstrip("/")
                    value = (item.findtext("{*}duration") or "").strip()
                    if re.fullmatch(r"(?:\d+:){0,2}\d+(?:\.\d+)?", value):
                        seconds = sum(float(v)*60**i for i,v in enumerate(reversed(value.split(":"))))
                        if 0 < seconds < 604800:
                            durations[feed][path] = round(seconds)
            seconds = durations.get(feed, {}).get(stem + ".mp3")
            if seconds:
                row["seconds"] = seconds
            if version[1]:
                header = read(txt, 4096).decode("utf8","ignore").split("Resumo Rápido:")[0]
                names = []
                for label in ("Narrador", "Jogadores", "Ouvintes"):
                    match = re.search(r"^"+label+r":[ \t]*([^\r\n]{1,500})", header, re.M)
                    if match:
                        names.extend(n.strip() for n in match[1].split(",") if n.strip() and n.strip() not in ("-", "—"))
                if names:
                    row["people"] = list(dict.fromkeys(names))
            row["mediaVersion"] = version
        except Exception:
            durations.pop(feed, None)
            for key in ("seconds","people"):
                if old.get(key):
                    row.setdefault(key,old[key])
            print("Metadados de sessão indisponíveis", file=sys.stderr)


def main():
    import boto3
    from botocore.config import Config
    s = json.load(sys.stdin)
    client = boto3.client("s3", endpoint_url=s["endpoint"], region_name=s.get("region") or "auto",
                          aws_access_key_id=s["accessKeyId"], aws_secret_access_key=s["secretAccessKey"],
                          config=Config(connect_timeout=5, read_timeout=20, retries={"max_attempts": 2}))
    keys = {}
    for root in ROOTS:
        pages = client.get_paginator("list_objects_v2").paginate(Bucket=s["bucket"], Prefix=root + "/")
        keys.update((obj["Key"],obj.get("ETag")) for page in pages for obj in page.get("Contents", []))
    rows = inventory(keys, s["publicUrl"], s.get("closedFeeds", []))
    def read(key, size):
        response = client.get_object(Bucket=s["bucket"], Key=key, Range=f"bytes=0-{size-1}")
        with response["Body"] as stream:
            return stream.read(size)
    enrich(rows, keys, s.get("cache", {}), read)
    print(json.dumps(rows))


if __name__ == "__main__":
    main()
