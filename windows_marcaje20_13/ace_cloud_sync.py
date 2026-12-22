# -*- coding: utf-8 -*-
"""
MODULO DE SINCRONIZACION EN LA NUBE VIA RPC SEGURAS (B3 - SUPABASE)
(c) SERVICIOS TECNOLOGICOS AI, SL 2026

Todas las operaciones pasan por funciones SECURITY DEFINER en Supabase que validan
un secreto local (clave_id + secreto). No usa acceso directo /rest/v1/<tabla>.
El secreto se lee de %APPDATA%\ControlHorarioACE\cloud_secreto.json (o junto a la BD),
nunca desde GitHub.
"""
import json
import os
import platform
import ssl
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import closing


class ConectorNubeACE:
    CODIGO_REINICIO = "__REINICIO__"
    SUPABASE_HOST_FIJO = "zjpyafuyuccwnukhcmlk.supabase.co"

    @classmethod
    def _url_supabase_valida(cls, url):
        if not url:
            return False
        p = urllib.parse.urlparse(url)
        host = (p.hostname or "").lower()
        if p.scheme != "https" or not host or p.username or p.password:
            return False
        return host == cls.SUPABASE_HOST_FIJO.strip().lower()

    def __init__(self, archivo_bd_local, url_info_github=""):
        self.archivo_bd = archivo_bd_local
        self.url_info_github = url_info_github
        self.supabase_url = ""
        self.supabase_key = ""
        self.clave_id = ""
        self.secreto = ""
        self.activo = False
        self.ultimo_error = ""
        self._ultimo_chequeo_huecos = float("-inf")
        self.empleados_columnas_extra = True
        self.empresas_columnas_extra = True
        self._cargar_credenciales_locales()

    def _rutas_secreto_local(self):
        rutas = []
        base_app = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), ".config")
        rutas.append(os.path.join(base_app, "ControlHorarioACE", "cloud_secreto.json"))
        if self.archivo_bd:
            rutas.append(os.path.join(os.path.dirname(os.path.abspath(self.archivo_bd)), "cloud_secreto.json"))
        return rutas

    def _cargar_credenciales_locales(self):
        for ruta in self._rutas_secreto_local():
            if os.path.exists(ruta):
                try:
                    with open(ruta, "r", encoding="utf-8") as f:
                        d = json.load(f)
                    cid = str(d.get("clave_id", "") or "").strip()
                    sec = str(d.get("secreto", "") or "").strip()
                    if cid and sec:
                        self.clave_id = cid
                        self.secreto = sec
                        return True
                except Exception as e:
                    self.ultimo_error = f"Error leyendo {ruta}: {e}"
        return False

    def _recalcular_activo(self):
        self.activo = bool(
            self._url_supabase_valida(self.supabase_url)
            and len(self.supabase_key) > 20
            and self.clave_id
            and self.secreto
        )
        return self.activo

    def configurar_secreto(self, clave_id, secreto):
        self.clave_id = str(clave_id or "").strip()
        self.secreto = str(secreto or "").strip()
        return self._recalcular_activo()

    def configurar(self, supabase_url, supabase_key, clave_id=None, secreto=None):
        self.supabase_url = (supabase_url or "").strip().rstrip("/")
        self.supabase_key = (supabase_key or "").strip()
        if clave_id is not None:
            self.clave_id = str(clave_id or "").strip()
        if secreto is not None:
            self.secreto = str(secreto or "").strip()
        if not (self.clave_id and self.secreto):
            self._cargar_credenciales_locales()
        return self._recalcular_activo()

    def descubrir_desde_github(self, timeout=3.5):
        if not self.url_info_github:
            return False, "Sin URL de GitHub configurada."
        try:
            ctx = ssl.create_default_context()
            req = urllib.request.Request(
                self.url_info_github,
                headers={"User-Agent": "ControlHorarioACE-CloudSync/20.13", "Cache-Control": "no-cache"},
            )
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                datos = json.loads(resp.read(65536).decode("utf-8"))
            url_nube = datos.get("cloud_supabase_url", "")
            key_nube = datos.get("cloud_supabase_anon_key", "")
            self._cargar_credenciales_locales()
            if self.configurar(url_nube, key_nube):
                return True, f"Nube configurada ({self.supabase_url}, clave_id={self.clave_id})"
            if not (self.clave_id and self.secreto):
                return False, "Falta cloud_secreto.json local con clave_id y secreto."
            return False, "ace_info.json no contiene cloud_supabase_url valida."
        except Exception as e:
            return False, f"No se pudo leer ace_info.json desde GitHub: {e}"

    def _headers(self, extra=None):
        h = {
            "apikey": self.supabase_key,
            "Authorization": f"Bearer {self.supabase_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if extra:
            h.update(extra)
        return h

    def _peticion(self, metodo, endpoint, payload=None, timeout=8.0, extra_headers=None):
        if not self.activo:
            raise RuntimeError("Conector de nube no configurado (revise URL, anon key y cloud_secreto.json).")
        url = f"{self.supabase_url}{endpoint}"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        ctx = ssl.create_default_context()
        req = urllib.request.Request(url, data=data, method=metodo, headers=self._headers(extra_headers))
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw = resp.read()
            return json.loads(raw.decode("utf-8")) if raw else None

    def _peticion_detalle(self, metodo, endpoint, payload=None, timeout=10.0, extra_headers=None):
        try:
            return self._peticion(metodo, endpoint, payload=payload, timeout=timeout, extra_headers=extra_headers)
        except urllib.error.HTTPError as e:
            try:
                cuerpo = e.read().decode("utf-8", "replace")[:500]
            except Exception:
                cuerpo = ""
            raise RuntimeError(f"HTTP {e.code}: {cuerpo}") from None

    def _rpc(self, nombre, params=None, timeout=10.0):
        payload = {"p_clave_id": self.clave_id, "p_secreto": self.secreto}
        if params:
            payload.update(params)
        return self._peticion_detalle("POST", f"/rest/v1/rpc/{nombre}", payload=payload, timeout=timeout)

    @staticmethod
    def falta_tabla(texto):
        t = (texto or "").lower()
        return "pgrst205" in t or "42p01" in t or "pgrst202" in t or "could not find" in t

    @staticmethod
    def es_error_falta_sql_v4(texto):
        t = (str(texto) or "").lower()
        return (
            "pgrst202" in t
            or "pgrst205" in t
            or "42p01" in t
            or "42883" in t
            or "could not find" in t
            or "_ace_conceptos_permiso" in t
            or "_ace_permisos" in t
            or "ace_listar_conceptos_y_permisos" in t
            or "ace_admin_" in t
        )

    @staticmethod
    def extraer_mensaje_error(err):
        txt = str(err or "")
        if txt.startswith("HTTP ") and "{" in txt:
            try:
                cuerpo = txt[txt.index("{"):]
                data = json.loads(cuerpo)
                if isinstance(data, dict) and data.get("message"):
                    return str(data["message"])
            except Exception:
                pass
        return txt

    # ------------------------------------------------------------------
    # EMPLEADOS Y EMPRESAS
    # ------------------------------------------------------------------
    def listar_empresas_nube(self):
        return self._rpc("ace_listar_empresas", timeout=10.0) or []

    def subir_empresa(self, codigo, d):
        if str(codigo).startswith("__"):
            return True
        self._rpc("ace_subir_empresa", {
            "p_nombre": d.get("nombre", ""),
            "p_activa": bool(d.get("activa", True)),
            "p_icono_png_b64": d.get("icono_png_b64", "") or "",
            "p_actualizado": d.get("actualizado", "") or "",
            "p_eliminada": bool(d.get("eliminada", False)),
            "p_marcaje_auto": bool(d.get("marcaje_auto", True)),
            "p_tolerancia_min": d.get("tolerancia_min"),
        }, timeout=10.0)
        return True

    def listar_empleados_nube(self, empresa=None):
        params = {"p_empresa": empresa} if empresa else {}
        return self._rpc("ace_listar_empleados", params, timeout=10.0) or []

    def sincronizar_empleados_descarga(self, empleados_db_actual):
        if not self.activo:
            return empleados_db_actual, False
        try:
            filas = self.listar_empleados_nube()
            if not isinstance(filas, list) or not filas:
                return empleados_db_actual, False
            nuevo = dict(empleados_db_actual)
            for r in filas:
                num = str(r.get("num_empleado", "")).strip()
                if not num:
                    continue
                nuevo[num] = {
                    "nombre": r.get("nombre", ""),
                    "departamento": r.get("departamento", ""),
                    "jornada": r.get("jornada", "Normal"),
                    "horario_manana": r.get("horario_manana", ""),
                    "horario_tarde": r.get("horario_tarde", ""),
                    "jornada_horas": r.get("jornada_horas", 8.0),
                    "clave": r.get("clave", ""),
                    "activo": bool(r.get("activo", True)),
                    "marcaje_auto": bool(r.get("marcaje_auto", True)),
                    "empresa": r.get("empresa", ""),
                    "actualizado": r.get("actualizado", ""),
                }
            return nuevo, True
        except Exception as e:
            self.ultimo_error = str(e)
            return empleados_db_actual, False

    def subir_empleado_v2(self, num, d):
        if not self.activo:
            return False
        try:
            self._rpc("ace_subir_empleado", {
                "p_num_empleado": str(num),
                "p_nombre": d.get("nombre", ""),
                "p_departamento": d.get("departamento", ""),
                "p_jornada": d.get("jornada", "Normal"),
                "p_horario_manana": d.get("horario_manana", ""),
                "p_horario_tarde": d.get("horario_tarde", ""),
                "p_jornada_horas": d.get("jornada_horas", 8.0),
                "p_clave": d.get("clave", ""),
                "p_activo": bool(d.get("activo", True)),
                "p_marcaje_auto": bool(d.get("marcaje_auto", True)),
                "p_actualizado": d.get("actualizado", "") or "",
            }, timeout=10.0)
            return True
        except Exception as e:
            self.ultimo_error = str(e)
            return False

    def subir_empleado_a_nube(self, num, datos_emp):
        return self.subir_empleado_v2(num, datos_emp)

    # ------------------------------------------------------------------
    # REGISTROS Y CORRECCIONES
    # ------------------------------------------------------------------
    def ids_hash_nube(self, tabla):
        fn = "ace_ids_hash_registros" if tabla == "registros" else "ace_ids_hash_correcciones"
        res, desde = {}, 0
        while True:
            filas = self._rpc(fn, {"p_offset": desde, "p_limite": 1000}, timeout=10.0) or []
            for f in filas:
                res[int(f["id"])] = f.get("hash_evento")
            if len(filas) < 1000:
                return res
            desde += 1000

    def _ids_nube(self, tabla):
        return set(self.ids_hash_nube(tabla).keys())

    def _traer_por_ids(self, tabla, ids):
        fn = "ace_registros_por_ids" if tabla == "registros" else "ace_correcciones_por_ids"
        filas = []
        ids_ord = sorted(int(x) for x in ids)
        for i in range(0, len(ids_ord), 100):
            lote = ids_ord[i:i + 100]
            filas.extend(self._rpc(fn, {"p_ids": lote}, timeout=10.0) or [])
        return filas

    def _descargar_tabla(self, conn, tabla, max_id, buscar_huecos):
        fn = "ace_listar_registros" if tabla == "registros" else "ace_listar_correcciones"
        nuevos, ultimo = [], int(max_id)
        while True:
            lote = self._rpc(fn, {"p_desde_id": ultimo, "p_limite": 1000}, timeout=10.0) or []
            nuevos.extend(lote)
            if len(lote) < 1000:
                break
            ultimo = int(lote[-1]["id"])
        if buscar_huecos:
            locales = {int(r[0]) for r in conn.execute(f"SELECT id FROM {tabla}")}
            faltan = self._ids_nube(tabla) - locales - {int(n["id"]) for n in nuevos}
            if faltan:
                nuevos.extend(self._traer_por_ids(tabla, faltan))
                nuevos.sort(key=lambda x: int(x["id"]))
        return nuevos

    def descargar_nuevos_eventos_a_sqlite(self):
        if not self.activo:
            return False, "Modo local (Nube desactivada)"
        try:
            ahora = time.monotonic()
            buscar_huecos = (ahora - self._ultimo_chequeo_huecos) > 300
            with closing(sqlite3.connect(self.archivo_bd, timeout=15)) as conn:
                max_id_r = int(conn.execute("SELECT COALESCE(MAX(id), 0) FROM registros").fetchone()[0] or 0)
                max_id_c = int(conn.execute("SELECT COALESCE(MAX(id), 0) FROM correcciones").fetchone()[0] or 0)
                nuevos_reg = self._descargar_tabla(conn, "registros", max_id_r, buscar_huecos)
                nuevas_corr = self._descargar_tabla(conn, "correcciones", max_id_c, buscar_huecos)
                if buscar_huecos:
                    self._ultimo_chequeo_huecos = ahora

                for r in nuevos_reg:
                    conn.execute("""
                        INSERT OR IGNORE INTO registros (
                            id, fecha, hora, tipo_registro, num_empleado, nombre_apellidos,
                            departamento, tipo_jornada, horario, timestamp_sellado,
                            hash_evento, hash_anterior, timestamp_utc, desvio_reloj_s, hash_ver, origen
                        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    """, (
                        r["id"], r["fecha"], r["hora"], r["tipo_registro"], r["num_empleado"],
                        r["nombre_apellidos"], r["departamento"], r["tipo_jornada"], r["horario"],
                        r["timestamp_sellado"], r["hash_evento"], r["hash_anterior"],
                        r.get("timestamp_utc", ""), r.get("desvio_reloj_s"), r.get("hash_ver", 2),
                        r.get("origen", "FICHAJE_NUBE"),
                    ))

                for c in nuevas_corr:
                    conn.execute("""
                        INSERT OR IGNORE INTO correcciones (
                            id, timestamp_sellado, timestamp_utc, accion, registro_id, correccion_ref,
                            num_empleado, nombre_apellidos, fecha, hora, tipo_registro, motivo,
                            documento, conforme_trabajador, autor, hash_evento, hash_anterior
                        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    """, (
                        c["id"], c["timestamp_sellado"], c["timestamp_utc"], c["accion"],
                        c.get("registro_id"), c.get("correccion_ref"), c["num_empleado"],
                        c["nombre_apellidos"], c.get("fecha", ""), c.get("hora", ""),
                        c.get("tipo_registro", ""), c["motivo"], c.get("documento", ""),
                        int(c.get("conforme_trabajador", 0)), c["autor"],
                        c["hash_evento"], c["hash_anterior"],
                    ))
                conn.commit()
            return True, f"Sincronizado (+{len(nuevos_reg)} fichajes, +{len(nuevas_corr)} correcciones)"
        except Exception as e:
            self.ultimo_error = str(e)
            return False, f"Sin conexion a nube ({e})"

    def subir_registro_existente(self, id_, fecha, hora, tipo, num, nom, dep, jor, hor,
                                 ts, hash_evento, hash_anterior, utc, desvio, hash_ver=2, origen="FICHAJE_PC"):
        if not self.activo:
            return False
        try:
            self._rpc("ace_subir_registro", {
                "p_id": int(id_),
                "p_fecha": fecha,
                "p_hora": hora,
                "p_tipo_registro": tipo,
                "p_num_empleado": num,
                "p_nombre_apellidos": nom,
                "p_departamento": dep,
                "p_tipo_jornada": jor,
                "p_horario": hor,
                "p_timestamp_sellado": ts,
                "p_hash_evento": hash_evento,
                "p_hash_anterior": hash_anterior,
                "p_timestamp_utc": utc or "",
                "p_desvio_reloj_s": desvio,
                "p_hash_ver": int(hash_ver),
                "p_origen": origen,
            }, timeout=10.0)
            return True
        except RuntimeError as e:
            txt = str(e).lower()
            if "409" in txt or "23505" in txt or "duplicate key" in txt:
                self.ultimo_error = f"Conflicto de ID {id_}: el registro ya existe en la nube."
                return False
            raise

    def subir_correcciones_lote(self, filas):
        if not self.activo or not filas:
            return False
        lote = [{
            "id": int(c["id"]),
            "timestamp_sellado": c["timestamp_sellado"],
            "timestamp_utc": c["timestamp_utc"],
            "accion": c["accion"],
            "registro_id": c["registro_id"],
            "correccion_ref": c["correccion_ref"],
            "num_empleado": c["num_empleado"],
            "nombre_apellidos": c["nombre_apellidos"],
            "fecha": c["fecha"] or "",
            "hora": c["hora"] or "",
            "tipo_registro": c["tipo_registro"] or "",
            "motivo": c["motivo"],
            "documento": c["documento"] or "",
            "conforme_trabajador": int(c["conforme_trabajador"] or 0),
            "autor": c["autor"],
            "hash_evento": c["hash_evento"],
            "hash_anterior": c["hash_anterior"],
        } for c in filas]
        self._rpc("ace_subir_correcciones_lote", {"p_filas": lote}, timeout=15.0)
        return True

    # ------------------------------------------------------------------
    # EPOCH, REINICIO Y TELEMETRIA
    # ------------------------------------------------------------------
    def leer_epoch(self):
        try:
            res = self._rpc("ace_leer_epoch", timeout=6.0)
            return str(res or "")
        except RuntimeError as e:
            if self.falta_tabla(str(e)):
                return ""
            raise

    def escribir_epoch(self, epoch, utc_iso):
        raise RuntimeError("Escritura directa de epoch deshabilitada por seguridad.")

    def vaciar_nube(self):
        raise RuntimeError("Vaciado directo deshabilitado por seguridad. Use ace_reiniciar_nube.")

    def existe_rpc_reinicio(self):
        try:
            self._peticion_detalle(
                "POST",
                "/rest/v1/rpc/ace_reiniciar_nube",
                payload={"p_clave": "", "p_epoch": "", "p_utc": ""},
                timeout=8.0,
            )
            return True
        except RuntimeError as e:
            t = str(e)
            if "PGRST202" in t or "Could not find the function" in t:
                return False
            if "28P01" in t:
                return True
            raise

    def reiniciar_nube_rpc(self, clave, epoch, utc_iso):
        if not self.activo:
            raise RuntimeError("Conector de nube no configurado.")
        self._peticion_detalle(
            "POST",
            "/rest/v1/rpc/ace_reiniciar_nube",
            payload={"p_clave": clave, "p_epoch": epoch, "p_utc": utc_iso},
            timeout=60.0,
        )
        return True

    def enviar_telemetria(self, version_app, codigo_hw, caducidad):
        if not self.activo:
            return False
        try:
            self._rpc("ace_enviar_telemetria", {
                "p_equipo_uuid": codigo_hw,
                "p_version_ace": version_app,
                "p_sistema_operativo": f"{platform.system()} {platform.release()}",
                "p_caducidad_licencia": caducidad,
            }, timeout=6.0)
            return True
        except Exception as e:
            self.ultimo_error = str(e)
            return False

    def listar_aprobados(self, empresa=None):
        """Devuelve un set con los evento_uuid aprobados en _ace_aprobados (solo en memoria).
        Si no hay conexión o ocurre un error, devuelve set() vacío."""
        if not self.activo:
            return set()
        params = {"p_empresa": empresa} if empresa else {}
        try:
            filas = self._rpc("ace_v3_listar_aprobados", params, timeout=10.0) or []
            aprobados = set()
            for item in filas:
                uid = item.get("evento_uuid") if isinstance(item, dict) else item
                if uid:
                    aprobados.add(str(uid).strip())
            return aprobados
        except Exception as e:
            self.ultimo_error = str(e)
            return set()

    # ------------------------------------------------------------------
    # CONSULTAS DE SOLO LECTURA PARA __JEFE__
    # ------------------------------------------------------------------
    def consultar_jefe_registros(self, empresa=None, desde_id=0, limite=1000):
        return self._rpc("ace_listar_registros", {
            "p_desde_id": int(desde_id),
            "p_limite": int(limite),
            "p_empresa": empresa,
        }, timeout=15.0) or []

    def consultar_jefe_correcciones(self, empresa=None, desde_id=0, limite=1000):
        return self._rpc("ace_listar_correcciones", {
            "p_desde_id": int(desde_id),
            "p_limite": int(limite),
            "p_empresa": empresa,
        }, timeout=15.0) or []

    # ------------------------------------------------------------------
    # CONCEPTOS DE PERMISO Y PERMISOS / SALIDAS AUTORIZADAS (v4)
    # ------------------------------------------------------------------
    def listar_conceptos_y_permisos(self):
        if not self.activo:
            return {"conceptos_permiso": [], "permisos": []}
        res = self._rpc("ace_listar_conceptos_y_permisos", timeout=15.0) or {}
        if not isinstance(res, dict):
            return {"conceptos_permiso": [], "permisos": []}
        c = res.get("conceptos_permiso")
        p = res.get("permisos")
        return {
            "conceptos_permiso": c if isinstance(c, list) else [],
            "permisos": p if isinstance(p, list) else [],
        }

    def registrar_permiso_empleado(self, payload):
        if not self.activo:
            return None
        res = self._rpc("ace_registrar_permiso_empleado", {"p_payload": payload}, timeout=15.0) or {}
        if isinstance(res, dict):
            return res.get("permiso")
        return None

    # ------------------------------------------------------------------
    # ADMINISTRACIÓN CLOUD (Conceptos y Permisos v4)
    # ------------------------------------------------------------------
    def admin_estado_acceso(self):
        try:
            res = self._rpc("ace_admin_estado_acceso", timeout=12.0) or {}
            return {
                "v4_disponible": bool(res.get("v4_disponible", False)),
                "super_configurado": bool(res.get("super_configurado", False)),
                "empresa_admin_configurado": bool(res.get("empresa_admin_configurado", False)),
            }
        except RuntimeError as e:
            if self.es_error_falta_sql_v4(str(e)):
                return {
                    "v4_disponible": False,
                    "super_configurado": False,
                    "empresa_admin_configurado": False,
                }
            raise

    def admin_bootstrap_empresa(self, admin_clave_nueva):
        raise RuntimeError(
            "El alta inicial de administrador de empresa está deshabilitada por seguridad. "
            "Debe crearla el superadministrador (__SUPER__)."
        )

    def admin_verificar(self, admin_clave):
        res = self._rpc(
            "ace_admin_verificar",
            {"p_admin_clave": str(admin_clave or "")},
            timeout=15.0,
        ) or {}
        if isinstance(res, dict) and res.get("ok") is False:
            raise RuntimeError(str(res.get("error") or "Contraseña de administrador incorrecta."))
        return res

    def admin_establecer_clave_empleado(self, admin_clave, num_empleado, clave_nueva):
        return self._rpc(
            "ace_admin_establecer_clave_empleado",
            {
                "p_admin_clave": str(admin_clave or ""),
                "p_num_empleado": str(num_empleado or "").strip(),
                "p_clave_nueva": str(clave_nueva or "").strip(),
            },
            timeout=15.0,
        ) or {}

    def empleado_iniciar_sesion(self, num_empleado, clave, equipo_id=""):
        return self._rpc(
            "ace_empleado_iniciar_sesion",
            {
                "p_num_empleado": str(num_empleado or "").strip(),
                "p_clave": str(clave or ""),
                "p_equipo_id": str(equipo_id or "").strip(),
            },
            timeout=15.0,
        ) or {}

    def empleado_cerrar_sesion(self, token):
        if not token:
            return
        try:
            self._rpc("ace_empleado_cerrar_sesion", {"p_token": str(token)}, timeout=8.0)
        except Exception:
            pass

    def empleado_mis_permisos(self, token):
        if not self.activo or not token:
            return []
        res = self._rpc("ace_empleado_mis_permisos", {"p_token": str(token)}, timeout=12.0) or {}
        if isinstance(res, dict) and res.get("ok") and isinstance(res.get("permisos"), list):
            return res["permisos"]
        return []

    def empleado_registrar_permiso(self, token, payload):
        if not self.activo or not token:
            return None
        res = self._rpc(
            "ace_empleado_registrar_permiso",
            {"p_token": str(token), "p_payload": payload},
            timeout=15.0,
        ) or {}
        if isinstance(res, dict):
            return res.get("permiso")
        return None

    def admin_obtener_panel(self, admin_clave, empresa_filtro=None):
        return self._rpc(
            "ace_admin_obtener_panel",
            {"p_admin_clave": str(admin_clave or ""), "p_empresa_filtro": empresa_filtro or None},
            timeout=25.0,
        ) or {}

    def admin_guardar_concepto(self, admin_clave, concepto):
        res = self._rpc(
            "ace_admin_guardar_concepto",
            {"p_admin_clave": str(admin_clave or ""), "p_concepto": concepto},
            timeout=15.0,
        ) or {}
        return res.get("concepto") if isinstance(res, dict) else None

    def admin_eliminar_concepto(self, admin_clave, concepto_id):
        return self._rpc(
            "ace_admin_eliminar_concepto",
            {"p_admin_clave": str(admin_clave or ""), "p_id": str(concepto_id)},
            timeout=15.0,
        ) or {}

    def admin_guardar_permiso(self, admin_clave, permiso):
        res = self._rpc(
            "ace_admin_guardar_permiso",
            {"p_admin_clave": str(admin_clave or ""), "p_permiso": permiso},
            timeout=15.0,
        ) or {}
        return res.get("permiso") if isinstance(res, dict) else None

    def admin_resolver_permiso(self, admin_clave, permiso_id, estado, concepto_id=None, justificante=None):
        res = self._rpc(
            "ace_admin_resolver_permiso",
            {
                "p_admin_clave": str(admin_clave or ""),
                "p_id": str(permiso_id),
                "p_estado": str(estado),
                "p_concepto_id": concepto_id if concepto_id else None,
                "p_justificante": justificante if justificante is not None else None,
            },
            timeout=15.0,
        ) or {}
        return res.get("permiso") if isinstance(res, dict) else None

    def obtener_licencia_empresa(self, empresa=None):
        params = {}
        if empresa:
            params["p_empresa"] = str(empresa).strip().upper()
        try:
            res = self._rpc("ace_obtener_licencia_empresa", params, timeout=12.0)
            return res if isinstance(res, dict) else None
        except RuntimeError as e:
            if self.es_error_falta_sql_v4(str(e)):
                return None
            raise

    def admin_guardar_licencia(self, admin_clave, licencia):
        res = self._rpc(
            "ace_admin_guardar_licencia",
            {
                "p_admin_clave": str(admin_clave or ""),
                "p_licencia": licencia,
            },
            timeout=15.0,
        ) or {}
        return res.get("licencia") if isinstance(res, dict) else None

    def sincronizar_licencia_desde_pc(
        self,
        empresa,
        tipo="PERPETUA",
        fecha_expira="",
        max_empleados=0,
        titular="",
        nif="",
        equipo_hw="",
    ):
        if not self.activo:
            return None
        try:
            return self._rpc(
                "ace_sincronizar_licencia_desde_pc",
                {
                    "p_empresa": str(empresa or "").strip().upper(),
                    "p_tipo": str(tipo or "PERPETUA").strip().upper(),
                    "p_fecha_expira": str(fecha_expira or "").strip() or None,
                    "p_max_empleados": int(max_empleados or 0),
                    "p_titular": str(titular or "").strip(),
                    "p_nif": str(nif or "").strip().upper(),
                    "p_equipo_hw": str(equipo_hw or "").strip(),
                },
                timeout=10.0,
            )
        except RuntimeError as e:
            if self.es_error_falta_sql_v4(str(e)):
                return None
            self.ultimo_error = str(e)
            return None
