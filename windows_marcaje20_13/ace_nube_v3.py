"""
ace_nube_v3.py - Fase 3, paso 4: sincronizacion de eventos firmados con la nube (funciones ace_v3_*).

Modulo AISLADO: no importa Tkinter. Recibe el conector (objeto con _rpc) y una conexion SQLite.
Reglas:
  * La identidad de un evento es evento_uuid (no el id local). Subida y bajada son idempotentes.
  * Solo se suben los eventos PROPIOS (equipo_id del dispositivo) con seq mayor que el ultimo subido.
  * Se descargan los eventos de todos los dispositivos de la empresa, por orden del id de nube.
  * Los eventos descargados conservan firma, hash y cadena originales; aqui NO se re-firma nada.
  * recibido_utc (hora del servidor), dispositivos y aprobaciones se guardan en tablas auxiliares,
    porque registros y correcciones son inalterables.
  * Cada evento NUEVO descargado se comunica a al_insertar(tabla, id_local, utc, hash) para que el
    programa lo anote en su ancla local (igual que los fichajes propios).
"""
from __future__ import annotations

import sqlite3
from dataclasses import replace
from datetime import datetime, timezone
from typing import Callable, Dict, List, Optional, Tuple

import ace_dispositivo as ad
import ace_integridad as ai

LOTE_SUBIDA = 200
LOTE_BAJADA = 500

SQL_TABLAS = (
    "CREATE TABLE IF NOT EXISTS nube_v3_estado (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS nube_v3_recibidos (evento_uuid TEXT PRIMARY KEY, recibido_utc TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS nube_v3_dispositivos (equipo_id TEXT PRIMARY KEY, empresa TEXT, "
    "clave_publica TEXT NOT NULL, tipo TEXT NOT NULL, nombre TEXT, revocado_en TEXT)",
    "CREATE TABLE IF NOT EXISTS nube_v3_aprobados (evento_uuid TEXT PRIMARY KEY)",
)

COLS_REG = ("evento_uuid", "equipo_id", "seq", "firma", "fecha", "hora", "tipo_registro", "num_empleado",
            "nombre_apellidos", "departamento", "tipo_jornada", "horario", "timestamp_sellado",
            "hash_evento", "hash_anterior", "timestamp_utc", "desvio_reloj_s", "hash_ver", "origen")
COLS_COR = ("evento_uuid", "equipo_id", "seq", "firma", "hash_ver", "ref_uuid", "momento_utc",
            "timestamp_sellado", "timestamp_utc", "accion", "registro_id", "correccion_ref", "num_empleado",
            "nombre_apellidos", "fecha", "hora", "tipo_registro", "motivo", "documento",
            "conforme_trabajador", "autor", "hash_evento", "hash_anterior")


def preparar(conn: sqlite3.Connection) -> None:
    for sql in SQL_TABLAS:
        conn.execute(sql)


def _leer(conn, clave: str, defecto: str = "0") -> str:
    fila = conn.execute("SELECT valor FROM nube_v3_estado WHERE clave=?", (clave,)).fetchone()
    return fila[0] if fila else defecto


def _guardar(conn, clave: str, valor) -> None:
    conn.execute("INSERT INTO nube_v3_estado (clave, valor) VALUES (?, ?) "
                 "ON CONFLICT(clave) DO UPDATE SET valor=excluded.valor", (clave, str(valor)))


def _utc(texto):
    if not texto:
        return None
    d = datetime.fromisoformat(str(texto).replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


# ---------------------------------------------------------------- SUBIDA
def _evento_para_subir(tabla: str, r: sqlite3.Row) -> dict:
    cols = COLS_REG if tabla == "registros" else COLS_COR
    d = {c: r[c] for c in cols}
    d["hash_ver"] = ai.HASH_VER
    if tabla == "correcciones":
        d["registro_id"] = None
        d["correccion_ref"] = None
        d["conforme_trabajador"] = int(d["conforme_trabajador"] or 0)
        d["documento"] = d["documento"] or ""
    return d


def pendientes(conn: sqlite3.Connection, equipo_id: str) -> int:
    preparar(conn)
    total = 0
    for tabla in ("registros", "correcciones"):
        desde = int(_leer(conn, f"subido_seq_{tabla}"))
        total += conn.execute(
            f"SELECT COUNT(*) FROM {tabla} WHERE equipo_id=? AND hash_ver=3 AND seq>?",
            (equipo_id, desde)).fetchone()[0]
    return int(total)


def subir_pendientes(nube, conn: sqlite3.Connection, equipo_id: str) -> Tuple[int, int]:
    """Sube los eventos propios aun no enviados. Devuelve (enviados, conflictos). Si el servidor
    rechaza el lote (p. ej. dispositivo no enrolado) lanza RuntimeError y no avanza el cursor."""
    preparar(conn)
    conn.row_factory = sqlite3.Row
    enviados = conflictos = 0
    for tabla in ("registros", "correcciones"):
        clave = f"subido_seq_{tabla}"
        desde = int(_leer(conn, clave))
        while True:
            filas = conn.execute(
                f"SELECT * FROM {tabla} WHERE equipo_id=? AND hash_ver=3 AND seq>? ORDER BY seq LIMIT ?",
                (equipo_id, desde, LOTE_SUBIDA)).fetchall()
            if not filas:
                break
            res = nube._rpc("ace_v3_subir_eventos", {
                "p_tabla": tabla, "p_eventos": [_evento_para_subir(tabla, r) for r in filas]}, timeout=30.0)
            conflictos += int((res or {}).get("conflictos", 0))
            desde = max(int(r["seq"]) for r in filas)
            _guardar(conn, clave, desde)
            conn.commit()
            enviados += len(filas)
            if len(filas) < LOTE_SUBIDA:
                break
    return enviados, conflictos


# ---------------------------------------------------------------- BAJADA
def _id_local_por_uuid(conn, uuid_ref: str):
    if not uuid_ref:
        return None, None
    f = conn.execute("SELECT id FROM registros WHERE evento_uuid=?", (uuid_ref,)).fetchone()
    if f:
        return f[0], None
    f = conn.execute("SELECT id FROM correcciones WHERE evento_uuid=?", (uuid_ref,)).fetchone()
    return (None, f[0]) if f else (None, None)


def _insertar_registro(conn, r: dict):
    cur = conn.execute(
        "INSERT OR IGNORE INTO registros (evento_uuid, equipo_id, seq, firma, fecha, hora, tipo_registro, "
        "num_empleado, nombre_apellidos, departamento, tipo_jornada, horario, timestamp_sellado, hash_evento, "
        "hash_anterior, timestamp_utc, desvio_reloj_s, hash_ver, origen) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (r["evento_uuid"], r["equipo_id"], r["seq"], r["firma"], r["fecha"], r["hora"], r["tipo_registro"],
         r["num_empleado"], r["nombre_apellidos"], r["departamento"], r["tipo_jornada"], r["horario"],
         r["timestamp_sellado"], r["hash_evento"], r["hash_anterior"], r.get("timestamp_utc") or "",
         r.get("desvio_reloj_s"), ai.HASH_VER, r.get("origen") or "FICHAJE"))
    return cur.lastrowid if cur.rowcount == 1 else None


def _insertar_correccion(conn, c: dict):
    ref = c.get("ref_uuid") or ""
    rid, cref = _id_local_por_uuid(conn, ref)
    cur = conn.execute(
        "INSERT OR IGNORE INTO correcciones (evento_uuid, equipo_id, seq, firma, hash_ver, ref_uuid, momento_utc, "
        "timestamp_sellado, timestamp_utc, accion, registro_id, correccion_ref, num_empleado, nombre_apellidos, "
        "fecha, hora, tipo_registro, motivo, documento, conforme_trabajador, autor, hash_evento, hash_anterior) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (c["evento_uuid"], c["equipo_id"], c["seq"], c["firma"], ai.HASH_VER, ref, c.get("momento_utc") or "",
         c["timestamp_sellado"], c["timestamp_utc"], c["accion"], rid, cref, c["num_empleado"],
         c["nombre_apellidos"], c.get("fecha") or "", c.get("hora") or "", c.get("tipo_registro") or "", c["motivo"],
         c.get("documento") or "", int(c.get("conforme_trabajador") or 0), c["autor"],
         c["hash_evento"], c["hash_anterior"]))
    return cur.lastrowid if cur.rowcount == 1 else None


def refrescar_dispositivos(nube, conn: sqlite3.Connection) -> bool:
    """Actualiza solo nube_v3_dispositivos y nube_v3_aprobados desde Supabase."""
    preparar(conn)
    if nube is None or not getattr(nube, "activo", False):
        return False
    info = nube._rpc("ace_v3_listar_dispositivos", {}, timeout=15.0)
    if info is None:
        return False
    raw_disp = info if isinstance(info, list) else (info.get("dispositivos") if isinstance(info, dict) else None)
    dispositivos_validos = []
    if isinstance(raw_disp, list):
        for d in raw_disp:
            if not isinstance(d, dict):
                continue
            eq_id = str(d.get("equipo_id") or "").strip()
            pub_hex = str(d.get("clave_publica") or "").strip().lower()
            if not eq_id or not pub_hex:
                continue
            empresa_raw = d.get("empresa")
            empresa = str(empresa_raw).strip() if empresa_raw is not None and str(empresa_raw).strip() else None
            tipo_norm = str(d.get("tipo") or "PC").strip().upper() or "PC"
            nombre = str(d.get("nombre") or "").strip()
            rev_raw = d.get("revocado_en")
            revocado_en = str(rev_raw).strip() if rev_raw else None
            dispositivos_validos.append((eq_id, empresa, pub_hex, tipo_norm, nombre, revocado_en))

    if dispositivos_validos:
        conn.execute("DELETE FROM nube_v3_dispositivos")
        for fila in dispositivos_validos:
            conn.execute("INSERT OR REPLACE INTO nube_v3_dispositivos VALUES (?,?,?,?,?,?)", fila)

    raw_aprob = info.get("aprobados") if isinstance(info, dict) else None
    if isinstance(raw_aprob, list):
        aprob_validos = []
        for item in raw_aprob:
            if isinstance(item, str):
                val = item.strip()
            elif isinstance(item, dict):
                val = str(item.get("evento_uuid") or item.get("equipo_id") or "").strip()
            else:
                val = ""
            if val:
                aprob_validos.append(val)
        if aprob_validos or dispositivos_validos:
            conn.execute("DELETE FROM nube_v3_aprobados")
            for u in aprob_validos:
                conn.execute("INSERT OR IGNORE INTO nube_v3_aprobados VALUES (?)", (u,))

    conn.commit()
    return True


def descargar(nube, conn: sqlite3.Connection, equipo_propio: str = "",
              al_insertar: Optional[Callable[[str, int, str, str], None]] = None) -> Dict[str, int]:
    """Baja los eventos v3 nuevos de todos los dispositivos de la empresa. Devuelve el numero de filas
    recibidas por tabla (los duplicados se ignoran por evento_uuid). Por cada fila NUEVA llama a
    al_insertar(tabla, id_local, timestamp_utc, hash_evento) tras confirmar la transaccion."""
    preparar(conn)
    recibidas = {"registros": 0, "correcciones": 0}
    for tabla in ("registros", "correcciones"):
        clave = f"desde_id_{tabla}"
        desde = int(_leer(conn, clave))
        while True:
            lote = nube._rpc("ace_v3_listar_eventos", {
                "p_tabla": tabla, "p_desde_id": desde, "p_limite": LOTE_BAJADA}, timeout=30.0) or []
            nuevas: List[Tuple[str, int, str, str]] = []
            for r in lote:
                if r.get("evento_uuid") and r.get("firma"):
                    id_local = (_insertar_registro(conn, r) if tabla == "registros"
                                else _insertar_correccion(conn, r))
                    if id_local:
                        nuevas.append((tabla, id_local, r.get("timestamp_utc") or "", r["hash_evento"]))
                    if r.get("recibido_utc"):
                        conn.execute("INSERT OR IGNORE INTO nube_v3_recibidos VALUES (?, ?)",
                                     (r["evento_uuid"], r["recibido_utc"]))
                    recibidas[tabla] += 1
            if lote:
                desde = max(int(r["id"]) for r in lote)
                _guardar(conn, clave, desde)
            conn.commit()
            if al_insertar:
                for n in nuevas:
                    al_insertar(*n)
            if len(lote) < LOTE_BAJADA:
                break
    refrescar_dispositivos(nube, conn)
    return recibidas


# ---------------------------------------------------------------- VERIFICACION
def verificar(conn: sqlite3.Connection, equipo_propio: str, clave_publica_propia_hex: str,
              ahora: datetime) -> List[ai.Incidencia]:
    """Como ad.verificar_bd_v3, pero con los dispositivos de la nube, las aprobaciones y la hora de
    recepcion del servidor (necesarias para cuarentena y plazos de sincronizacion)."""
    preparar(conn)
    disp: Dict[str, ai.Dispositivo] = {}
    for r in conn.execute("SELECT equipo_id, empresa, clave_publica, tipo, revocado_en FROM nube_v3_dispositivos"):
        tipo_norm = str(r[3] or "PC").strip().upper() or "PC"
        disp[r[0]] = ai.Dispositivo(r[0], bytes.fromhex(r[2]), tipo_norm, r[1] or "", _utc(r[4]))
    if equipo_propio and equipo_propio not in disp:
        disp[equipo_propio] = ai.Dispositivo(equipo_propio, bytes.fromhex(clave_publica_propia_hex))
    recibidos = {r[0]: _utc(r[1]) for r in conn.execute("SELECT evento_uuid, recibido_utc FROM nube_v3_recibidos")}
    aprobados = [r[0] for r in conn.execute("SELECT evento_uuid FROM nube_v3_aprobados")]
    eventos = [replace(e, recibido_utc=recibidos.get(e.evento_uuid)) for e in ad.leer_eventos_v3(conn)]
    inc = ai.verificar_cadena(eventos, disp, ahora, equipo_propio, aprobados)
    inc += ai.verificar_referencias(eventos)
    por_emp: Dict[str, List[ai.Evento]] = {}
    for e in eventos:
        por_emp.setdefault(e.empleado, []).append(e)
    for lista in por_emp.values():
        inc += ai.detectar_secuencia_anomala(lista)
    return inc
