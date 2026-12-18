"""
ace_dispositivo.py - Fase 3, paso 2: identidad del dispositivo y base local v3.

Modulo AISLADO (no importa Tkinter ni DPAPI: la proteccion de la clave se inyecta).
Ninguna funcion hace COMMIT: la transaccion la controla el programa.
"""
from __future__ import annotations

import json
import os
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable, Dict, Iterable, List, Optional

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import ace_integridad as ai

MAGIA_CLAVE = b"ACEQ1\n"
ARCHIVO_ID = "equipo.json"
ARCHIVO_CLAVE = "equipo.key.enc"

COLUMNAS_REGISTROS = [("seq", "INTEGER"), ("firma", "TEXT NOT NULL DEFAULT ''")]
COLUMNAS_CORRECCIONES = [
    ("evento_uuid", "TEXT"), ("equipo_id", "TEXT"), ("seq", "INTEGER"),
    ("firma", "TEXT NOT NULL DEFAULT ''"), ("hash_ver", "INTEGER NOT NULL DEFAULT 1"),
    ("ref_uuid", "TEXT NOT NULL DEFAULT ''"), ("momento_utc", "TEXT NOT NULL DEFAULT ''"),
]


class ErrorIdentidad(Exception):
    pass


def _columnas(conn, tabla):
    return {r[1] for r in conn.execute(f"PRAGMA table_info({tabla})")}


def migrar_esquema(conn: sqlite3.Connection) -> None:
    """Anade las columnas de la Fase 3 (idempotente). No modifica filas."""
    for tabla, nuevas in (("registros", COLUMNAS_REGISTROS), ("correcciones", COLUMNAS_CORRECCIONES)):
        existentes = _columnas(conn, tabla)
        for nombre, ddl in nuevas:
            if nombre not in existentes:
                conn.execute(f"ALTER TABLE {tabla} ADD COLUMN {nombre} {ddl}")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_reg_equipo_seq "
                 "ON registros(equipo_id, seq) WHERE seq IS NOT NULL")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_corr_equipo_seq "
                 "ON correcciones(equipo_id, seq) WHERE seq IS NOT NULL")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_corr_uuid "
                 "ON correcciones(evento_uuid) WHERE evento_uuid IS NOT NULL")


@dataclass
class Identidad:
    equipo_id: str
    clave_privada: Ed25519PrivateKey
    clave_publica_hex: str
    nueva: bool = False

    def codigo_enrolamiento(self) -> str:
        """Texto que el administrador registra en Supabase (_ace_dispositivos)."""
        return f"{self.equipo_id}:{self.clave_publica_hex}"


def _escribir_atomico(ruta: str, datos: bytes) -> None:
    tmp = ruta + ".tmp"
    with open(tmp, "wb") as f:
        f.write(datos)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ruta)


def cargar_o_crear_identidad(carpeta: str, proteger: Callable[[bytes], bytes],
                             desproteger: Callable[[bytes], bytes],
                             marca_equipo: str) -> Identidad:
    """Carga la identidad del dispositivo o crea una nueva.

    Si la marca del equipo (hardware) cambia (clon, imagen restaurada, PC sustituido) se
    genera una identidad NUEVA y la anterior se conserva con extension .previa-<fecha>.
    Si falta la clave pero existe equipo.json, NO se regenera en silencio: se avisa.
    """
    ruta_id = os.path.join(carpeta, ARCHIVO_ID)
    ruta_clave = os.path.join(carpeta, ARCHIVO_CLAVE)
    if os.path.exists(ruta_id):
        with open(ruta_id, "r", encoding="utf-8") as f:
            info = json.load(f)
        if info.get("marca_equipo") == marca_equipo:
            if not os.path.exists(ruta_clave):
                raise ErrorIdentidad("Existe equipo.json pero falta equipo.key.enc: "
                                     "no se genera una identidad nueva sin avisar al administrador.")
            with open(ruta_clave, "rb") as f:
                cont = f.read()
            if not cont.startswith(MAGIA_CLAVE):
                raise ErrorIdentidad("equipo.key.enc tiene un formato no reconocido.")
            raw = desproteger(cont[len(MAGIA_CLAVE):])
            priv = Ed25519PrivateKey.from_private_bytes(raw)
            pub = priv.public_key().public_bytes(serialization.Encoding.Raw,
                                                 serialization.PublicFormat.Raw).hex()
            if pub != info.get("clave_publica"):
                raise ErrorIdentidad("La clave del equipo no coincide con equipo.json.")
            return Identidad(info["equipo_id"], priv, pub, nueva=False)
        sello = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        for ruta in (ruta_id, ruta_clave):
            if os.path.exists(ruta):
                os.replace(ruta, f"{ruta}.previa-{sello}")
    priv, pub_bytes = ai.nueva_clave()
    raw = priv.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
                             serialization.NoEncryption())
    cifrado = proteger(raw)
    if desproteger(cifrado) != raw:
        raise ErrorIdentidad("La verificacion de ida y vuelta de la proteccion ha fallado.")
    ident = Identidad(str(uuid.uuid4()), priv, pub_bytes.hex(), nueva=True)
    os.makedirs(carpeta, exist_ok=True)
    _escribir_atomico(ruta_clave, MAGIA_CLAVE + cifrado)
    _escribir_atomico(ruta_id, json.dumps({
        "equipo_id": ident.equipo_id, "clave_publica": ident.clave_publica_hex,
        "marca_equipo": marca_equipo,
        "creado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }, indent=2).encode("utf-8"))
    return ident


def _dt(texto: str) -> datetime:
    d = datetime.fromisoformat(str(texto).replace("Z", "+00:00"))
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d


def extra_registro(fecha, hora, nombre, dep, jornada, horario, desvio) -> str:
    return json.dumps([fecha, hora, nombre, dep, jornada, horario, desvio],
                      ensure_ascii=False, separators=(",", ":"))


def extra_correccion(nombre, fecha, hora, motivo, documento, conforme, autor) -> str:
    return json.dumps([nombre, fecha, hora, motivo, documento, int(bool(conforme)), autor],
                      ensure_ascii=False, separators=(",", ":"))


def extra_correccion_web(fecha, hora, nombre, motivo, documento, conforme, autor) -> str:
    return json.dumps([fecha, hora, nombre, motivo, documento, int(bool(conforme)), autor],
                      ensure_ascii=False, separators=(",", ":"))


def _ultimo(conn, tabla, equipo_id):
    fila = conn.execute(
        f"SELECT seq, hash_evento FROM {tabla} WHERE equipo_id=? AND hash_ver=3 "
        "ORDER BY seq DESC LIMIT 1", (equipo_id,)).fetchone()
    return (fila[0], fila[1]) if fila else (0, ai.GENESIS)


def insertar_registro_v3(conn, ident: Identidad, *, fecha, hora, tipo, num, nombre, dep,
                         jornada, horario, ts, utc, desvio, origen="FICHAJE") -> dict:
    if desvio is not None and desvio == 0:
        desvio = 0.0   # evita -0.0 de round(-0.0x, 1), que SQLite guarda como 0.0
    seq0, hash_ant = _ultimo(conn, "registros", ident.equipo_id)
    ev = ai.crear_evento(
        ident.clave_privada, tabla="registros", equipo_id=ident.equipo_id, seq=seq0 + 1,
        hash_anterior=hash_ant, empleado=num, tipo=tipo, accion="FICHAJE",
        momento_utc=_dt(utc), sellado_utc=_dt(ts),
        extra=extra_registro(fecha, hora, nombre, dep, jornada, horario, desvio))
    cur = conn.execute(
        "INSERT INTO registros (evento_uuid, equipo_id, seq, firma, fecha, hora, tipo_registro, "
        "num_empleado, nombre_apellidos, departamento, tipo_jornada, horario, timestamp_sellado, "
        "hash_evento, hash_anterior, timestamp_utc, desvio_reloj_s, hash_ver, origen) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (ev.evento_uuid, ev.equipo_id, ev.seq, ev.firma, fecha, hora, tipo, num, nombre, dep,
         jornada, horario, ts, ev.hash_evento, hash_ant, utc, desvio, ai.HASH_VER, origen))
    return {"id": cur.lastrowid, "evento_uuid": ev.evento_uuid, "seq": ev.seq,
            "hash": ev.hash_evento, "hash_anterior": hash_ant}


def uuid_de(conn, tabla: str, id_local: Optional[int]) -> str:
    if not id_local:
        return ""
    fila = conn.execute(f"SELECT evento_uuid FROM {tabla} WHERE id=?", (id_local,)).fetchone()
    return (fila[0] or "") if fila else ""


def insertar_correccion_v3(conn, ident: Identidad, *, ts, utc, accion, registro_id, correccion_ref,
                           num, nombre, fecha, hora, tipo, motivo, documento, conforme, autor,
                           momento_utc: Optional[str] = None) -> dict:
    """momento_utc: instante UTC (ISO) del evento corregido; si no hay, se usa el sellado."""
    seq0, hash_ant = _ultimo(conn, "correcciones", ident.equipo_id)
    ref = (uuid_de(conn, "registros", registro_id) if registro_id
           else uuid_de(conn, "correcciones", correccion_ref))
    momento = momento_utc or utc
    ev = ai.crear_evento(
        ident.clave_privada, tabla="correcciones", equipo_id=ident.equipo_id, seq=seq0 + 1,
        hash_anterior=hash_ant, empleado=num, tipo=tipo or "", accion=accion, ref_uuid=ref,
        momento_utc=_dt(momento), sellado_utc=_dt(utc),
        extra=extra_correccion(nombre, fecha, hora, motivo, documento, conforme, autor))
    cur = conn.execute(
        "INSERT INTO correcciones (evento_uuid, equipo_id, seq, firma, hash_ver, ref_uuid, momento_utc, "
        "timestamp_sellado, timestamp_utc, accion, registro_id, correccion_ref, num_empleado, "
        "nombre_apellidos, fecha, hora, tipo_registro, motivo, documento, conforme_trabajador, autor, "
        "hash_evento, hash_anterior) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (ev.evento_uuid, ev.equipo_id, ev.seq, ev.firma, ai.HASH_VER, ref, momento, ts, utc, accion,
         registro_id, correccion_ref, num, nombre, fecha, hora, tipo, motivo, documento,
         int(bool(conforme)), autor, ev.hash_evento, hash_ant))
    return {"id": cur.lastrowid, "evento_uuid": ev.evento_uuid, "seq": ev.seq,
            "hash": ev.hash_evento, "hash_anterior": hash_ant}


def reloj_atrasado_propio(conn, equipo_id: str, ahora_utc: datetime,
                          tolerancia: timedelta = timedelta(seconds=1)) -> bool:
    """True si el reloj va por detras del ultimo registro de ESTE dispositivo.
    Cuentan los registros propios y los antiguos sin equipo_id (anteriores a la Fase 3);
    los de otros dispositivos no cuentan."""
    fila = conn.execute(
        "SELECT timestamp_utc FROM registros WHERE (equipo_id=? OR equipo_id IS NULL) "
        "AND timestamp_utc != '' ORDER BY id DESC LIMIT 1", (equipo_id,)).fetchone()
    if not fila:
        return False
    return ahora_utc < _dt(fila[0]) - tolerancia


def leer_eventos_v3(conn) -> List[ai.Evento]:
    conn.row_factory = sqlite3.Row
    eventos: List[ai.Evento] = []
    for r in conn.execute("SELECT * FROM registros WHERE hash_ver=3 ORDER BY id"):
        desv = r["desvio_reloj_s"]
        ev = ai.Evento(
            tabla="registros", evento_uuid=r["evento_uuid"], equipo_id=r["equipo_id"], seq=r["seq"],
            hash_anterior=r["hash_anterior"], empleado=r["num_empleado"], tipo=r["tipo_registro"],
            accion="FICHAJE", ref_uuid="", momento_utc=_dt(r["timestamp_utc"]),
            sellado_utc=_dt(r["timestamp_sellado"]), hash_evento=r["hash_evento"], firma=r["firma"],
            extra=extra_registro(r["fecha"], r["hora"], r["nombre_apellidos"], r["departamento"],
                                 r["tipo_jornada"], r["horario"], desv))
        # Compatibilidad con registros firmados antes de normalizar -0.0 (round(-0.0x, 1)):
        # SQLite guarda -0.0 como 0.0; solo se acepta si el hash y la firma Ed25519 coinciden exactamente.
        if desv is not None and desv == 0 and ai.calcular_hash(ev) != ev.hash_evento:
            for alt in (-0.0, 0):
                ev_alt = ai.Evento(
                    tabla=ev.tabla, evento_uuid=ev.evento_uuid, equipo_id=ev.equipo_id, seq=ev.seq,
                    hash_anterior=ev.hash_anterior, empleado=ev.empleado, tipo=ev.tipo,
                    accion=ev.accion, ref_uuid=ev.ref_uuid, momento_utc=ev.momento_utc,
                    sellado_utc=ev.sellado_utc, hash_evento=ev.hash_evento, firma=ev.firma,
                    extra=extra_registro(r["fecha"], r["hora"], r["nombre_apellidos"], r["departamento"],
                                         r["tipo_jornada"], r["horario"], alt))
                if ai.calcular_hash(ev_alt) == ev.hash_evento:
                    ev = ev_alt
                    break
        eventos.append(ev)
    for r in conn.execute("SELECT * FROM correcciones WHERE hash_ver=3 ORDER BY id"):
        fecha_c = r["fecha"] or ""
        hora_c = r["hora"] or ""
        nom_c = r["nombre_apellidos"] or ""
        mot_c = r["motivo"] or ""
        doc_c = r["documento"] or ""
        conf_c = r["conforme_trabajador"] or 0
        autor_c = r["autor"] or ""
        ref_c = r["ref_uuid"] or ""
        mom_dt = _dt(r["momento_utc"] or r["timestamp_utc"])
        utc_dt = _dt(r["timestamp_utc"])
        ts_dt = _dt(r["timestamp_sellado"]) if r["timestamp_sellado"] else utc_dt
        ev = ai.Evento(
            tabla="correcciones", evento_uuid=r["evento_uuid"], equipo_id=r["equipo_id"], seq=r["seq"],
            hash_anterior=r["hash_anterior"], empleado=r["num_empleado"], tipo=r["tipo_registro"] or "",
            accion=r["accion"], ref_uuid=ref_c, momento_utc=mom_dt,
            sellado_utc=utc_dt, hash_evento=r["hash_evento"], firma=r["firma"],
            extra=extra_correccion(nom_c, fecha_c, hora_c, mot_c, doc_c, conf_c, autor_c))
        # Compatibilidad con correcciones firmadas desde Web Admin (src/ace/crypto.ts):
        # extra_correccion_web usa [fecha, hora, nombre, ...] y sellado_utc = timestamp_sellado.
        if ai.calcular_hash(ev) != ev.hash_evento:
            extra_pc = ev.extra
            extra_web = extra_correccion_web(fecha_c, hora_c, nom_c, mot_c, doc_c, conf_c, autor_c)
            for sellado_alt, extra_alt in (
                (ts_dt, extra_web),
                (utc_dt, extra_web),
                (ts_dt, extra_pc),
            ):
                ev_alt = ai.Evento(
                    tabla=ev.tabla, evento_uuid=ev.evento_uuid, equipo_id=ev.equipo_id, seq=ev.seq,
                    hash_anterior=ev.hash_anterior, empleado=ev.empleado, tipo=ev.tipo,
                    accion=ev.accion, ref_uuid=ev.ref_uuid, momento_utc=ev.momento_utc,
                    sellado_utc=sellado_alt, hash_evento=ev.hash_evento, firma=ev.firma,
                    extra=extra_alt)
                if ai.calcular_hash(ev_alt) == ev.hash_evento:
                    ev = ev_alt
                    break
        eventos.append(ev)
    return eventos


def verificar_bd_v3(conn, dispositivos: Dict[str, ai.Dispositivo], ahora: datetime,
                    equipo_propio: Optional[str] = None,
                    aprobados: Iterable[str] = ()) -> List[ai.Incidencia]:
    eventos = leer_eventos_v3(conn)
    inc = ai.verificar_cadena(eventos, dispositivos, ahora, equipo_propio, aprobados)
    inc += ai.verificar_referencias(eventos)
    por_emp: Dict[str, List[ai.Evento]] = {}
    for e in eventos:
        por_emp.setdefault(e.empleado, []).append(e)
    for lista in por_emp.values():
        inc += ai.detectar_secuencia_anomala(lista)
    return inc
