import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from campaign_rss import parse, text, children, field, execute, metadata

A, B = "campaigns/A/rss.xml", "campaigns/B/rss.xml"
AUDIO = "https://example.org/A%20B.mp3"
ITEM = """<item><title><![CDATA[S01E01 - A & B]]></title><guid>fixed</guid>
<itunes:title>S01E01 - A &amp; B</itunes:title><itunes:season>1</itunes:season>
<itunes:episode>1</itunes:episode><enclosure url="https://example.org/A%20B.mp3"/>
<content:encoded><![CDATA[<h2>Hello</h2>]]></content:encoded></item>"""
OTHER = ITEM.replace("fixed", "other").replace("A%20B", "other")
def feed(items):
    return ('<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Title</title>' + items + '</channel></rss>').encode()


class Memory:
    def __init__(self):
        self.docs = {A:feed(ITEM),B:feed(OTHER)}
        self.cache = {}
        self.writes = []
        self.fail = None

    public_url = "https://example.org"

    def exists(self,key):
        return key in self.docs

    def copy(self,source,target):
        self.docs[target] = self.docs[source]

    def write(self,key,data,content_type):
        self.docs[key] = data

    def read(self,key):
        if key not in self.cache:
            self.cache[key] = parse(self.docs[key])
        return self.cache[key]

    def save(self,key):
        if self.fail == key:
            raise RuntimeError("interrupted")
        self.writes.append(key)
        self.docs[key] = self.read(key).ownerDocument.toxml(encoding="utf-8")


class CampaignRssTest(unittest.TestCase):
    def setUp(self):
        self.bucket = Memory()
        self.job = dict(action="check", source=A, target=B, audio=AUDIO, season=1, episode=2)

    def plan(self):
        item=execute(self.bucket,self.job)["item"]
        self.assertFalse(self.bucket.writes)
        self.bucket.cache.clear()
        return dict(action="apply",edits=[],moves=[dict(self.job,item=item,origins=[A])])

    def test_subtitle_that_repeats_the_title_is_renumbered(self):
        named=ITEM.replace("S01E01 - A","City - S01E01 - A").replace("</item>","<itunes:subtitle>City - S01E01 - A &amp; B</itunes:subtitle></item>")
        self.bucket.docs[A]=feed(named)
        job=self.plan()
        job["moves"][0]["title"]="A & B"
        execute(self.bucket,job)
        moved=next(i for i in children(parse(self.bucket.docs[B]),"item") if text(i,"guid")=="fixed")
        self.assertEqual([text(moved,t) for t in ("title","itunes:title","itunes:subtitle")],["S01E02 - A & B"]*3)

    def test_edit_waits_for_the_first_feed(self):
        details=dict(title="Novo",description="D",author="A",link="",explicit=False)
        edits=[dict(details,rss_key="campaigns/Nova/rss.xml"),dict(details,rss_key=A)]
        self.assertEqual(execute(self.bucket,dict(action="apply",edits=edits,moves=[])),{"ok":True})
        self.assertEqual(self.bucket.writes,[A])
        self.assertEqual(metadata(parse(self.bucket.docs[A]))["title"],"Novo")

    def test_owner_email_replaces_adds_and_skips_missing_feeds(self):
        owner=b"<itunes:owner><itunes:name>Mesa</itunes:name><itunes:email>old@example.org</itunes:email></itunes:owner><item>"
        self.bucket.docs[A]=self.bucket.docs[A].replace(b"<item>",owner,1)
        job=dict(action="apply",edits=[],moves=[],owners=[A,B,"campaigns/Nova/rss.xml"],email="ana@example.org")
        execute(self.bucket,job)
        for key,name in ((A,"Mesa"),(B,"Title")):
            channel=parse(self.bucket.docs[key])
            self.assertEqual(len(children(channel,"itunes:owner")),1)
            self.assertEqual([text(field(channel,"itunes:owner"),t) for t in ("itunes:name","itunes:email")],[name,"ana@example.org"])
            self.assertEqual(len(children(channel,"item")),1)

    def test_cover_keeps_the_previous_image(self):
        import base64
        def send(data,key="campaigns/A Ç/rss.xml"):
            return execute(self.bucket,dict(action="cover",key=key,image=base64.b64encode(data).decode()))
        first,second=b"\xff\xd8\xff1",b"\xff\xd8\xff2"
        self.assertEqual(send(first)["cover"],"https://example.org/campaigns/A%20%C3%87/cover.jpg")
        self.assertNotIn("campaigns/A Ç/cover-anterior.jpg",self.bucket.docs)
        send(second)
        self.assertEqual(self.bucket.docs["campaigns/A Ç/cover.jpg"],second)
        self.assertEqual(self.bucket.docs["campaigns/A Ç/cover-anterior.jpg"],first)
        for data,key in ((b"<svg>",A),(first,"campaigns/../rss.xml"),(first,"other/A/rss.xml")):
            with self.assertRaises(ValueError):
                send(data,key)

    def test_conflict(self):
        with self.assertRaisesRegex(ValueError,"conflict"):
            execute(self.bucket,dict(self.job,episode=1))
        self.assertFalse(self.bucket.writes)

    def test_move_retry_and_rebuild(self):
        job=self.plan()
        self.bucket.fail=A
        with self.assertRaises(RuntimeError):
            execute(self.bucket,job)
        self.assertEqual(self.bucket.writes,[B])
        self.assertEqual(len(children(parse(self.bucket.docs[A]),"item")),1)
        self.bucket.fail=None
        for repeat in range(3):
            if repeat==2:
                self.bucket.docs={A:feed(ITEM),B:feed(OTHER)}
            self.bucket.cache.clear()
            execute(self.bucket,job)
            self.assertFalse(children(parse(self.bucket.docs[A]),"item"))
            items=children(parse(self.bucket.docs[B]),"item")
            self.assertEqual(len(items),2)
            moved=items[-1]
            self.assertEqual(text(moved,"title"),"S01E02 - A & B")
            self.assertEqual(text(moved,"guid"),"fixed")
            self.assertEqual(text(moved,"content:encoded"),"<h2>Hello</h2>")
            self.assertEqual(field(moved,"enclosure").getAttribute("url"),AUDIO)

    def test_channel_only(self):
        change=dict(rss_key=A, title="Teste", description="A & B",author="Test",link="https://example.org",explicit=False)
        execute(self.bucket,dict(action="apply",edits=[change],moves=[]))
        ch=parse(self.bucket.docs[A])
        self.assertEqual(metadata(ch)["description"],"A & B")
        self.assertEqual(text(field(ch,"item"),"guid"),"fixed")
        self.assertEqual(text(ch,"itunes:summary"),"A & B")

    def test_same_feed_rename(self):
        self.job.update(target=A, title="Novo & nome", season=2, episode=9)
        job=self.plan()
        execute(self.bucket,job)
        items=children(parse(self.bucket.docs[A]),"item")
        self.assertEqual(len(items),1)
        self.assertEqual(text(items[0],"title"),"S02E09 - Novo & nome")
        self.assertEqual(text(items[0],"itunes:title"),"S02E09 - Novo & nome")
        self.assertEqual(text(items[0],"guid"),"fixed")
        self.assertEqual(self.bucket.writes,[A])

    def test_shared_transcript(self):
        from session_removal import strip_transcript
        page='<a href="#session-1" data-session="session-1">One</a><section id="session-1"><h2>One</h2><pre>one</pre></section><section><h3>Two</h3><pre>two</pre></section>'
        result=strip_transcript(page,'One')
        self.assertNotIn('One',result)
        self.assertIn('Two',result)
        self.assertEqual(strip_transcript(result,'Two'),'')


    def test_removal_is_scoped_and_requires_preview(self):
        from session_removal import plan
        audio='campaigns/A/One.mp3'
        item=ITEM.replace('A%20B.mp3',audio)
        bucket=Memory()
        bucket.docs[A]=feed(item+OTHER)
        bucket.name='test'
        deleted=[]
        class Objects:
            def get_paginator(self, name):
                return self

            def paginate(self, **opts):
                return [{"Contents":[{"Key":k,"ETag":"v1"} for k in
                    (audio,'campaigns/A/One.txt','campaigns/A/One.resumo.json',
                     'campaigns/A/Two.mp3','campaigns/A/cover.jpg',A)]}]

            def delete_object(self, **opts):
                self.assert_tag(opts)
                deleted.append(opts["Key"])

            def assert_tag(self,opts):
                assert opts["IfMatch"]=="v1"
        bucket.client=Objects()
        base="https://example.org"
        job=dict(stem='campaigns/A/One',audio=base+'/'+audio,feeds=[A],action='preview')
        preview=plan(bucket,job,base)
        self.assertFalse(deleted or bucket.writes)
        with self.assertRaises(ValueError):
            plan(bucket,dict(job,action='remove',fingerprint='wrong'),base)
        self.assertFalse(deleted or bucket.writes)
        plan(bucket,dict(job,action='remove',fingerprint=preview['fingerprint']),base)
        self.assertEqual(set(deleted),{audio,'campaigns/A/One.txt','campaigns/A/One.resumo.json'})
        self.assertEqual(deleted[-1],audio)
        self.assertEqual([text(i,"guid") for i in children(parse(bucket.docs[A]),"item")],["other"])
