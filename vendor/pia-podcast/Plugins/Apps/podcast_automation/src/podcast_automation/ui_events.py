"""Eventos de interface; a CLI mantém sua saída de texto normal."""

import json
import os
from contextlib import contextmanager
from threading import RLock

STAGES = (
    "Obter ZIP",
    "Extrair e identificar",
    "Mixar áudio",
    "Editar e compilar",
    "Transcrever",
    "Gerar legendas",
    "Gerar resumo",
    "Preparar arquivos",
    "Publicar",
    "Atualizar RSS e página",
    "Finalizar e limpar",
)


_sink_lock = RLock()
_sinks = {}


@contextmanager
def capture_events(sink):
    """Encaminha eventos também das threads de áudio e transcrição."""
    registration = object()
    with _sink_lock:
        _sinks[registration] = sink
    try:
        yield
    finally:
        with _sink_lock:
            del _sinks[registration]


def emit(kind, **values):
    event = dict(kind=kind, **values)
    if os.getenv("CRAIG_GUI_EVENTS") == "1":
        print("@@CRAIG " + json.dumps(event, ensure_ascii=False), flush=True)
    with _sink_lock:
        for sink in tuple(_sinks.values()):
            sink(event)


def stage(index):
    emit("stage", index=index)
