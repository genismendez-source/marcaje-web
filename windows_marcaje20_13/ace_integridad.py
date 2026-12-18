"""
ace_integridad.py - Fase 3 de ACE: integridad por dispositivo (hash_ver=3).

Modulo AISLADO: no toca la base de datos, ni Supabase, ni Tkinter. Solo logica
pura y probada. Requiere: cryptography (ya usada por el programa).

REGLAS IMPLEMENTADAS
 1. Cada evento (registro o correccion) lleva evento_uuid, equipo_id, seq,
    hash_anterior (del mismo dispositivo y tabla), hash_evento y firma Ed25519.
    El campo "extra" lleva el resto de datos firmados (nombre, horario, etc.).
 2. La identidad de un evento es evento_uuid, no el id local.
 3. En el propio dispositivo la cadena debe ser completa y continua.
 4. En eventos de otros dispositivos se comprueban firmas y enlaces. Un hueco
    es PENDIENTE_SYNC durante 7 dias; despues, HUECO_AJENO (grave).
 5. Evento recibido mas de 30 dias despues de sellarse: REVISION_RETRASO.
 6. Las jornadas se ordenan por momento_utc; desempate por equipo_id y seq.
 7. Orden imposible entre dispositivos: SECUENCIA_ANOMALA (aviso, no bloquea).
 8. Las correcciones se ordenan por sellado; la fecha del evento corregido es
    solo informativa (un alta del dia 2 sellada el dia 15 es valida).
 9. Una correccion referencia al evento por evento_uuid.
10. Solo los PC y ADMIN_WEB pueden corregir; un MOVIL que corrija es CORRECCION_NO_PERMITIDA.
12. Revocacion: eventos recibidos antes de revocado_en siguen validos; los
    recibidos despues van a CUARENTENA hasta que el administrador los apruebe.
13. Dispositivo clonado: misma seq con contenido distinto = SECUENCIA_DUPLICADA.
    Dispositivo no registrado: sus eventos quedan PENDIENTE_ENROLAMIENTO.
La hora de recepcion (recibido_utc) la pone SIEMPRE el servidor.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Dict, Iterable, List, Optional, Tuple

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

HASH_VER = 3
GENESIS = "GENESIS"
PLAZO_PENDIENTE = timedelta(days=7)
PLAZO_RETRASO = timedelta(days=30)
MAX_HORAS_JORNADA_ABIERTA = 16
TIPOS_CORRECCION_PERMITIDOS = ("PC", "ADMIN_WEB")

TRANSICIONES = {
    "FUERA": ("ENTRADA",),
    "DENTRO": ("INICIO PAUSA", "SALIDA"),
    "PAUSA": ("FIN PAUSA",),
}
ESTADO_TRAS = {
    "ENTRADA": "DENTRO",
    "FIN PAUSA": "DENTRO",
    "INICIO PAUSA": "PAUSA",
    "SALIDA": "FUERA",
}

GRAVE = "GRAVE"
AVISO = "AVISO"


@dataclass(frozen=True)
class Incidencia:
    codigo: str
    gravedad: str
    detalle: str
    evento_uuid: Optional[str] = None


@dataclass(frozen=True)
class Dispositivo:
    equipo_id: str
    clave_publica: bytes
    tipo: str = "PC"
    empresa: str = ""
    revocado_en: Optional[datetime] = None


@dataclass(frozen=True)
class Evento:
    tabla: str
    evento_uuid: str
    equipo_id: str
    seq: int
    hash_anterior: str
    empleado: str
    tipo: str
    accion: str
    ref_uuid: str
    momento_utc: datetime
    sellado_utc: datetime
    hash_evento: str = ""
    firma: str = ""
    recibido_utc: Optional[datetime] = None
    extra: str = ""


def nueva_clave() -> Tuple[Ed25519PrivateKey, bytes]:
    priv = Ed25519PrivateKey.generate()
    pub = priv.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    return priv, pub


def payload_canonico(e: Evento) -> str:
    return json.dumps(
        [
            "v3", e.tabla, e.equipo_id, e.seq, e.evento_uuid, e.hash_anterior,
            e.empleado, e.tipo, e.accion, e.ref_uuid or "",
            e.momento_utc.isoformat(), e.sellado_utc.isoformat(), e.extra,
        ],
        ensure_ascii=False, separators=(",", ":"),
    )


def calcular_hash(e: Evento) -> str:
    return hashlib.sha256(payload_canonico(e).encode("utf-8")).hexdigest()


def crear_evento(clave_privada: Ed25519PrivateKey, *, tabla: str, equipo_id: str,
                 seq: int, hash_anterior: str, empleado: str, tipo: str,
                 momento_utc: datetime, accion: str = "FICHAJE", ref_uuid: str = "",
                 sellado_utc: Optional[datetime] = None,
                 evento_uuid: Optional[str] = None,
                 recibido_utc: Optional[datetime] = None,
                 extra: str = "") -> Evento:
    base = Evento(
        tabla=tabla, evento_uuid=evento_uuid or str(uuid.uuid4()),
        equipo_id=equipo_id, seq=seq, hash_anterior=hash_anterior,
        empleado=empleado, tipo=tipo, accion=accion, ref_uuid=ref_uuid,
        momento_utc=momento_utc, sellado_utc=sellado_utc or momento_utc,
        recibido_utc=recibido_utc, extra=extra,
    )
    payload = payload_canonico(base).encode("utf-8")
    return replace(base, hash_evento=hashlib.sha256(payload).hexdigest(),
                   firma=clave_privada.sign(payload).hex())


def firma_valida(e: Evento, d: Dispositivo) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(d.clave_publica).verify(
            bytes.fromhex(e.firma), payload_canonico(e).encode("utf-8"))
        return True
    except (InvalidSignature, ValueError):
        return False


def clasificar_recepcion(e: Evento, d: Optional[Dispositivo],
                         recibido_utc: Optional[datetime] = None,
                         aprobados: Iterable[str] = ()) -> str:
    """Decision del servidor al recibir un evento."""
    if d is None:
        return "PENDIENTE_ENROLAMIENTO"
    if calcular_hash(e) != e.hash_evento or not firma_valida(e, d):
        return "RECHAZADO"
    if e.tabla == "correcciones" and (d.tipo or "").strip().upper() not in TIPOS_CORRECCION_PERMITIDOS:
        return "RECHAZADO"
    recibido = recibido_utc or e.recibido_utc
    if (d.revocado_en and recibido and recibido >= d.revocado_en
            and e.evento_uuid not in set(aprobados)):
        return "CUARENTENA"
    return "ACEPTADO"


def verificar_cadena(eventos: Iterable[Evento], dispositivos: Dict[str, Dispositivo],
                     ahora: datetime, equipo_propio: Optional[str] = None,
                     aprobados: Iterable[str] = ()) -> List[Incidencia]:
    inc: List[Incidencia] = []
    aprobados = set(aprobados)
    grupos: Dict[Tuple[str, str], List[Evento]] = {}
    for e in eventos:
        grupos.setdefault((e.equipo_id, e.tabla), []).append(e)

    for (equipo, tabla), lista in sorted(grupos.items()):
        disp = dispositivos.get(equipo)
        if disp is None:
            inc.append(Incidencia("DISPOSITIVO_NO_REGISTRADO", AVISO,
                f"Eventos de {equipo} ({tabla}) sin clave publica registrada: "
                "pendientes de enrolamiento."))
            continue
        propio = equipo == equipo_propio
        por_seq: Dict[int, Evento] = {}
        for e in sorted(lista, key=lambda x: x.seq):
            previo = por_seq.get(e.seq)
            if previo is None:
                por_seq[e.seq] = e
            elif previo.hash_evento != e.hash_evento:
                inc.append(Incidencia("SECUENCIA_DUPLICADA", GRAVE,
                    f"{equipo}/{tabla} seq {e.seq} con contenido distinto "
                    "(posible clon o manipulacion).", e.evento_uuid))
        previo_ev: Optional[Evento] = None
        for seq in sorted(por_seq):
            e = por_seq[seq]
            if calcular_hash(e) != e.hash_evento:
                inc.append(Incidencia("HASH_INVALIDO", GRAVE,
                    f"{equipo}/{tabla} seq {seq}: contenido alterado.", e.evento_uuid))
            elif not firma_valida(e, disp):
                inc.append(Incidencia("FIRMA_INVALIDA", GRAVE,
                    f"{equipo}/{tabla} seq {seq}: firma no valida.", e.evento_uuid))
            esperado = previo_ev.seq + 1 if previo_ev else 1
            if seq == esperado:
                anterior = previo_ev.hash_evento if previo_ev else GENESIS
                if e.hash_anterior != anterior:
                    inc.append(Incidencia("CADENA_ROTA", GRAVE,
                        f"{equipo}/{tabla} seq {seq}: no enlaza con el anterior.",
                        e.evento_uuid))
            else:
                if propio:
                    inc.append(Incidencia("HUECO_PROPIO", GRAVE,
                        f"{equipo}/{tabla}: faltan seq {esperado}..{seq - 1}.",
                        e.evento_uuid))
                else:
                    desde = e.recibido_utc or e.momento_utc
                    if ahora - desde >= PLAZO_PENDIENTE:
                        inc.append(Incidencia("HUECO_AJENO", GRAVE,
                            f"{equipo}/{tabla}: faltan seq {esperado}..{seq - 1} "
                            "pasado el plazo de sincronizacion.", e.evento_uuid))
                    else:
                        inc.append(Incidencia("PENDIENTE_SYNC", AVISO,
                            f"{equipo}/{tabla}: faltan seq {esperado}..{seq - 1}, "
                            "pendientes de sincronizar.", e.evento_uuid))
            if previo_ev and e.sellado_utc < previo_ev.sellado_utc:
                inc.append(Incidencia("SELLADO_RETROCEDE", GRAVE,
                    f"{equipo}/{tabla} seq {seq}: sellado anterior al del evento previo.",
                    e.evento_uuid))
            if e.recibido_utc and e.recibido_utc - e.sellado_utc > PLAZO_RETRASO:
                inc.append(Incidencia("REVISION_RETRASO", AVISO,
                    f"{equipo}/{tabla} seq {seq}: recibido con mas de 30 dias de retraso.",
                    e.evento_uuid))
            if tabla == "correcciones" and (disp.tipo or "").strip().upper() not in TIPOS_CORRECCION_PERMITIDOS:
                inc.append(Incidencia("CORRECCION_NO_PERMITIDA", GRAVE,
                    f"{equipo} no es un PC ni ADMIN_WEB y no puede hacer correcciones.", e.evento_uuid))
            if (disp.revocado_en and e.recibido_utc and e.recibido_utc >= disp.revocado_en
                    and e.evento_uuid not in aprobados):
                inc.append(Incidencia("EN_CUARENTENA", AVISO,
                    f"{equipo} revocado: evento recibido tras la revocacion.",
                    e.evento_uuid))
            previo_ev = e
    return inc


def verificar_referencias(eventos: Iterable[Evento]) -> List[Incidencia]:
    eventos = list(eventos)
    conocidos = {e.evento_uuid for e in eventos}
    return [
        Incidencia("REFERENCIA_PENDIENTE", AVISO,
                   f"{e.evento_uuid} referencia {e.ref_uuid}, aun no recibido.",
                   e.evento_uuid)
        for e in eventos if e.ref_uuid and e.ref_uuid not in conocidos
    ]


def clave_orden(e: Evento):
    return (e.momento_utc, e.equipo_id, e.seq)


def efectivos(eventos: Iterable[Evento]) -> List[Evento]:
    eventos = list(eventos)
    anulados = {e.ref_uuid for e in eventos if e.accion == "ANULAR" and e.ref_uuid}
    res = [e for e in eventos
           if e.accion in ("FICHAJE", "ALTA") and e.evento_uuid not in anulados]
    return sorted(res, key=clave_orden)


def detectar_secuencia_anomala(eventos_empleado: Iterable[Evento]) -> List[Incidencia]:
    inc: List[Incidencia] = []
    estado = "FUERA"
    for e in efectivos(eventos_empleado):
        if e.tipo in TRANSICIONES.get(estado, ()):
            estado = ESTADO_TRAS[e.tipo]
        else:
            inc.append(Incidencia("SECUENCIA_ANOMALA", AVISO,
                f"{e.empleado}: {e.tipo} estando en {estado} ({e.equipo_id}).",
                e.evento_uuid))
    return inc


def estado_empleado(eventos_empleado: Iterable[Evento], ahora: datetime,
                    max_horas: float = MAX_HORAS_JORNADA_ABIERTA):
    ev = efectivos(eventos_empleado)
    if not ev:
        return "FUERA", None
    ultimo = ev[-1]
    estado = ESTADO_TRAS.get(ultimo.tipo, "FUERA")
    if estado != "FUERA" and (ahora - ultimo.momento_utc).total_seconds() / 3600 > max_horas:
        return "CADUCADA", ultimo
    return estado, ultimo


def puede_fichar(eventos_empleado: Iterable[Evento], tipo: str,
                 ahora: datetime) -> Tuple[bool, str]:
    estado, _ = estado_empleado(eventos_empleado, ahora)
    if estado == "CADUCADA":
        return False, ("Su ultima jornada quedo SIN CERRAR (falta la salida). "
                       "El administrador debe regularizarla mediante una "
                       "correccion trazable antes de poder fichar.")
    if tipo not in TRANSICIONES.get(estado, ()):
        return False, f"Operacion no permitida: esta en estado {estado} y no puede registrar {tipo}."
    return True, ""
