"""Report the underlying feed error before the RSS updater turns it into text."""
from pathlib import Path
import traceback

nested = None

def install():
    from podcast_automation import rssTranscriptionUpdate as rss, transcripts_page
    transcripts_page.ASSETS = Path(__file__).parent
    original = rss.RssTranscriptionUpdater.rebuild_podcast_feed

    def checked(self, folder):
        global nested
        try:
            return original(self, folder)
        except Exception as exc:
            nested = diagnostic(exc, {})
            raise
    rss.RssTranscriptionUpdater.rebuild_podcast_feed = checked

def diagnostic(exc, detail):
    detail["exception"] = type(exc).__name__
    detail["frames"] = [(Path(f.filename).name, f.lineno, f.name)
                        for f in traceback.extract_tb(exc.__traceback__)[-10:]]
    for key in ("errno","returncode","status_code"):
        value = getattr(exc, key, None)
        if isinstance(value, int):
            detail[key] = value
    filename = Path(str(getattr(exc, "filename", ""))).name
    if filename in ("reader.css","reader.js","ffmpeg","ffprobe","state.json","transcripts.html","rss.xml"):
        detail["file"] = filename
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        code = response.get("Error", {}).get("Code")
        if code in ("NoSuchBucket","NoSuchKey","AccessDenied","InvalidAccessKeyId","SignatureDoesNotMatch","SlowDown","RequestTimeout"):
            detail["storage"] = code
        status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    else:
        status = getattr(response, "status_code", None)
    if isinstance(status, int):
        detail["status_code"] = status
    return detail

def explain(exc, event, detail):
    msg = str(event.get("message") or "").lower()
    if nested and "rss" in msg:
        detail = nested.copy()
    elif exc:
        detail = diagnostic(exc,detail)
    detail["workerCode"] = event.get("code")
    for fragment, key in [
        ("resumo da sessão está incompleto","summary"),
        ("numeração da sessão","number"),
        ("estado da fase prepare","state"),
        ("não corresponde","mismatch"),
        ("zip contém","zipPath"),
        ("arquivo da gravação não encontrado","archive"),
        ("rss_key inválida","rssKey"),
        ("mais de uma mesa","duplicate"),
        ("campanha incompleta","campaign"),
        ("a campanha não foi atualizada","skippedFeed"),
        ("falha ao atualizar rss","feed"),
    ]:
        if fragment in msg:
            detail["issue"] = key
            break
    return detail
