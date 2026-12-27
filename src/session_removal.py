"""Resolve only a single session's objects. Never remove a folder or a shared feed."""
import hashlib
import html
import re
from pathlib import PurePosixPath
from urllib.parse import unquote, urlsplit

from session_inventory import inventory, ROOTS, TYPES


def strip_transcript(page, name):
    found = []
    def section(match):
        block = match.group()
        heading = re.search(r"<h[23]\b[^>]*>(.*?)</h[23]>", block, re.I | re.S)
        if heading and html.unescape(heading[1]).strip() == name:
            found.append(block)
            return ""
        return block
    edited = re.sub(r"<section\b[^>]*>.*?</section>", section, page, flags=re.I | re.S)
    if len(found) > 1:
        raise ValueError("ambiguous")
    if not found:
        if html.escape(name) in page or name in page:
            raise ValueError("unknown transcript layout")
        return page
    ident = re.match(r'<section\b[^>]*\bid="(session-\d+)"', found[0])
    if ident:
        link = r'<a\b[^>]*href="#' + re.escape(ident[1]) + r'"[^>]*>[^<]*</a>'
        edited = re.sub(link, "", edited, count=1)
    count = len(re.findall(r"<section\b", edited))
    return re.sub(r'(<p id="count"[^>]*>)\d+ sessões', lambda m: m[1]+str(count)+" sessões", edited)


def plan(bucket, job, base):
    from campaign_rss import by_audio, media_id, text
    key = job["stem"]
    path = PurePosixPath(key)
    if len(path.parts) != 3 or path.parts[0] not in ROOTS or ".." in path.parts or str(path) != key:
        raise ValueError("path")
    folder = str(path.parent) + "/"
    pages = bucket.client.get_paginator("list_objects_v2").paginate(Bucket=bucket.name, Prefix=folder)
    objects = {o["Key"]:o for page in pages for o in page.get("Contents", [])}
    rows = inventory(set(objects), base)
    row = rows.get(key)
    if not row:
        raise ValueError("missing")
    audio = row["links"].get("MP3")
    # The publisher stores raw URLs and the inventory percent-encodes them. Compare the object, not the spelling.
    if (job.get("audio") and media_id(job["audio"])) != (audio and media_id(audio)):
        raise ValueError("missing")
    assets = {}
    for url in row["links"].values():
        obj = unquote(urlsplit(url).path).removeprefix(unquote(urlsplit(base).path).rstrip("/")+"/")
        if obj in objects and obj.startswith(folder) and obj.lower().endswith(tuple(TYPES)):
            assets[obj] = objects[obj]["ETag"]
    for suffix in (".jpg",".jpeg",".png",".webp",".timeline.json",".wav",".m4a"):
        candidate = key + suffix
        if candidate in objects and path.name.lower() not in ("cover","folder","albumartsmall"):
            assets[candidate] = objects[candidate]["ETag"]
    if not assets:
        raise ValueError("missing")
    edits = []
    for f in sorted(set(job["feeds"])):
        if not audio:
            break
        channel = bucket.read(f)
        item = by_audio(channel, audio)
        if item:
            edits.append((f, channel, item, text(item,"guid")))
    html_key = folder+"transcripts.html"
    change = None
    texts = [PurePosixPath(k).stem for k in assets if k.lower().endswith(".txt")]
    if texts and html_key in objects:
        response = bucket.client.get_object(Bucket=bucket.name,Key=html_key)
        if response["ContentLength"] > 64*1024**2:
            raise ValueError("size")
        page = response["Body"].read().decode("utf8")
        updated = page
        for name in texts:
            updated = strip_transcript(updated,name)
        if updated != page:
            change = (response,updated)
    fingerprint = hashlib.sha256(repr((sorted(assets.items()),[(k,g) for k,_,_,g in edits],
                                         change[0]["ETag"] if change else None)).encode()).hexdigest()
    if job["action"] == "preview":
        return {"objects":sorted(assets), "feeds":[k for k,_,_,_ in edits],
                "transcript":bool(change), "fingerprint":fingerprint}
    if job["action"] != "remove" or fingerprint != job.get("fingerprint"):
        raise ValueError("changed")
    for rss_key, channel, item, _ in edits:
        channel.removeChild(item)
        bucket.save(rss_key)
    if change:
        response,updated=change
        opts={k:response[k] for k in ("ContentType","CacheControl","Metadata") if k in response}
        bucket.client.put_object(Bucket=bucket.name,Key=html_key,Body=updated.encode(),
                                 IfMatch=response["ETag"],**opts)
    # Audio last so the session remains identifiable if a sidecar removal fails.
    for obj in sorted(assets,key=lambda k:k.lower().endswith(".mp3")):
        bucket.client.delete_object(Bucket=bucket.name,Key=obj,IfMatch=assets[obj])
    return {"ok":True}
