import unittest,tempfile,zipfile,json,os
from pathlib import Path
from types import SimpleNamespace
from diagnostic_runner import server_worker as worker
def _sample_account(*, bucket="bucket-teste", with_campaign=True):
    campaigns = (
        {
            "Mestre": {
                "Campanha": "Crônicas de Eldoria",
                "rss_key": "eldoria/rss.xml",
                "players": {"Alice": "Lyra", "Bruno": "Thorin"},
                "closed": False,
            }
        }
        if with_campaign
        else {}
    )
    return {
        "id": "acc-42",
        "config": {
            "nomes_reais": {"mestre_disc": "Mestre", "alice_disc": "Alice", "bruno_disc": "Bruno"},
            "campaign_details": campaigns,
            "publication": {
                "brand": "TravelRPG",
                "language": "pt-BR",
                "unpublished_prefix": "nao-publicados",
            },
            "audio": {},
            "processing": {
                "minimum_session_seconds": 60,
                "duplicate_max_bytes": 100000,
                "duplicate_max_seconds": 3600,
            },
            "outputs": {
                "mp3": True,
                "srt": True,
                "vtt": True,
                "txt": True,
                "resumo.json": True,
            },
            "discord_users": {
                "Alice": "111111111111111111",
                "Bruno": "222222222222222222",
                "Invalido": "nao-e-snowflake",
            },
        },
        "storage": {
            "bucket": bucket,
            "publicUrl": "https://cdn.example.test",
            "endpoint": "https://s3.example.test",
            "accountId": "storage-acc-42",
            "accessKeyId": "AKIAFAKEKEY1234567890",
            "secretAccessKey": "super-secret-value-never-persist",
        },
    }
def _create_recording_zip(tmp_path: Path, name="Guild-20261119-voz.aup.zip", members=None) -> Path:
    archive = tmp_path / name
    files = members or {
        "pia.aup": "<project/>",
        "pia_data/mestre_disc.flac": "fake-flac",
        "pia-session.json": json.dumps(
            {
                "version": 1,
                "source": "pia-server-discord",
                "sessionTitle": "Nome Inicial da Mesa",
            }
        ),
    }
    with zipfile.ZipFile(archive, "w") as zf:
        for member_name, content in files.items():
            zf.writestr(member_name, content)
    return archive
class FakeStorage:
    def __init__(self, public_base="https://cdn.example.test"):
        self.public_base = public_base.rstrip("/")
        self.uploads: list[tuple[str, str, str]] = []
        self.puts: list[tuple[str, bytes | str]] = []
        self.identity = {"bucket": "bucket-teste", "url": self.public_base}

    def getObjectIfExists(self, _key: str):
        return None

    def sendObject(self, path: str, key: str, content_type: str = "application/octet-stream"):
        assert Path(path).is_file()
        self.uploads.append((str(path), key, content_type))

    def putObject(self, key: str, data, content_type: str = "application/octet-stream"):
        self.puts.append((key, data))

    def list_objects(self, _prefix: str):
        return []

    def public_url(self, key: str) -> str:
        return f"{self.public_base}/{key.lstrip('/')}"
def _make_fake_audio_factory(calls: list[str]):
    class FakeAudio:
        def __init__(self, name, pasta_extraida, nomes_reais, campaigns, obj_storage, recording_metadata=None):
            calls.append("audio_init")
            self.pasta_extraida = Path(pasta_extraida)
            self.arquivos_participantes = [str(self.pasta_extraida / "pia_data/mestre_disc.flac")]
            self.edit_timeline = []
            self.grupos_transcricao = {}
            self.campanha = "Crônicas de Eldoria"
            self.narrador = "Mestre"
            self.personagens = ["Lyra", "Thorin"]
            self.jogadores = ["Alice", "Bruno"]
            self.ouvintes = []
            self.session = 2
            self.episode = 7
            self.rss = "eldoria/rss.xml"
            self.recording_metadata = recording_metadata or {}

        def mix(self):
            calls.append("audio_mix")
            mix = self.pasta_extraida / "mix.wav"
            mix.write_bytes(b"RIFF-mix")
            return str(mix)

        def build(self):
            calls.append("audio_build")
            mp3 = self.pasta_extraida / "episodio-temp.mp3"
            mp3.write_bytes(b"ID3-fake-mp3")
            return str(mp3)

    return FakeAudio
def _make_fake_whisper_factory(calls: list[str]):
    class FakeWhisper:
        def __init__(self, _nomes, _campaigns):
            self.folder = None

        def carregar_pasta(self, item):
            calls.append("whisper_load")
            self.folder = Path(item["pasta_extraida"])

        def build(self):
            calls.append("whisper_build")

        def gravar_srt(self):
            p = self.folder / "temp.srt"
            p.write_text("1\n00:00:00,000 --> 00:00:02,000\nOlá\n", encoding="utf-8")
            return str(p)

        def gravar_vtt(self):
            p = self.folder / "temp.vtt"
            p.write_text("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nOlá\n", encoding="utf-8")
            return str(p)

        def gravar_roteiro(self):
            p = self.folder / "temp.txt"
            p.write_text("[00:00:00] Alice: Entramos na taverna.\n", encoding="utf-8")
            return str(p)

        def descarregar_modelo(self):
            calls.append("whisper_unload")

    return FakeWhisper
def _make_fake_summary_factory(calls: list[str]):
    class FakeSummary:
        def __init__(self, *, roteiro_path, **_kwargs):
            self.roteiro_path = Path(roteiro_path)
            self.resumo_json_path = str(self.roteiro_path.with_suffix(".resumo.json"))
            self.sugestoes_titulo = [
                "A Chama da Torre",
                "Nome Inicial da Mesa",
                "Ecos da Ponte",
                "O Juramento Quebrado",
            ]

        def gerar_resumo(self):
            calls.append("summary_generate")
            Path(self.resumo_json_path).write_text(
                json.dumps(
                    {
                        "nome_sessao": "A Chama da Torre",
                        "resumo_rapido": "Resumo curto da sessão.",
                        "resumo_completo": "Parágrafo completo da sessão.",
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            return ("A Chama da Torre", "Resumo curto da sessão.", "Parágrafo completo da sessão.")

        def incluir_resumo_no_roteiro(self, item):
            calls.append("summary_inject_txt")
            body = self.roteiro_path.read_text(encoding="utf-8")
            self.roteiro_path.write_text(
                f"<!-- INICIO_RESUMO_SESSAO -->\nCampanha: {item['campanha']}\n\nNome da Sessão: {item['nome_sessao']}\n<!-- FIM_RESUMO_SESSAO -->\n\n{body}",
                encoding="utf-8",
            )

    return FakeSummary
with tempfile.TemporaryDirectory() as tmp:
    folder=Path(tmp)
    calls=[]
    storage=FakeStorage()
    account=_sample_account()
    request=dict(action='prepare',recordingId='rec-003',archive=str(_create_recording_zip(folder)),workDir=str(folder/'work'),account=account)
    def broken(**kw): raise RuntimeError('summary')
    def prepare(factory):
        return worker.prepare_session(request,storage_adapter=storage,audio_factory=_make_fake_audio_factory(calls),
            whisper_factory=_make_fake_whisper_factory(calls),summary_factory=factory,duration_fn=lambda files:3600)
    with unittest.TestCase().assertRaisesRegex(RuntimeError,'summary'):
        prepare(broken)
    prep=prepare(_make_fake_summary_factory(calls))
    assert calls.count('audio_mix')==calls.count('whisper_build')==1,calls
    events=[]
    class Feed:
        success=False
        def __init__(self,storage): pass
        def updateRssTranscriptionFiles(self,folder=None):
            return dict(success=self.success,folders=[dict(folder=folder)])
    def publish():
        return worker.publish_session(dict(action='publish',recordingId='rec-003',statePath=prep['statePath'],
            artifactId=prep['artifactId'],winnerTitle='Título Preservado',account=account),
            storage_adapter=storage,rss_updater_factory=Feed,update_audio_tag=lambda p,t:None,emit=events.append)
    with unittest.TestCase().assertRaisesRegex(worker.WorkerError,'título vencedor'):
        publish()
    uploads=list(storage.uploads)
    Feed.success=True
    events.clear()
    assert publish()['published'] and uploads and storage.uploads==uploads
    assert [e['index'] for e in events if e['event']=='stage']==[9,10]
    print('resume_summary_rss_ok')
