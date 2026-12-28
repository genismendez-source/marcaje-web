# -*- coding: utf-8 -*-
"""
CONTROL HORARIO LEGAL - ACE   [VER.20.13]
(c) SERVICIOS TECNOLOGICOS AI, SL 2026

Características principales:
  * Registro horario inalterable en SQLite (triggers, cadena por dispositivo con firma Ed25519, NTP/UTC y exportación ITSS).
  * Multiempresa con aislamiento por empresa en la nube mediante RPC seguras en Supabase y rol JEFE de solo lectura.
  * Empresa base automática desde cloud_secreto.json, gestión de altas centralizada en Supabase (botón Nueva
    bloqueado en PCs de empresa) y bloques de 10.000.000 de id por empresa para evitar colisiones.
  * Gestión completa de Conceptos y Permisos / Salidas autorizadas (cómputo efectivo/retribuido/a descontar,
    preautorizaciones, exclusión de marcaje automático y resúmenes legales) sincronizada con la Web PWA.
  * Sincronización bidireccional v3 con reconexión automática rápida, verificación de aprobaciones y cuarentena.
  * Actualización automática verificada (Ed25519 + SHA-256), licencias HW2 y copias de seguridad cifradas.
"""
import uuid
import tkinter as tk
from tkinter import messagebox, simpledialog, ttk, filedialog
import csv
import datetime
import os
import json
import threading
import ctypes
from ctypes import wintypes
import sys
import webbrowser
import pystray
import time
import sqlite3
import hashlib
import hmac
import secrets
import shutil
import socket
import struct
import re
import html
import logging
import getpass
import pathlib
import tempfile
from contextlib import closing
import base64
try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError:
    AESGCM = None

import ssl
import smtplib
import zipfile
from email.message import EmailMessage
import urllib.error
import urllib.request

# --- INYECCIÓN SEGURIDAD FASE 2: SafeRedirectHandler ---
from urllib.parse import urlparse
class SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        p = urlparse(newurl)
        host = (p.hostname or "").lower()
        if p.scheme != "https" or p.username or p.password:
            raise urllib.error.URLError("Seguridad: Redirección no HTTPS o con credenciales bloqueada.")
        _DOMINIOS_PERMITIDOS = ("github.com", ".github.com", ".githubusercontent.com", "zjpyafuyuccwnukhcmlk.supabase.co")
        permitido = any(host == dom if not dom.startswith(".") else host.endswith(dom) for dom in _DOMINIOS_PERMITIDOS)
        if not permitido:
            raise urllib.error.URLError(f"Seguridad: Dominio no autorizado en redirección ({host})")
        return super().redirect_request(req, fp, code, msg, headers, newurl)
# -------------------------------------------------------
try:
    from ace_cloud_sync import ConectorNubeACE
    _CLOUD_SYNC_DISPONIBLE = True
except ImportError:
    ConectorNubeACE = None
    _CLOUD_SYNC_DISPONIBLE = False
try:
    import ace_integridad as _ace_int
    import ace_dispositivo as _ace_disp
    _FASE3_DISPONIBLE = True
except ImportError:
    _ace_int = None
    _ace_disp = None
    _FASE3_DISPONIBLE = False
try:
    import ace_nube_v3 as _nube_v3
except ImportError:
    _nube_v3 = None
# Fase 3, paso 4: los eventos v3 firmados se suben/bajan con las funciones ace_v3_* (modulo ace_nube_v3.py).
# Si falta ace_nube_v3.py o la nube no tiene las funciones ace_v3_*, el programa sigue en modo local.
NUBE_SUBE_V3 = _nube_v3 is not None
try:
    import winreg
except ImportError:
    winreg = None
try:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    _CRYPTO_ED25519_OK = True
except ImportError:
    Ed25519PublicKey = None
    _CRYPTO_ED25519_OK = False
from PIL import Image, ImageDraw
try:
    from PIL import ImageTk
except Exception:   # sin ImageTk no se muestran iconos, pero el programa funciona
    ImageTk = None
import io
import queue
import uuid

# ==============================================================================
# 1. VERIFICACIÓN DE INSTANCIA ÚNICA EN WINDOWS (MUTEX GLOBAL)
# ==============================================================================
_MUTEX_HANDLE = None


def verificar_instancia_unica():
    global _MUTEX_HANDLE
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
        kernel32.CreateMutexW.restype = ctypes.c_void_p
        _MUTEX_HANDLE = kernel32.CreateMutexW(None, True, "Global\\ControlHorarioACE_SingleInstance")
        if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
            temp_root = tk.Tk()
            temp_root.withdraw()
            messagebox.showerror(
                "Aplicación en ejecución",
                "La aplicación ya se encuentra abierta en este equipo."
            )
            temp_root.destroy()
            sys.exit(0)
    except (AttributeError, OSError):
        pass  # No es Windows: sin control de instancia única


verificar_instancia_unica()

# ==============================================================================
# 2. RUTAS Y CONSTANTES DEL SISTEMA
# ==============================================================================
if getattr(sys, 'frozen', False):
    BASE_DIR = os.path.dirname(os.path.abspath(sys.executable))
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.path.abspath(".")


def _resolver_dir_seguridad():
    """Carpeta FUERA de la del programa para la clave de sellado y las anclas locales."""
    base = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), ".config")
    ruta = os.path.join(base, "ControlHorarioACE")
    try:
        os.makedirs(ruta, exist_ok=True)
        return ruta
    except OSError:
        ruta = os.path.join(BASE_DIR, "seguridad_local")
        os.makedirs(ruta, exist_ok=True)
        return ruta


DIR_SEGURIDAD = _resolver_dir_seguridad()

ARCHIVO_BD = os.path.join(BASE_DIR, "registro_horario.db")
ARCHIVO_REGISTRO = os.path.join(BASE_DIR, "registro_horario.csv")   # SOLO para importar datos antiguos
ARCHIVO_EMPLEADOS = os.path.join(BASE_DIR, "empleados.json")
ARCHIVO_VERSION = os.path.join(BASE_DIR, "version.txt")
ARCHIVO_CONFIG = os.path.join(BASE_DIR, "config.json")
ARCHIVO_SEGURIDAD = os.path.join(BASE_DIR, "seguridad.json")
ARCHIVO_LOG = os.path.join(BASE_DIR, "control_horario.log")
ARCHIVO_CLAVE_HMAC = os.path.join(DIR_SEGURIDAD, "hmac.key.enc")
ARCHIVO_GMAIL_PASS = os.path.join(DIR_SEGURIDAD, "gmail_backup.key.enc")
ARCHIVO_ANCLA = os.path.join(DIR_SEGURIDAD, "ancla_local.log")
CARPETA_BACKUP = os.path.join(BASE_DIR, "BACKUP_FICHAJES")
ARCHIVO_LICENCIA = os.path.join(DIR_SEGURIDAD, "licencia_activa.dat")
ARCHIVO_ESTADO_TRIAL = os.path.join(DIR_SEGURIDAD, "lic_state.dat")
ARCHIVO_ANCLA_LICENCIA = os.path.join(DIR_SEGURIDAD, "lic_anchor.dat")
ARCHIVO_CRL_CACHE = os.path.join(DIR_SEGURIDAD, "crl_cache.dat")
URL_REVOCACIONES = "https://raw.githubusercontent.com/genismendez-source/ace-licencias/main/ace_crl.json"

VERSION = "VER.20.13"
BUILD_ACTUAL = 13   # número entero: súbalo en CADA versión publicada (publicar_actualizacion.py lo comprueba)
URL_ACTUALIZACION = "https://raw.githubusercontent.com/genismendez-source/ace-licencias/main/ace_update.json"
# Clave PÚBLICA (64 hex) generada con: python publicar_actualizacion.py generar-claves --privada ...
# Mientras esté vacía, las actualizaciones automáticas permanecen desactivadas.
CLAVE_PUBLICA_ACTUALIZACIONES_HEX = "2f9b7dc6f7b632a81fe87fdea6fccda69e6e2ebc7666c7a77c497ca6734fae62"
ARCHIVO_MARCA_BD = os.path.join(DIR_SEGURIDAD, "marca_bd.json")
# Sustituya esta clave pública por la generada con generar_licencia.py antes de compilar para producción
CLAVE_PUBLICA_ED25519_HEX = "3acfd9df0a3ff860cb966bbe467a14eaf89bbc547ed5e138d0f82c6b541ab678"
DIAS_PRUEBA_NUEVA = 5
DIAS_CORTESIA_ACTUALIZACION = 15
DIAS_GRACIA_LICENCIA = 15
EMPLEADO_POR_DEFECTO = "001"   # Nº de empleado que figura por defecto en la pantalla de fichaje
GENESIS = "GENESIS"
TIPOS_VALIDOS = ("ENTRADA", "INICIO PAUSA", "FIN PAUSA", "SALIDA")
TIPOS_JORNADA = ("Normal", "Intensiva", "Remoto")
TRANSICIONES = {
    "FUERA": ("ENTRADA",),
    "DENTRO": ("INICIO PAUSA", "SALIDA"),
    "PAUSA": ("FIN PAUSA",),
}
PBKDF2_ITER = 200_000
MAX_INTENTOS = 5
SEGUNDOS_BLOQUEO = 300
TOLERANCIA_SALTO_RELOJ_S = 60
AUTOR_AUTO = "SISTEMA (marcaje automático)"   # autor que firma las correcciones generadas automáticamente
AUTOR_FESTIVO = "SISTEMA (contramarcaje por festivo)"   # autor de las anulaciones por día festivo
MAX_DIAS_INTERVALO = 366            # máximo de días de un intervalo de festivos
AUTO_ANTICIPO_ENTRADA_MIN = 30      # una ENTRADA fichada hasta 30 min antes de la hora cuenta para esa franja
AUTO_RETRASO_MAX_ENTRADA_MIN = 30   # la ENTRADA automática solo se genera hasta 30 min después de vencer la tolerancia
AUTO_INTERVALO_MS = 30000           # cada cuánto se revisa si hay marcajes automáticos pendientes

def _leer_clave_id_cloud():
    r"""Lee clave_id desde %APPDATA%\ControlHorarioACE\cloud_secreto.json si existe."""
    try:
        appdata = os.environ.get("APPDATA") or ""
        if not appdata:
            return ""
        ruta = os.path.join(appdata, "ControlHorarioACE", "cloud_secreto.json")
        if not os.path.isfile(ruta):
            return ""
        with open(ruta, "r", encoding="utf-8") as f:
            d = json.load(f)
        cid = str(d.get("clave_id", "") or "").strip().upper()
        return cid
    except Exception:
        return ""


CLAVE_ID_CLOUD = _leer_clave_id_cloud()
ES_MODO_JEFE = (CLAVE_ID_CLOUD == "__JEFE__")
EMPRESA_BASE = CLAVE_ID_CLOUD if (CLAVE_ID_CLOUD and not ES_MODO_JEFE) else "001"
BLOQUE_ID_EMPRESA = 10_000_000


def _id_base_empresa(cod):
    """Devuelve el desplazamiento inicial de id para la empresa (bloques de 10 millones)."""
    c = str(cod or "").strip().upper()
    if not c or c == "__JEFE__":
        return 0
    if c.isdigit():
        n = int(c)
        return (n - 1) * BLOQUE_ID_EMPRESA if n >= 1 else 0
    h = int(hashlib.sha256(c.encode("utf-8")).hexdigest()[:6], 16)
    return (1000 + (h % 9000)) * BLOQUE_ID_EMPRESA


CFG_DEFECTO = {
    "geometry": "460x800",
    "carpeta_backup_externa": "",
    "pausa_computa_como_trabajo": False,   # Según convenio: ¿la pausa cuenta como tiempo de trabajo?
    "tolerancia_reloj_s": 120,             # Desvío máximo admitido frente al servidor horario
    "max_horas_jornada_abierta": 16,       # A partir de aquí una jornada sin cerrar se considera olvidada
    "auto_marcaje_activo": True,           # Marcaje automático de ENTRADA/SALIDA no fichadas
    "auto_marcaje_tolerancia_min": 15,     # Minutos de margen sobre la hora del horario antes de marcar solo
    "auto_marcaje_dias": [0, 1, 2, 3, 4],  # Días en que actúa (0 = lunes ... 6 = domingo)
    "festivos": {},                        # {"nº empleado": {"DD/MM/AAAA": "descripción"}}: días sin marcaje automático
    "cloud_supabase_url": "",              # URL proyecto Supabase (Opción B sincronización PC <-> Móvil)
    "cloud_supabase_anon_key": "",         # Clave API pública/anon de Supabase
    "empresas": {EMPRESA_BASE: "ACE"},     # {"nº empresa": "nombre"}
    "empresa_activa": EMPRESA_BASE,        # empresa elegida en la pantalla de fichaje
    "fuera_horario_margen_min": 15,        # margen antes de avisar de fichaje fuera de horario
    "nube_epoch": "",                      # marca del último reinicio de la nube conocido por este PC
    "backup_gmail_activo": False,          # Envío automático de copia cifrada por Gmail
    "backup_gmail_remitente": "",          # Cuenta Gmail remitente (con contraseña de aplicación)
    "backup_gmail_destino": "",            # Email destino (si está vacío, usa la misma cuenta remitente)
    "backup_gmail_etiqueta_plus": True,    # Usa +emp<COD> en Gmail para separar empresas en el mismo buzón
    "backup_gmail_frecuencia": "DIARIO",   # "DIARIO" (1 correo/día) o "SIEMPRE" (cada copia / 4 h)
    "backup_gmail_ultimo_dia": "",         # Fecha YYYY-MM-DD del último envío automático correcto
}

# FIX BAJO-01: Rotación de logs para evitar archivos de gigabytes
from logging.handlers import RotatingFileHandler
log = logging.getLogger("controlhorario")
log.setLevel(logging.INFO)
formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s")
try:
    handler = RotatingFileHandler(ARCHIVO_LOG, maxBytes=5*1024*1024, backupCount=2, encoding="utf-8")
    handler.setFormatter(formatter)
    log.addHandler(handler)
except OSError:
    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(formatter)
    log.addHandler(stream_handler)

# ==============================================================================
# 3. VARIABLES GLOBALES DE CONTROL DE ESTADO E INSTANCIAS DE VENTANAS
# ==============================================================================
empleados_db = {}
EMPLEADOS_CORRUPTO = False
tray_icon = None
avisos_enviados_hoy = set()
avisos_fecha = ""
clicks_copyright = [0, 0.0]
config = {}

ventana_gestor_ref = None
ventana_registros_ref = None
ventana_cambios_ref = None
ventana_editor_ref = None
ventana_correccion_ref = None

_intentos = {}
_hmac_key = None
_clave_hmac_recien_creada = False
_REF_WALL = time.time()
_REF_MONO = time.monotonic()
ntp_cache = {"offset": None, "ts": 0.0, "servidor": ""}
_aviso_ext_mostrado = False


class ErrorFichaje(Exception):
    """Error esperable de negocio (se muestra al usuario tal cual)."""


class ErrorSistema(Exception):
    """Fallo de integridad o de configuración que impide registrar."""


# ==============================================================================
# 4. UTILIDADES GENERALES (JSON atómico, CSV seguro, formatos)
# ==============================================================================
def escribir_json_atomico(ruta, datos):
    tmp = ruta + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(datos, f, indent=4, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ruta)


def csv_seguro(valor):
    """Evita la inyección de fórmulas al abrir el CSV en Excel."""
    s = "" if valor is None else str(valor)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def escribir_csv(ruta, cabecera, filas):
    with open(ruta, mode="w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(cabecera)
        for fila in filas:
            w.writerow([csv_seguro(c) for c in fila])


def fmt_hm(segundos):
    segundos = max(0, int(segundos))
    return f"{segundos // 3600}h {(segundos % 3600) // 60}m"


def ahora_local():
    return datetime.datetime.now().astimezone()


def a_utc_iso(dt_aware):
    return dt_aware.astimezone(datetime.timezone.utc).isoformat(timespec="milliseconds")


def parse_local(fecha, hora):
    return datetime.datetime.strptime(f"{fecha} {hora}", "%d/%m/%Y %H:%M:%S")


def naive_a_utc(dt_naive):
    return dt_naive.astimezone(datetime.timezone.utc)


def _parse_fecha_filtro(texto):
    texto = texto.strip()
    if not texto:
        return None
    return datetime.datetime.strptime(texto, "%d/%m/%Y").date()


# ==============================================================================
# 5. CONFIGURACIÓN (config.json)
# ==============================================================================
def cargar_configuracion():
    cfg = dict(CFG_DEFECTO)
    if os.path.exists(ARCHIVO_CONFIG):
        try:
            with open(ARCHIVO_CONFIG, 'r', encoding='utf-8') as f:
                datos = json.load(f)
            if isinstance(datos, dict):
                cfg.update(datos)
        except (OSError, ValueError) as e:
            log.warning("No se pudo leer config.json: %s", e)
    return cfg


def guardar_configuracion(ventana_obj=None):
    try:
        if ventana_obj is not None:
            config["geometry"] = ventana_obj.geometry()
        escribir_json_atomico(ARCHIVO_CONFIG, config)
    except OSError as e:
        log.error("No se pudo guardar config.json: %s", e)


config = cargar_configuracion()


# ==============================================================================
# 5a. MULTIEMPRESA
#     Código interno "EMPRESA.Nº" en TODAS las empresas (p. ej. 1.001, B2C.015). El punto no se admite
#     en el Nº de empleado ni en el código de empresa, así que nunca hay colisiones.
#     Fichajes, correcciones, festivos y nube usan ese código.
# ==============================================================================
SEP_EMPRESA = "."


def utc_ahora_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")


def _norm_tolerancia(v):
    try:
        if v is None or str(v).strip() == "":
            return None
        return max(1, min(int(v), 240))
    except (TypeError, ValueError):
        return None


def _norm_dim_icono(v, defecto=64):
    try:
        if v is None or str(v).strip() == "":
            return defecto
        return max(16, min(int(v), 300))
    except (TypeError, ValueError):
        return defecto


def _norm_empresa(v):
    d = dict(v) if isinstance(v, dict) else {"nombre": str(v or "")}
    ma = d.get("marcaje_auto", True)
    mp = d.get("icono_mantener_prop", True)
    return {"nombre": str(d.get("nombre", "") or ""), "activa": bool(d.get("activa", True)),
            "icono_png_b64": str(d.get("icono_png_b64", "") or ""), "actualizado": str(d.get("actualizado", "") or ""),
            "eliminada": bool(d.get("eliminada", False)),
            "marcaje_auto": True if ma is None else bool(ma),
            "tolerancia_min": _norm_tolerancia(d.get("tolerancia_min")),  # (None = la general)
            "icono_ancho": _norm_dim_icono(d.get("icono_ancho"), 64),
            "icono_alto": _norm_dim_icono(d.get("icono_alto"), 64),
            "icono_mantener_prop": True if mp is None else bool(mp)}


_CLAVES_EMPRESA = {
    "nombre", "activa", "icono_png_b64", "actualizado", "eliminada",
    "marcaje_auto", "tolerancia_min", "icono_ancho", "icono_alto", "icono_mantener_prop"
}


def empresas_todas():
    """Todas las empresas, incluidas las eliminadas (se guardan para propagar la baja a otros equipos)."""
    emp = config.get("empresas")
    if (isinstance(emp, dict) and isinstance(emp.get(EMPRESA_BASE), dict)
            and not emp[EMPRESA_BASE].get("eliminada")
            and all(isinstance(v, dict) and _CLAVES_EMPRESA <= v.keys() for v in list(emp.values()))):
        return emp   # ya normalizado: se devuelve el mismo objeto (sin reasignar, seguro entre hilos)
    norm = {str(k): _norm_empresa(v) for k, v in emp.items()} if isinstance(emp, dict) else {}
    if EMPRESA_BASE not in norm:
        norm[EMPRESA_BASE] = _norm_empresa({"nombre": "ACE"})
    norm[EMPRESA_BASE]["eliminada"] = False
    config["empresas"] = norm
    return norm


def empresas_cfg():
    return {k: v for k, v in list(empresas_todas().items()) if not v["eliminada"]}


def _orden_codigo(cod):
    return (0, int(cod), cod) if cod.isdigit() else (1, 0, cod.upper())


def empresas_ordenadas(solo_activas=False):
    return sorted(((c, d) for c, d in empresas_cfg().items() if d["activa"] or not solo_activas),
                  key=lambda kv: _orden_codigo(kv[0]))


def nombre_empresa(cod):
    return empresas_cfg().get(str(cod), {}).get("nombre", "") or f"Empresa {cod}"


def empresa_marcaje_auto(cod):
    d = empresas_cfg().get(str(cod))
    return bool(d and d.get("marcaje_auto", True))


def empresa_esta_activa(cod):
    d = empresas_cfg().get(str(cod))
    return bool(d and d["activa"])


def etiqueta_empresa(cod, marcar_inactiva=False):
    txt = f"{cod} - {nombre_empresa(cod)}"
    if marcar_inactiva and not empresa_esta_activa(cod):
        txt += "  (INACTIVA)"
    return txt


def cod_de_etiqueta(texto):
    cod = (texto or "").split(" - ")[0].strip()
    return cod if cod in empresas_cfg() else ""


def empresa_activa():
    """Empresa elegida en la pantalla de fichaje; si está inactiva o no existe, la primera activa ('' si ninguna)."""
    cod = str(config.get("empresa_activa", EMPRESA_BASE))
    if empresa_esta_activa(cod):
        return cod
    activas = empresas_ordenadas(solo_activas=True)
    return activas[0][0] if activas else ""


def validar_codigo_empresa(cod):
    """Alfanumérico (letras y números), sin límite de posiciones."""
    return bool(re.fullmatch(r"[A-Za-z0-9]+", cod or ""))


_iconos_cache = {}


def _redimensionar_imagen_pil(img, ancho, alto, mantener_prop=True):
    """Redimensiona una imagen PIL a (ancho, alto) manteniendo o no la proporción (permite ampliar y reducir)."""
    ancho = _norm_dim_icono(ancho, 64)
    alto = _norm_dim_icono(alto, 64)
    resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.BICUBIC)
    if mantener_prop:
        iw, ih = img.size
        if iw <= 0 or ih <= 0:
            return img
        escala = min(ancho / float(iw), alto / float(ih))
        nw = max(1, int(round(iw * escala)))
        nh = max(1, int(round(ih * escala)))
        return img.resize((nw, nh), resample)
    return img.resize((ancho, alto), resample)


def icono_empresa_tk(cod, tam=None, ancho=None, alto=None, mantener_prop=None):
    d = empresas_cfg().get(str(cod))
    b64 = d.get("icono_png_b64") if d else ""
    if not b64 or ImageTk is None:
        return None
    if tam is not None and ancho is None and alto is None:
        w = h = _norm_dim_icono(tam, 32)
        mp = True if mantener_prop is None else bool(mantener_prop)
    else:
        w = _norm_dim_icono(d.get("icono_ancho") if ancho is None else ancho, 64)
        h = _norm_dim_icono(d.get("icono_alto") if alto is None else alto, 64)
        mp = bool(d.get("icono_mantener_prop", True) if mantener_prop is None else mantener_prop)
    clave = (str(cod), w, h, mp, hashlib.sha256(b64.encode("ascii", "ignore")).hexdigest())
    if clave not in _iconos_cache:
        try:
            img = Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGBA")
            img = _redimensionar_imagen_pil(img, w, h, mp)
            _iconos_cache[clave] = ImageTk.PhotoImage(img)
        except Exception as e:
            log.warning("Icono de la empresa %s ilegible: %s", cod, e)
            return None
    return _iconos_cache[clave]


def preparar_icono_empresa(ruta):
    """Convierte una imagen a PNG de hasta 256x256 en base64 (para nitidez al ampliar ancho/alto)."""
    img = Image.open(ruta).convert("RGBA")
    resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.BICUBIC)
    for tam in (256, 200, 160, 128, 96, 64, 48, 32):
        copia = img.copy()
        copia.thumbnail((tam, tam), resample)
        buf = io.BytesIO()
        copia.save(buf, format="PNG", optimize=True)
        if buf.tell() <= 90000:
            return base64.b64encode(buf.getvalue()).decode("ascii")
    raise ValueError("La imagen es demasiado compleja; use un icono más sencillo.")


def clave_empleado(cod_empresa, num_local):
    """Código interno del empleado a partir de la empresa y su Nº."""
    num_local = (num_local or "").strip()
    if not num_local or not cod_empresa:
        return ""
    return f"{cod_empresa}{SEP_EMPRESA}{num_local}"   # mismo formato para todas las empresas


def texto_empleado(clave, con_empresa=True):
    """Formato '001 - NOMBRE (EMPRESA)' para listas y mensajes."""
    cod, num = separar_clave_empleado(clave)
    nom = empleados_db.get(clave, {}).get("nombre", "")
    txt = f"{num} - {nom}" if nom else num
    return f"{txt} ({nombre_empresa(cod)})" if con_empresa else txt


def orden_empleado(clave):
    cod, num = separar_clave_empleado(clave)
    return (_orden_codigo(cod), num)


def separar_clave_empleado(clave):
    """(empresa, Nº local) a partir del código interno."""
    clave = str(clave or "")
    if SEP_EMPRESA in clave:
        cod, num = clave.split(SEP_EMPRESA, 1)
        return cod, num
    return EMPRESA_BASE, clave

nube_ace = None
if _CLOUD_SYNC_DISPONIBLE:
    nube_ace = ConectorNubeACE(
        ARCHIVO_BD,
        "https://raw.githubusercontent.com/genismendez-source/ace-licencias/main/ace_info.json"
    )
    if config.get("cloud_supabase_url") and config.get("cloud_supabase_anon_key"):
        nube_ace.configurar(config["cloud_supabase_url"], config["cloud_supabase_anon_key"])
    else:
        try:
            nube_ace.descubrir_desde_github(timeout=2.0)
        except Exception:
            pass


# ==============================================================================
# 5b. SINCRONIZACIÓN PC -> NUBE
#     Cola por comparación de ids: sube todo lo que exista en local y falte en la nube
#     (fichajes, correcciones manuales/automáticas/festivos y empleados), con reintento
#     automático, sin sobrescribir ids ya presentes y con estado visible en la ventana.
# ==============================================================================
NUBE_INTERVALO_S = 180
NUBE_REINTENTO_S = 30
_nube_lock = threading.Lock()
_nube_rerun = False
_nube_hash_empleados = None
nube_estado = {"nivel": "gris", "texto": "☁ Nube: iniciando…", "pendientes": 0,
               "conflictos": [], "ultimo_ok": None, "aviso_log": 0.0}


def _nube_set_estado(nivel, texto, pendientes=0, conflictos=None):
    nube_estado["nivel"] = nivel
    nube_estado["texto"] = texto
    nube_estado["pendientes"] = pendientes
    if conflictos is not None:
        nube_estado["conflictos"] = conflictos


def _nube_locales(tabla):
    with closing(abrir_bd()) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(f"SELECT * FROM {tabla} ORDER BY id ASC").fetchall()]


def _nube_reintentar_conexion():
    """Si al arrancar no se descubrió la nube, se reintenta en cada ciclo."""
    global nube_ace
    if nube_ace is None and _CLOUD_SYNC_DISPONIBLE:
        try:
            nube_ace = ConectorNubeACE(
                ARCHIVO_BD, "https://raw.githubusercontent.com/genismendez-source/ace-licencias/main/ace_info.json")
        except Exception as e:
            log.warning("No se pudo crear el conector de nube: %s", e)
            return False
    if nube_ace is None:
        return False
    if nube_ace.activo:
        return True
    try:
        if config.get("cloud_supabase_url") and config.get("cloud_supabase_anon_key"):
            nube_ace.configurar(config["cloud_supabase_url"], config["cloud_supabase_anon_key"])
        else:
            ok_d, msg_d = nube_ace.descubrir_desde_github(timeout=4.0)
            if not ok_d:
                log.warning("Descubrimiento de la nube: %s", msg_d)
    except Exception as e:
        log.warning("Reintento de descubrimiento de la nube fallido: %s", e)
    return bool(nube_ace.activo)


def _ancla_evento_descargado(tabla, id_local, utc, h):
    """Cada evento v3 descargado de otro dispositivo se ancla localmente igual que los fichajes propios."""
    anotar_ancla("R" if tabla == "registros" else "C", id_local, utc, h)


def _nube_subir_v3():
    """Fase 3: sube los eventos propios firmados y baja los de los demas dispositivos.
    Devuelve (subidos, pendientes, conflictos)."""
    if not (NUBE_SUBE_V3 and _FASE3_DISPONIBLE):
        return 0, 0, []
    ident = obtener_identidad_equipo()
    try:
        with closing(abrir_bd()) as conn:
            subidos, conf = _nube_v3.subir_pendientes(nube_ace, conn, ident.equipo_id)
            _nube_v3.descargar(nube_ace, conn, ident.equipo_id, al_insertar=_ancla_evento_descargado)
            pend = _nube_v3.pendientes(conn, ident.equipo_id)
        return subidos, pend, ([f"{conf} evento(s) con secuencia duplicada (ver nube)"] if conf else [])
    except Exception as e:
        log.warning("Sincronizacion v3 con la nube: %s", e)
        try:
            with closing(abrir_bd()) as conn:
                pend = _nube_v3.pendientes(conn, ident.equipo_id)
        except Exception:
            pend = 1
        return 0, max(pend, 1), []


def _descargar_nube_completo():
    """Descarga de eventos nuevos: con la Fase 3 solo se usan las funciones ace_v3_*."""
    res_ev = (False, "Sin conexion")
    if NUBE_SUBE_V3 and _FASE3_DISPONIBLE:
        try:
            ident = obtener_identidad_equipo()
            with closing(abrir_bd()) as conn:
                res_ev = (True, str(_nube_v3.descargar(nube_ace, conn, ident.equipo_id,
                                                        al_insertar=_ancla_evento_descargado)))
        except Exception as e:
            log.warning("Descarga v3 desde la nube: %s", e)
            res_ev = (False, f"Sin conexion a nube ({e})")
    else:
        res_ev = nube_ace.descargar_nuevos_eventos_a_sqlite()
    try:
        _nube_descargar_conceptos_y_permisos_rapido()
    except Exception as e_perm:
        log.debug("Aviso descargando conceptos/permisos: %s", e_perm)
    return res_ev


def _nube_subir_registros():
    nube = nube_ace.ids_hash_nube("registros")
    pend, conflictos, subidos = 0, [], 0
    for r in _nube_locales("registros"):
        rid = int(r["id"])
        if int(r.get("hash_ver") or 1) >= 3:
            continue
        if rid in nube:
            if nube[rid] and nube[rid] != r["hash_evento"]:
                conflictos.append(f"registros id={rid}")
            continue
        try:
            origen = r.get("origen") or "FICHAJE"
            nube_ace.subir_registro_existente(
                rid, r["fecha"], r["hora"], r["tipo_registro"], r["num_empleado"], r["nombre_apellidos"],
                r["departamento"], r["tipo_jornada"], r["horario"], r["timestamp_sellado"], r["hash_evento"],
                r["hash_anterior"], r["timestamp_utc"], r["desvio_reloj_s"], r["hash_ver"],
                "FICHAJE_PC" if origen == "FICHAJE" else origen)
            subidos += 1
        except Exception as e:
            pend += 1
            log.warning("No se pudo subir registro id=%s: %s", rid, e)
    return subidos, pend, conflictos


def _nube_subir_correcciones():
    nube = nube_ace.ids_hash_nube("correcciones")
    faltan, conflictos = [], []
    for r in _nube_locales("correcciones"):
        rid = int(r["id"])
        if int(r.get("hash_ver") or 1) >= 3:
            continue
        if rid in nube:
            if nube[rid] and nube[rid] != r["hash_evento"]:
                conflictos.append(f"correcciones id={rid}")
        else:
            faltan.append(r)
    subidos = pend = 0
    for i in range(0, len(faltan), 200):
        lote = faltan[i:i + 200]
        try:
            nube_ace.subir_correcciones_lote(lote)
            subidos += len(lote)
        except Exception as e:
            pend += len(lote)
            log.warning("No se pudo subir lote de correcciones (%s): %s", len(lote), e)
    return subidos, pend, conflictos


def _nube_subir_empleados(forzar=False):
    """Sube los empleados (solo si han cambiado). Devuelve (subidos, pendientes)."""
    global _nube_hash_empleados
    if EMPLEADOS_CORRUPTO or not empleados_db:
        return 0, 0
    huella = hashlib.sha256(json.dumps(empleados_db, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    if not forzar and huella == _nube_hash_empleados:
        return 0, 0
    subidos = pend = 0
    for num, emp in list(empleados_db.items()):
        if nube_ace.subir_empleado_a_nube(num, dict(emp)):
            subidos += 1
        else:
            pend += 1
            log.warning("Empleado %s no subido a la nube: %s", num, getattr(nube_ace, "ultimo_error", ""))
    if pend == 0:
        _nube_hash_empleados = huella
    return subidos, pend


_nube_cola = queue.Queue()        # cambios bajados de la nube, se aplican en el hilo de la interfaz
_nube_bloqueo_reinicio = False    # la nube se reinició desde otro equipo y este aún tiene datos antiguos
_nube_epoch_remota = ""
_nube_avisos_esquema = []         # avisos del ciclo actual (tabla/columnas que faltan en Supabase)
_nube_avisos_log = set()          # para escribir cada aviso en el log una sola vez


def _datos_locales_vacios():
    try:
        with closing(abrir_bd()) as conn:
            n = conn.execute("SELECT (SELECT COUNT(*) FROM registros) + (SELECT COUNT(*) FROM correcciones)").fetchone()[0]
    except sqlite3.Error:
        n = 0
    return n == 0 and not empleados_db


def _nube_comprobar_epoch():
    """True si se puede sincronizar. Si otro equipo reinició la nube y este PC conserva datos antiguos, bloquea la
    sincronización (para no volver a subirlos) hasta que se pulse REINICIAR DATOS en este equipo."""
    global _nube_bloqueo_reinicio, _nube_epoch_remota
    if nube_ace is None or not hasattr(nube_ace, "leer_epoch"):
        return True
    ep = nube_ace.leer_epoch()
    _nube_epoch_remota = ep
    if not ep or ep == config.get("nube_epoch", ""):
        return True
    if _datos_locales_vacios():
        config["nube_epoch"] = ep
        guardar_configuracion()
        log.info("Nube reiniciada desde otro equipo: este PC estaba vacío y adopta la marca %s.", ep)
        return True
    _nube_bloqueo_reinicio = True
    nube_ace.activo = False
    log.error("La nube se reinició desde otro equipo y este PC conserva datos antiguos: sincronización bloqueada.")
    _nube_set_estado("rojo", "☁ Nube REINICIADA desde otro equipo: pulse «Reiniciar datos» (solo este equipo)")
    return False


def _emp_desde_nube(k, c, local=None):
    d = dict(local or {})
    for campo in ("nombre", "departamento", "jornada", "horario_manana", "horario_tarde", "clave"):
        d[campo] = c.get(campo) or ("Normal" if campo == "jornada" else "")
    if c.get("jornada_horas") is not None:
        d["jornada_horas"] = c.get("jornada_horas")
    d["activo"] = bool(c.get("activo", True))
    d["marcaje_auto"] = bool(c.get("marcaje_auto", True))
    cod, num_local = separar_clave_empleado(k)
    d["empresa"] = cod
    d["num_local"] = num_local
    d["actualizado"] = c.get("actualizado") or ""
    return d


def _nube_sync_empleados():
    """Empleados en ambos sentidos: gana la versión con 'actualizado' más reciente. Devuelve (subidos, pendientes)."""
    global _nube_hash_empleados
    if EMPLEADOS_CORRUPTO:
        return 0, 0
    if not hasattr(nube_ace, "listar_empleados_nube"):
        return _nube_subir_empleados()
    filas = nube_ace.listar_empleados_nube()
    nube = {str(f.get("num_empleado", "")).strip(): f for f in filas if str(f.get("num_empleado", "")).strip()}
    locales = {k: dict(v) for k, v in list(empleados_db.items())}
    columnas_ok = nube_ace.empleados_columnas_extra is not False
    subidos = pend = 0
    for k, d in locales.items():
        c = nube.get(k)
        lt = d.get("actualizado") or ""
        ct = (c or {}).get("actualizado") or ""
        if c is None or (columnas_ok and lt > ct):
            if nube_ace.subir_empleado_v2(k, d):
                subidos += 1
            else:
                pend += 1
                log.warning("Empleado %s no subido a la nube: %s", k, nube_ace.ultimo_error)
    if nube_ace.empleados_columnas_extra is False:
        _nube_avisos_esquema.append("empleados")
        if "empleados" not in _nube_avisos_log:
            _nube_avisos_log.add("empleados")
            log.warning("La tabla empleados de Supabase no tiene las columnas actualizado/empresa: ejecute el SQL "
                        "actualizado. Mientras tanto solo se descargan empleados nuevos.")
        s_leg, p_leg = _nube_subir_empleados()   # modo compatible: sube lo que cambie en este PC
        subidos += s_leg
        pend += p_leg
    bajar = []
    for k, c in nube.items():
        d = locales.get(k)
        if d is None or (columnas_ok and (c.get("actualizado") or "") > (d.get("actualizado") or "")):
            bajar.append((k, c))
    if bajar:
        _nube_cola.put(("empleados", bajar))
    return subidos, pend


def _nube_sync_empresas():
    """Empresas en ambos sentidos (incluidas bajas e iconos). Devuelve (subidos, pendientes)."""
    if not hasattr(nube_ace, "listar_empresas_nube"):
        return 0, 0
    try:
        filas = nube_ace.listar_empresas_nube()
    except RuntimeError as e:
        if nube_ace.falta_tabla(str(e)):
            _nube_avisos_esquema.append("empresas")
            if "empresas" not in _nube_avisos_log:
                _nube_avisos_log.add("empresas")
                log.warning("No existe la tabla empresas en Supabase: revise el esquema SQL.")
            return 0, 0
        raise
    nube = {str(f.get("codigo", "")): f for f in filas
            if f.get("codigo") and not str(f.get("codigo")).startswith("__")}
    locales = {k: dict(v) for k, v in list(empresas_todas().items())}
    subidos = pend = 0
    for cod, d in locales.items():
        c = nube.get(cod)
        if c is None or d["actualizado"] > (c.get("actualizado") or ""):
            try:
                nube_ace.subir_empresa(cod, d)
                subidos += 1
            except Exception as e:
                pend += 1
                log.warning("Empresa %s no subida a la nube: %s", cod, e)
    bajar = [(cod, c) for cod, c in nube.items()
             if cod not in locales or (c.get("actualizado") or "") > locales[cod]["actualizado"]]
    if bajar:
        _nube_cola.put(("empresas", bajar))
    return subidos, pend


def _norm_concepto_permiso(r):
    comp = str(r.get("computo") or "PERMISO_RETRIBUIDO").strip().upper()
    if comp not in ("TRABAJO_EFECTIVO", "PERMISO_RETRIBUIDO", "DESCONTAR"):
        comp = "PERMISO_RETRIBUIDO"
    return {
        "id": str(r.get("id") or "").strip(),
        "empresa": str(r.get("empresa") or "__GLOBAL__").strip().upper(),
        "codigo": str(r.get("codigo") or "").strip(),
        "nombre": str(r.get("nombre") or "").strip(),
        "computo": comp,
        "requiere_aprobacion": bool(r.get("requiere_aprobacion", True)) if r.get("requiere_aprobacion") is not None else True,
        "requiere_justificante": bool(r.get("requiere_justificante", False)),
        "activo": bool(r.get("activo", True)) if r.get("activo") is not None else True,
        "actualizado": str(r.get("actualizado") or ""),
    }


def _norm_permiso(r):
    comp = str(r.get("computo") or "PERMISO_RETRIBUIDO").strip().upper()
    if comp not in ("TRABAJO_EFECTIVO", "PERMISO_RETRIBUIDO", "DESCONTAR"):
        comp = "PERMISO_RETRIBUIDO"
    est = str(r.get("estado") or "PENDIENTE").strip().upper()
    if est not in ("PENDIENTE", "APROBADO", "RECHAZADO"):
        est = "PENDIENTE"
    orig = str(r.get("origen") or "EMPLEADO").strip().upper()
    if orig not in ("EMPLEADO", "ADMIN_PREAUTORIZADO", "ADMIN_CLASIFICADO"):
        orig = "EMPLEADO"
    return {
        "id": str(r.get("id") or "").strip(),
        "empresa": str(r.get("empresa") or "").strip().upper(),
        "num_empleado": str(r.get("num_empleado") or "").strip(),
        "concepto_id": str(r.get("concepto_id") or "").strip(),
        "concepto_codigo": str(r.get("concepto_codigo") or "").strip(),
        "concepto_nombre": str(r.get("concepto_nombre") or "").strip(),
        "computo": comp,
        "fecha": str(r.get("fecha") or "").strip(),
        "hora_inicio": str(r.get("hora_inicio") or "").strip(),
        "hora_fin": str(r.get("hora_fin") or "").strip(),
        "reg_inicio_uuid": str(r.get("reg_inicio_uuid") or "").strip(),
        "reg_fin_uuid": str(r.get("reg_fin_uuid") or "").strip(),
        "motivo": str(r.get("motivo") or "").strip(),
        "justificante": str(r.get("justificante") or "").strip(),
        "estado": est,
        "origen": orig,
        "aprobado_por": str(r.get("aprobado_por") or "").strip(),
        "creado_utc": str(r.get("creado_utc") or ""),
        "actualizado": str(r.get("actualizado") or ""),
        "subido": bool(int(r.get("subido", 1))) if isinstance(r.get("subido", 1), (int, bool)) else True,
        "accion_pendiente": str(r.get("accion_pendiente") or "").strip(),
    }


def _reemplazar_conceptos_sqlite(conn, conceptos_norm):
    conn.execute("DELETE FROM conceptos_permiso")
    for c in conceptos_norm:
        if not c["id"] or not c["nombre"]:
            continue
        conn.execute(
            "INSERT OR REPLACE INTO conceptos_permiso "
            "(id, empresa, codigo, nombre, computo, requiere_aprobacion, requiere_justificante, activo, actualizado) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (c["id"], c["empresa"], c["codigo"], c["nombre"], c["computo"],
             int(c["requiere_aprobacion"]), int(c["requiere_justificante"]), int(c["activo"]), c["actualizado"]),
        )


def _merge_permisos_sqlite(conn, remotos_norm):
    locales_rows = conn.execute(
        "SELECT id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo, "
        "fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid, motivo, justificante, "
        "estado, origen, aprobado_por, creado_utc, actualizado, subido, accion_pendiente FROM permisos"
    ).fetchall()
    locales = [
        _norm_permiso({
            "id": r[0], "empresa": r[1], "num_empleado": r[2], "concepto_id": r[3],
            "concepto_codigo": r[4], "concepto_nombre": r[5], "computo": r[6],
            "fecha": r[7], "hora_inicio": r[8], "hora_fin": r[9], "reg_inicio_uuid": r[10],
            "reg_fin_uuid": r[11], "motivo": r[12], "justificante": r[13], "estado": r[14],
            "origen": r[15], "aprobado_por": r[16], "creado_utc": r[17], "actualizado": r[18],
            "subido": r[19], "accion_pendiente": r[20],
        })
        for r in locales_rows
    ]

    by_id = {}
    id_by_start_uuid = {}
    for p in remotos_norm:
        if not p["id"] or not p["num_empleado"]:
            continue
        clean = dict(p)
        clean["subido"] = True
        clean["accion_pendiente"] = ""
        by_id[clean["id"]] = clean
        if clean["reg_inicio_uuid"]:
            id_by_start_uuid[clean["reg_inicio_uuid"]] = clean["id"]

    for p in locales:
        if not p["accion_pendiente"] and p["subido"] is not False:
            continue
        existing_by_start = id_by_start_uuid.get(p["reg_inicio_uuid"]) if p["reg_inicio_uuid"] else None
        target_id = existing_by_start or p["id"]
        prev_remote = by_id.get(target_id)
        if not prev_remote:
            by_id[target_id] = p
            if p["reg_inicio_uuid"]:
                id_by_start_uuid[p["reg_inicio_uuid"]] = target_id
        elif p["accion_pendiente"] == "FINALIZAR" and not prev_remote["hora_fin"] and p["hora_fin"]:
            merged = dict(prev_remote)
            merged["hora_fin"] = p["hora_fin"]
            merged["reg_fin_uuid"] = p["reg_fin_uuid"] or prev_remote["reg_fin_uuid"]
            merged["justificante"] = p["justificante"] or prev_remote["justificante"]
            merged["subido"] = False
            merged["accion_pendiente"] = "FINALIZAR"
            by_id[target_id] = merged

    conn.execute("DELETE FROM permisos")
    for p in by_id.values():
        conn.execute(
            "INSERT OR REPLACE INTO permisos ("
            "id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo, "
            "fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid, motivo, justificante, "
            "estado, origen, aprobado_por, creado_utc, actualizado, subido, accion_pendiente"
            ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                p["id"], p["empresa"], p["num_empleado"], p["concepto_id"], p["concepto_codigo"],
                p["concepto_nombre"], p["computo"], p["fecha"], p["hora_inicio"], p["hora_fin"],
                p["reg_inicio_uuid"], p["reg_fin_uuid"], p["motivo"], p["justificante"],
                p["estado"], p["origen"], p["aprobado_por"], p["creado_utc"], p["actualizado"],
                1 if p["subido"] else 0, p["accion_pendiente"],
            ),
        )


def _nube_descargar_conceptos_y_permisos_rapido():
    if nube_ace is None or not nube_ace.activo or not hasattr(nube_ace, "listar_conceptos_y_permisos"):
        return False
    try:
        res = nube_ace.listar_conceptos_y_permisos()
    except RuntimeError as e:
        if hasattr(nube_ace, "es_error_falta_sql_v4") and nube_ace.es_error_falta_sql_v4(str(e)):
            return False
        raise
    conceptos_norm = [_norm_concepto_permiso(c) for c in res.get("conceptos_permiso", []) if isinstance(c, dict)]
    permisos_norm = [_norm_permiso(p) for p in res.get("permisos", []) if isinstance(p, dict)]
    with closing(abrir_bd()) as conn:
        _reemplazar_conceptos_sqlite(conn, conceptos_norm)
        _merge_permisos_sqlite(conn, permisos_norm)
        conn.commit()
    return True


def _nube_sync_conceptos_y_permisos():
    """Sube permisos pendientes (INICIAR/FINALIZAR) y descarga catálogo + permisos de la nube.
    Devuelve (subidos, pendientes)."""
    if nube_ace is None or not nube_ace.activo or not hasattr(nube_ace, "listar_conceptos_y_permisos"):
        return 0, 0
    subidos = 0
    pend = 0
    with closing(abrir_bd()) as conn:
        rows_pend = conn.execute(
            "SELECT id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo, "
            "fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid, motivo, justificante, "
            "estado, origen, aprobado_por, creado_utc, actualizado, subido, accion_pendiente "
            "FROM permisos WHERE subido = 0 OR accion_pendiente != '' ORDER BY creado_utc ASC"
        ).fetchall()
    pendientes_local = [
        _norm_permiso({
            "id": r[0], "empresa": r[1], "num_empleado": r[2], "concepto_id": r[3],
            "concepto_codigo": r[4], "concepto_nombre": r[5], "computo": r[6],
            "fecha": r[7], "hora_inicio": r[8], "hora_fin": r[9], "reg_inicio_uuid": r[10],
            "reg_fin_uuid": r[11], "motivo": r[12], "justificante": r[13], "estado": r[14],
            "origen": r[15], "aprobado_por": r[16], "creado_utc": r[17], "actualizado": r[18],
            "subido": r[19], "accion_pendiente": r[20],
        })
        for r in rows_pend
    ]

    for p in pendientes_local:
        payload = {
            "id": p["id"],
            "accion": p["accion_pendiente"] or ("FINALIZAR" if p["hora_fin"] else "INICIAR"),
            "num_empleado": p["num_empleado"],
            "concepto_id": p["concepto_id"],
            "fecha": p["fecha"],
            "hora_inicio": p["hora_inicio"],
            "hora_fin": p["hora_fin"],
            "reg_inicio_uuid": p["reg_inicio_uuid"],
            "reg_fin_uuid": p["reg_fin_uuid"],
            "motivo": p["motivo"],
            "justificante": p["justificante"],
        }
        try:
            tok_ses = _emp_cloud_token.get("token") if _emp_cloud_token.get("num") == p["num_empleado"] else ""
            if tok_ses and hasattr(nube_ace, "empleado_registrar_permiso"):
                rem = nube_ace.empleado_registrar_permiso(tok_ses, payload)
            else:
                rem = nube_ace.registrar_permiso_empleado(payload)
            if isinstance(rem, dict):
                rem_n = _norm_permiso(rem)
                with closing(abrir_bd()) as conn:
                    if rem_n["id"] != p["id"]:
                        conn.execute("DELETE FROM permisos WHERE id = ?", (p["id"],))
                    conn.execute(
                        "INSERT OR REPLACE INTO permisos ("
                        "id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo, "
                        "fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid, motivo, justificante, "
                        "estado, origen, aprobado_por, creado_utc, actualizado, subido, accion_pendiente"
                        ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (
                            rem_n["id"], rem_n["empresa"], rem_n["num_empleado"], rem_n["concepto_id"],
                            rem_n["concepto_codigo"], rem_n["concepto_nombre"], rem_n["computo"],
                            rem_n["fecha"], rem_n["hora_inicio"], rem_n["hora_fin"],
                            rem_n["reg_inicio_uuid"], rem_n["reg_fin_uuid"], rem_n["motivo"],
                            rem_n["justificante"], rem_n["estado"], rem_n["origen"],
                            rem_n["aprobado_por"], rem_n["creado_utc"], rem_n["actualizado"], 1, "",
                        ),
                    )
                    conn.commit()
            else:
                with closing(abrir_bd()) as conn:
                    conn.execute("UPDATE permisos SET subido = 1, accion_pendiente = '' WHERE id = ?", (p["id"],))
                    conn.commit()
            subidos += 1
        except RuntimeError as e:
            if hasattr(nube_ace, "es_error_falta_sql_v4") and nube_ace.es_error_falta_sql_v4(str(e)):
                if "permisos_v4" not in _nube_avisos_log:
                    _nube_avisos_log.add("permisos_v4")
                    log.warning("Las tablas/RPC v4 de Conceptos y Permisos no están disponibles en Supabase.")
                return subidos, len(pendientes_local)
            pend += 1
            log.warning("Permiso %s pendiente de subir: %s", p["id"], e)
        except Exception as e:
            pend += 1
            log.warning("Permiso %s pendiente de subir: %s", p["id"], e)

    try:
        if _nube_descargar_conceptos_y_permisos_rapido():
            _nube_cola.put(("permisos", True))
    except RuntimeError as e:
        if hasattr(nube_ace, "es_error_falta_sql_v4") and nube_ace.es_error_falta_sql_v4(str(e)):
            if "permisos_v4" not in _nube_avisos_log:
                _nube_avisos_log.add("permisos_v4")
                log.warning("Las tablas/RPC v4 de Conceptos y Permisos no están disponibles en Supabase.")
        else:
            log.warning("Error descargando conceptos/permisos de la nube: %s", e)
    except Exception as e:
        log.warning("Error descargando conceptos/permisos de la nube: %s", e)

    return subidos, pend


def aplicar_cambios_nube():
    """Hilo de la interfaz: aplica lo bajado de la nube (vuelve a comparar fechas por si hubo cambios locales)."""
    cambios_emp = cambios_empr = cambios_perm = False
    while True:
        try:
            tipo, datos = _nube_cola.get_nowait()
        except queue.Empty:
            break
        if tipo == "empleados" and not EMPLEADOS_CORRUPTO:
            for k, c in datos:
                local = empleados_db.get(k)
                if local is None or (c.get("actualizado") or "") > (local.get("actualizado") or ""):
                    empleados_db[k] = _emp_desde_nube(k, c, local)
                    cambios_emp = True
        elif tipo == "empresas":
            todas = empresas_todas()
            for cod, c in datos:
                local = todas.get(cod)
                if local is None or (c.get("actualizado") or "") > local["actualizado"]:
                    nuevo_e = _norm_empresa(c)
                    if local is not None:
                        for k_dim in ("icono_ancho", "icono_alto", "icono_mantener_prop"):
                            if k_dim not in c and k_dim in local:
                                nuevo_e[k_dim] = local[k_dim]
                    todas[cod] = nuevo_e
                    cambios_empr = True
            if cambios_empr:
                config["empresas"] = todas
        elif tipo == "permisos":
            cambios_perm = True
    if cambios_emp:
        if guardar_base_empleados():
            log.info("Empleados actualizados desde la nube.")
    if cambios_empr:
        guardar_configuracion()
        log.info("Empresas actualizadas desde la nube.")
    if cambios_emp or cambios_empr:
        refrescar_combo_empresas()
        if _refresco_gestor is not None:
            try:
                _refresco_gestor()
            except Exception:
                pass
        try:
            if not entry_clave.get():
                buscar_empleado_fichaje()
        except (NameError, tk.TclError):
            pass
    elif cambios_perm:
        try:
            actualizar_botones()
        except (NameError, tk.TclError):
            pass


_telemetria_enviada = False


def _nube_enviar_telemetria_equipo():
    """Registra este equipo en historial_equipos (una vez por arranque, o hasta que se confirme)."""
    global _telemetria_enviada
    if _telemetria_enviada or nube_ace is None or not hasattr(nube_ace, "enviar_telemetria"):
        return
    try:
        lic = evaluar_licencia() or {}
        codigo_hw = codigo_solicitud_equipo()
        caducidad = lic.get("expira") or lic.get("tipo") or ""
        if nube_ace.enviar_telemetria(VERSION, codigo_hw, caducidad):
            _telemetria_enviada = True
            log.info("Equipo registrado en historial_equipos.")
        else:
            log.warning("No se pudo registrar el equipo en historial_equipos: %s",
                        getattr(nube_ace, "ultimo_error", ""))
        if (
            not ES_MODO_JEFE
            and str(lic.get("estado") or "").upper() == "ACTIVA"
            and hasattr(nube_ace, "sincronizar_licencia_desde_pc")
        ):
            try:
                nube_ace.sincronizar_licencia_desde_pc(
                    empresa=EMPRESA_BASE,
                    tipo=str(lic.get("tipo") or "PERPETUA"),
                    fecha_expira=str(lic.get("expira") or ""),
                    max_empleados=int(lic.get("max_empleados") or 0),
                    titular=str(lic.get("titular") or ""),
                    nif=str(lic.get("nif") or ""),
                    equipo_hw=codigo_hw,
                )
            except Exception as e_lic:
                log.debug("Licencia Windows no sincronizada a la nube: %s", e_lic)
    except Exception as e:
        log.warning("Telemetría de equipo no enviada: %s", e)


def sincronizar_pendientes_nube(forzar_empleados=False):
    """Un ciclo completo PC -> nube. Seguro de llamar desde hilos; si ya hay uno en curso, se encadena otro."""
    global _nube_rerun
    if not _nube_lock.acquire(blocking=False):
        _nube_rerun = True
        return
    try:
        if not _CLOUD_SYNC_DISPONIBLE:
            _nube_set_estado("rojo", "☁ Nube: NO disponible (falta ace_cloud_sync.py) – modo local")
            if time.time() - nube_estado["aviso_log"] > 3600:
                nube_estado["aviso_log"] = time.time()
                log.warning("ace_cloud_sync.py no encontrado: el PC trabaja solo en local.")
            return
        if _nube_bloqueo_reinicio:
            _nube_set_estado("rojo", "☁ Nube REINICIADA desde otro equipo: pulse «Reiniciar datos» (solo este equipo)")
            return
        if not _nube_reintentar_conexion():
            _nube_set_estado("rojo", "☁ Nube: SIN CONEXIÓN / no configurada – modo local")
            return
        try:
            if not _nube_comprobar_epoch():
                return
            _nube_enviar_telemetria_equipo()
            _nube_avisos_esquema.clear()
            if not hasattr(nube_ace, "listar_empresas_nube"):
                _nube_avisos_esquema.append("conector")
            s4, p4 = _nube_sync_empresas()
            s3, p3 = _nube_sync_empleados()
            s1, p1, c1 = _nube_subir_registros()
            s2, p2, c2 = _nube_subir_correcciones()
            s5, p5, c5 = _nube_subir_v3()
            s6, p6 = _nube_sync_conceptos_y_permisos()
            s1, p1, c1 = s1 + s5, p1 + p5, c1 + c5
            s3, p3 = s3 + s4, p3 + p4
        except Exception as e:
            log.warning("Sincronización con la nube interrumpida: %s", e)
            _nube_set_estado("naranja", "☁ Nube: sin conexión / error (reintento en 30 s · clic para reintentar)")
            return
        pend, conf = p1 + p2 + p3 + p6, c1 + c2
        if s1 or s2 or s3 or s6:
            log.info("Nube: subidos %s fichajes, %s correcciones, %s empleados/empresas, %s permisos.", s1, s2, s3, s6)
        if conf:
            log.error("Nube: ids con contenido distinto al local (NO sobrescritos): %s", ", ".join(conf[:20]))
            _nube_set_estado("rojo", f"☁ Nube: {len(conf)} CONFLICTO(S) de id (ver log)", pend, conf)
        elif _nube_avisos_esquema:
            que = ("instale el ace_cloud_sync.py actualizado" if "conector" in _nube_avisos_esquema
                   else "revise el esquema SQL en Supabase")
            _nube_set_estado("naranja", f"☁ Nube: fichajes OK; empresas/empleados: {que}", pend, [])
        elif pend:
            _nube_set_estado("naranja", f"☁ Nube: {pend} pendiente(s) de subir", pend, [])
        else:
            nube_estado["ultimo_ok"] = datetime.datetime.now()
            _nube_set_estado("verde", "☁ Nube: sincronizada " + nube_estado["ultimo_ok"].strftime("%H:%M"), 0, [])
    finally:
        _nube_lock.release()
        if _nube_rerun:
            _nube_rerun = False
            nube_disparar()


def nube_disparar(forzar_empleados=False):
    """Lanza una sincronización en segundo plano sin bloquear la interfaz."""
    threading.Thread(target=sincronizar_pendientes_nube, args=(forzar_empleados,), daemon=True).start()


NUBE_SONDEO_RED_S = 15


def _host_nube_sondeo():
    url = ""
    if nube_ace is not None:
        url = getattr(nube_ace, "url", "") or getattr(nube_ace, "supabase_url", "") or ""
    if not url:
        url = (config.get("cloud_supabase_url") or "").strip()
    host = urlparse(url).hostname if url else ""
    return host or "raw.githubusercontent.com"


def _hay_red_nube(timeout=3.0):
    host = _host_nube_sondeo()
    try:
        with socket.create_connection((host, 443), timeout=timeout):
            return True
    except OSError:
        return False


def bucle_conectividad_nube():
    """Sondeo TCP ligero (puerto 443, sin consultas SQL) cada 15 s para detectar caidas y recuperacion de red."""
    time.sleep(10)
    estaba_sin_red = False
    while True:
        try:
            if _CLOUD_SYNC_DISPONIBLE and not _nube_bloqueo_reinicio:
                hay_red = _hay_red_nube(timeout=3.0)
                if not hay_red:
                    estaba_sin_red = True
                    if nube_estado["nivel"] == "verde":
                        _nube_set_estado(
                            "naranja",
                            "☁ Nube: sin conexión (reintentando automáticamente · clic para reintentar)",
                            nube_estado["pendientes"],
                        )
                elif estaba_sin_red:
                    estaba_sin_red = False
                    nube_disparar()
        except Exception:
            log.exception("bucle_conectividad_nube")
        time.sleep(NUBE_SONDEO_RED_S)


def bucle_nube():
    time.sleep(3)
    while True:
        try:
            sincronizar_pendientes_nube()
        except Exception:
            log.exception("bucle_nube")
        espera = (
            NUBE_REINTENTO_S
            if (nube_estado["nivel"] in ("naranja", "rojo") or nube_estado["pendientes"] > 0)
            and not _nube_bloqueo_reinicio
            else NUBE_INTERVALO_S
        )
        time.sleep(espera)



# ==============================================================================
# 6. CRIPTOGRAFÍA: CLAVES (PBKDF2), CONTRASEÑA ADMIN, CLAVE DE SELLADO Y AUDITORIA
# ==============================================================================
def hash_clave(clave):
    sal = secrets.token_bytes(16)
    h = hashlib.pbkdf2_hmac("sha256", clave.encode("utf-8"), sal, PBKDF2_ITER)
    return f"pbkdf2${PBKDF2_ITER}${sal.hex()}${h.hex()}"


def es_hash_clave(valor):
    if not isinstance(valor, str) or not valor.startswith("pbkdf2$"):
        return False
    partes = valor.split("$")
    if len(partes) != 4:
        return False
    _, it, sal, h = partes
    try:
        iter_n = int(it)
        if iter_n < 1 or iter_n > 5_000_000:
            return False
        bytes.fromhex(sal)
        bytes.fromhex(h)
        return len(sal) >= 16 and len(h) >= 32
    except (ValueError, TypeError):
        return False


def verificar_clave(clave, almacenado):
    if not almacenado or not es_hash_clave(almacenado):
        return False
    try:
        _, it, sal, h = almacenado.split("$")
        calc = hashlib.pbkdf2_hmac("sha256", clave.encode("utf-8"), bytes.fromhex(sal), int(it))
        return hmac.compare_digest(calc.hex(), h.lower())
    except (ValueError, TypeError):
        return False


# --- PERSISTENCIA DE BLOQUEOS EN SQLITE ---
def _bloqueo_key_str(clave_bloqueo):
    if isinstance(clave_bloqueo, (list, tuple)):
        return ":".join(str(x) for x in clave_bloqueo)
    return str(clave_bloqueo)


def _bloqueado(clave_bloqueo):
    clave_txt = _bloqueo_key_str(clave_bloqueo)
    ahora_ts = time.time()
    try:
        with closing(sqlite3.connect(ARCHIVO_BD, timeout=10)) as conn:
            row = conn.execute("SELECT intentos, bloqueado_hasta FROM seguridad_bloqueos WHERE clave_bloqueo = ?",
                               (clave_txt,)).fetchone()
            if not row:
                return False, 0
            intentos, bloqueado_hasta = row
            resto = (bloqueado_hasta or 0.0) - ahora_ts
            if resto > 0:
                return True, int(max(0, resto))
            return False, 0
    except sqlite3.Error:
        _, hasta = _intentos.get(clave_bloqueo, (0, 0.0))
        resto = hasta - ahora_ts
        return (resto > 0), int(max(0, resto))


def _registrar_fallo(clave_bloqueo):
    clave_txt = _bloqueo_key_str(clave_bloqueo)
    ahora_ts = time.time()
    try:
        with closing(sqlite3.connect(ARCHIVO_BD, timeout=10)) as conn:
            conn.isolation_level = None
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT intentos FROM seguridad_bloqueos WHERE clave_bloqueo = ?", (clave_txt,)).fetchone()
            intentos = (row[0] if row else 0) + 1
            if intentos >= MAX_INTENTOS:
                bloqueado_hasta = ahora_ts + SEGUNDOS_BLOQUEO
                intentos = 0
                log.warning("Bloqueo persistente por intentos fallidos: %s", clave_txt)
            else:
                bloqueado_hasta = 0.0
            conn.execute("""
                INSERT INTO seguridad_bloqueos (clave_bloqueo, intentos, bloqueado_hasta)
                VALUES (?, ?, ?)
                ON CONFLICT(clave_bloqueo) DO UPDATE SET intentos = excluded.intentos, bloqueado_hasta = excluded.bloqueado_hasta
            """, (clave_txt, intentos, bloqueado_hasta))
            conn.execute("COMMIT")
    except sqlite3.Error as e:
        log.error("Error al persistir fallo de autenticacion: %s", e)
        fallos, _ = _intentos.get(clave_bloqueo, (0, 0.0))
        fallos += 1
        if fallos >= MAX_INTENTOS:
            _intentos[clave_bloqueo] = (0, time.time() + SEGUNDOS_BLOQUEO)
        else:
            _intentos[clave_bloqueo] = (fallos, 0.0)


def _limpiar_fallos(clave_bloqueo):
    _intentos.pop(clave_bloqueo, None)
    clave_txt = _bloqueo_key_str(clave_bloqueo)
    try:
        with closing(sqlite3.connect(ARCHIVO_BD, timeout=10)) as conn:
            conn.execute("DELETE FROM seguridad_bloqueos WHERE clave_bloqueo = ?", (clave_txt,))
            conn.commit()
    except sqlite3.Error:
        pass


def registrar_auditoria(usuario, accion, detalle):
    """Guarda un log detallado de quién entra a qué hora y qué ha modificado o realizado."""
    try:
        with closing(sqlite3.connect(ARCHIVO_BD, timeout=10)) as conn:
            ahora_str = datetime.datetime.now().strftime("%d/%m/%Y %H:%M:%S")
            conn.execute("INSERT INTO auditoria_accesos (timestamp, usuario, accion, detalle) VALUES (?, ?, ?, ?)",
                         (ahora_str, usuario, accion, detalle))
            conn.commit()
    except Exception as e:
        log.error("Error al registrar auditoria: %s", e)


_emp_cloud_token = {"num": "", "token": ""}
_ultimo_error_login_emp = ""


def _guardar_permisos_propios_sqlite(num_emp, permisos_remotos):
    if not num_emp or not isinstance(permisos_remotos, list):
        return
    try:
        with closing(abrir_bd()) as conn:
            conn.execute("DELETE FROM permisos WHERE num_empleado = ? AND subido = 1 AND accion_pendiente = ''", (num_emp,))
            for raw in permisos_remotos:
                if not isinstance(raw, dict):
                    continue
                p = _norm_permiso(raw)
                conn.execute(
                    "INSERT OR REPLACE INTO permisos ("
                    "id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo, "
                    "fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid, motivo, justificante, "
                    "estado, origen, aprobado_por, creado_utc, actualizado, subido, accion_pendiente"
                    ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        p["id"], p["empresa"], p["num_empleado"], p["concepto_id"], p["concepto_codigo"],
                        p["concepto_nombre"], p["computo"], p["fecha"], p["hora_inicio"], p["hora_fin"],
                        p["reg_inicio_uuid"], p["reg_fin_uuid"], p["motivo"], p["justificante"],
                        p["estado"], p["origen"], p["aprobado_por"], p["creado_utc"], p["actualizado"], 1, "",
                    ),
                )
            conn.commit()
    except Exception:
        log.exception("_guardar_permisos_propios_sqlite")


def _cerrar_token_empleado_nube():
    global _emp_cloud_token
    old_tok = _emp_cloud_token.get("token", "")
    _emp_cloud_token = {"num": "", "token": ""}
    if old_tok and nube_ace is not None and hasattr(nube_ace, "empleado_cerrar_sesion"):
        threading.Thread(target=nube_ace.empleado_cerrar_sesion, args=(old_tok,), daemon=True).start()


def comprobar_clave_empleado(num, clave):
    """Devuelve 'ok', 'mal', 'bloqueado', 'bloqueado_nube', 'sin_clave', 'sin_clave_servidor',
    'falta_v44b', 'sin_conexion' o 'formato_inseguro'."""
    global _emp_cloud_token, _ultimo_error_login_emp
    _ultimo_error_login_emp = ""
    emp = empleados_db.get(num)
    if not emp or not emp.get("clave"):
        return "sin_clave"

    if (
        nube_ace is not None
        and nube_ace.activo
        and not ES_MODO_JEFE
        and hasattr(nube_ace, "empleado_iniciar_sesion")
    ):
        try:
            hw = ""
            try:
                hw = codigo_solicitud_equipo()
            except Exception:
                hw = ""
            res = nube_ace.empleado_iniciar_sesion(num, clave, hw)
            if isinstance(res, dict) and res.get("ok") and res.get("token"):
                _emp_cloud_token = {"num": num, "token": str(res["token"])}
                _guardar_permisos_propios_sqlite(num, res.get("permisos") or [])
                _limpiar_fallos(("emp", num))
                return "ok"
            code = str((res or {}).get("code") or "")
            _ultimo_error_login_emp = str((res or {}).get("error") or "")
            if code == "SIN_CLAVE_SERVIDOR":
                return "sin_clave_servidor"
            if code == "BLOQUEADO":
                return "bloqueado_nube"
            return "mal"
        except RuntimeError as e:
            txt = str(e)
            if "pgrst202" in txt.lower() or "could not find" in txt.lower():
                _ultimo_error_login_emp = "Aplica el parche v4.4B (Sesiones) en Supabase SQL Editor."
                return "falta_v44b"
            _ultimo_error_login_emp = nube_ace.extraer_mensaje_error(e)
            return "sin_conexion"
        except Exception as e:
            _ultimo_error_login_emp = str(e)
            return "sin_conexion"

    if emp.get("clave") == "__SERVER_AUTH__":
        _ultimo_error_login_emp = "Esta cuenta requiere conexión con Supabase para verificar su clave."
        return "sin_conexion"
    if not es_hash_clave(emp["clave"]):
        return "formato_inseguro"
    bloq, _ = _bloqueado(("emp", num))
    if bloq:
        return "bloqueado"
    if verificar_clave(clave, emp["clave"]):
        _limpiar_fallos(("emp", num))
        return "ok"
    _registrar_fallo(("emp", num))
    return "mal"


def leer_seguridad():
    if os.path.exists(ARCHIVO_SEGURIDAD):
        try:
            with open(ARCHIVO_SEGURIDAD, "r", encoding="utf-8") as f:
                datos = json.load(f)
            if isinstance(datos, dict):
                return datos
        except (OSError, ValueError) as e:
            log.error("seguridad.json ilegible: %s", e)
    return {}


def admin_configurado():
    return bool(leer_seguridad().get("admin"))


def clave_admin_valida_formato(clave):
    debiles = {"1234", "12345678", "password", "admin", "administrador", "contraseña", "00000000", "11111111"}
    if len(clave) < 12:
        return "La contraseña de administrador debe tener al menos 12 caracteres."
    if clave.lower() in debiles:
        return "Esa contraseña es demasiado débil."
    return ""



def _firmar_admin(hash_admin):
    return sellar(f"ADMIN_V1|{hash_admin}")

def establecer_admin(clave):
    datos = leer_seguridad()
    h = hash_clave(clave)
    datos["admin"] = h
    datos["admin_mac"] = _firmar_admin(h)
    escribir_json_atomico(ARCHIVO_SEGURIDAD, datos)
    log.info("Contraseña de administrador establecida/cambiada y firmada con HMAC.")

def comprobar_admin(clave):
    """Devuelve 'ok', 'mal', 'bloqueado' o 'sin_clave' (ahora verifica la firma HMAC)."""
    datos = leer_seguridad()
    almacenado = datos.get("admin", "")
    mac = datos.get("admin_mac", "")
    
    if not almacenado:
        return "sin_clave"
        
    # Verificar firma HMAC del admin si existe (para migraciones o instalaciones nuevas)
    if mac and not hmac.compare_digest(_firmar_admin(almacenado), mac):
        log.critical("Manipulación detectada en seguridad.json (firma HMAC de admin inválida).")
        return "bloqueado"

    bloq, _ = _bloqueado(("admin",))
    if bloq:
        return "bloqueado"
    if verificar_clave(clave, almacenado):
        _limpiar_fallos(("admin",))
        # Si la clave es correcta y no tenía MAC (legacy), se la añadimos ahora
        if not mac:
            establecer_admin(clave)
        return "ok"
    _registrar_fallo(("admin",))
    return "mal"


def _hay_registros_v2():
    try:
        with closing(sqlite3.connect(ARCHIVO_BD, timeout=15)) as conn:
            return conn.execute("SELECT 1 FROM registros WHERE hash_ver >= 2 LIMIT 1").fetchone() is not None
    except sqlite3.Error:
        return False


# --- PROTECCIÓN DE CLAVE HMAC CON DPAPI DE WINDOWS ---
class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_byte))]


_ARCHIVO_CLAVE_MAGIA = b"ACEK1\n"   # formato versionado de hmac.key.enc: MAGIA + blob DPAPI
_DPAPI_CABECERA_BLOB = bytes.fromhex("01000000d08c9ddf0115d1118c7a00c04fc297eb")  # cabecera estándar de un blob DPAPI


def _dpapi_proteger(datos_bytes):
    """Cifra con DPAPI (usuario actual). Falla de forma segura: nunca devuelve los bytes originales."""
    if sys.platform != "win32":
        raise ErrorSistema("DPAPI solo está disponible en Windows: no se puede proteger la clave de sellado.")
    try:
        crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        
        # FIX MEDIO-03: Declarar argtypes/restype para evitar corrupción de memoria en Win64
        crypt32.CryptProtectData.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p]
        crypt32.CryptProtectData.restype = wintypes.BOOL
        kernel32.LocalFree.argtypes = [ctypes.c_void_p]
        kernel32.LocalFree.restype = ctypes.c_void_p

        blob_in = _DATA_BLOB(len(datos_bytes), ctypes.cast(ctypes.create_string_buffer(datos_bytes), ctypes.POINTER(ctypes.c_byte)))
        blob_out = _DATA_BLOB()

        if not crypt32.CryptProtectData(ctypes.byref(blob_in), "ControlHorarioACE_HMAC", None, None, None, 0, ctypes.byref(blob_out)):
            raise OSError(f"Error en CryptProtectData (código {ctypes.get_last_error()})")

        resultado = ctypes.string_at(blob_out.pbData, blob_out.cbData)
        kernel32.LocalFree(blob_out.pbData)
        return resultado
    except Exception as e:
        log.error("DPAPI CryptProtectData ha fallado: %s", e)
        raise ErrorSistema(f"No se pudo proteger la clave de sellado con DPAPI: {e}") from e


def _dpapi_desproteger(datos_cifrados):
    """Descifra con DPAPI. Falla de forma segura: nunca devuelve los bytes de entrada como si fueran la clave."""
    if sys.platform != "win32":
        raise ErrorSistema("DPAPI solo está disponible en Windows: no se puede leer la clave de sellado.")
    try:
        crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        
        crypt32.CryptUnprotectData.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p]
        crypt32.CryptUnprotectData.restype = wintypes.BOOL
        kernel32.LocalFree.argtypes = [ctypes.c_void_p]
        kernel32.LocalFree.restype = ctypes.c_void_p

        blob_in = _DATA_BLOB(len(datos_cifrados), ctypes.cast(ctypes.create_string_buffer(datos_cifrados), ctypes.POINTER(ctypes.c_byte)))
        blob_out = _DATA_BLOB()

        if not crypt32.CryptUnprotectData(ctypes.byref(blob_in), None, None, None, None, 0, ctypes.byref(blob_out)):
            raise OSError(f"Error en CryptUnprotectData (código {ctypes.get_last_error()})")

        resultado = ctypes.string_at(blob_out.pbData, blob_out.cbData)
        kernel32.LocalFree(blob_out.pbData)
        return resultado
    except Exception as e:
        log.error("DPAPI CryptUnprotectData ha fallado: %s", e)
        raise ErrorSistema(
            "No se pudo descifrar la clave de sellado con DPAPI (¿otro usuario o equipo distinto?).\n"
            "Si ha cambiado de equipo, importe la clave de recuperación desde el panel de administración.\n"
            f"Detalle: {e}") from e


def _escribir_clave_hmac(clave):
    """Protege la clave con DPAPI, comprueba que se puede recuperar y la guarda de forma atómica."""
    cifrado = _dpapi_proteger(clave)
    if _dpapi_desproteger(cifrado) != clave:
        raise ErrorSistema("La verificación de ida y vuelta de DPAPI ha fallado: no se guarda la clave.")
    tmp = ARCHIVO_CLAVE_HMAC + ".tmp"
    with open(tmp, "wb") as f:
        f.write(_ARCHIVO_CLAVE_MAGIA + cifrado)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ARCHIVO_CLAVE_HMAC)


def obtener_clave_hmac():
    """Clave de sellado protegida con DPAPI (formato versionado). Falla de forma segura (fail closed)."""
    global _hmac_key, _clave_hmac_recien_creada
    if _hmac_key:
        return _hmac_key

    archivo_legacy = os.path.join(DIR_SEGURIDAD, "hmac.key")
    if os.path.exists(ARCHIVO_CLAVE_HMAC):
        with open(ARCHIVO_CLAVE_HMAC, "rb") as f:
            contenido = f.read()
        migrar = False
        if contenido.startswith(_ARCHIVO_CLAVE_MAGIA):
            clave = _dpapi_desproteger(contenido[len(_ARCHIVO_CLAVE_MAGIA):])
        elif contenido.startswith(_DPAPI_CABECERA_BLOB):
            # Formato heredado: blob DPAPI sin cabecera propia.
            clave = _dpapi_desproteger(contenido)
            migrar = True
        elif len(contenido) == 32:
            # Formato heredado tras un fallo de DPAPI: clave en bruto guardada sin protección.
            log.warning("hmac.key.enc contenía la clave sin proteger; se protege ahora con DPAPI. "
                        "Valore rotar la clave de sellado si el equipo pudo estar expuesto.")
            clave = contenido
            migrar = True
        else:
            raise ErrorSistema("hmac.key.enc tiene un formato no reconocido. No se genera una clave nueva "
                               "para no invalidar los registros sellados. Restaure el archivo o importe la "
                               "clave de recuperación.")
        if len(clave) != 32:
            raise ErrorSistema("La clave de sellado descifrada no tiene la longitud esperada (32 bytes).")
        if migrar:
            _escribir_clave_hmac(clave)
            log.info("hmac.key.enc migrado al formato versionado ACEK1.")
        _hmac_key = clave
        return _hmac_key

    if os.path.exists(archivo_legacy):
        # Migración desde el archivo en texto plano de versiones antiguas
        try:
            with open(archivo_legacy, "r", encoding="ascii") as f:
                clave_raw = bytes.fromhex(f.read().strip())
        except (OSError, ValueError) as e:
            raise ErrorSistema(f"No se pudo leer el hmac.key antiguo: {e}") from e
        if len(clave_raw) != 32:
            raise ErrorSistema("El hmac.key antiguo no tiene la longitud esperada (32 bytes).")
        _escribir_clave_hmac(clave_raw)
        _hmac_key = clave_raw
        try:
            os.remove(archivo_legacy)
        except OSError:
            pass
        log.info("Clave HMAC antigua migrada y protegida mediante DPAPI.")
        return _hmac_key

    if _hay_registros_v2():
        raise ErrorSistema(
            "Falta la clave de sellado protegida (hmac.key.enc) y existen registros sellados con ella.\n"
            f"Restaure el archivo en:\n{ARCHIVO_CLAVE_HMAC}\n"
            "o importe la clave de recuperación desde el panel de administración."
        )

    nueva = secrets.token_bytes(32)
    _escribir_clave_hmac(nueva)
    _hmac_key = nueva
    _clave_hmac_recien_creada = True
    log.info("Clave de sellado HMAC protegida con DPAPI generada en %s", ARCHIVO_CLAVE_HMAC)
    return _hmac_key


def sellar(payload):
    return hmac.new(obtener_clave_hmac(), payload.encode("utf-8"), hashlib.sha256).hexdigest()


def payload_registro_v2(fecha, hora, tipo, num, nom, dep, jor, hor, ts, utc, desvio, hant):
    return json.dumps(
        ["v2", fecha, hora, tipo, num, nom, dep, jor, hor, ts, utc, desvio, hant],
        ensure_ascii=False, separators=(",", ":")
    )


def payload_correccion(ts, utc, accion, registro_id, correccion_ref, num, nom, fecha, hora, tipo,
                       motivo, documento, conforme, autor, hant):
    return json.dumps(
        ["c1", ts, utc, accion, registro_id, correccion_ref, num, nom, fecha, hora, tipo,
         motivo, documento, conforme, autor, hant],
        ensure_ascii=False, separators=(",", ":")
    )


def hashes_legacy_candidatos(fecha, hora, tipo, num, nom, dep, jor, hor, ts, hant):
    """Registros de versiones anteriores: SHA-256 sin clave (incluye variantes del editor antiguo)."""
    for variante in (hor, "EDITADO", "MANUAL"):
        cadena = f"{fecha}|{hora}|{tipo}|{num}|{nom}|{dep}|{jor}|{variante}|{ts}|{hant}"
        yield hashlib.sha256(cadena.encode("utf-8")).hexdigest()


# ==============================================================================
# 7. BASE DE DATOS: ESQUEMA, TRIGGERS DE INALTERABILIDAD, MIGRACIONES
# ==============================================================================
SQL_CREAR_REGISTROS = """
CREATE TABLE IF NOT EXISTS registros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evento_uuid TEXT UNIQUE,
    equipo_id TEXT,
    fecha TEXT NOT NULL,
    hora TEXT NOT NULL,
    tipo_registro TEXT NOT NULL,
    num_empleado TEXT NOT NULL,
    nombre_apellidos TEXT NOT NULL,
    departamento TEXT NOT NULL,
    tipo_jornada TEXT NOT NULL,
    horario TEXT NOT NULL,
    timestamp_sellado TEXT NOT NULL,
    hash_evento TEXT NOT NULL,
    hash_anterior TEXT NOT NULL,
    timestamp_utc TEXT NOT NULL DEFAULT '',
    desvio_reloj_s REAL,
    hash_ver INTEGER NOT NULL DEFAULT 1,
    origen TEXT NOT NULL DEFAULT 'FICHAJE'
)
"""

SQL_CREAR_CORRECCIONES = """
CREATE TABLE IF NOT EXISTS correcciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp_sellado TEXT NOT NULL,
    timestamp_utc TEXT NOT NULL,
    accion TEXT NOT NULL,
    registro_id INTEGER,
    correccion_ref INTEGER,
    num_empleado TEXT NOT NULL,
    nombre_apellidos TEXT NOT NULL,
    fecha TEXT,
    hora TEXT,
    tipo_registro TEXT,
    motivo TEXT NOT NULL,
    documento TEXT NOT NULL DEFAULT '',
    conforme_trabajador INTEGER NOT NULL DEFAULT 0,
    autor TEXT NOT NULL,
    hash_evento TEXT NOT NULL,
    hash_anterior TEXT NOT NULL
)
"""

SQL_CREAR_BLOQUEOS = """
CREATE TABLE IF NOT EXISTS seguridad_bloqueos (
    clave_bloqueo TEXT PRIMARY KEY,
    intentos INTEGER NOT NULL DEFAULT 0,
    bloqueado_hasta REAL NOT NULL DEFAULT 0.0
)
"""

SQL_CREAR_AUDITORIA = """
CREATE TABLE IF NOT EXISTS auditoria_accesos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    usuario TEXT NOT NULL,
    accion TEXT NOT NULL,
    detalle TEXT NOT NULL
)
"""

SQL_CREAR_ESTADO_LICENCIA = """
CREATE TABLE IF NOT EXISTS estado_licencia (
    clave TEXT PRIMARY KEY,
    datos_json TEXT NOT NULL,
    firma_hmac TEXT NOT NULL,
    actualizado_utc TEXT NOT NULL
)
"""

SQL_CREAR_CONCEPTOS_PERMISO = """
CREATE TABLE IF NOT EXISTS conceptos_permiso (
    id TEXT PRIMARY KEY,
    empresa TEXT NOT NULL,
    codigo TEXT NOT NULL,
    nombre TEXT NOT NULL,
    computo TEXT NOT NULL,
    requiere_aprobacion INTEGER NOT NULL DEFAULT 1,
    requiere_justificante INTEGER NOT NULL DEFAULT 0,
    activo INTEGER NOT NULL DEFAULT 1,
    actualizado TEXT NOT NULL DEFAULT ''
)
"""

SQL_CREAR_PERMISOS = """
CREATE TABLE IF NOT EXISTS permisos (
    id TEXT PRIMARY KEY,
    empresa TEXT NOT NULL,
    num_empleado TEXT NOT NULL,
    concepto_id TEXT NOT NULL DEFAULT '',
    concepto_codigo TEXT NOT NULL DEFAULT '',
    concepto_nombre TEXT NOT NULL DEFAULT '',
    computo TEXT NOT NULL DEFAULT 'PERMISO_RETRIBUIDO',
    fecha TEXT NOT NULL,
    hora_inicio TEXT NOT NULL,
    hora_fin TEXT NOT NULL DEFAULT '',
    reg_inicio_uuid TEXT NOT NULL DEFAULT '',
    reg_fin_uuid TEXT NOT NULL DEFAULT '',
    motivo TEXT NOT NULL DEFAULT '',
    justificante TEXT NOT NULL DEFAULT '',
    estado TEXT NOT NULL DEFAULT 'PENDIENTE',
    origen TEXT NOT NULL DEFAULT 'EMPLEADO',
    aprobado_por TEXT NOT NULL DEFAULT '',
    creado_utc TEXT NOT NULL DEFAULT '',
    actualizado TEXT NOT NULL DEFAULT '',
    subido INTEGER NOT NULL DEFAULT 1,
    accion_pendiente TEXT NOT NULL DEFAULT ''
)
"""

SQL_TRIGGERS = """
CREATE TRIGGER IF NOT EXISTS trg_registros_no_update BEFORE UPDATE ON registros
BEGIN SELECT RAISE(ABORT, 'Registro inalterable: UPDATE bloqueado (use una correccion trazable)'); END;
CREATE TRIGGER IF NOT EXISTS trg_registros_no_delete BEFORE DELETE ON registros
BEGIN SELECT RAISE(ABORT, 'Registro inalterable: DELETE bloqueado'); END;
CREATE TRIGGER IF NOT EXISTS trg_correcciones_no_update BEFORE UPDATE ON correcciones
BEGIN SELECT RAISE(ABORT, 'Correccion inalterable: UPDATE bloqueado'); END;
CREATE TRIGGER IF NOT EXISTS trg_correcciones_no_delete BEFORE DELETE ON correcciones
BEGIN SELECT RAISE(ABORT, 'Correccion inalterable: DELETE bloqueado'); END;
"""

COLUMNAS_NUEVAS = (
    ("evento_uuid", "TEXT"),
    ("equipo_id", "TEXT"),
    ("timestamp_utc", "TEXT NOT NULL DEFAULT ''"),
    ("desvio_reloj_s", "REAL"),
    ("hash_ver", "INTEGER NOT NULL DEFAULT 1"),
    ("origen", "TEXT NOT NULL DEFAULT 'FICHAJE'"),
)


def abrir_bd():
    conn = sqlite3.connect(ARCHIVO_BD, timeout=15)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=FULL")
    conn.execute("PRAGMA busy_timeout=15000")
    return conn


def _importar_csv_antiguo(conn):
    """Importación única de un CSV de versiones antiguas (si la BD está vacía)."""
    hash_previo = GENESIS
    ahora = ahora_local()
    ts = ahora.isoformat(timespec="milliseconds")
    utc_ahora = a_utc_iso(ahora)
    importados = 0
    with open(ARCHIVO_REGISTRO, mode='r', encoding='utf-8') as f:
        reader = csv.reader(f)
        next(reader, None)
        for row in reader:
            if len(row) < 4:
                continue
            row = [c.strip() for c in row] + [""] * (8 - len(row))
            f_csv, h_csv, tipo_csv, num_csv, nom_csv, dep_csv, jor_csv, hor_csv = row[:8]
            try:
                utc_evento = a_utc_iso(parse_local(f_csv, h_csv).astimezone())
            except ValueError:
                utc_evento = utc_ahora
            payload = payload_registro_v2(f_csv, h_csv, tipo_csv, num_csv, nom_csv, dep_csv,
                                          jor_csv, hor_csv, ts, utc_evento, None, hash_previo)
            h = sellar(payload)
            conn.execute("""
                INSERT INTO registros (fecha, hora, tipo_registro, num_empleado, nombre_apellidos,
                    departamento, tipo_jornada, horario, timestamp_sellado, hash_evento, hash_anterior,
                    timestamp_utc, desvio_reloj_s, hash_ver, origen)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (f_csv, h_csv, tipo_csv, num_csv, nom_csv, dep_csv, jor_csv, hor_csv, ts, h,
                  hash_previo, utc_evento, None, 2, "IMPORT_CSV"))
            hash_previo = h
            importados += 1
    conn.commit()
    log.info("Importados %d registros desde el CSV antiguo.", importados)


def inicializar_base_datos():
    try:
        with closing(abrir_bd()) as conn:
            conn.execute(SQL_CREAR_REGISTROS)
            conn.execute(SQL_CREAR_CORRECCIONES)
            conn.execute(SQL_CREAR_BLOQUEOS)
            conn.execute(SQL_CREAR_AUDITORIA)
            conn.execute(SQL_CREAR_ESTADO_LICENCIA)
            conn.execute(SQL_CREAR_CONCEPTOS_PERMISO)
            conn.execute(SQL_CREAR_PERMISOS)
            cols = {r[1] for r in conn.execute("PRAGMA table_info(registros)")}
            for nombre, ddl in COLUMNAS_NUEVAS:
                if nombre not in cols:
                    conn.execute(f"ALTER TABLE registros ADD COLUMN {nombre} {ddl}")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_reg_emp ON registros(num_empleado, id)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_corr_emp ON correcciones(num_empleado, id)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_perm_emp_fecha ON permisos(num_empleado, fecha)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_perm_subido ON permisos(subido)")
            conn.executescript(SQL_TRIGGERS)
            if _FASE3_DISPONIBLE:
                _ace_disp.migrar_esquema(conn)
            if CLAVE_ID_CLOUD and not ES_MODO_JEFE:
                base_id = _id_base_empresa(EMPRESA_BASE)
                if base_id > 0:
                    for tabla in ("registros", "correcciones"):
                        cnt = conn.execute(f"SELECT COUNT(*) FROM {tabla}").fetchone()[0]
                        if cnt == 0:
                            row_seq = conn.execute(
                                "SELECT seq FROM sqlite_sequence WHERE name=?", (tabla,)
                            ).fetchone()
                            seq_actual = int(row_seq[0]) if row_seq and row_seq[0] is not None else 0
                            if seq_actual < base_id:
                                conn.execute("DELETE FROM sqlite_sequence WHERE name=?", (tabla,))
                                conn.execute(
                                    "INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)",
                                    (tabla, base_id)
                                )
            conn.commit()

            total = conn.execute("SELECT COUNT(*) FROM registros").fetchone()[0]
            if total == 0 and os.path.exists(ARCHIVO_REGISTRO):
                try:
                    _importar_csv_antiguo(conn)
                except (OSError, sqlite3.Error, ErrorSistema) as e:
                    conn.rollback()
                    log.error("Fallo en la importación inicial del CSV: %s", e)
        return True
    except (sqlite3.Error, ErrorSistema, OSError) as error_bd:
        log.exception("Error inicializando la base de datos")
        messagebox.showerror("Error de Base de Datos",
                             f"No se pudo inicializar la base de datos relacional:\n{error_bd}")
        return False


# ==============================================================================
# 8. HISTÓRICO DE VERSIONES (version.txt)
# ==============================================================================
def inicializar_version_txt():
    linea_actual = (
        f"[{VERSION}] - Sistema completo de Conceptos y Permisos / Salidas autorizadas (trabajo efectivo, "
        "permiso retribuido o a descontar), preautorizaciones, exclusión de marcaje automático durante "
        "permisos aprobados, nuevos resúmenes y tablas con desglose de permisos en paridad con la Web PWA.\n"
    )
    try:
        if not os.path.exists(ARCHIVO_VERSION):
            with open(ARCHIVO_VERSION, "w", encoding="utf-8") as f:
                f.write(linea_actual)
        else:
            with open(ARCHIVO_VERSION, "r", encoding="utf-8", errors="replace") as f:
                contenido = f.read()
            if f"[{VERSION}]" not in contenido:
                with open(ARCHIVO_VERSION, "w", encoding="utf-8") as f:
                    f.write(linea_actual + contenido)
    except OSError as e:
        log.warning("No se pudo actualizar version.txt: %s", e)

# ==============================================================================
# 9. EMPLEADOS (empleados.json)
# ==============================================================================
def empleados_codigo_antiguo():
    """Empleados con código sin prefijo de empresa: ya no se pueden fichar."""
    return [k for k in empleados_db if SEP_EMPRESA not in k]


def cargar_empleados():
    """Carga empleados.json. Verifica la firma HMAC y migra claves a PBKDF2."""
    global empleados_db, EMPLEADOS_CORRUPTO
    EMPLEADOS_CORRUPTO = False
    empleados_db = {}
    if not os.path.exists(ARCHIVO_EMPLEADOS):
        return
    datos = None
    for codificacion in ("utf-8", "latin-1"):
        try:
            with open(ARCHIVO_EMPLEADOS, 'r', encoding=codificacion) as f:
                datos = json.load(f)
            break
        except (OSError, ValueError):
            continue
            
    if isinstance(datos, dict) and "datos" in datos and "firma_mac" in datos:
        # Formato firmado (v2)
        empleados_datos = datos["datos"]
        firma_mac = datos["firma_mac"]
        try:
            esperado = _firmar_empleados(empleados_datos)
            if not hmac.compare_digest(esperado, firma_mac):
                raise ValueError("Firma HMAC de empleados inválida.")
        except Exception as e:
            EMPLEADOS_CORRUPTO = True
            log.critical(f"Manipulación detectada en empleados.json: {e}")
            messagebox.showerror("Error Crítico de Seguridad", "El archivo de empleados.json ha sido manipulado y su firma no es válida. Restaure una copia de seguridad verificada.")
            return
    elif isinstance(datos, dict):
        # Formato legacy (v1), se firmará al guardarlo la próxima vez
        empleados_datos = datos
    else:
        EMPLEADOS_CORRUPTO = True
        log.error("empleados.json ilegible: se bloquea su escritura para no perder datos.")
        messagebox.showerror("Error en empleados.json", "El archivo de empleados no se puede leer. No se modificará.")
        return
        
    empleados_db = empleados_datos
    migrado = False
    for emp in empleados_db.values():
        clave = emp.get("clave", "")
        if clave and clave != "__SERVER_AUTH__" and not es_hash_clave(clave):
            emp["clave"] = hash_clave(str(clave))
            emp["actualizado"] = utc_ahora_iso()
            migrado = True
    if migrado:
        guardar_base_empleados()
        log.info("Claves de empleados migradas a PBKDF2.")


def _firmar_empleados(datos_dict):
    canon = json.dumps(datos_dict, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return sellar("EMPLEADOS_V1|" + canon)

def guardar_base_empleados():
    if EMPLEADOS_CORRUPTO:
        messagebox.showerror("Error", "empleados.json está dañado: no se guardará nada hasta restaurarlo.")
        return False
    try:
        if os.path.exists(ARCHIVO_EMPLEADOS):
            shutil.copy2(ARCHIVO_EMPLEADOS, ARCHIVO_EMPLEADOS + ".bak")
        paquete = {"datos": empleados_db, "firma_mac": _firmar_empleados(empleados_db)}
        escribir_json_atomico(ARCHIVO_EMPLEADOS, paquete)
        return True
    except OSError as e:
        log.exception("No se pudo guardar empleados.json")
        messagebox.showerror("Error", f"No se pudo guardar la base de datos de empleados:\n{e}")
        return False


def validar_horario_texto(texto):
    """Vacío o 'HH:MM-HH:MM'."""
    if not texto:
        return True
    m = re.fullmatch(r"([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)", texto)
    return m is not None


# ==============================================================================
# 10. HORA FIABLE: SALTOS DE RELOJ Y CONTRASTE NTP
# ==============================================================================
def consultar_ntp(servidor, timeout=1.5, puerto=123):
    """Desfase (servidor - local) en segundos mediante SNTP, validando la respuesta recibida."""
    token = secrets.token_bytes(8)
    msg = bytearray(b'\x1b' + 47 * b'\0')   # LI=0, VN=3, modo cliente
    msg[40:48] = token                        # marca de transmisión aleatoria: el servidor debe devolverla
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(timeout)
        t1 = time.time()
        sock.sendto(bytes(msg), (servidor, puerto))
        data, _ = sock.recvfrom(512)
        t4 = time.time()
    if len(data) < 48:
        raise OSError("Respuesta NTP incompleta")
    li, vn, modo, estrato = data[0] >> 6, (data[0] >> 3) & 7, data[0] & 7, data[1]
    if modo != 4 or vn not in (3, 4) or li == 3 or not (1 <= estrato <= 15):
        raise OSError("Respuesta NTP no válida (modo, versión, estrato o servidor sin sincronizar)")
    if data[24:32] != token:
        raise OSError("La respuesta NTP no corresponde a la consulta enviada")
    segundos, fraccion = struct.unpack('!II', data[40:48])
    if segundos == 0:
        raise OSError("Respuesta NTP sin marca de tiempo")
    t_servidor = segundos - 2208988800 + fraccion / 2 ** 32
    return t_servidor - (t1 + t4) / 2


def actualizar_ntp(timeout=1.5):
    for servidor in ("hora.roa.es", "pool.ntp.org", "time.windows.com"):
        try:
            offset = consultar_ntp(servidor, timeout)
            ntp_cache.update({"offset": offset, "ts": time.time(), "servidor": servidor})
            return True
        except (OSError, struct.error):
            continue
    return False


def bucle_ntp():
    while True:
        actualizar_ntp()
        time.sleep(300)


def verificar_reloj():
    """(ok, desvio_s_o_None, mensaje). Bloquea el fichaje si el reloj parece manipulado."""
    deriva = (time.time() - _REF_WALL) - (time.monotonic() - _REF_MONO)
    if abs(deriva) > TOLERANCIA_SALTO_RELOJ_S:
        return False, None, (
            "Se ha detectado un cambio en el reloj del equipo mientras la aplicación estaba abierta "
            f"(salto de {deriva:+.0f} s).\nPara garantizar la fiabilidad del registro no se permite fichar. "
            "Corrija la hora y reinicie la aplicación, o avise al administrador."
        )
    offset = ntp_cache["offset"]
    if offset is not None and (time.time() - ntp_cache["ts"]) < 1800:
        if abs(offset) > float(config.get("tolerancia_reloj_s", 120)):
            return False, round(offset, 1), (
                f"La hora de este equipo difiere {offset:+.0f} s de la del servidor horario.\n"
                "No se permite fichar con el reloj desajustado. Sincronice la hora de Windows o avise al administrador."
            )
        return True, round(offset, 1), ""
    return True, None, ""


# ==============================================================================
# 11. ANCLAS DE INTEGRIDAD (copia local fuera de la carpeta del programa)
# ==============================================================================
def anotar_ancla(tipo, id_, utc, h):
    try:
        with open(ARCHIVO_ANCLA, "a", encoding="utf-8") as f:
            f.write(f"{tipo}|{id_}|{utc}|{h}\n")
            f.flush()
            os.fsync(f.fileno())
    except OSError as e:
        log.error("No se pudo anotar el ancla de integridad: %s", e)


# ==============================================================================
# 12. EVENTOS EFECTIVOS (originales + correcciones) Y ESTADO DEL EMPLEADO
# ==============================================================================
def estado_tras(tipo):
    return {"ENTRADA": "DENTRO", "FIN PAUSA": "DENTRO", "INICIO PAUSA": "PAUSA", "SALIDA": "FUERA"}.get(tipo, "FUERA")


def cargar_eventos_efectivos(conn, num=None):
    """Devuelve (eventos, info_corr). Los eventos anulados/modificados se excluyen; las altas se añaden."""
    filtro = " WHERE num_empleado = ?" if num else ""
    params = (num,) if num else ()
    originales = conn.execute(
        "SELECT id, fecha, hora, tipo_registro, num_empleado, nombre_apellidos, departamento, tipo_jornada, "
        "horario, timestamp_utc, origen, COALESCE(evento_uuid, '') FROM registros" + filtro + " ORDER BY id ASC",
        params).fetchall()
    correcciones = conn.execute(
        "SELECT id, accion, registro_id, correccion_ref, num_empleado, nombre_apellidos, fecha, hora, "
        "tipo_registro, conforme_trabajador, autor FROM correcciones" + filtro + " ORDER BY id ASC", params).fetchall()

    anulados = set()
    corr_anuladas = set()
    for c in correcciones:
        _, accion, registro_id, correccion_ref = c[0], c[1], c[2], c[3]
        if accion in ("ANULAR", "MODIFICAR") and registro_id:
            anulados.add(registro_id)
        if accion == "ANULAR" and correccion_ref:
            corr_anuladas.add(correccion_ref)

    ultima_mod = {}
    for c in correcciones:
        if c[1] == "MODIFICAR" and c[2] and c[0] not in corr_anuladas:
            ultima_mod[c[2]] = c[0]

    eventos = []
    info_corr = set()
    ultimos = {}
    for (id_, fecha, hora, tipo, n, nom, dep, jor, hor, utc, origen, ev_uuid) in originales:
        ultimos[n] = (nom, dep, jor, hor)
        try:
            dt = parse_local(fecha, hora)
        except ValueError:
            log.warning("Registro %s con fecha/hora ilegible: %s %s", id_, fecha, hora)
            continue
        if id_ in anulados:
            info_corr.add((n, fecha))
            continue
        try:
            ts = datetime.datetime.fromisoformat(utc) if utc else naive_a_utc(dt)
        except ValueError:
            ts = naive_a_utc(dt)
        eventos.append({"id": id_, "evento_uuid": (ev_uuid or "").strip(), "orden": (0, id_), "dt": dt, "ts": ts,
                        "tipo": tipo, "num": n, "nombre": nom, "dep": dep, "jornada": jor, "horario": hor,
                        "corr": False, "conforme": True, "auto": False, "origen": origen})

    for (cid, accion, registro_id, correccion_ref, n, nom, fecha, hora, tipo, conforme, autor_corr) in correcciones:
        if accion not in ("ALTA", "MODIFICAR") or cid in corr_anuladas:
            continue
        if accion == "MODIFICAR" and ultima_mod.get(registro_id) != cid:
            continue
        try:
            dt = parse_local(fecha, hora)
        except (ValueError, TypeError):
            continue
        nom_h, dep, jor, hor = ultimos.get(n, (nom, "", "Normal", ""))
        eventos.append({"id": f"C{cid}", "evento_uuid": "", "orden": (1, cid), "dt": dt, "ts": naive_a_utc(dt),
                        "tipo": tipo, "num": n, "nombre": nom or nom_h, "dep": dep, "jornada": jor, "horario": hor,
                        "corr": True, "conforme": bool(conforme), "auto": autor_corr == AUTOR_AUTO,
                        "origen": "CORRECCION"})
    eventos.sort(key=lambda e: (e["ts"], e["orden"]))
    return eventos, info_corr


def etiqueta_computo_permiso(computo):
    c = str(computo or "").strip().upper()
    if c == "TRABAJO_EFECTIVO":
        return "Trabajo efectivo"
    if c == "DESCONTAR":
        return "A descontar"
    return "Retribuido"


def _parse_fecha_hora_perm(fecha_str, hora_str):
    f = (fecha_str or "").strip()
    h = (hora_str or "").strip()
    if not f or not h:
        return None
    if len(h) == 5:
        h = f"{h}:00"
    try:
        return parse_local(f, h)
    except ValueError:
        return None


def _cargar_conceptos_sqlite(conn):
    try:
        rows = conn.execute(
            "SELECT id, empresa, codigo, nombre, computo, requiere_aprobacion, requiere_justificante, "
            "activo, actualizado FROM conceptos_permiso ORDER BY empresa ASC, nombre ASC"
        ).fetchall()
    except sqlite3.Error:
        return []
    return [
        _norm_concepto_permiso({
            "id": r[0], "empresa": r[1], "codigo": r[2], "nombre": r[3], "computo": r[4],
            "requiere_aprobacion": bool(r[5]), "requiere_justificante": bool(r[6]),
            "activo": bool(r[7]), "actualizado": r[8],
        })
        for r in rows
    ]


def _cargar_permisos_sqlite(conn, num=None):
    try:
        filtro = " WHERE num_empleado = ?" if num else ""
        params = (num,) if num else ()
        rows = conn.execute(
            "SELECT id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo, "
            "fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid, motivo, justificante, "
            "estado, origen, aprobado_por, creado_utc, actualizado, subido, accion_pendiente "
            "FROM permisos" + filtro + " ORDER BY creado_utc DESC",
            params,
        ).fetchall()
    except sqlite3.Error:
        return []
    return [
        _norm_permiso({
            "id": r[0], "empresa": r[1], "num_empleado": r[2], "concepto_id": r[3],
            "concepto_codigo": r[4], "concepto_nombre": r[5], "computo": r[6],
            "fecha": r[7], "hora_inicio": r[8], "hora_fin": r[9], "reg_inicio_uuid": r[10],
            "reg_fin_uuid": r[11], "motivo": r[12], "justificante": r[13], "estado": r[14],
            "origen": r[15], "aprobado_por": r[16], "creado_utc": r[17], "actualizado": r[18],
            "subido": r[19], "accion_pendiente": r[20],
        })
        for r in rows
    ]


def _conceptos_disponibles_empresa(cod_emp, solo_activos=True, conn=None):
    cod = str(cod_emp or "").strip().upper()
    if conn is None:
        try:
            with closing(abrir_bd()) as c_loc:
                todos = _cargar_conceptos_sqlite(c_loc)
        except sqlite3.Error:
            todos = []
    else:
        todos = _cargar_conceptos_sqlite(conn)
    filtrados = [
        c for c in todos
        if c["empresa"] in (cod, "__GLOBAL__") and (not solo_activos or c["activo"])
    ]
    por_codigo = {}
    for c in filtrados:
        clave = c["codigo"] or c["id"]
        prev = por_codigo.get(clave)
        if prev is None or c["empresa"] == cod:
            por_codigo[clave] = c
    return sorted(por_codigo.values(), key=lambda x: x["nombre"].lower())


def _match_permiso_de_pausa(ini_ev, permisos_emp):
    if not permisos_emp:
        return None
    ev_uuid = (ini_ev.get("evento_uuid") or "").strip()
    if ev_uuid:
        for p in permisos_emp:
            if p["reg_inicio_uuid"] and p["reg_inicio_uuid"] == ev_uuid:
                return p
    fecha_ev = ini_ev["dt"].strftime("%d/%m/%Y")
    for p in permisos_emp:
        if p["fecha"] != fecha_ev:
            continue
        if p["reg_inicio_uuid"] and ev_uuid and p["reg_inicio_uuid"] != ev_uuid:
            continue
        dt_ini = _parse_fecha_hora_perm(p["fecha"], p["hora_inicio"])
        if dt_ini is None:
            continue
        if abs((dt_ini - ini_ev["dt"]).total_seconds()) <= 180:
            return p
    return None


def _es_evento_de_permiso(ev, permisos_emp):
    if ev.get("origen") in ("PERMISO_SALIDA", "PERMISO_REGRESO"):
        return True
    ev_uuid = (ev.get("evento_uuid") or "").strip()
    if ev_uuid and any(
        p["reg_inicio_uuid"] == ev_uuid or p["reg_fin_uuid"] == ev_uuid
        for p in permisos_emp
    ):
        return True
    return ev["tipo"] == "INICIO PAUSA" and _match_permiso_de_pausa(ev, permisos_emp) is not None


def estado_empleado_completo(conn, num, ahora=None):
    """Devuelve (estado, ultimo_evento, pausa_ya_hecha, permiso_activo)."""
    ahora = ahora or ahora_local()
    eventos, _ = cargar_eventos_efectivos(conn, num)
    if not eventos:
        return "FUERA", None, False, None
    permisos_emp = _cargar_permisos_sqlite(conn, num)
    ultimo = eventos[-1]
    estado = estado_tras(ultimo["tipo"])
    max_h = float(config.get("max_horas_jornada_abierta", 16))
    if estado != "FUERA":
        horas = (ahora - ultimo["ts"]).total_seconds() / 3600
        if horas > max_h:
            return "CADUCADA", ultimo, False, None
    pausa_ya_hecha = False
    if estado == "DENTRO":
        grupos = agrupar_jornadas(eventos, max_h)
        if grupos:
            actual = grupos[-1]["eventos"]
            tiene_ini = any(e["tipo"] == "INICIO PAUSA" and not _es_evento_de_permiso(e, permisos_emp) for e in actual)
            tiene_fin = any(e["tipo"] == "FIN PAUSA" and not _es_evento_de_permiso(e, permisos_emp) for e in actual)
            pausa_ya_hecha = tiene_ini and tiene_fin
    permiso_activo = None
    if estado == "PAUSA":
        permiso_activo = _match_permiso_de_pausa(ultimo, permisos_emp)
        if permiso_activo is None and ultimo.get("origen") == "PERMISO_SALIDA":
            fecha_ult = ultimo["dt"].strftime("%d/%m/%Y")
            for p in permisos_emp:
                if not p["hora_fin"] and p["fecha"] == fecha_ult:
                    permiso_activo = p
                    break
    return estado, ultimo, pausa_ya_hecha, permiso_activo


def estado_empleado(conn, num, ahora=None):
    """('FUERA'|'DENTRO'|'PAUSA'|'CADUCADA', ultimo_evento_o_None)."""
    estado, ultimo, _, _ = estado_empleado_completo(conn, num, ahora)
    return estado, ultimo


def pausa_completada_en_jornada_actual(conn, num, ahora=None):
    """Devuelve True si en la jornada abierta actual el empleado ya completó su pausa ordinaria (INICIO PAUSA + FIN PAUSA).
    Las salidas autorizadas por permiso NO consumen la pausa ordinaria."""
    ahora = ahora or ahora_local()
    eventos, _ = cargar_eventos_efectivos(conn, num)
    if not eventos:
        return False
    max_h = float(config.get("max_horas_jornada_abierta", 16))
    grupos = agrupar_jornadas(eventos, max_h)
    if not grupos:
        return False
    actual = grupos[-1]["eventos"]
    if not actual or estado_tras(actual[-1]["tipo"]) == "FUERA":
        return False
    if (ahora - actual[-1]["ts"]).total_seconds() > max_h * 3600:
        return False
    permisos_emp = _cargar_permisos_sqlite(conn, num)
    tiene_ini = any(e["tipo"] == "INICIO PAUSA" and not _es_evento_de_permiso(e, permisos_emp) for e in actual)
    tiene_fin = any(e["tipo"] == "FIN PAUSA" and not _es_evento_de_permiso(e, permisos_emp) for e in actual)
    return tiene_ini and tiene_fin


# ==============================================================================
# 13. AGRUPACIÓN DE JORNADAS Y CÁLCULO DE HORAS (ÚNICO PARA TODO EL PROGRAMA)
# ==============================================================================
def agrupar_jornadas(eventos_emp, max_horas):
    """Agrupa por fecha de ENTRADA (una jornada que cruza la medianoche cuenta en el día en que empezó)."""
    grupos = []
    por_fecha = {}
    estado = "FUERA"
    clave = None
    prev_ts = None
    for ev in eventos_emp:
        if estado != "FUERA" and prev_ts is not None and (ev["ts"] - prev_ts).total_seconds() > max_horas * 3600:
            por_fecha[clave]["anom"].add("Jornada sin cerrar")
            estado = "FUERA"
        d = ev["dt"].date()
        if estado == "FUERA":
            clave = d
            if clave not in por_fecha:
                g = {"fecha": clave, "eventos": [], "anom": set()}
                por_fecha[clave] = g
                grupos.append(g)
        g = por_fecha[clave]
        g["eventos"].append(ev)
        if ev["tipo"] in TRANSICIONES.get(estado, ()):
            estado = estado_tras(ev["tipo"])
        else:
            g["anom"].add("Secuencia anómala")
        prev_ts = ev["ts"]
    grupos.sort(key=lambda g: g["fecha"])
    return grupos


def calcular_trabajo(evs, ahora, pausa_computa, max_horas):
    work_start = None
    pause_start = None
    trabajo = 0.0
    pausa = 0.0
    estado = "FUERA"
    for ev in evs:
        t, ts = ev["tipo"], ev["ts"]
        if t == "ENTRADA" and estado == "FUERA":
            work_start, estado = ts, "DENTRO"
        elif t == "INICIO PAUSA" and estado == "DENTRO":
            trabajo += (ts - work_start).total_seconds()
            work_start, pause_start, estado = None, ts, "PAUSA"
        elif t == "FIN PAUSA" and estado == "PAUSA":
            pausa += (ts - pause_start).total_seconds()
            pause_start, work_start, estado = None, ts, "DENTRO"
        elif t == "SALIDA":
            if estado == "DENTRO":
                trabajo += (ts - work_start).total_seconds()
                work_start, estado = None, "FUERA"
            elif estado == "PAUSA":
                pausa += (ts - pause_start).total_seconds()
                pause_start, estado = None, "FUERA"
    abierta = estado != "FUERA"
    en_curso = False
    if abierta and evs:
        if (ahora - evs[-1]["ts"]).total_seconds() <= max_horas * 3600:
            en_curso = True
            if estado == "DENTRO":
                trabajo += (ahora - work_start).total_seconds()
            else:
                pausa += (ahora - pause_start).total_seconds()
    if pausa_computa:
        trabajo += pausa
    return {"trabajo_s": max(0.0, trabajo), "pausa_s": max(0.0, pausa), "abierta": abierta, "en_curso": en_curso}


def calcular_trabajo_con_permisos(evs, ahora, pausa_computa, permisos_emp, fecha_es, max_horas):
    work_start = None
    pause_start = None
    pause_ini_ev = None
    pause_permiso = None

    trabajo_base = 0.0
    pausa_ord = 0.0
    permiso_efectivo = 0.0
    permiso_retribuido = 0.0
    permiso_descontar = 0.0
    permiso_pendiente = 0.0
    estado = "FUERA"

    permisos_detalle = []
    consumidos = set()
    ordinarios_ini = []
    ordinarios_fin = []

    def acumular_permiso_intervalo(dur_s, ini_ev, fin_ev, perm):
        nonlocal permiso_efectivo, permiso_retribuido, permiso_descontar, permiso_pendiente
        dur = max(0.0, dur_s)
        h_ini = ini_ev["dt"].strftime("%H:%M:%S")
        h_fin = fin_ev["dt"].strftime("%H:%M:%S") if fin_ev else (perm["hora_fin"] if perm else "")
        if perm:
            consumidos.add(perm["id"])
            if perm["estado"] == "RECHAZADO":
                permiso_descontar += dur
            elif perm["estado"] == "PENDIENTE":
                permiso_pendiente += dur
            elif perm["computo"] == "TRABAJO_EFECTIVO":
                permiso_efectivo += dur
            elif perm["computo"] == "PERMISO_RETRIBUIDO":
                permiso_retribuido += dur
            else:
                permiso_descontar += dur
            permisos_detalle.append({
                "id": perm["id"],
                "concepto_nombre": perm["concepto_nombre"],
                "computo": perm["computo"],
                "estado": perm["estado"],
                "hora_inicio": perm["hora_inicio"] or h_ini,
                "hora_fin": h_fin,
                "duracion_s": dur,
                "origen": perm["origen"],
                "motivo": perm["motivo"],
            })
        else:
            permiso_pendiente += dur
            permisos_detalle.append({
                "id": ini_ev.get("evento_uuid") or str(ini_ev["id"]),
                "concepto_nombre": "Salida autorizada",
                "computo": "PERMISO_RETRIBUIDO",
                "estado": "PENDIENTE",
                "hora_inicio": h_ini,
                "hora_fin": h_fin,
                "duracion_s": dur,
                "origen": "EMPLEADO",
                "motivo": "",
            })

    for ev in evs:
        t, ts = ev["tipo"], ev["ts"]
        if t == "ENTRADA" and estado == "FUERA":
            work_start = ts
            estado = "DENTRO"
        elif t == "INICIO PAUSA" and estado == "DENTRO":
            if work_start is not None:
                trabajo_base += (ts - work_start).total_seconds()
            work_start = None
            pause_start = ts
            pause_ini_ev = ev
            pause_permiso = _match_permiso_de_pausa(ev, permisos_emp)
            if not pause_permiso and ev.get("origen") != "PERMISO_SALIDA":
                ordinarios_ini.append(ev)
            estado = "PAUSA"
        elif t == "FIN PAUSA" and estado == "PAUSA":
            if pause_start is not None and pause_ini_ev is not None:
                dur = (ts - pause_start).total_seconds()
                if pause_permiso or pause_ini_ev.get("origen") == "PERMISO_SALIDA" or ev.get("origen") == "PERMISO_REGRESO":
                    acumular_permiso_intervalo(dur, pause_ini_ev, ev, pause_permiso)
                else:
                    pausa_ord += dur
                    ordinarios_fin.append(ev)
            pause_start = None
            pause_ini_ev = None
            pause_permiso = None
            work_start = ts
            estado = "DENTRO"
        elif t == "SALIDA":
            if estado == "DENTRO":
                if work_start is not None:
                    trabajo_base += (ts - work_start).total_seconds()
                work_start = None
                estado = "FUERA"
            elif estado == "PAUSA":
                if pause_start is not None and pause_ini_ev is not None:
                    dur = (ts - pause_start).total_seconds()
                    if pause_permiso or pause_ini_ev.get("origen") == "PERMISO_SALIDA":
                        acumular_permiso_intervalo(dur, pause_ini_ev, ev, pause_permiso)
                    else:
                        pausa_ord += dur
                pause_start = None
                pause_ini_ev = None
                pause_permiso = None
                estado = "FUERA"

    abierta = estado != "FUERA"
    en_curso = False
    if abierta and evs:
        if (ahora - evs[-1]["ts"]).total_seconds() <= max_horas * 3600:
            en_curso = True
            if estado == "DENTRO" and work_start is not None:
                trabajo_base += (ahora - work_start).total_seconds()
            elif estado == "PAUSA" and pause_start is not None and pause_ini_ev is not None:
                dur = (ahora - pause_start).total_seconds()
                if pause_permiso or pause_ini_ev.get("origen") == "PERMISO_SALIDA":
                    acumular_permiso_intervalo(dur, pause_ini_ev, None, pause_permiso)
                else:
                    pausa_ord += dur

    # Añadir permisos preautorizados / clasificados manualmente que no generaron INICIO/FIN PAUSA
    for p in permisos_emp:
        if p["fecha"] != fecha_es or p["id"] in consumidos or p["estado"] == "RECHAZADO":
            continue
        if not p["hora_inicio"] or not p["hora_fin"]:
            continue
        ini_dt = _parse_fecha_hora_perm(p["fecha"], p["hora_inicio"])
        fin_dt = _parse_fecha_hora_perm(p["fecha"], p["hora_fin"])
        if ini_dt is None or fin_dt is None or fin_dt <= ini_dt:
            continue
        dur = (fin_dt - ini_dt).total_seconds()
        if p["estado"] == "PENDIENTE":
            permiso_pendiente += dur
        elif p["computo"] == "TRABAJO_EFECTIVO":
            permiso_efectivo += dur
        elif p["computo"] == "PERMISO_RETRIBUIDO":
            permiso_retribuido += dur
        else:
            permiso_descontar += dur
        permisos_detalle.append({
            "id": p["id"],
            "concepto_nombre": p["concepto_nombre"],
            "computo": p["computo"],
            "estado": p["estado"],
            "hora_inicio": p["hora_inicio"],
            "hora_fin": p["hora_fin"],
            "duracion_s": dur,
            "origen": p["origen"],
            "motivo": p["motivo"],
        })

    return {
        "trabajo_base_s": max(0.0, trabajo_base),
        "pausa_s": max(0.0, pausa_ord),
        "permiso_efectivo_s": max(0.0, permiso_efectivo),
        "permiso_retribuido_s": max(0.0, permiso_retribuido),
        "permiso_descontar_s": max(0.0, permiso_descontar),
        "permiso_pendiente_s": max(0.0, permiso_pendiente),
        "permisos_detalle": permisos_detalle,
        "ordinarios_ini": ordinarios_ini,
        "ordinarios_fin": ordinarios_fin,
        "abierta": abierta,
        "en_curso": en_curso,
    }


def resumir_permisos_detalle(detalles):
    if not detalles:
        return ""
    partes = []
    for d in detalles:
        if d["estado"] == "PENDIENTE":
            est = " · Pend."
        elif d["estado"] == "RECHAZADO":
            est = " · Rech."
        elif d["computo"] == "DESCONTAR":
            est = " · Desc."
        elif d["computo"] == "TRABAJO_EFECTIVO":
            est = " · Efect."
        else:
            est = " · Retrib."
        partes.append(f"{d['concepto_nombre']} ({fmt_hm(d['duracion_s'])}{est})")
    return "; ".join(partes)


def _hm(ev, clave_fecha):
    s = ev["dt"].strftime("%H:%M")
    dias = (ev["dt"].date() - clave_fecha).days
    return s + (f" (+{dias}d)" if dias > 0 else "")


def construir_filas(conn, desde=None, hasta=None, num_filtro=None, ahora=None):
    ahora = ahora or ahora_local()
    max_h = float(config.get("max_horas_jornada_abierta", 16))
    pausa_computa = bool(config.get("pausa_computa_como_trabajo", False))
    eventos, info_corr = cargar_eventos_efectivos(conn, num_filtro)
    permisos_lista = _cargar_permisos_sqlite(conn, num_filtro)

    por_emp = {}
    for ev in eventos:
        if ev["num"]:
            por_emp.setdefault(ev["num"], []).append(ev)

    permisos_por_emp = {}
    for p in permisos_lista:
        if num_filtro and p["num_empleado"] != num_filtro:
            continue
        permisos_por_emp.setdefault(p["num_empleado"], []).append(p)

    filas = []
    fechas_cubiertas = set()

    for num, evs in por_emp.items():
        horas_ref = empleados_db.get(num, {}).get("jornada_horas")
        permisos_emp = permisos_por_emp.get(num, [])
        for g in agrupar_jornadas(evs, max_h):
            clave = g["fecha"]
            if desde and clave < desde:
                continue
            if hasta and clave > hasta:
                continue
            fechas_cubiertas.add((num, clave))
            fecha_es = clave.strftime("%d/%m/%Y")
            calc = calcular_trabajo_con_permisos(
                g["eventos"], ahora, pausa_computa, permisos_emp, fecha_es, max_h
            )
            ent = [e for e in g["eventos"] if e["tipo"] == "ENTRADA"]
            sal = [e for e in g["eventos"] if e["tipo"] == "SALIDA"]
            ipa = calc["ordinarios_ini"]
            fpa = calc["ordinarios_fin"]

            sal_m = _hm(sal[0], clave) if sal else "--:--"
            sal_t = _hm(sal[1], clave) if len(sal) > 1 else "--:--"
            if calc["en_curso"]:
                if len(ent) == 1 and not sal:
                    sal_m = "Trabajando…"
                elif len(ent) >= 2 and len(sal) == 1:
                    sal_t = "Trabajando…"

            incid = set(g["anom"])
            if calc["abierta"] and not calc["en_curso"]:
                incid.add("Jornada sin cerrar")
            if any(e["corr"] and not e["auto"] for e in g["eventos"]) \
                    or (num, fecha_es) in info_corr:
                incid.add("Corregido")
            if any(e["auto"] for e in g["eventos"]):
                incid.add("Marcaje automático")
            try:
                if any(not e["auto"] and e["tipo"] in ("ENTRADA", "SALIDA")
                       and evento_fuera_de_horario(num, horario_desde_texto(e.get("horario")), e["dt"])
                       for e in g["eventos"]):
                    incid.add("Fichaje fuera de horario")
            except Exception:
                log.exception("Comprobación de fichaje fuera de horario")
            if any(e["corr"] and not e["auto"] and not e["conforme"] for e in g["eventos"]):
                incid.add("Corrección sin conformidad del trabajador")
            if calc["permiso_pendiente_s"] > 0 or any(d["estado"] == "PENDIENTE" for d in calc["permisos_detalle"]):
                incid.add("Permiso pendiente")

            trabajo_total = (
                calc["trabajo_base_s"]
                + (calc["pausa_s"] if pausa_computa else 0.0)
                + calc["permiso_efectivo_s"]
            )
            computable_total = trabajo_total + calc["permiso_retribuido_s"]
            extra = None
            if isinstance(horas_ref, (int, float)) and horas_ref > 0:
                extra = max(0.0, computable_total - horas_ref * 3600)

            primero = g["eventos"][0]
            filas.append({
                "date": clave, "fecha": fecha_es, "num": num,
                "nombre": primero["nombre"], "dep": primero["dep"], "jornada": primero["jornada"],
                "ent_m": _hm(ent[0], clave) if ent else "--:--", "sal_m": sal_m,
                "ini_p": _hm(ipa[0], clave) if ipa else "--:--", "fin_p": _hm(fpa[0], clave) if fpa else "--:--",
                "ent_t": _hm(ent[1], clave) if len(ent) > 1 else "--:--", "sal_t": sal_t,
                "trabajo_s": trabajo_total, "pausa_s": calc["pausa_s"],
                "permiso_efectivo_s": calc["permiso_efectivo_s"],
                "permiso_retribuido_s": calc["permiso_retribuido_s"],
                "permiso_descontar_s": calc["permiso_descontar_s"],
                "permiso_pendiente_s": calc["permiso_pendiente_s"],
                "computable_s": computable_total,
                "permisos_resumen": resumir_permisos_detalle(calc["permisos_detalle"]),
                "permisos_detalle": calc["permisos_detalle"],
                "extra_s": extra,
                "incid": ", ".join(sorted(incid)), "en_curso": calc["en_curso"],
            })

    # Días completos con permisos preautorizados / registrados sin marcajes ese día
    huerfanos = {}
    for p in permisos_lista:
        if num_filtro and p["num_empleado"] != num_filtro:
            continue
        if p["estado"] == "RECHAZADO":
            continue
        dt_p = _parse_fecha_hora_perm(p["fecha"], p["hora_inicio"] or "00:00:00")
        if dt_p is None:
            continue
        clave = dt_p.date()
        if desde and clave < desde:
            continue
        if hasta and clave > hasta:
            continue
        if (p["num_empleado"], clave) in fechas_cubiertas:
            continue
        huerfanos.setdefault((p["num_empleado"], clave), []).append(p)

    for (num, clave), perms in huerfanos.items():
        emp = empleados_db.get(num, {})
        fecha_es = clave.strftime("%d/%m/%Y")
        calc = calcular_trabajo_con_permisos([], ahora, pausa_computa, perms, fecha_es, max_h)
        if not calc["permisos_detalle"]:
            continue
        trabajo_total = calc["permiso_efectivo_s"]
        computable_total = trabajo_total + calc["permiso_retribuido_s"]
        horas_ref = emp.get("jornada_horas")
        extra = None
        if isinstance(horas_ref, (int, float)) and horas_ref > 0:
            extra = max(0.0, computable_total - horas_ref * 3600)
        filas.append({
            "date": clave, "fecha": fecha_es, "num": num,
            "nombre": emp.get("nombre") or num, "dep": emp.get("departamento") or "",
            "jornada": emp.get("jornada") or "Normal",
            "ent_m": "--:--", "sal_m": "--:--", "ini_p": "--:--", "fin_p": "--:--",
            "ent_t": "--:--", "sal_t": "--:--",
            "trabajo_s": trabajo_total, "pausa_s": 0.0,
            "permiso_efectivo_s": calc["permiso_efectivo_s"],
            "permiso_retribuido_s": calc["permiso_retribuido_s"],
            "permiso_descontar_s": calc["permiso_descontar_s"],
            "permiso_pendiente_s": calc["permiso_pendiente_s"],
            "computable_s": computable_total,
            "permisos_resumen": resumir_permisos_detalle(calc["permisos_detalle"]),
            "permisos_detalle": calc["permisos_detalle"],
            "extra_s": extra,
            "incid": "Permiso pendiente" if calc["permiso_pendiente_s"] > 0 else "",
            "en_curso": False,
        })

    filas.sort(key=lambda f: (-f["date"].toordinal(), f["num"]))
    return filas


def resumen_mensual(filas):
    res = {}
    conceptos_por_mes_emp = {}
    for f in filas:
        k = (f["num"], f["date"].strftime("%Y-%m"))
        r = res.setdefault(k, {
            "num": f["num"], "nombre": f["nombre"], "mes": k[1], "dias": 0,
            "trabajo_s": 0.0, "permiso_efectivo_s": 0.0, "permiso_retribuido_s": 0.0,
            "permiso_descontar_s": 0.0, "computable_s": 0.0, "permisos_resumen": "",
            "extra_s": 0.0, "extra_definido": True, "incidencias": 0,
        })
        r["dias"] += 1
        r["trabajo_s"] += f["trabajo_s"]
        r["permiso_efectivo_s"] += f.get("permiso_efectivo_s", 0.0)
        r["permiso_retribuido_s"] += f.get("permiso_retribuido_s", 0.0)
        r["permiso_descontar_s"] += f.get("permiso_descontar_s", 0.0)
        r["computable_s"] += f.get("computable_s", f["trabajo_s"])
        if f["extra_s"] is None:
            r["extra_definido"] = False
        else:
            r["extra_s"] += f["extra_s"]
        if f["incid"]:
            r["incidencias"] += 1
        bag = conceptos_por_mes_emp.setdefault(k, {})
        for d in f.get("permisos_detalle", []):
            if d["estado"] == "RECHAZADO":
                continue
            bag[d["concepto_nombre"]] = bag.get(d["concepto_nombre"], 0.0) + d["duracion_s"]
    for k, r in res.items():
        bag = conceptos_por_mes_emp.get(k)
        if bag:
            r["permisos_resumen"] = " · ".join(f"{nom}: {fmt_hm(seg)}" for nom, seg in bag.items())
    return sorted(res.values(), key=lambda r: (-int(r["mes"].replace("-", "")), r["num"]))


def consulta_eventos_crudos(conn, desde=None, hasta=None, num_filtro=None):
    filtro = " WHERE num_empleado = ?" if num_filtro else ""
    params = (num_filtro,) if num_filtro else ()
    filas = conn.execute(
        "SELECT id, fecha, hora, tipo_registro, num_empleado, nombre_apellidos, departamento, tipo_jornada, "
        "horario, timestamp_sellado, timestamp_utc, desvio_reloj_s, hash_ver, origen, hash_anterior, hash_evento "
        "FROM registros" + filtro + " ORDER BY id ASC", params).fetchall()
    salida = []
    for r in filas:
        try:
            d = parse_local(r[1], r[2]).date()
        except ValueError:
            d = None
        if d is not None:
            if desde and d < desde:
                continue
            if hasta and d > hasta:
                continue
        salida.append(r)
    return salida


CABECERA_CSV_CORRECCIONES = (
    "ID corrección", "Sellado de tiempo", "Sellado UTC", "Acción", "ID registro afectado", "ID corrección anulada",
    "Nº", "Nombre y Apellidos", "Fecha", "Hora", "Tipo", "Motivo", "Documento", "Conformidad trabajador (1=sí)",
    "Autor", "Hash anterior", "Hash / sello")


def consulta_correcciones_crudas(conn, desde=None, hasta=None, num_filtro=None):
    """Correcciones selladas tal cual están almacenadas, para cruzar sus sellos con los eventos originales.
    Las anulaciones (sin fecha propia) se incluyen siempre."""
    filtro = " WHERE num_empleado = ?" if num_filtro else ""
    params = (num_filtro,) if num_filtro else ()
    filas = conn.execute(
        "SELECT id, timestamp_sellado, timestamp_utc, accion, registro_id, correccion_ref, num_empleado, "
        "nombre_apellidos, fecha, hora, tipo_registro, motivo, documento, conforme_trabajador, autor, "
        "hash_anterior, hash_evento FROM correcciones" + filtro + " ORDER BY id ASC", params).fetchall()
    salida = []
    for r in filas:
        try:
            d = parse_local(r[8], r[9]).date() if r[8] and r[9] else None
        except ValueError:
            d = None
        if d is not None:
            if desde and d < desde:
                continue
            if hasta and d > hasta:
                continue
        salida.append(r)
    return salida


# ==============================================================================
# 14. REGISTRO DE EVENTOS (FICHAJE) Y CORRECCIONES TRAZABLES
# ==============================================================================
_identidad_equipo = None


def _marca_equipo_fase3():
    """Marca estable del hardware (UUID SMBIOS; si no se puede leer, el codigo HW2 completo)."""
    try:
        u = obtener_huella_hardware_segmentos()[0]
    except Exception:
        u = "000000"
    base = u if u and u != "000000" else codigo_solicitud_equipo()
    return hashlib.sha256(str(base).encode("utf-8")).hexdigest()


def obtener_identidad_equipo():
    """Identidad Ed25519 del dispositivo (Fase 3). Falla de forma segura (fail closed)."""
    global _identidad_equipo
    if _identidad_equipo is not None:
        return _identidad_equipo
    if not _FASE3_DISPONIBLE:
        raise ErrorSistema("Faltan los modulos ace_integridad.py / ace_dispositivo.py de la Fase 3.")
    try:
        ident = _ace_disp.cargar_o_crear_identidad(
            DIR_SEGURIDAD, _dpapi_proteger, _dpapi_desproteger, _marca_equipo_fase3())
    except _ace_disp.ErrorIdentidad as e:
        raise ErrorSistema(str(e)) from e
    if ident.nueva:
        log.warning("Identidad de dispositivo NUEVA. Codigo de enrolamiento para el administrador: %s",
                    ident.codigo_enrolamiento())
    _identidad_equipo = ident
    return ident


def registrar_evento(num, tipo, origen="FICHAJE", permiso_opts=None):
    """Fichaje validado y sellado dentro de una transacción."""
    if ES_MODO_JEFE:
        raise ErrorFichaje("Operación denegada: El Modo JEFE es de solo lectura.") # La autenticación se hace antes (interfaz).
    if tipo not in TIPOS_VALIDOS:
        raise ErrorFichaje("Tipo de registro no válido.")
    emp = empleados_db.get(num)
    if not emp:
        raise ErrorFichaje("El Nº de empleado no existe. Solo el administrador puede dar de alta empleados.")
    if not emp.get("activo", True):
        raise ErrorFichaje("El empleado está dado de baja.")
    cod_emp_f = separar_clave_empleado(num)[0]
    if not empresa_esta_activa(cod_emp_f):
        raise ErrorFichaje(f"La empresa «{nombre_empresa(cod_emp_f)}» está INACTIVA: no se puede fichar.")

    concepto_perm = None
    motivo_perm = ""
    justif_perm = ""
    origen_final = (origen or "FICHAJE").strip() or "FICHAJE"
    if tipo == "INICIO PAUSA" and permiso_opts:
        concepto_perm = permiso_opts.get("concepto")
        motivo_perm = (permiso_opts.get("motivo") or "").strip()
        justif_perm = (permiso_opts.get("justificante") or "").strip()
        if not concepto_perm or not concepto_perm.get("activo", True) or concepto_perm.get("empresa") not in (cod_emp_f, "__GLOBAL__"):
            raise ErrorFichaje("El concepto de permiso seleccionado no está activo o no pertenece a esta empresa.")
        if concepto_perm.get("requiere_justificante") and not motivo_perm and not justif_perm:
            raise ErrorFichaje(f"El concepto «{concepto_perm['nombre']}» requiere indicar motivo o referencia de justificante.")
        origen_final = "PERMISO_SALIDA"

    ok, desvio, msg = verificar_reloj()
    if not ok:
        raise ErrorFichaje(msg)

    nom = emp.get("nombre", "")
    dep = emp.get("departamento", "")
    jor = emp.get("jornada", "Normal")
    horarios = []
    if emp.get("horario_manana"):
        horarios.append(f"M: {emp['horario_manana']}")
    if emp.get("horario_tarde"):
        horarios.append(f"T: {emp['horario_tarde']}")
    horario_completo = " | ".join(horarios) if horarios else "Sin horario"

    try:
        obtener_clave_hmac()
        ident = obtener_identidad_equipo()
    except ErrorSistema as e:
        raise ErrorFichaje(str(e))

    if nube_ace is not None and nube_ace.activo:
        try:
            _descargar_nube_completo()
        except Exception as e_sync:
            log.warning("Aviso sincronizando nube antes de fichar: %s", e_sync)

    ahora = ahora_local()
    fecha = ahora.strftime("%d/%m/%Y")
    hora = ahora.strftime("%H:%M:%S")
    ts = ahora.isoformat(timespec="milliseconds")
    utc = a_utc_iso(ahora)
    ahora_naive = ahora.replace(tzinfo=None)

    conn = abrir_bd()
    conn.isolation_level = None
    permiso_guardado = None
    try:
        conn.execute("BEGIN IMMEDIATE")
        estado, ultimo, pausa_ya_hecha, permiso_activo = estado_empleado_completo(conn, num, ahora)
        if estado == "CADUCADA":
            raise ErrorFichaje(
                "Su última jornada quedó SIN CERRAR (falta la salida).\n"
                "El administrador debe regularizarla mediante una corrección trazable antes de poder fichar."
            )
        if tipo not in TRANSICIONES[estado]:
            raise ErrorFichaje(f"Operación no permitida: está en estado {estado} y no puede registrar «{tipo}».")
        if tipo == "INICIO PAUSA" and not permiso_opts and origen_final != "PERMISO_SALIDA" and pausa_ya_hecha:
            raise ErrorFichaje(
                "Ya ha completado la pausa de esta jornada.\n"
                "No se permite una segunda pausa salvo que el administrador anule el marcaje anterior."
            )
        if tipo == "FIN PAUSA" and (permiso_activo is not None or (ultimo is not None and ultimo.get("origen") == "PERMISO_SALIDA")):
            origen_final = "PERMISO_REGRESO"

        if _ace_disp.reloj_atrasado_propio(conn, ident.equipo_id, ahora.astimezone(datetime.timezone.utc)):
            raise ErrorFichaje(
                "El reloj del equipo está ATRASADO respecto al último registro guardado.\n"
                "No se permite fichar. Corrija la hora o avise al administrador."
            )

        res_v3 = _ace_disp.insertar_registro_v3(
            conn, ident, fecha=fecha, hora=hora, tipo=tipo, num=num, nombre=nom, dep=dep, jornada=jor,
            horario=horario_completo, ts=ts, utc=utc, desvio=desvio, origen=origen_final)
        nuevo_id = res_v3["id"]
        ev_uuid = res_v3["evento_uuid"]
        hash_evento = res_v3["hash"]

        if tipo == "INICIO PAUSA" and concepto_perm is not None:
            pre_match = None
            for p_cand in _cargar_permisos_sqlite(conn, num):
                if (
                    p_cand["fecha"] == fecha
                    and p_cand["origen"] == "ADMIN_PREAUTORIZADO"
                    and p_cand["estado"] == "APROBADO"
                    and not p_cand["reg_inicio_uuid"]
                    and (p_cand["concepto_id"] == concepto_perm["id"] or p_cand["concepto_codigo"] == concepto_perm["codigo"])
                ):
                    p_ini_dt = _parse_fecha_hora_perm(p_cand["fecha"], p_cand["hora_inicio"])
                    if p_ini_dt is None:
                        continue
                    if ahora_naive < p_ini_dt - datetime.timedelta(minutes=30):
                        continue
                    if p_cand["hora_fin"]:
                        p_fin_dt = _parse_fecha_hora_perm(p_cand["fecha"], p_cand["hora_fin"])
                        if p_fin_dt is not None and ahora_naive > p_fin_dt + datetime.timedelta(minutes=30):
                            continue
                    pre_match = p_cand
                    break

            if pre_match is not None:
                nuevo_mot = motivo_perm or pre_match["motivo"]
                nuevo_just = justif_perm or pre_match["justificante"]
                conn.execute(
                    "UPDATE permisos SET hora_inicio = ?, hora_fin = '', reg_inicio_uuid = ?, reg_fin_uuid = '', "
                    "motivo = ?, justificante = ?, actualizado = ?, subido = 0, accion_pendiente = 'INICIAR' "
                    "WHERE id = ?",
                    (hora, ev_uuid, nuevo_mot, nuevo_just, utc, pre_match["id"]),
                )
                permiso_guardado = dict(pre_match, hora_inicio=hora, hora_fin="", reg_inicio_uuid=ev_uuid,
                                        motivo=nuevo_mot, justificante=nuevo_just)
            else:
                est_perm = "APROBADO" if not concepto_perm.get("requiere_aprobacion", True) else "PENDIENTE"
                aprob_por = "AUTO (concepto)" if est_perm == "APROBADO" else ""
                perm_id = str(uuid.uuid4())
                conn.execute(
                    "INSERT INTO permisos ("
                    "id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo, "
                    "fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid, motivo, justificante, "
                    "estado, origen, aprobado_por, creado_utc, actualizado, subido, accion_pendiente"
                    ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        perm_id, cod_emp_f, num, concepto_perm["id"], concepto_perm["codigo"],
                        concepto_perm["nombre"], concepto_perm["computo"], fecha, hora, "",
                        ev_uuid, "", motivo_perm, justif_perm, est_perm, "EMPLEADO",
                        aprob_por, utc, utc, 0, "INICIAR",
                    ),
                )
                permiso_guardado = {
                    "id": perm_id, "concepto_nombre": concepto_perm["nombre"],
                    "estado": est_perm, "computo": concepto_perm["computo"],
                }
        elif tipo == "FIN PAUSA" and origen_final == "PERMISO_REGRESO":
            p_open = permiso_activo
            if p_open is None:
                for p_cand in _cargar_permisos_sqlite(conn, num):
                    if p_cand["fecha"] == fecha and not p_cand["hora_fin"]:
                        p_open = p_cand
                        break
            if p_open is not None:
                accion_p = p_open["accion_pendiente"] if p_open["accion_pendiente"] else "FINALIZAR"
                conn.execute(
                    "UPDATE permisos SET hora_fin = ?, reg_fin_uuid = ?, actualizado = ?, subido = 0, "
                    "accion_pendiente = ? WHERE id = ?",
                    (hora, ev_uuid, utc, accion_p, p_open["id"]),
                )
                permiso_guardado = dict(p_open, hora_fin=hora, reg_fin_uuid=ev_uuid)

        conn.execute("COMMIT")
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()

    if NUBE_SUBE_V3 and nube_ace is not None and nube_ace.activo:
        nube_disparar()  # sube el fichaje v3 (y cualquier pendiente) en segundo plano
    elif _CLOUD_SYNC_DISPONIBLE:
        nube_disparar()

    anotar_ancla("R", nuevo_id, utc, hash_evento)
    guardar_marca_bd_segura()
    registrar_auditoria(f"Empleado {num}", "FICHAJE", f"Fichaje guardado: {tipo} ({origen_final})")
    log.info("Fichaje id=%s emp=%s tipo=%s origen=%s", nuevo_id, num, tipo, origen_final)
    return {"id": nuevo_id, "evento_uuid": ev_uuid, "fecha": fecha, "hora": hora, "ts": ts,
            "hash": hash_evento, "jornada": jor, "desvio": desvio, "nombre": nom,
            "origen": origen_final, "permiso": permiso_guardado}


def registrar_correccion(accion, num, motivo, autor, registro_id=None, correccion_ref=None,
                         fecha="", hora="", tipo="", documento="", conforme=False):
    """Alta de una corrección trazable. Permite modificaciones ilimitadas sucesivas encadenadas."""
    if ES_MODO_JEFE:
        raise ErrorFichaje("Operación denegada: El Modo JEFE es de solo lectura.")
    if accion == "ALTA" and autor not in (AUTOR_AUTO, AUTOR_FESTIVO) and not licencia_permite_gestion():
        est_lic = evaluar_licencia()
        raise ErrorFichaje(
            f"{est_lic['mensaje']}\n\n"
            "En modo restringido por licencia no se permiten altas manuales por corrección "
            "(sí puede anular o modificar registros existentes)."
        )
    if accion not in ("ALTA", "ANULAR", "MODIFICAR"):
        raise ErrorFichaje("Acción de corrección no válida.")
    motivo = (motivo or "").strip()
    if len(motivo) < 10:
        raise ErrorFichaje("El motivo es obligatorio y debe ser descriptivo (mínimo 10 caracteres).")
    emp = empleados_db.get(num)
    if not emp:
        raise ErrorFichaje("El Nº de empleado no existe.")
    nom = emp.get("nombre", "")

    if accion in ("ALTA", "MODIFICAR"):
        if tipo not in TIPOS_VALIDOS:
            raise ErrorFichaje("Indique un tipo de registro válido.")
        try:
            dt = parse_local(fecha, hora)
        except ValueError:
            raise ErrorFichaje("Fecha u hora no válidas (DD/MM/AAAA y HH:MM:SS).")
        if dt > datetime.datetime.now() + datetime.timedelta(minutes=1):
            raise ErrorFichaje("No se pueden registrar correcciones con fecha/hora futura.")
    else:
        fecha = hora = tipo = ""

    obtener_clave_hmac()
    ident = obtener_identidad_equipo()
    ahora = ahora_local()
    ts = ahora.isoformat(timespec="milliseconds")
    utc = a_utc_iso(ahora)

    conn = abrir_bd()
    conn.isolation_level = None
    try:
        conn.execute("BEGIN IMMEDIATE")
        if accion in ("ANULAR", "MODIFICAR") and registro_id:
            r = conn.execute("SELECT num_empleado FROM registros WHERE id = ?", (registro_id,)).fetchone()
            if not r:
                raise ErrorFichaje("El registro indicado no existe.")
            if r[0] != num:
                raise ErrorFichaje("El registro indicado pertenece a otro empleado.")
            # Se permite modificar registros/jornadas mediante correcciones trazables sin restricción artificial
            # aplicar múltiples modificaciones consecutivas sobre un mismo evento o turno.
        elif accion == "ANULAR" and correccion_ref:
            r = conn.execute("SELECT num_empleado, accion FROM correcciones WHERE id = ?", (correccion_ref,)).fetchone()
            if not r or r[0] != num or r[1] not in ("ALTA", "MODIFICAR"):
                raise ErrorFichaje("La corrección indicada no existe o no es anulable.")
            ya = conn.execute("SELECT 1 FROM correcciones WHERE correccion_ref = ? AND accion = 'ANULAR'",
                              (correccion_ref,)).fetchone()
            if ya:
                raise ErrorFichaje("Esa corrección ya fue anulada.")
        elif accion in ("ANULAR", "MODIFICAR"):
            raise ErrorFichaje("Indique el registro (o la corrección) sobre el que actuar.")

        momento_utc = None
        if accion in ("ALTA", "MODIFICAR"):
            momento_utc = naive_a_utc(dt).isoformat(timespec="milliseconds")
        res_v3 = _ace_disp.insertar_correccion_v3(
            conn, ident, ts=ts, utc=utc, accion=accion, registro_id=registro_id, correccion_ref=correccion_ref,
            num=num, nombre=nom, fecha=fecha, hora=hora, tipo=tipo, motivo=motivo, documento=documento,
            conforme=conforme, autor=autor, momento_utc=momento_utc)
        cid = res_v3["id"]
        h = res_v3["hash"]
        conn.execute("COMMIT")
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()
    anotar_ancla("C", cid, utc, h)
    guardar_marca_bd_segura()
    nube_disparar()
    registrar_auditoria(AUTOR_AUTO if autor == AUTOR_AUTO else "Admin", "CORRECCIÓN",
                        f"Acción: {accion} sobre empleado {num}")
    log.info("Corrección id=%s accion=%s emp=%s autor=%s", cid, accion, num, autor)
    return cid


# ==============================================================================
# 14b. MARCAJE AUTOMÁTICO (ENTRADA/SALIDA no fichadas pasada la tolerancia)
# ==============================================================================
_auto_ultimo_aviso_reloj = 0.0


def _tolerancia_auto(num=None):
    """Tolerancia del marcaje automático (usa la de la empresa del empleado si la tiene)."""
    minutos = None
    if num:
        d = empresas_cfg().get(separar_clave_empleado(num)[0])
        minutos = d.get("tolerancia_min") if d else None
    try:
        if minutos is None:
            minutos = int(config.get("auto_marcaje_tolerancia_min", 15))
    except (TypeError, ValueError):
        minutos = 15
    return datetime.timedelta(minutes=max(1, min(minutos, 240)))


def _dias_auto():
    try:
        dias = {int(d) for d in config.get("auto_marcaje_dias", [0, 1, 2, 3, 4])}
    except (TypeError, ValueError):
        dias = {0, 1, 2, 3, 4}
    return {d for d in dias if 0 <= d <= 6}


def _festivos_todos():
    """Festivos normalizados {num_empleado: {fecha DD/MM/AAAA: descripción}}.
    Si config todavía tiene el formato antiguo ({fecha: descripción}, válido para todos), se
    interpreta como aplicado a cada empleado actual hasta que migrar_festivos() lo guarde ya por código."""
    datos = config.get("festivos", {})
    if not isinstance(datos, dict):
        return {}
    res = {}
    for clave, valor in datos.items():
        if isinstance(valor, dict):
            res.setdefault(str(clave), {}).update({str(f): str(d or "") for f, d in valor.items()})
        else:   # formato antiguo: la clave es la fecha
            for num in empleados_db:
                res.setdefault(str(num), {})[str(clave)] = str(valor or "")
    return res


def _festivos(num):
    """Festivos {fecha: descripción} del código de empleado indicado (solo ese código)."""
    return _festivos_todos().get(str(num), {})


def migrar_festivos():
    """Convierte los festivos globales antiguos en festivos por código de empleado (una sola vez)."""
    datos = config.get("festivos", {})
    if not isinstance(datos, dict) or not any(not isinstance(v, dict) for v in datos.values()):
        return
    if not empleados_db:
        return   # sin empleados cargados no se puede repartir; se reintentará en el próximo arranque
    config["festivos"] = _festivos_todos()
    guardar_configuracion()
    log.info("Festivos migrados al formato por código de empleado (%s empleado(s)).", len(config["festivos"]))


def _franjas_dia(emp, dia):
    """Franjas (entrada_dt, salida_dt) que empiezan ese día según horario_manana/horario_tarde.
    Si la salida es igual o anterior a la entrada, la franja cruza la medianoche."""
    franjas = []
    for clave in ("horario_manana", "horario_tarde"):
        texto = (emp.get(clave) or "").strip()
        if not texto or not validar_horario_texto(texto):
            continue
        ent_txt, sal_txt = [p.strip() for p in texto.split("-")]
        if ent_txt == sal_txt:
            continue
        h_e, m_e = (int(x) for x in ent_txt.split(":"))
        h_s, m_s = (int(x) for x in sal_txt.split(":"))
        ent_dt = datetime.datetime.combine(dia, datetime.time(h_e, m_e))
        sal_dt = datetime.datetime.combine(dia, datetime.time(h_s, m_s))
        if sal_dt <= ent_dt:
            sal_dt += datetime.timedelta(days=1)
        franjas.append((ent_dt, sal_dt))
    franjas.sort()
    return franjas


def horario_desde_texto(texto):
    """'M: 08:00-14:00 | T: 15:00-18:00' (campo horario del registro) -> {'horario_manana':..., 'horario_tarde':...}."""
    res = {}
    for parte in (texto or "").split("|"):
        parte = parte.strip()
        if parte.startswith("M:"):
            res["horario_manana"] = parte[2:].strip()
        elif parte.startswith("T:"):
            res["horario_tarde"] = parte[2:].strip()
    return res


def evento_fuera_de_horario(num, emp_horario, dt):
    """True si dt (naive local) cae fuera de todas las franjas del horario (+ margen configurable), en un
    día no laborable (días del marcaje automático) o en un festivo de ese código. Sin horario -> nunca."""
    if not ((emp_horario.get("horario_manana") or "").strip() or (emp_horario.get("horario_tarde") or "").strip()):
        return False
    try:
        margen = datetime.timedelta(minutes=max(0, int(config.get("fuera_horario_margen_min", 15))))
    except (TypeError, ValueError):
        margen = datetime.timedelta(minutes=15)
    dt = dt.replace(tzinfo=None)
    dias_ok = _dias_auto()
    festivos = _festivos(num)
    for dia in (dt.date() - datetime.timedelta(days=1), dt.date()):
        if dia.weekday() not in dias_ok or dia.strftime("%d/%m/%Y") in festivos:
            continue
        for ent_dt, sal_dt in _franjas_dia(emp_horario, dia):
            if ent_dt - margen <= dt <= sal_dt + margen:
                return False
    return True


def _franjas_auto(emp, hoy, num):
    """Franjas (entrada_dt, salida_dt, festivo) de ayer y de hoy. Ayer se incluye para cerrar franjas que
    cruzan la medianoche. 'festivo' indica que el día de inicio de la franja es festivo PARA ESE CÓDIGO de
    empleado (num). Lista ordenada."""
    dias_ok = _dias_auto()
    festivos = _festivos(num)
    franjas = []
    for dia in (hoy - datetime.timedelta(days=1), hoy):
        if dia.weekday() not in dias_ok:
            continue
        festivo = dia.strftime("%d/%m/%Y") in festivos
        for ent_dt, sal_dt in _franjas_dia(emp, dia):
            franjas.append((ent_dt, sal_dt, festivo))
    franjas.sort()
    return franjas


def _auto_ya_generado(conn, num, tipo, dt_prog):
    """True si el sistema ya generó (aunque el administrador la anulara después) esa misma marca."""
    fila = conn.execute(
        "SELECT 1 FROM correcciones WHERE autor = ? AND accion = 'ALTA' AND num_empleado = ? "
        "AND tipo_registro = ? AND fecha = ? AND hora = ? LIMIT 1",
        (AUTOR_AUTO, num, tipo, dt_prog.strftime("%d/%m/%Y"), dt_prog.strftime("%H:%M:%S"))).fetchone()
    return fila is not None


def _fecha_hora_en_permiso_aprobado(conn, num, dt_prog):
    """True si existe un permiso APROBADO para ese empleado y fecha cuya franja (±10 min) cubre dt_prog."""
    fecha_str = dt_prog.strftime("%d/%m/%Y")
    for p in _cargar_permisos_sqlite(conn, num):
        if p["estado"] != "APROBADO" or p["fecha"] != fecha_str:
            continue
        p_ini = _parse_fecha_hora_perm(p["fecha"], p["hora_inicio"])
        if p_ini is None:
            continue
        if dt_prog < p_ini - datetime.timedelta(minutes=10):
            continue
        if not p["hora_fin"]:
            return True
        p_fin = _parse_fecha_hora_perm(p["fecha"], p["hora_fin"])
        if p_fin is not None and dt_prog <= p_fin + datetime.timedelta(minutes=10):
            return True
    return False


def _siguiente_marcaje_auto(conn, num, franjas, ahora_n, tol, solo_salida=False):
    """Devuelve (tipo, datetime_programado) del siguiente marcaje a generar para el empleado, o None.
    Se evalúa sobre los eventos EFECTIVOS (fichajes + correcciones vigentes) y excluye permisos aprobados."""
    anticipo = datetime.timedelta(minutes=AUTO_ANTICIPO_ENTRADA_MIN)
    retraso_max = datetime.timedelta(minutes=AUTO_RETRASO_MAX_ENTRADA_MIN)
    eventos, _ = cargar_eventos_efectivos(conn, num)
    ultimo = eventos[-1] if eventos else None
    estado = estado_tras(ultimo["tipo"]) if ultimo else "FUERA"

    for ent_dt, sal_dt, festivo in franjas:
        # SALIDA olvidada: sesión abierta cuyo último evento cae dentro de esta franja (salvo permiso aprobado).
        if ahora_n >= sal_dt + tol and estado in ("DENTRO", "PAUSA") and ultimo is not None \
                and ent_dt - anticipo <= ultimo["dt"] <= sal_dt:
            if _fecha_hora_en_permiso_aprobado(conn, num, sal_dt):
                continue
            if _auto_ya_generado(conn, num, "SALIDA", sal_dt):
                continue
            return "SALIDA", sal_dt
        # ENTRADA no fichada: fuera de jornada, plazo vencido y franja todavía en curso.
        # En un día festivo, permiso aprobado o en Etapa 3 de licencia (solo_salida=True) nunca se genera ENTRADA automática.
        if not solo_salida and estado == "FUERA" and not festivo and ent_dt + tol <= ahora_n <= ent_dt + tol + retraso_max and ahora_n < sal_dt \
                and (ultimo is None or ultimo["dt"] <= ent_dt):
            if _fecha_hora_en_permiso_aprobado(conn, num, ent_dt):
                continue
            if any(e["tipo"] == "ENTRADA" and e["dt"] >= ent_dt - anticipo for e in eventos):
                continue
            if _auto_ya_generado(conn, num, "ENTRADA", ent_dt):
                continue
            return "ENTRADA", ent_dt
    return None


def _crear_marcaje_auto(num, tipo, dt_prog, tol):
    minutos = int(tol.total_seconds() // 60)
    motivo = (f"Marcaje automático del sistema: no se registró {tipo} en los {minutos} min siguientes a la "
              f"hora programada ({dt_prog:%H:%M}). Pendiente de revisión por el administrador.")
    return registrar_correccion("ALTA", num, motivo, AUTOR_AUTO, fecha=dt_prog.strftime("%d/%m/%Y"),
                                hora=dt_prog.strftime("%H:%M:%S"), tipo=tipo, documento="", conforme=False)


def procesar_marcajes_automaticos(ahora=None, solo_salida=False):
    """Genera los marcajes automáticos pendientes. Devuelve [(num, tipo, datetime_programado, id_correccion)]."""
    global _auto_ultimo_aviso_reloj
    if not config.get("auto_marcaje_activo", True):
        return []
    ok, _, msg = verificar_reloj()
    if not ok:
        if time.monotonic() - _auto_ultimo_aviso_reloj > 3600:
            _auto_ultimo_aviso_reloj = time.monotonic()
            log.warning("Marcaje automático en pausa: reloj no fiable. %s", msg.replace("\n", " "))
        return []
    ahora_n = (ahora or ahora_local()).replace(tzinfo=None)
    generados = []
    for num, emp in list(empleados_db.items()):
        if not emp.get("activo", True) or not emp.get("marcaje_auto", True):
            continue
        if not empresa_marcaje_auto(separar_clave_empleado(num)[0]):
            continue   # la empresa no tiene marcaje automático
        tol = _tolerancia_auto(num)
        franjas = _franjas_auto(emp, ahora_n.date(), num)
        if not any(ahora_n >= ent_dt + tol for ent_dt, _, _ in franjas):
            continue
        for _ in range(8):   # tope de seguridad por empleado y revisión
            solo_sal_emp = solo_salida or not empresa_esta_activa(separar_clave_empleado(num)[0])
            with closing(abrir_bd()) as conn:
                accion = _siguiente_marcaje_auto(conn, num, franjas, ahora_n, tol, solo_salida=solo_sal_emp)
            if not accion:
                break
            tipo, dt_prog = accion
            try:
                cid = _crear_marcaje_auto(num, tipo, dt_prog, tol)
            except (ErrorFichaje, ErrorSistema, sqlite3.Error, OSError):
                log.exception("No se pudo generar el marcaje automático (%s, %s)", num, tipo)
                break
            generados.append((num, tipo, dt_prog, cid))
            log.info("Marcaje automático: emp=%s tipo=%s hora programada=%s corrección=%s",
                     num, tipo, dt_prog.strftime("%d/%m/%Y %H:%M"), cid)
    return generados


# ==============================================================================
# 14c. DÍAS FESTIVOS (sin marcaje automático y contramarcaje de los ya generados)
# ==============================================================================
def festivos_ordenados(num):
    """Festivos del código de empleado 'num', ordenados por fecha."""
    def clave(f):
        try:
            return datetime.datetime.strptime(f, "%d/%m/%Y")
        except ValueError:
            return datetime.datetime.max
    return sorted(_festivos(num), key=clave)


def _parse_fechas_festivos(texto):
    """Devuelve (fechas válidas normalizadas DD/MM/AAAA sin duplicados, tokens no válidos)."""
    validas, invalidas = [], []
    for token in re.split(r"[,;\s]+", (texto or "").strip()):
        if not token:
            continue
        try:
            d = datetime.datetime.strptime(token, "%d/%m/%Y").date()
            if not 2000 <= d.year <= 2100:
                raise ValueError
        except ValueError:
            invalidas.append(token)
            continue
        f = d.strftime("%d/%m/%Y")
        if f not in validas:
            validas.append(f)
    return validas, invalidas


def _marcas_auto_vigentes(conn, num, franjas_dia):
    """Marcajes automáticos (ALTA del sistema) de esas franjas que nadie ha anulado ni modificado."""
    res = []
    for ent_dt, sal_dt in franjas_dia:
        for tipo, dt in (("ENTRADA", ent_dt), ("SALIDA", sal_dt)):
            filas = conn.execute(
                "SELECT c.id FROM correcciones c WHERE c.autor = ? AND c.accion = 'ALTA' AND c.num_empleado = ? "
                "AND c.tipo_registro = ? AND c.fecha = ? AND c.hora = ? "
                "AND NOT EXISTS (SELECT 1 FROM correcciones c2 WHERE c2.correccion_ref = c.id) ORDER BY c.id",
                (AUTOR_AUTO, num, tipo, dt.strftime("%d/%m/%Y"), dt.strftime("%H:%M:%S"))).fetchall()
            res.extend((fila[0], tipo, dt) for fila in filas)
    return res


def anular_marcajes_automaticos_festivo(num, fecha, descripcion=""):
    """Contramarcaje: anula (corrección ANULAR trazable) los marcajes automáticos vigentes del código de
    empleado 'num' en las franjas que empiezan en el día festivo. No toca a los fichajes reales de ese día.
    Devuelve {"anulados": [(num, tipo, dt)], "omitidos": [num], "errores": [texto]}."""
    dia = datetime.datetime.strptime(fecha, "%d/%m/%Y").date()
    anticipo = datetime.timedelta(minutes=AUTO_ANTICIPO_ENTRADA_MIN)
    tol = _tolerancia_auto(num)
    res = {"anulados": [], "omitidos": [], "errores": []}
    if dia > ahora_local().date():
        return res   # no pueden existir marcajes automáticos de fechas futuras
    emp = empleados_db.get(num)
    if not emp:
        return res
    franjas = _franjas_dia(emp, dia)
    if not franjas:
        return res
    with closing(abrir_bd()) as conn:
        marcas = _marcas_auto_vigentes(conn, num, franjas)
        if not marcas:
            return res
        eventos, _ = cargar_eventos_efectivos(conn, num)
    desde = min(f[0] for f in franjas) - anticipo
    hasta = max(f[1] for f in franjas) + tol
    if any(not e["auto"] and desde <= e["dt"] <= hasta for e in eventos):
        res["omitidos"].append(num)
        return res
    extra = f" ({descripcion})" if descripcion else ""
    for cid, tipo, dt in marcas:
        motivo = (f"Contramarcaje por día festivo {fecha}{extra}: anula el marcaje automático de {tipo} "
                  f"de las {dt:%H:%M} del {dt:%d/%m/%Y}.")
        try:
            registrar_correccion("ANULAR", num, motivo, AUTOR_FESTIVO, correccion_ref=cid)
        except (ErrorFichaje, ErrorSistema, sqlite3.Error, OSError) as e:
            log.exception("No se pudo anular el marcaje automático (emp=%s, corrección=%s)", num, cid)
            res["errores"].append(f"{num} {tipo} {dt:%d/%m/%Y %H:%M}: {e}")
        else:
            res["anulados"].append((num, tipo, dt))
    return res


def _expandir_intervalo(desde, hasta):
    """Devuelve (lista de fechas DD/MM/AAAA, mensaje de error). Ambos extremos incluidos."""
    try:
        d1 = datetime.datetime.strptime((desde or "").strip(), "%d/%m/%Y").date()
        d2 = datetime.datetime.strptime((hasta or "").strip(), "%d/%m/%Y").date()
    except ValueError:
        return [], "Intervalo no válido: indique las dos fechas en formato DD/MM/AAAA."
    if not (2000 <= d1.year <= 2100 and 2000 <= d2.year <= 2100):
        return [], "Intervalo no válido: el año debe estar entre 2000 y 2100."
    if d2 < d1:
        return [], "Intervalo no válido: la fecha final es anterior a la inicial."
    n = (d2 - d1).days + 1
    if n > MAX_DIAS_INTERVALO:
        return [], f"Intervalo demasiado largo ({n} días; máximo {MAX_DIAS_INTERVALO})."
    return [(d1 + datetime.timedelta(days=i)).strftime("%d/%m/%Y") for i in range(n)], ""


def _texto_fechas(fechas):
    """Lista de fechas en texto; si son muchas, un resumen (cantidad, primera y última)."""
    if len(fechas) <= 6:
        return ", ".join(fechas)
    return f"{len(fechas)} días entre {fechas[0]} y {fechas[-1]}"


def anadir_festivos(num, texto="", descripcion="", intervalo=None):
    """Añade festivos (días sueltos en 'texto' y/o un intervalo (desde, hasta)) SOLO al código de empleado
    'num' y hace el contramarcaje de sus marcajes automáticos que coincidan."""
    num = str(num)
    fechas, invalidas = _parse_fechas_festivos(texto)
    res = {"num": num, "nuevos": [], "existentes": [], "invalidas": invalidas, "intervalo": None,
           "error_intervalo": "", "anulados": [], "omitidos": [], "errores": [], "error_empleado": ""}
    if num not in empleados_db:
        res["error_empleado"] = "Seleccione un código de empleado válido."
        return res
    if intervalo and ((intervalo[0] or "").strip() or (intervalo[1] or "").strip()):
        dias, err = _expandir_intervalo(intervalo[0], intervalo[1])
        if err:
            res["error_intervalo"] = err
        else:
            res["intervalo"] = (dias[0], dias[-1], len(dias))
            fechas.extend(f for f in dias if f not in fechas)
    if not fechas:
        return res
    descripcion = (descripcion or "").strip()
    festivos_emp = dict(_festivos(num))
    for f in fechas:
        if f in festivos_emp:
            res["existentes"].append(f)
        else:
            festivos_emp[f] = descripcion
            res["nuevos"].append(f)
    if res["nuevos"]:
        todos = _festivos_todos()
        todos[num] = festivos_emp
        config["festivos"] = todos
        guardar_configuracion()
        registrar_auditoria("Admin", "CONFIG", f"Festivos añadidos al empleado {num}: " + _texto_fechas(res["nuevos"]))
        log.info("Festivos añadidos al empleado %s: %s", num, _texto_fechas(res["nuevos"]))
    for f in fechas:   # también los ya existentes: la anulación es idempotente y permite reintentar
        r = anular_marcajes_automaticos_festivo(num, f, festivos_emp.get(f, ""))
        res["anulados"].extend(r["anulados"])
        res["omitidos"].extend((f, n) for n in r["omitidos"])
        res["errores"].extend(r["errores"])
    return res


def quitar_festivo(num, fecha):
    """Elimina un festivo del código de empleado indicado (solo de ese código). No regenera marcajes
    pasados que ya se anularon."""
    num = str(num)
    todos = _festivos_todos()
    festivos_emp = dict(todos.get(num, {}))
    if fecha not in festivos_emp:
        return False
    del festivos_emp[fecha]
    if festivos_emp:
        todos[num] = festivos_emp
    else:
        todos.pop(num, None)
    config["festivos"] = todos
    guardar_configuracion()
    registrar_auditoria("Admin", "CONFIG", f"Festivo eliminado del empleado {num}: {fecha}")
    log.info("Festivo eliminado del empleado %s: %s", num, fecha)
    return True


def resumen_festivos(res):
    """Texto para el administrador con el resultado de añadir festivos."""
    def nombre(n):
        return texto_empleado(n)
    lineas = []
    if res.get("error_empleado"):
        return res["error_empleado"]
    if res.get("num"):
        lineas.append(f"Empleado (código): {nombre(res['num'])}. Los cambios solo afectan a este código.")
    if res.get("intervalo"):
        d, h, n = res["intervalo"]
        lineas.append(f"Intervalo: del {d} al {h} ({n} días, ambos incluidos).")
    if res["nuevos"]:
        lineas.append("Festivos añadidos: " + _texto_fechas(res["nuevos"]))
    if res["existentes"]:
        lineas.append("Ya estaban registrados: " + _texto_fechas(res["existentes"]))
    if res["nuevos"] or res["existentes"]:
        if res["anulados"]:
            emps = sorted({n for n, _, _ in res["anulados"]})
            lineas.append(f"Contramarcaje: {len(res['anulados'])} marcaje(s) automático(s) anulado(s) "
                          f"en {len(emps)} empleado(s): " + ", ".join(nombre(n) for n in emps))
        else:
            lineas.append("No había marcajes automáticos que anular.")
    if res["omitidos"]:
        lineas.append("NO anulados (el empleado tiene fichajes reales ese día, revíselo): " +
                      ", ".join(f"{f} {nombre(n)}" for f, n in res["omitidos"]))
    if res["errores"]:
        lineas.append("Errores al anular: " + "; ".join(res["errores"]))
    if res.get("error_intervalo"):
        lineas.append(res["error_intervalo"])
    if res["invalidas"]:
        lineas.append("Fechas no válidas (ignoradas): " + ", ".join(res["invalidas"]))
    return "\n\n".join(lineas)


# ==============================================================================
# 15. VERIFICACIÓN DE INTEGRIDAD (cadena de hashes, huecos, anclas)
# ==============================================================================
def _comprobar_anclas(hashes_reg, hashes_corr, n_v2, n_corr, ruta=None):
    """Contrasta las anclas locales con la base de datos. Devuelve (problemas, avisos)."""
    ruta = ruta or ARCHIVO_ANCLA
    problemas, avisos = [], []
    n_anclas = 0
    error_lectura = False
    if os.path.exists(ruta):
        try:
            with open(ruta, "r", encoding="utf-8") as f:
                for linea in f:
                    partes = linea.strip().split("|")
                    if len(partes) != 4:
                        continue
                    tipo_a, id_a, _, h_a = partes
                    if tipo_a == "L":
                        # Marca de inicialización de licencia (L|INIT|utc|hash): se valida formato sin contar como
                        # ancla de fichaje ni interrumpir el bucle de verificación.
                        if not h_a:
                            avisos.append("Ancla de licencia L sin firma en ancla_local.log.")
                        continue
                    if tipo_a not in ("R", "C"):
                        continue
                    try:
                        id_int = int(id_a)
                    except ValueError:
                        avisos.append(f"Línea de ancla con identificador no numérico ignorada: {tipo_a}|{id_a}")
                        continue
                    n_anclas += 1
                    destino = hashes_reg if tipo_a == "R" else hashes_corr
                    if id_int not in destino:
                        problemas.append(f"Ancla {tipo_a}{id_int}: el registro anclado NO existe en la base de datos "
                                         "(posible borrado o restauración de una copia antigua).")
                    elif destino[id_int] != h_a:
                        problemas.append(f"Ancla {tipo_a}{id_int}: el hash anclado no coincide con la base de datos.")
        except (OSError, ValueError) as e:
            error_lectura = True
            avisos.append(f"No se pudo leer el archivo de anclas: {e}")
    if n_anclas == 0 and not error_lectura:
        if n_v2 + n_corr > 0:
            problemas.append(
                "No hay anclas de integridad y existen registros sellados: posible borrado de ancla_local.log o "
                "restauración de una copia antigua. Si ha cambiado de equipo, restaure también el ancla de la copia; "
                "si acaba de actualizar desde una versión sin anclas, realice un fichaje para generarlas.")
        else:
            avisos.append("Aún no hay anclas locales (se crean con cada fichaje).")
    return problemas, avisos


def verificar_integridad():
    """Devuelve {'total_registros', 'total_correcciones', 'problemas': [...], 'avisos': [...]}"""
    problemas, avisos = [], []
    n_reg = n_corr = n_v2 = n_v3 = 0
    try:
        with closing(abrir_bd()) as conn:
            veredicto = conn.execute("PRAGMA integrity_check").fetchone()[0]
            if veredicto != "ok":
                problemas.append(f"PRAGMA integrity_check de SQLite: {veredicto}")

            hashes_reg, hashes_corr = {}, {}
            prev, prev_id = GENESIS, 0
            for r in conn.execute(
                    "SELECT id, fecha, hora, tipo_registro, num_empleado, nombre_apellidos, departamento, "
                    "tipo_jornada, horario, timestamp_sellado, timestamp_utc, desvio_reloj_s, hash_ver, "
                    "hash_evento, hash_anterior FROM registros ORDER BY id ASC"):
                (id_, fecha, hora, tipo, num, nom, dep, jor, hor, ts, utc, desv, hv, h, hant) = r
                n_reg += 1
                if hv >= 3:
                    # Fase 3: cadena por dispositivo, se verifica aparte con ace_integridad.
                    n_v2 += 1
                    n_v3 += 1
                    hashes_reg[id_] = h
                    continue
                if prev_id and id_ != prev_id + 1:
                    problemas.append(f"Registros: hueco en la numeración entre {prev_id} y {id_} (¿registros eliminados?)")
                if hant != prev:
                    problemas.append(f"Registro {id_}: se rompe el encadenamiento con el registro anterior.")
                if hv >= 2:
                    n_v2 += 1
                    try:
                        esperado = sellar(payload_registro_v2(fecha, hora, tipo, num, nom, dep, jor, hor, ts,
                                                              utc, desv, hant))
                    except ErrorSistema as e:
                        problemas.append(str(e))
                        return {"total_registros": n_reg, "total_correcciones": 0,
                                "problemas": problemas, "avisos": avisos}
                    if not hmac.compare_digest(esperado, h):
                        problemas.append(f"Registro {id_}: el sello HMAC no coincide (contenido alterado).")
                else:
                    if not any(hmac.compare_digest(c, h) for c in
                               hashes_legacy_candidatos(fecha, hora, tipo, num, nom, dep, jor, hor, ts, hant)):
                        problemas.append(f"Registro {id_} (versión antigua): el hash SHA-256 no coincide.")
                hashes_reg[id_] = h
                prev, prev_id = h, id_

            prev, prev_id = GENESIS, 0
            for r in conn.execute(
                    "SELECT id, timestamp_sellado, timestamp_utc, accion, registro_id, correccion_ref, "
                    "num_empleado, nombre_apellidos, fecha, hora, tipo_registro, motivo, documento, "
                    "conforme_trabajador, autor, hash_evento, hash_anterior, hash_ver FROM correcciones ORDER BY id ASC"):
                (cid, ts, utc, accion, rid, cref, num, nom, fecha, hora, tipo, motivo, doc, conf, autor, h, hant,
                 hv_c) = r
                n_corr += 1
                if hv_c >= 3:
                    n_v3 += 1
                    hashes_corr[cid] = h
                    continue
                if prev_id and cid != prev_id + 1:
                    problemas.append(f"Correcciones: hueco en la numeración entre {prev_id} y {cid}.")
                if hant != prev:
                    problemas.append(f"Corrección {cid}: se rompe el encadenamiento.")
                esperado = sellar(payload_correccion(ts, utc, accion, rid, cref, num, nom, fecha, hora, tipo,
                                                     motivo, doc, conf, autor, hant))
                if not hmac.compare_digest(esperado, h):
                    problemas.append(f"Corrección {cid}: el sello HMAC no coincide.")
                hashes_corr[cid] = h
                prev, prev_id = h, cid
    except (sqlite3.Error, OSError, ErrorSistema) as e:
        problemas.append(f"No se pudo leer la base de datos o la clave de sellado: {e}")
        return {"total_registros": n_reg, "total_correcciones": n_corr, "problemas": problemas, "avisos": avisos}

    if n_v3 and _FASE3_DISPONIBLE:
        try:
            ident = obtener_identidad_equipo()
            aprobados_vivo = set()
            if nube_ace is not None and hasattr(nube_ace, "listar_aprobados"):
                emp_filtro = None if ES_MODO_JEFE else EMPRESA_BASE
                aprobados_vivo = nube_ace.listar_aprobados(empresa=emp_filtro)
            with closing(abrir_bd()) as conn3:
                if _nube_v3 is not None:
                    if nube_ace is not None and getattr(nube_ace, "activo", False) and hasattr(_nube_v3, "refrescar_dispositivos"):
                        try:
                            _nube_v3.refrescar_dispositivos(nube_ace, conn3)
                        except Exception as e_ref:
                            log.debug("No se pudo refrescar lista de dispositivos antes de verificar: %s", e_ref)
                    inc3 = _nube_v3.verificar(
                        conn3, ident.equipo_id, ident.clave_publica_hex, datetime.datetime.now(datetime.timezone.utc))
                    if aprobados_vivo:
                        inc3 = [i for i in inc3 if not (i.codigo == "EN_CUARENTENA" and i.evento_uuid in aprobados_vivo)]
                else:
                    dispositivos = {ident.equipo_id: _ace_int.Dispositivo(
                        ident.equipo_id, bytes.fromhex(ident.clave_publica_hex))}
                    inc3 = _ace_disp.verificar_bd_v3(
                        conn3, dispositivos, datetime.datetime.now(datetime.timezone.utc), ident.equipo_id,
                        aprobados=aprobados_vivo)
            for i in inc3:
                (problemas if i.gravedad == _ace_int.GRAVE else avisos).append(f"[{i.codigo}] {i.detalle}")
        except (sqlite3.Error, OSError, ErrorSistema) as e:
            problemas.append(f"No se pudo verificar la cadena por dispositivo (v3): {e}")

    pr, av = _comprobar_anclas(hashes_reg, hashes_corr, n_v2, n_corr)
    problemas.extend(pr)
    avisos.extend(av)
    return {"total_registros": n_reg, "total_correcciones": n_corr, "problemas": problemas, "avisos": avisos}


# ==============================================================================
# 16. COPIAS DE SEGURIDAD CIFRADAS Y ROTACIÓN (Corrección auditoría)
# ==============================================================================
RE_BACKUP = re.compile(r"^backup_(\d{8})_(\d{6})_(.+)$")


def _derivar_clave_backup(sal_bytes):
    """Deriva una clave de cifrado simétrica a partir de la clave HMAC protegida."""
    clave_base = obtener_clave_hmac()
    return hashlib.pbkdf2_hmac("sha256", clave_base, sal_bytes, 100_000)


def _cifrar_fichero_backup(ruta_origen, ruta_destino_cifrada):
    """Cifra el contenido del fichero mediante AES-256-GCM (Nivel Militar)."""
    if AESGCM is None:
        raise OSError("Librería cryptography no instalada (requerida para AES-256-GCM).")
    sal = secrets.token_bytes(16)
    clave_derivada = _derivar_clave_backup(sal)
    clave_cifrado = clave_derivada[:32] # AES-256 usa 32 bytes

    with open(ruta_origen, "rb") as f_in:
        datos = f_in.read()

    nonce = secrets.token_bytes(12) # Estándar GCM
    aesgcm = AESGCM(clave_cifrado)
    cifrado = aesgcm.encrypt(nonce, datos, b"BACKUP_V2")

    with open(ruta_destino_cifrada, "wb") as f_out:
        f_out.write(b"ACE_ENC2")
        f_out.write(sal)
        f_out.write(nonce)
        f_out.write(cifrado)


def _descifrar_fichero_backup(ruta_cifrada, ruta_destino):
    """Permite restaurar un fichero de respaldo cifrado verificando su integridad (AES-256-GCM o legacy)."""
    with open(ruta_cifrada, "rb") as f_in:
        magia = f_in.read(8)
        if magia == b"ACE_ENC2":
            if AESGCM is None:
                raise OSError("Librería cryptography no instalada (requerida para AES-256-GCM).")
            sal = f_in.read(16)
            nonce = f_in.read(12)
            cifrado = f_in.read()
            clave_derivada = _derivar_clave_backup(sal)
            clave_cifrado = clave_derivada[:32]
            aesgcm = AESGCM(clave_cifrado)
            try:
                datos = aesgcm.decrypt(nonce, cifrado, b"BACKUP_V2")
            except Exception:
                raise ValueError("El archivo de copia cifrado ha sido manipulado o la clave no coincide.")
        elif magia == b"ACE_ENC1":
            # Soporte legacy XOR
            sal = f_in.read(16)
            mac_almacenada = f_in.read(32)
            cifrado = f_in.read()
            clave_derivada = _derivar_clave_backup(sal)
            clave_cifrado = clave_derivada[:16]
            clave_hmac = clave_derivada[16:]
            mac_calculada = hmac.new(clave_hmac, b"BACKUP_V1" + sal + cifrado, hashlib.sha256).digest()
            if not hmac.compare_digest(mac_calculada, mac_almacenada):
                raise ValueError("El archivo manipulado o clave incorrecta (legacy).")
            num_bloques = (len(cifrado) + 31) // 32
            keystream = bytearray()
            for i in range(num_bloques):
                keystream.extend(hashlib.sha256(clave_cifrado + struct.pack("!I", i)).digest())
            datos = bytes(a ^ b for a, b in zip(cifrado, keystream[:len(cifrado)]))
        else:
            raise ValueError("Formato de backup cifrado no reconocido o incompatible.")

    with open(ruta_destino, "wb") as f_out:
        f_out.write(datos)


def _copiar_bd_segura(origen, destino_cifrado):
    """Copia la BD mediante API de SQLite en archivo temporal, comprueba integridad y cifra."""
    tmp_fd, tmp_ruta = tempfile.mkstemp(suffix=".tmpdb")
    os.close(tmp_fd)
    try:
        with closing(sqlite3.connect(origen, timeout=15)) as src, closing(sqlite3.connect(tmp_ruta)) as dst:
            src.backup(dst)
        with closing(sqlite3.connect(tmp_ruta)) as chk:
            if chk.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise OSError("La copia de la base de datos no supera la verificación de integridad.")
        _cifrar_fichero_backup(tmp_ruta, destino_cifrado)
    finally:
        if os.path.exists(tmp_ruta):
            try:
                os.remove(tmp_ruta)
            except OSError:
                pass


NOMBRE_CLAVE_RECUPERACION = "clave_recuperacion.ace"
PBKDF2_ITER_RECUPERACION = 600_000
_MAGIA_RECUPERACION = b"ACE_REC1"


_MAGIA_RECUPERACION2 = b"ACE_REC2"


def _derivar_recuperacion_v2(frase, sal):
    """Clave AES-256 desde la frase de paso con scrypt (N=2**15, r=8, p=1)."""
    from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
    return Scrypt(salt=sal, length=32, n=2 ** 15, r=8, p=1).derive(frase.encode("utf-8"))


def _derivar_recuperacion(frase, sal):
    material = hashlib.pbkdf2_hmac("sha256", frase.encode("utf-8"), sal, PBKDF2_ITER_RECUPERACION, dklen=64)
    return material[:32], material[32:]


def _xor_flujo(datos, clave_cifrado):
    num_bloques = (len(datos) + 31) // 32
    flujo = bytearray()
    for i in range(num_bloques):
        flujo.extend(hashlib.sha256(clave_cifrado + struct.pack("!I", i)).digest())
    return bytes(a ^ b for a, b in zip(datos, flujo[:len(datos)]))


def exportar_clave_recuperacion(frase, carpeta_destino):
    """Guarda la clave de sellado cifrada con una frase de paso (AES-256-GCM + scrypt, formato ACE_REC2),
    independiente de DPAPI y del equipo."""
    if not isinstance(frase, str) or len(frase) < 12:
        raise ValueError("La frase de paso debe tener al menos 12 caracteres.")
    if AESGCM is None:
        raise OSError("Librería cryptography no instalada: requerida para AES-256-GCM.")
    clave = obtener_clave_hmac()
    sal = secrets.token_bytes(16)
    nonce = secrets.token_bytes(12)
    cab = _MAGIA_RECUPERACION2 + sal
    cifrado = AESGCM(_derivar_recuperacion_v2(frase, sal)).encrypt(nonce, clave, cab)
    os.makedirs(carpeta_destino, exist_ok=True)
    ruta = os.path.join(carpeta_destino, NOMBRE_CLAVE_RECUPERACION)
    tmp = ruta + ".tmp"
    with open(tmp, "wb") as f:
        f.write(cab + nonce + cifrado)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ruta)
    return ruta


def leer_clave_recuperacion(frase, ruta_archivo):
    """Devuelve la clave de sellado (32 bytes) tras verificar la autenticación. ValueError si no es válida.
    Lee ACE_REC2 (AES-GCM) y, por compatibilidad, ACE_REC1 (formato anterior)."""
    with open(ruta_archivo, "rb") as f:
        datos = f.read()
    if datos.startswith(_MAGIA_RECUPERACION2):
        if AESGCM is None:
            raise OSError("Librería cryptography no instalada: requerida para AES-256-GCM.")
        if len(datos) != 8 + 16 + 12 + 32 + 16:
            raise ValueError("Archivo de clave de recuperación no válido (formato o longitud).")
        cab, nonce, cifrado = datos[:24], datos[24:36], datos[36:]
        try:
            clave = AESGCM(_derivar_recuperacion_v2(frase, datos[8:24])).decrypt(nonce, cifrado, cab)
        except Exception:
            raise ValueError("Frase de paso incorrecta o archivo manipulado.") from None
        return clave
    if len(datos) != 8 + 16 + 32 + 32 or not datos.startswith(_MAGIA_RECUPERACION):
        raise ValueError("Archivo de clave de recuperación no válido (formato o longitud).")
    sal, mac, cifrado = datos[8:24], datos[24:56], datos[56:]
    k_cif, k_mac = _derivar_recuperacion(frase, sal)
    esperado = hmac.new(k_mac, _MAGIA_RECUPERACION + sal + cifrado, hashlib.sha256).digest()
    if not hmac.compare_digest(esperado, mac):
        raise ValueError("Frase de paso incorrecta o archivo manipulado.")
    return _xor_flujo(cifrado, k_cif)


def importar_clave_recuperacion(frase, ruta_archivo, sobrescribir=False):
    """Instala la clave de recuperación como hmac.key.enc protegido con DPAPI en este equipo/usuario."""
    global _hmac_key
    clave = leer_clave_recuperacion(frase, ruta_archivo)
    if os.path.exists(ARCHIVO_CLAVE_HMAC):
        if not sobrescribir:
            raise ValueError("Ya existe una clave de sellado en este equipo. Confirme explícitamente que desea sustituirla.")
        copia = ARCHIVO_CLAVE_HMAC + ".previa_" + datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        shutil.copy2(ARCHIVO_CLAVE_HMAC, copia)
        log.warning("Clave de sellado sustituida por la clave de recuperación; copia previa en %s", copia)
    _escribir_clave_hmac(clave)
    _hmac_key = clave
    return True


def listar_sellos_backup(carpeta):
    """Identificadores (YYYYMMDD_HHMMSS) de las copias cifradas presentes en la carpeta, la más reciente primero."""
    sellos = set()
    for nombre in os.listdir(carpeta):
        m = RE_BACKUP.match(nombre)
        if m and nombre.endswith(".enc"):
            sellos.add(f"{m.group(1)}_{m.group(2)}")
    return sorted(sellos, reverse=True)


def restaurar_copia(carpeta_origen, sello, carpeta_destino):
    """Descifra y verifica una copia completa en una carpeta VACÍA. No toca los archivos en uso."""
    if not re.fullmatch(r"\d{8}_\d{6}", sello or ""):
        raise ValueError("Identificador de copia no válido.")
    os.makedirs(carpeta_destino, exist_ok=True)
    if os.listdir(carpeta_destino):
        raise ValueError("La carpeta de destino debe estar vacía: no se sobrescribe nada.")
    prefijo = f"backup_{sello}_"
    candidatos = [n for n in sorted(os.listdir(carpeta_origen)) if n.startswith(prefijo) and n.endswith(".enc")]
    if not candidatos:
        raise ValueError("No hay archivos de esa copia en la carpeta indicada.")
    restaurados = []
    for nombre in candidatos:
        base = nombre[len(prefijo):-4]
        if not base or base != os.path.basename(base) or base == os.path.basename(ARCHIVO_CLAVE_HMAC):
            continue   # se ignora el hmac.key.enc de copias antiguas (no recuperable: ligado a DPAPI)
        _descifrar_fichero_backup(os.path.join(carpeta_origen, nombre), os.path.join(carpeta_destino, base))
        restaurados.append(base)
    for base in restaurados:
        if base.endswith(".db"):
            with closing(sqlite3.connect(os.path.join(carpeta_destino, base))) as c:
                if c.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise OSError(f"La base de datos restaurada ({base}) no supera la verificación de integridad.")
    return restaurados


def rotar_backups(carpeta):
    """Conserva todo 7 días, uno al día hasta 90 días y uno al mes después. Solo toca archivos 'backup_*'."""
    try:
        ahora = datetime.datetime.now()
        grupos = {}
        for nombre in os.listdir(carpeta):
            m = RE_BACKUP.match(nombre)
            if m:
                grupos.setdefault(m.group(1) + m.group(2), []).append(os.path.join(carpeta, nombre))
        conservar, por_dia, por_mes = set(), set(), set()
        for sello in sorted(grupos, reverse=True):  # FIX: Conservar la copia mas reciente
            try:
                edad = (ahora - datetime.datetime.strptime(sello, "%Y%m%d%H%M%S")).days
            except ValueError:
                conservar.add(sello)
                continue
            if edad <= 7:
                conservar.add(sello)
            elif edad <= 90:
                if sello[:8] not in por_dia:
                    por_dia.add(sello[:8])
                    conservar.add(sello)
            elif sello[:6] not in por_mes:
                por_mes.add(sello[:6])
                conservar.add(sello)
        for sello, ficheros in grupos.items():
            if sello not in conservar:
                for ruta in ficheros:
                    os.remove(ruta)
    except OSError as e:
        log.warning("Rotación de backups: %s", e)


def realizar_copia_seguridad(silencioso=False):
    global _aviso_ext_mostrado
    sello = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    destinos = [(CARPETA_BACKUP, False)]
    ext = (config.get("carpeta_backup_externa") or "").strip()
    ext_ok = False
    if ext:
        if os.path.isdir(ext):
            destinos.append((os.path.join(ext, "BACKUP_FICHAJES"), True))
            ext_ok = True
        else:
            log.warning("Carpeta de copia externa no disponible: %s", ext)
            if not _aviso_ext_mostrado:
                _aviso_ext_mostrado = True
                try:
                    messagebox.showwarning(
                        "Copia externa no disponible",
                        f"No se encuentra la carpeta de copia externa:\n{ext}\n\n"
                        "Las copias se guardan solo en este equipo hasta que vuelva a estar disponible.")
                except tk.TclError:
                    pass
    copiados = 0
    errores = []
    try:
        for carpeta, es_externa in destinos:
            try:
                os.makedirs(carpeta, exist_ok=True)
                if os.path.exists(ARCHIVO_BD):
                    # Se almacena cifrado en reposo (.enc)
                    _copiar_bd_segura(ARCHIVO_BD, os.path.join(carpeta, f"backup_{sello}_registro_horario.db.enc"))
                    copiados += 1
                archivos = [ARCHIVO_EMPLEADOS, ARCHIVO_CONFIG, ARCHIVO_VERSION, ARCHIVO_SEGURIDAD, ARCHIVO_ANCLA]
                # La clave de sellado NO se copia aquí: cifrada con su propia clave y ligada a DPAPI no sería
                # recuperable. Se exporta aparte con una frase de paso (panel de administración).
                for ruta in archivos:
                    if os.path.exists(ruta):
                        nombre_final = f"backup_{sello}_{os.path.basename(ruta)}.enc"
                        _cifrar_fichero_backup(ruta, os.path.join(carpeta, nombre_final))
                        copiados += 1
                rotar_backups(carpeta)
            except OSError as e:
                errores.append(f"{carpeta}: {e}")
                log.error("Error de copia cifrada en %s: %s", carpeta, e)
    except Exception as e:  # nunca romper el programa por una copia
        errores.append(str(e))
        log.exception("Error en la copia de seguridad cifrada")

    gmail_lanzado = False
    gmail_dest_info = ""
    if copiados > 0:
        gmail_lanzado, gmail_dest_info = _disparar_backup_gmail_async(sello, forzar=(not silencioso))

    if not silencioso:
        registrar_auditoria("Sistema/Admin", "BACKUP", f"Copia de seguridad realizada (sello: {sello})")
        if errores:
            messagebox.showerror("Error en Copia de Seguridad", "Se produjeron errores:\n\n" + "\n".join(errores))
        else:
            aviso = "" if (ext_ok or gmail_lanzado) else (
                "\n\nAVISO: no hay copia EXTERNA configurada. Una copia en el mismo equipo no protege ante un "
                "fallo del disco. Configure una carpeta externa (USB, red o nube sincronizada) o el envío por Gmail.")
            if ext_ok and not os.path.exists(os.path.join(ext, "BACKUP_FICHAJES", NOMBRE_CLAVE_RECUPERACION)):
                aviso += ("\n\nAVISO: falta la CLAVE DE RECUPERACIÓN en la copia externa. Sin ella las copias no "
                          "se podrán descifrar si se pierde este equipo. Expórtela desde el panel de administración.")
            info_gmail = f"\nEnvío por Gmail: en curso hacia {gmail_dest_info}" if gmail_lanzado else ""
            messagebox.showinfo(
                "Copia de Seguridad Cifrada Completada",
                f"Respaldo cifrado verificado correctamente.\n\nDirectorio: {os.path.abspath(CARPETA_BACKUP)}\n"
                f"Identificador: {sello}\nArchivos cifrados y respaldados: {copiados}{info_gmail}{aviso}")
    return not errores


# ==============================================================================
# 16a. ENVÍO DE COPIAS DE SEGURIDAD CIFRADAS POR GMAIL (SEPARADO POR EMPRESA)
# ==============================================================================
_GMAIL_MAGIA = b"ACEG1\n"
_GMAIL_MAX_ZIP_BYTES = 18 * 1024 * 1024  # ~24 MB tras codificación base64 (límite Gmail: 25 MB)
_gmail_envio_lock = threading.Lock()


def _guardar_pass_gmail(clave_app):
    """Guarda la contraseña de aplicación de Gmail cifrada con DPAPI en DIR_SEGURIDAD."""
    limpia = re.sub(r"\s+", "", str(clave_app or ""))
    if not limpia:
        raise ValueError("La contraseña de aplicación de Gmail no puede estar vacía.")
    raw = limpia.encode("utf-8")
    cifrado = _dpapi_proteger(raw)
    if _dpapi_desproteger(cifrado) != raw:
        raise ErrorSistema("La verificación de ida y vuelta de DPAPI falló al guardar la clave de Gmail.")
    os.makedirs(DIR_SEGURIDAD, exist_ok=True)
    tmp = ARCHIVO_GMAIL_PASS + ".tmp"
    with open(tmp, "wb") as f:
        f.write(_GMAIL_MAGIA + cifrado)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ARCHIVO_GMAIL_PASS)


def _leer_pass_gmail():
    if not os.path.exists(ARCHIVO_GMAIL_PASS):
        return ""
    with open(ARCHIVO_GMAIL_PASS, "rb") as f:
        cont = f.read()
    if not cont.startswith(_GMAIL_MAGIA):
        raise ErrorSistema("El archivo de contraseña de Gmail (gmail_backup.key.enc) tiene un formato no reconocido.")
    return _dpapi_desproteger(cont[len(_GMAIL_MAGIA):]).decode("utf-8")


def _tiene_pass_gmail():
    return os.path.exists(ARCHIVO_GMAIL_PASS)


def _empresa_para_backup():
    """Devuelve (codigo_empresa, nombre_empresa) que identifica este backup."""
    cod = EMPRESA_BASE if (CLAVE_ID_CLOUD and not ES_MODO_JEFE) else (empresa_activa() or EMPRESA_BASE)
    nom = nombre_empresa(cod)
    return str(cod), str(nom)


def _destino_gmail_empresa(destino, cod_emp, usar_plus=True):
    """Si el destino es Gmail y usar_plus=True, añade +emp<COD> (ej. copias+emp002@gmail.com)
    para que todas las empresas puedan usar la misma cuenta Gmail y filtrarse automáticamente."""
    dest = (destino or "").strip()
    if not dest or "@" not in dest or not usar_plus:
        return dest
    usuario, dominio = dest.split("@", 1)
    if dominio.strip().lower() not in ("gmail.com", "googlemail.com"):
        return dest
    base_usuario = usuario.split("+", 1)[0].strip()
    cod_limpio = re.sub(r"[^A-Za-z0-9]", "", str(cod_emp or "001")).lower() or "001"
    return f"{base_usuario}+emp{cod_limpio}@{dominio.strip()}"


def _empaquetar_backup_zip(carpeta_origen, sello, cod_emp, nom_emp):
    """Empaqueta los archivos .enc de un sello concreto en un único ZIP temporal identificado por empresa."""
    prefijo = f"backup_{sello}_"
    ficheros = [
        n for n in sorted(os.listdir(carpeta_origen))
        if n.startswith(prefijo) and n.endswith(".enc")
    ]
    if not ficheros:
        raise FileNotFoundError(f"No se encontraron archivos cifrados (.enc) para el sello {sello}.")
    cod_slug = re.sub(r"[^A-Za-z0-9_-]", "", str(cod_emp or "001")) or "001"
    nom_slug = re.sub(r"[^A-Za-z0-9_-]", "_", str(nom_emp or "ACE")).strip("_")[:24] or "ACE"
    nombre_zip = f"BACKUP_ACE_EMP{cod_slug}_{nom_slug}_{sello}.zip"
    ruta_zip = os.path.join(tempfile.gettempdir(), f"{secrets.token_hex(4)}_{nombre_zip}")
    with zipfile.ZipFile(ruta_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for n in ficheros:
            zf.write(os.path.join(carpeta_origen, n), arcname=n)
    return ruta_zip, nombre_zip, ficheros, os.path.getsize(ruta_zip)


def enviar_backup_gmail(sello, carpeta_origen=None, remitente=None, clave_app=None,
                        destino=None, usar_plus=None, marcar_enviado=True):
    """Envía por SMTP SSL de Gmail el ZIP cifrado del sello indicado, etiquetado por empresa."""
    carpeta = carpeta_origen or CARPETA_BACKUP
    rem = (remitente if remitente is not None else config.get("backup_gmail_remitente", "")).strip()
    dest_base = (destino if destino is not None else config.get("backup_gmail_destino", "")).strip() or rem
    plus = bool(config.get("backup_gmail_etiqueta_plus", True) if usar_plus is None else usar_plus)
    pwd = re.sub(r"\s+", "", clave_app) if clave_app is not None else _leer_pass_gmail()

    if not rem or "@" not in rem:
        raise ValueError("Configure una cuenta Gmail remitente válida.")
    if not dest_base or "@" not in dest_base:
        raise ValueError("Configure un correo de destino válido.")
    if not pwd:
        raise ValueError("Falta la contraseña de aplicación de Gmail.")

    cod_emp, nom_emp = _empresa_para_backup()
    dest_final = _destino_gmail_empresa(dest_base, cod_emp, plus)
    pc_nombre = socket.gethostname()

    ruta_zip, nombre_zip, ficheros, tam_zip = _empaquetar_backup_zip(carpeta, sello, cod_emp, nom_emp)
    try:
        if tam_zip > _GMAIL_MAX_ZIP_BYTES:
            raise ValueError(
                f"El archivo de copia ({tam_zip / (1024 * 1024):.1f} MB) supera el límite seguro de Gmail (18 MB)."
            )
        msg = EmailMessage()
        msg["From"] = rem
        msg["To"] = dest_final
        msg["Subject"] = f"[ACE-BACKUP][EMP-{cod_emp}][{nom_emp}] Copia cifrada {sello} (PC: {pc_nombre})"
        msg["X-ACE-Empresa"] = cod_emp
        msg["X-ACE-Equipo"] = pc_nombre
        cuerpo_txt = (
            f"Copia de seguridad cifrada (AES-256-GCM) de Control Horario ACE.\n\n"
            f"Empresa: {cod_emp} - {nom_emp}\n"
            f"Equipo: {pc_nombre}\n"
            f"Identificador (sello): {sello}\n"
            f"Versión: {VERSION}\n"
            f"Tamaño del ZIP: {tam_zip / 1024:.1f} KB\n"
            f"Archivos cifrados incluidos ({len(ficheros)}):\n"
            + "\n".join(f"  - {f}" for f in ficheros)
            + "\n\nNOTA: Los archivos adjuntos están cifrados con AES-256-GCM. Para restaurarlos en otro equipo "
              "necesitará también el archivo clave_recuperacion.ace y su frase de paso."
        )
        msg.set_content(cuerpo_txt)
        with open(ruta_zip, "rb") as fz:
            msg.add_attachment(fz.read(), maintype="application", subtype="zip", filename=nombre_zip)

        ctx = ssl.create_default_context()
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=25, context=ctx) as smtp:
            smtp.login(rem, pwd)
            smtp.send_message(msg)

        if marcar_enviado:
            config["backup_gmail_ultimo_dia"] = datetime.date.today().isoformat()
            guardar_configuracion()
        log.info("Backup cifrado (%s) enviado por Gmail a %s [%s - %s]", sello, dest_final, cod_emp, nom_emp)
        return dest_final
    finally:
        try:
            if os.path.exists(ruta_zip):
                os.remove(ruta_zip)
        except OSError:
            pass


def _disparar_backup_gmail_async(sello, forzar=False):
    """Lanza el envío del backup por Gmail en un hilo secundario según la frecuencia configurada."""
    if not config.get("backup_gmail_activo", False):
        return False, ""
    rem = (config.get("backup_gmail_remitente") or "").strip()
    if not rem or not _tiene_pass_gmail():
        return False, ""
    hoy_iso = datetime.date.today().isoformat()
    frec = (config.get("backup_gmail_frecuencia") or "DIARIO").upper()
    if not forzar and frec == "DIARIO" and config.get("backup_gmail_ultimo_dia") == hoy_iso:
        return False, ""
    cod_emp, _ = _empresa_para_backup()
    dest_base = (config.get("backup_gmail_destino") or "").strip() or rem
    dest_prev = _destino_gmail_empresa(dest_base, cod_emp, bool(config.get("backup_gmail_etiqueta_plus", True)))

    def _trabajo():
        if not _gmail_envio_lock.acquire(blocking=False):
            return
        try:
            enviar_backup_gmail(sello, marcar_enviado=True)
        except Exception as e:
            log.warning("No se pudo enviar la copia de seguridad por Gmail: %s", e)
        finally:
            _gmail_envio_lock.release()

    threading.Thread(target=_trabajo, daemon=True).start()
    return True, dest_prev




# ==============================================================================
# 16b. CONTROL DE LICENCIAS HW2 (Ed25519 + UUID SMBIOS + DEGRADACIÓN 3 ETAPAS)
# ==============================================================================
_licencia_cache = {"res": None, "ts": 0.0}
_REG_PATH_LICENCIA = r"Software\ControlHorarioACE"

_UUIDS_INVALIDOS = {
    "00000000-0000-0000-0000-000000000000",
    "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
    "03000200-0400-0500-0006-000700080009",
    "12345678-1234-5678-1234-567812345678",
}


def _invalidar_cache_licencia():
    _licencia_cache["res"] = None
    _licencia_cache["ts"] = 0.0


def _leer_uuid_smbios_windows():
    """Lee el UUID real de SMBIOS (Tabla Tipo 1) vía Win32 GetSystemFirmwareTable sin usar wmic."""
    if sys.platform != "win32":
        return "", "No Windows"
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetSystemFirmwareTable.argtypes = [wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        kernel32.GetSystemFirmwareTable.restype = wintypes.DWORD
        # Firma 'RSMB' = 0x52534D42 en little-endian
        sig = 0x52534D42
        tam = kernel32.GetSystemFirmwareTable(sig, 0, None, 0)
        if tam <= 8:
            return "", f"GetSystemFirmwareTable sin datos (tam={tam})"
        buf = ctypes.create_string_buffer(tam)
        leidos = kernel32.GetSystemFirmwareTable(sig, 0, buf, tam)
        if leidos <= 8:
            return "", "Lectura SMBIOS incompleta"
        raw = buf.raw
        # Cabecera RawSMBIOSData: Used20CallingMethod(1), Major(1), Minor(1), DmiRevision(1), Length(4)
        tabla = raw[8:]
        idx = 0
        n = len(tabla)
        while idx + 4 <= n:
            tipo = tabla[idx]
            longitud = tabla[idx + 1]
            if longitud < 4 or idx + longitud > n:
                break
            if tipo == 1 and longitud >= 25:
                u = tabla[idx + 8: idx + 24]
                # RFC 4122 / SMBIOS 2.6+: primeros 3 campos en little-endian
                d1 = int.from_bytes(u[0:4], "little")
                d2 = int.from_bytes(u[4:6], "little")
                d3 = int.from_bytes(u[6:8], "little")
                d4 = u[8:10].hex().upper()
                d5 = u[10:16].hex().upper()
                uuid_str = f"{d1:08X}-{d2:04X}-{d3:04X}-{d4}-{d5}"
                hex_puro = uuid_str.replace("-", "")
                if uuid_str in _UUIDS_INVALIDOS or len(set(hex_puro)) == 1:
                    return "", f"UUID SMBIOS nulo o genérico descartado ({uuid_str})"
                return uuid_str, "OK"
            # Avanzar hasta el doble byte nulo que cierra la sección de cadenas
            fin_str = idx + longitud
            while fin_str + 1 < n and not (tabla[fin_str] == 0 and tabla[fin_str + 1] == 0):
                fin_str += 1
            idx = fin_str + 2
        return "", "Tabla SMBIOS Tipo 1 no encontrada"
    except Exception as e:
        return "", f"Error leyendo SMBIOS: {e}"


def diagnosticar_hardware():
    """Devuelve (tupla_4_segmentos, dict_diagnostico).
    Segmentos HW2: (seg_uuid, seg_guid, seg_bios_o_cpu, seg_vol)."""
    seg_uuid = "000000"
    seg_guid = "000000"
    seg_bios = "000000"
    seg_vol = "000000"
    diag = {
        "uuid_ok": False,
        "uuid_detalle": "No disponible",
        "guid_ok": False,
        "bios_fuente": "No disponible",
        "vol_ok": False,
    }

    # 1. UUID SMBIOS (obligatorio en HW2)
    uuid_val, uuid_msg = _leer_uuid_smbios_windows()
    if uuid_val:
        seg_uuid = hashlib.sha256(f"ACE_UUID:{uuid_val}".encode("utf-8")).hexdigest()[:6].upper()
        diag["uuid_ok"] = True
        diag["uuid_detalle"] = "SMBIOS UUID válido"
    else:
        diag["uuid_detalle"] = uuid_msg

    # 2. MachineGuid del Registro de Windows
    if winreg is not None:
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography") as k:
                guid, _ = winreg.QueryValueEx(k, "MachineGuid")
                if guid and str(guid).strip():
                    seg_guid = hashlib.sha256(f"ACE_GUID:{str(guid).strip()}".encode("utf-8")).hexdigest()[:6].upper()
                    diag["guid_ok"] = True
        except OSError:
            pass

        # 3. Placa base / BIOS, con respaldo de CPU si la placa no expone datos
        placa_ok = False
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\BIOS") as k:
                try:
                    fab, _ = winreg.QueryValueEx(k, "BaseBoardManufacturer")
                except OSError:
                    fab = ""
                try:
                    prod, _ = winreg.QueryValueEx(k, "BaseBoardProduct")
                except OSError:
                    prod = ""
                combinado = f"{str(fab).strip()}:{str(prod).strip()}"
                if combinado != ":":
                    seg_bios = hashlib.sha256(f"ACE_BIOS:{combinado}".encode("utf-8")).hexdigest()[:6].upper()
                    diag["bios_fuente"] = "Placa base / BIOS"
                    placa_ok = True
        except OSError:
            pass

        if not placa_ok:
            try:
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
                    try:
                        cpu_nom, _ = winreg.QueryValueEx(k, "ProcessorNameString")
                    except OSError:
                        cpu_nom = ""
                    try:
                        cpu_id, _ = winreg.QueryValueEx(k, "Identifier")
                    except OSError:
                        cpu_id = ""
                    cpu_comb = f"{str(cpu_nom).strip()}:{str(cpu_id).strip()}"
                    if cpu_comb != ":":
                        seg_bios = hashlib.sha256(f"ACE_CPU:{cpu_comb}".encode("utf-8")).hexdigest()[:6].upper()
                        diag["bios_fuente"] = "Procesador (respaldo)"
            except OSError:
                pass

    # 4. Número de serie del volumen C:\
    if sys.platform == "win32":
        try:
            vol_serial = ctypes.c_ulong(0)
            ok = ctypes.windll.kernel32.GetVolumeInformationW(
                "C:\\", None, 0, ctypes.byref(vol_serial), None, None, None, 0
            )
            if ok and vol_serial.value:
                seg_vol = hashlib.sha256(f"ACE_VOL:{vol_serial.value}".encode("utf-8")).hexdigest()[:6].upper()
                diag["vol_ok"] = True
        except Exception:
            pass

    return (seg_uuid, seg_guid, seg_bios, seg_vol), diag


def obtener_huella_hardware_segmentos():
    """Devuelve (seg_uuid, seg_guid, seg_bios_o_cpu, seg_vol)."""
    segs, _ = diagnosticar_hardware()
    return segs


def codigo_solicitud_equipo():
    """Devuelve el código HW2 de 4 bloques: UUUUUU-GGGGGG-BBBBBB-VVVVVV."""
    u, g, b, v = obtener_huella_hardware_segmentos()
    return f"{u}-{g}-{b}-{v}"


def _validar_huella_licencia(hw_licencia):
    """Valida HW2 (24 hex: UUID obligatorio + >=1 de los otros 3) o HW1 (18 hex: >=2 de 3).
    Devuelve (ok, hw_ver_str, mensaje_diagnostico)."""
    limpio = re.sub(r"[^0-9A-Fa-f]", "", (hw_licencia or "")).upper()
    segs_act, diag = diagnosticar_hardware()
    u_act, g_act, b_act, v_act = segs_act

    if len(limpio) == 24:
        u_lic, g_lic, b_lic, v_lic = limpio[:6], limpio[6:12], limpio[12:18], limpio[18:24]
        if u_act == "000000":
            cod_hw1_respaldo = f"{g_act}-{b_act}-{v_act}"
            return False, "HW2", (
                "No se pudo leer un UUID SMBIOS válido en este equipo "
                f"({diag['uuid_detalle']}).\n"
                f"Diagnóstico HW2: UUID={u_act} | GUID={g_act} | Placa/CPU={b_act} ({diag['bios_fuente']}) | Vol={v_act}.\n"
                "Habilite el UUID en BIOS/UEFI o solicite al proveedor una licencia de respaldo HW1 con el código:\n"
                f"Código respaldo HW1: {cod_hw1_respaldo}"
            )
        if u_lic == "000000" or u_lic != u_act:
            return False, "HW2", (
                "Esta licencia pertenece a otro equipo (el UUID de placa base/SMBIOS no coincide).\n"
                f"Código de este equipo: {codigo_solicitud_equipo()}"
            )
        secundarios = sum(
            1 for a, b in ((g_lic, g_act), (b_lic, b_act), (v_lic, v_act))
            if a != "000000" and a == b
        )
        if secundarios < 1:
            return False, "HW2", (
                "Aunque el UUID coincide, han cambiado todos los identificadores secundarios del sistema.\n"
                f"Código de este equipo: {codigo_solicitud_equipo()}"
            )
        return True, "HW2", ""

    if len(limpio) == 18:
        # Compatibilidad retroactiva con licencias HW1
        g_lic, b_lic, v_lic = limpio[:6], limpio[6:12], limpio[12:18]
        aciertos = sum(
            1 for a, b in ((g_lic, g_act), (b_lic, b_act), (v_lic, v_act))
            if a != "000000" and a == b
        )
        if aciertos >= 2:
            return True, "HW1", "Licencia HW1 heredada válida (se recomienda solicitar reemisión en formato HW2)."
        return False, "HW1", (
            "Esta licencia HW1 no corresponde a este equipo.\n"
            f"Código HW2 de este equipo: {codigo_solicitud_equipo()}"
        )

    return False, "DESCONOCIDO", "Código de hardware en la licencia con longitud no reconocida."


def _suelo_temporal_registros():
    """Devuelve el mayor timestamp_utc guardado en la tabla registros (cadena sellada inalterable)."""
    try:
        with closing(abrir_bd()) as conn:
            row = conn.execute("SELECT MAX(timestamp_utc) FROM registros WHERE timestamp_utc != ''").fetchone()
            if row and row[0]:
                return datetime.datetime.fromisoformat(row[0]).timestamp()
    except Exception:
        pass
    return 0.0


def _hora_fiable_licencia():
    """Devuelve (timestamp_epoch, es_ntp_reciente)."""
    ahora = time.time()
    offset = ntp_cache.get("offset")
    ts_ntp = ntp_cache.get("ts", 0.0)
    if offset is not None and (ahora - ts_ntp) < 1800:
        return ahora + float(offset), True
    return ahora, False


def verificar_token_licencia(token_str):
    """Valida firma Ed25519, huella HW2/HW1 y fecha de caducidad (con suelo en registros).
    Devuelve (ok, payload_o_None, error_txt, es_expirada)."""
    if not _CRYPTO_ED25519_OK:
        return False, None, "Falta la librería 'cryptography' en Python (instale con: pip install cryptography).", False
    if len(CLAVE_PUBLICA_ED25519_HEX) != 64 or not re.fullmatch(r"[0-9a-fA-F]{64}", CLAVE_PUBLICA_ED25519_HEX):
        return False, None, "Compilación sin clave pública Ed25519 configurada (CLAVE_PUBLICA_ED25519_HEX).", False
    token = (token_str or "").strip()
    if not token.startswith("ACELIC1."):
        return False, None, "Formato de clave no válido (debe comenzar por ACELIC1.).", False
    try:
        b64_env = token[len("ACELIC1."):]
        env = json.loads(base64.urlsafe_b64decode(b64_env.encode("ascii")).decode("utf-8"))
        raw_bytes = base64.urlsafe_b64decode(env["data"].encode("ascii"))
        sig_bytes = base64.urlsafe_b64decode(env["sig"].encode("ascii"))
        pub_key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(CLAVE_PUBLICA_ED25519_HEX))
        pub_key.verify(sig_bytes, raw_bytes)
        payload = json.loads(raw_bytes.decode("utf-8"))
    except Exception:
        return False, None, "La firma criptográfica de la licencia no es válida o está dañada.", False

    if payload.get("app") != "ControlHorarioACE":
        return False, None, "La licencia pertenece a otra aplicación.", False

    revocada, motivo_rev = _comprobar_en_crl(token, payload.get("hw_code", ""))
    if revocada:
        return False, payload, f"Licencia revocada por el proveedor: {motivo_rev}", False

    ok_hw, hw_ver, msg_hw = _validar_huella_licencia(payload.get("hw_code", ""))
    if not ok_hw:
        return False, payload, msg_hw, False
    payload["_hw_ver_efectiva"] = hw_ver
    payload["_hw_aviso"] = msg_hw

    tipo = payload.get("tipo", "PERPETUA")
    expira = (payload.get("expira") or "").strip()
    if tipo in ("SUSCRIPCION", "CORTESIA") and expira:
        try:
            fecha_exp = datetime.date.fromisoformat(expira)
            ts_actual, es_ntp_v = _hora_fiable_licencia()
            suelo_reg_b = _suelo_temporal_registros()
            suelo_reg = min(suelo_reg_b, ts_actual) if es_ntp_v else suelo_reg_b
            ts_efectivo = max(ts_actual, suelo_reg)
            hoy_fiable = datetime.datetime.fromtimestamp(ts_efectivo, tz=datetime.timezone.utc).date()
            if hoy_fiable > fecha_exp:
                return False, payload, f"La licencia ({tipo}) expiró el {fecha_exp:%d/%m/%Y}.", True
        except ValueError:
            return False, payload, "Fecha de expiración de licencia mal formada.", False

    return True, payload, "", False


def instalar_licencia_desde_texto(token_str):
    """Valida e instala la licencia en DIR_SEGURIDAD sin tocar datos de empleados ni fichajes."""
    ok, payload, err, _ = verificar_token_licencia(token_str)
    if not ok:
        raise ErrorFichaje(err)
    tmp = ARCHIVO_LICENCIA + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(token_str.strip() + "\n")
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ARCHIVO_LICENCIA)
    _invalidar_cache_licencia()
    registrar_auditoria(
        "Admin", "LICENCIA",
        f"Licencia activada para: {payload.get('titular', '')} ({payload.get('tipo', '')}, {payload.get('_hw_ver_efectiva', 'HW2')})"
    )
    log.info("Licencia activada correctamente para %s", payload.get("titular", ""))
    return payload


def _firmar_registro_trial(datos_dict):
    canon = json.dumps(datos_dict, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return sellar("TRIAL_V2|" + canon)


def _escribir_marcas_persistentes_init(inicio_ts, dias_concedidos):
    """Graba marcas persistentes de inicialización para detectar el borrado simultáneo de los 3 almacenes."""
    utc_str = a_utc_iso(ahora_local())
    marca = {
        "inicio": round(float(inicio_ts), 3),
        "dias": int(dias_concedidos),
        "hw": codigo_solicitud_equipo(),
    }
    firma = _firmar_registro_trial(marca)
    blob_json = json.dumps({"datos": marca, "firma": firma}, sort_keys=True, separators=(",", ":")).encode("utf-8")

    # 1. Archivo protegido con DPAPI (o firmado en entornos sin Win32) en DIR_SEGURIDAD
    try:
        if sys.platform == "win32":
            protegido = b"ACEL1\n" + _dpapi_proteger(blob_json)
        else:
            protegido = b"ACEL0\n" + blob_json
        tmp = ARCHIVO_ANCLA_LICENCIA + ".tmp"
        with open(tmp, "wb") as f:
            f.write(protegido)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, ARCHIVO_ANCLA_LICENCIA)
    except Exception as e:
        log.warning("No se pudo escribir lic_anchor.dat: %s", e)

    # 2. Registro de Windows HKCU
    if winreg is not None and sys.platform == "win32":
        try:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, _REG_PATH_LICENCIA) as k:
                winreg.SetValueEx(k, "InstallMark", 0, winreg.REG_SZ, blob_json.decode("utf-8"))
        except OSError:
            pass

    # 3. Línea de ancla tipo 'L' en ancla_local.log (soportada por _comprobar_anclas)
    anotar_ancla("L", "INIT", utc_str, firma)

    # 4. Registro en auditoria_accesos de SQLite
    registrar_auditoria("Sistema", "LICENCIA_TRIAL_INIT", f"Inicio periodo evaluación ({dias_concedidos}d): {firma[:16]}")


def _existe_marca_previa_trial():
    """Devuelve True si existe cualquiera de las 4 marcas persistentes de inicialización previa."""
    # 1. lic_anchor.dat
    try:
        if os.path.exists(ARCHIVO_ANCLA_LICENCIA):
            with open(ARCHIVO_ANCLA_LICENCIA, "rb") as f:
                raw = f.read()
            if raw.startswith(b"ACEL1\n") and sys.platform == "win32":
                dec = _dpapi_desproteger(raw[6:])
                bloque = json.loads(dec.decode("utf-8"))
            elif raw.startswith(b"ACEL0\n"):
                bloque = json.loads(raw[6:].decode("utf-8"))
            else:
                return True  # archivo alterado presente
            if isinstance(bloque, dict) and "firma" in bloque:
                return True
    except Exception:
        if os.path.exists(ARCHIVO_ANCLA_LICENCIA):
            return True

    # 2. Registro HKCU
    if winreg is not None and sys.platform == "win32":
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _REG_PATH_LICENCIA) as k:
                val, _ = winreg.QueryValueEx(k, "InstallMark")
                if val:
                    return True
        except OSError:
            pass

    # 3. Línea tipo 'L' en ancla_local.log
    try:
        if os.path.exists(ARCHIVO_ANCLA):
            with open(ARCHIVO_ANCLA, "r", encoding="utf-8") as f:
                for linea in f:
                    if linea.startswith("L|INIT|"):
                        return True
    except OSError:
        pass

    # 4. Entrada LICENCIA_TRIAL_INIT en auditoria_accesos
    try:
        with closing(abrir_bd()) as conn:
            row = conn.execute(
                "SELECT 1 FROM auditoria_accesos WHERE accion = 'LICENCIA_TRIAL_INIT' LIMIT 1"
            ).fetchone()
            if row is not None:
                return True
    except Exception:
        pass

    return False


def _leer_almacenes_trial():
    """Lee los 3 almacenes triangulados (SQLite, seguridad.json, lic_state.dat). Devuelve (validos, total_presentes)."""
    validos = {}
    presentes = 0

    # Almacén 1: SQLite estado_licencia
    try:
        with closing(abrir_bd()) as conn:
            row = conn.execute("SELECT datos_json, firma_hmac FROM estado_licencia WHERE clave = 'trial_v2'").fetchone()
            if row:
                presentes += 1
                d = json.loads(row[0])
                if hmac.compare_digest(_firmar_registro_trial(d), row[1]):
                    validos["sqlite"] = d
    except Exception:
        pass

    # Almacén 2: seguridad.json (sin tocar la clave 'admin')
    try:
        seg = leer_seguridad()
        if "licencia_trial" in seg and isinstance(seg["licencia_trial"], dict):
            presentes += 1
            bloque = seg["licencia_trial"]
            d = bloque.get("datos", {})
            firma = bloque.get("firma", "")
            if isinstance(d, dict) and hmac.compare_digest(_firmar_registro_trial(d), firma):
                validos["seguridad"] = d
    except Exception:
        pass

    # Almacén 3: Archivo local en DIR_SEGURIDAD
    try:
        if os.path.exists(ARCHIVO_ESTADO_TRIAL):
            presentes += 1
            with open(ARCHIVO_ESTADO_TRIAL, "r", encoding="utf-8") as f:
                bloque = json.load(f)
            d = bloque.get("datos", {})
            firma = bloque.get("firma", "")
            if isinstance(d, dict) and hmac.compare_digest(_firmar_registro_trial(d), firma):
                validos["archivo"] = d
    except Exception:
        pass

    return validos, presentes


def _escribir_almacenes_trial(datos_dict):
    """Persiste el estado del trial firmado con HMAC-DPAPI en los 3 almacenes simultáneamente."""
    firma = _firmar_registro_trial(datos_dict)
    utc_str = a_utc_iso(ahora_local())

    # 1. SQLite
    with closing(abrir_bd()) as conn:
        conn.execute(SQL_CREAR_ESTADO_LICENCIA)
        conn.execute(
            """
            INSERT INTO estado_licencia (clave, datos_json, firma_hmac, actualizado_utc)
            VALUES ('trial_v2', ?, ?, ?)
            ON CONFLICT(clave) DO UPDATE SET
                datos_json = excluded.datos_json,
                firma_hmac = excluded.firma_hmac,
                actualizado_utc = excluded.actualizado_utc
            """,
            (json.dumps(datos_dict, sort_keys=True, separators=(",", ":"), ensure_ascii=False), firma, utc_str)
        )
        conn.commit()

    # 2. seguridad.json (preservando 'admin' y cualquier otro campo existente)
    seg = leer_seguridad()
    seg["licencia_trial"] = {"datos": datos_dict, "firma": firma}
    escribir_json_atomico(ARCHIVO_SEGURIDAD, seg)

    # 3. lic_state.dat en DIR_SEGURIDAD
    escribir_json_atomico(ARCHIVO_ESTADO_TRIAL, {"datos": datos_dict, "firma": firma})


def _instalacion_con_datos_previos():
    """Detecta si el cliente ya venía usando versiones anteriores de ACE (para darle 15 días de cortesía)."""
    try:
        with closing(abrir_bd()) as conn:
            n_reg = conn.execute("SELECT COUNT(*) FROM registros").fetchone()[0]
            if n_reg > 0:
                return True
    except Exception:
        pass
    if len(empleados_db) > 0:
        return True
    return False


def _actualizar_suelo_suscripcion(ts_efectivo):
    """Mantiene max_visto en estado_licencia también cuando hay una suscripción activa."""
    try:
        with closing(abrir_bd()) as conn:
            conn.execute(SQL_CREAR_ESTADO_LICENCIA)
            row = conn.execute("SELECT datos_json, firma_hmac FROM estado_licencia WHERE clave = 'sub_floor'").fetchone()
            prev_max = 0.0
            if row:
                d = json.loads(row[0])
                if hmac.compare_digest(_firmar_registro_trial(d), row[1]):
                    prev_max = float(d.get("max_visto", 0.0))
            nuevo_max = max(prev_max, ts_efectivo)
            if nuevo_max > prev_max + 60.0 or not row:
                datos = {"max_visto": round(nuevo_max, 3)}
                firma = _firmar_registro_trial(datos)
                conn.execute(
                    """
                    INSERT INTO estado_licencia (clave, datos_json, firma_hmac, actualizado_utc)
                    VALUES ('sub_floor', ?, ?, ?)
                    ON CONFLICT(clave) DO UPDATE SET
                        datos_json = excluded.datos_json,
                        firma_hmac = excluded.firma_hmac,
                        actualizado_utc = excluded.actualizado_utc
                    """,
                    (json.dumps(datos, separators=(",", ":")), firma, a_utc_iso(ahora_local()))
                )
                conn.commit()
            return nuevo_max
    except Exception:
        return ts_efectivo


def evaluar_licencia(forzar=False):
    """Evalúa licencia activa o degradación gradual en 3 etapas (PRUEBA -> GRACIA -> RESTRINGIDA).
    Nunca bloquea el fichaje diario ni la SALIDA automática."""
    ahora_mono = time.monotonic()
    if not forzar and _licencia_cache["res"] is not None and (ahora_mono - _licencia_cache["ts"]) < 15.0:
        return _licencia_cache["res"]

    ts_ahora, es_ntp = _hora_fiable_licencia()
    suelo_reg_bruto = _suelo_temporal_registros()
    suelo_reg = min(suelo_reg_bruto, ts_ahora) if es_ntp else suelo_reg_bruto

    # 1. Comprobar si hay archivo de licencia instalado
    if os.path.exists(ARCHIVO_LICENCIA):
        try:
            with open(ARCHIVO_LICENCIA, "r", encoding="utf-8") as f:
                token = f.read().strip()
            ok, payload, err, es_expirada = verificar_token_licencia(token)
            if ok:
                suelo_sub = _actualizar_suelo_suscripcion(max(ts_ahora, suelo_reg))
                # Volver a verificar expiración contra suelo_sub por si se atrasó el reloj
                tipo = payload.get("tipo", "PERPETUA")
                expira = (payload.get("expira") or "").strip()
                if tipo in ("SUSCRIPCION", "CORTESIA") and expira:
                    fecha_exp = datetime.date.fromisoformat(expira)
                    hoy_suelo = datetime.datetime.fromtimestamp(max(ts_ahora, suelo_sub), tz=datetime.timezone.utc).date()
                    if hoy_suelo > fecha_exp:
                        ok = False
                        es_expirada = True
                        err = f"La licencia ({tipo}) expiró el {fecha_exp:%d/%m/%Y}."

            if ok:
                tipo = payload.get("tipo", "PERPETUA")
                exp_txt = f" (válida hasta {payload['expira']})" if tipo in ("SUSCRIPCION", "CORTESIA") and payload.get("expira") else " (Perpetua)"
                nif_txt = f" | NIF: {payload['nif']}" if payload.get("nif") else ""
                max_e = int(payload.get("max_empleados") or 0)
                lim_txt = f" | Límite: {max_e} cód. activos" if max_e > 0 else ""
                res = {
                    "estado": "ACTIVA",
                    "etapa": 1,
                    "titular": payload.get("titular", ""),
                    "nif": payload.get("nif", ""),
                    "max_empleados": max_e,
                    "tipo": tipo,
                    "expira": payload.get("expira", ""),
                    "hw_ver": payload.get("_hw_ver_efectiva", "HW2"),
                    "hw_aviso": payload.get("_hw_aviso", ""),
                    "dias_restantes": None,
                    "reloj_atrasado": ts_ahora < suelo_reg - 120.0,
                    "mensaje": f"Licencia activa: {payload.get('titular', '')}{nif_txt}{exp_txt}{lim_txt}",
                }
                _licencia_cache.update({"res": res, "ts": ahora_mono})
                return res

            # Si una suscripción/cortesía expiró, aplicar Etapa 2 (15 días de gracia) -> Etapa 3 (RESTRINGIDA)
            if es_expirada and isinstance(payload, dict) and payload.get("expira"):
                fecha_exp = datetime.date.fromisoformat(payload["expira"])
                ts_exp_fin = datetime.datetime.combine(
                    fecha_exp + datetime.timedelta(days=1), datetime.time(0, 0), tzinfo=datetime.timezone.utc
                ).timestamp()
                ts_ef = max(ts_ahora, suelo_reg)
                dias_vencida = max(0.0, (ts_ef - ts_exp_fin) / 86400.0)
                max_e = int(payload.get("max_empleados") or 0)
                if dias_vencida < DIAS_GRACIA_LICENCIA:
                    dias_gracia_rest = int(DIAS_GRACIA_LICENCIA - dias_vencida)
                    res = {
                        "estado": "GRACIA",
                        "etapa": 2,
                        "titular": payload.get("titular", ""),
                        "nif": payload.get("nif", ""),
                        "max_empleados": max_e,
                        "tipo": payload.get("tipo", "SUSCRIPCION"),
                        "expira": payload.get("expira", ""),
                        "hw_ver": payload.get("_hw_ver_efectiva", "HW2"),
                        "hw_aviso": "",
                        "dias_restantes": dias_gracia_rest,
                        "reloj_atrasado": ts_ahora < suelo_reg - 120.0,
                        "mensaje": f"{err} Periodo de gracia: quedan {dias_gracia_rest} día(s) para renovar.",
                    }
                    _licencia_cache.update({"res": res, "ts": ahora_mono})
                    return res
                res = {
                    "estado": "RESTRINGIDA",
                    "etapa": 3,
                    "titular": payload.get("titular", ""),
                    "nif": payload.get("nif", ""),
                    "max_empleados": max_e,
                    "tipo": payload.get("tipo", "SUSCRIPCION"),
                    "expira": payload.get("expira", ""),
                    "hw_ver": payload.get("_hw_ver_efectiva", "HW2"),
                    "hw_aviso": "",
                    "dias_restantes": 0,
                    "reloj_atrasado": ts_ahora < suelo_reg - 120.0,
                    "mensaje": f"{err} Plazo de gracia agotado: modo restringido (fichaje diario y SALIDA automática activos).",
                }
                _licencia_cache.update({"res": res, "ts": ahora_mono})
                return res

            # Licencia no válida para este hardware o firma corrupta -> Etapa 3 (RESTRINGIDA con diagnóstico)
            res = {
                "estado": "RESTRINGIDA",
                "etapa": 3,
                "titular": payload.get("titular", "") if isinstance(payload, dict) else "",
                "nif": payload.get("nif", "") if isinstance(payload, dict) else "",
                "max_empleados": 0,
                "tipo": "INVALIDA",
                "expira": "",
                "hw_ver": "",
                "hw_aviso": "",
                "dias_restantes": 0,
                "reloj_atrasado": ts_ahora < suelo_reg - 120.0,
                "mensaje": err,
            }
            _licencia_cache.update({"res": res, "ts": ahora_mono})
            return res
        except OSError as e:
            res = {
                "estado": "RESTRINGIDA", "etapa": 3, "titular": "", "nif": "", "max_empleados": 0,
                "tipo": "ERROR_LECTURA", "expira": "", "hw_ver": "", "hw_aviso": "", "dias_restantes": 0,
                "reloj_atrasado": False, "mensaje": f"No se pudo leer el archivo de licencia: {e}",
            }
            _licencia_cache.update({"res": res, "ts": ahora_mono})
            return res

    # 2. Sin archivo de licencia: evaluar periodo de prueba triangulado (Etapa 1 -> Etapa 2 -> Etapa 3)
    try:
        obtener_clave_hmac()
        validos, presentes = _leer_almacenes_trial()

        if presentes == 0:
            # Comprobar si existía marca previa de inicialización (anti-reinicio por borrado de los 3 almacenes)
            if _existe_marca_previa_trial():
                res = {
                    "estado": "MANIPULADA",
                    "etapa": 3,
                    "titular": "",
                    "nif": "",
                    "max_empleados": 0,
                    "tipo": "TRIAL",
                    "expira": "",
                    "hw_ver": "HW2",
                    "hw_aviso": "",
                    "dias_restantes": 0,
                    "reloj_atrasado": False,
                    "mensaje": "Se detectó el borrado de los almacenes del periodo de prueba. Active la licencia.",
                }
                _licencia_cache.update({"res": res, "ts": ahora_mono})
                return res

            # Primera ejecución legítima: 15 días si ya había datos previos, 5 días si es nueva
            es_actualizacion = _instalacion_con_datos_previos()
            dias_concedidos = DIAS_CORTESIA_ACTUALIZACION if es_actualizacion else DIAS_PRUEBA_NUEVA
            ts_init = max(ts_ahora, suelo_reg)
            datos_init = {
                "inicio": round(ts_init, 3),
                "max_visto": round(ts_init, 3),
                "dias": dias_concedidos,
                "ultimo_ntp": round(ts_init, 3) if es_ntp else 0.0,
                "es_actualizacion": bool(es_actualizacion),
            }
            _escribir_almacenes_trial(datos_init)
            _escribir_marcas_persistentes_init(ts_init, dias_concedidos)
            if es_actualizacion:
                try:
                    realizar_copia_seguridad(silencioso=True)
                except Exception:
                    pass
            res = {
                "estado": "PRUEBA",
                "etapa": 1,
                "titular": "Periodo de evaluación",
                "nif": "",
                "max_empleados": 0,
                "tipo": "CORTESIA_ACTUALIZACION" if es_actualizacion else "TRIAL",
                "expira": "",
                "hw_ver": "HW2",
                "hw_aviso": "",
                "dias_restantes": dias_concedidos,
                "reloj_atrasado": False,
                "mensaje": f"Periodo de {'cortesía por actualización' if es_actualizacion else 'prueba'}: quedan {dias_concedidos} día(s).",
            }
            _licencia_cache.update({"res": res, "ts": ahora_mono})
            return res

        # Verificar integridad de los 3 almacenes triangulados
        if len(validos) < 3:
            res = {
                "estado": "MANIPULADA",
                "etapa": 3,
                "titular": "",
                "nif": "",
                "max_empleados": 0,
                "tipo": "TRIAL",
                "expira": "",
                "hw_ver": "HW2",
                "hw_aviso": "",
                "dias_restantes": 0,
                "reloj_atrasado": False,
                "mensaje": "Integridad del periodo de prueba alterada (almacén eliminado o firma no válida). Active la licencia.",
            }
            _licencia_cache.update({"res": res, "ts": ahora_mono})
            return res

        inicios = {round(float(v["inicio"]), 1) for v in validos.values()}
        dias_set = {int(v.get("dias", DIAS_PRUEBA_NUEVA)) for v in validos.values()}
        if len(inicios) > 1 or len(dias_set) > 1:
            res = {
                "estado": "MANIPULADA",
                "etapa": 3,
                "titular": "",
                "nif": "",
                "max_empleados": 0,
                "tipo": "TRIAL",
                "expira": "",
                "hw_ver": "HW2",
                "hw_aviso": "",
                "dias_restantes": 0,
                "reloj_atrasado": False,
                "mensaje": "Discrepancia crítica detectada entre almacenes del periodo de prueba. Active la licencia.",
            }
            _licencia_cache.update({"res": res, "ts": ahora_mono})
            return res

        ref = dict(validos["sqlite"])
        inicio = float(ref["inicio"])
        dias_tot = int(ref.get("dias", DIAS_PRUEBA_NUEVA))
        max_visto = max(float(v["max_visto"]) for v in validos.values())
        ultimo_ntp = max(float(v.get("ultimo_ntp", 0.0)) for v in validos.values())

        # Si las 3 firmas HMAC son válidas e inicio/días coinciden, pero max_visto o ultimo_ntp difieren
        # (p. ej. corte de luz entre escrituras o restauración de backup antiguo de BD), autorreparar tomando el mayor.
        maximos = {round(float(v["max_visto"]), 1) for v in validos.values()}
        ntps = {round(float(v.get("ultimo_ntp", 0.0)), 1) for v in validos.values()}
        if len(maximos) > 1 or len(ntps) > 1:
            ref["max_visto"] = round(max_visto, 3)
            ref["ultimo_ntp"] = round(ultimo_ntp, 3)
            _escribir_almacenes_trial(ref)
            log.info("Almacenes de periodo de prueba sincronizados automáticamente (autorreparación de max_visto).")

        # Suelo temporal inmutable: max(max_visto de almacenes, último timestamp_utc de registros)
        suelo = max(max_visto, suelo_reg)
        reloj_atrasado = ts_ahora < suelo - 120.0
        ts_efectivo = max(ts_ahora, suelo)

        # Actualizar marca máxima vista hacia adelante (sin bloquear por falta de NTP)
        nuevo_max = max(max_visto, ts_efectivo)
        nuevo_ntp = ts_ahora if es_ntp else ultimo_ntp
        if (nuevo_max - max_visto) >= 300.0 or (es_ntp and (nuevo_ntp - ultimo_ntp) >= 300.0):
            actualizado = dict(ref)
            actualizado["max_visto"] = round(nuevo_max, 3)
            actualizado["ultimo_ntp"] = round(nuevo_ntp, 3)
            _escribir_almacenes_trial(actualizado)

        transcurrido_s = ts_efectivo - inicio
        limite_prueba_s = dias_tot * 86400.0
        limite_gracia_s = (dias_tot + DIAS_GRACIA_LICENCIA) * 86400.0

        if transcurrido_s < limite_prueba_s:
            restante_s = max(0.0, limite_prueba_s - transcurrido_s)
            dias_rest = int(restante_s // 86400)
            horas_rest = int((restante_s % 86400) // 3600)
            res = {
                "estado": "PRUEBA",
                "etapa": 1,
                "titular": "Periodo de evaluación",
                "nif": "",
                "max_empleados": 0,
                "tipo": "CORTESIA_ACTUALIZACION" if ref.get("es_actualizacion") else "TRIAL",
                "expira": "",
                "hw_ver": "HW2",
                "hw_aviso": "",
                "dias_restantes": dias_rest,
                "reloj_atrasado": reloj_atrasado,
                "mensaje": f"Modo prueba: quedan {dias_rest}d {horas_rest}h.",
            }
            _licencia_cache.update({"res": res, "ts": ahora_mono})
            return res

        if transcurrido_s < limite_gracia_s:
            restante_gracia_s = max(0.0, limite_gracia_s - transcurrido_s)
            dias_g = int(restante_gracia_s // 86400)
            horas_g = int((restante_gracia_s % 86400) // 3600)
            res = {
                "estado": "GRACIA",
                "etapa": 2,
                "titular": "Periodo de gracia",
                "nif": "",
                "max_empleados": 0,
                "tipo": "TRIAL",
                "expira": "",
                "hw_ver": "HW2",
                "hw_aviso": "",
                "dias_restantes": dias_g,
                "reloj_atrasado": reloj_atrasado,
                "mensaje": f"Prueba finalizada — Periodo de gracia: quedan {dias_g}d {horas_g}h para activar licencia.",
            }
            _licencia_cache.update({"res": res, "ts": ahora_mono})
            return res

        res = {
            "estado": "RESTRINGIDA",
            "etapa": 3,
            "titular": "",
            "nif": "",
            "max_empleados": 0,
            "tipo": "TRIAL",
            "expira": "",
            "hw_ver": "HW2",
            "hw_aviso": "",
            "dias_restantes": 0,
            "reloj_atrasado": reloj_atrasado,
            "mensaje": f"Periodo de prueba ({dias_tot}d) y gracia ({DIAS_GRACIA_LICENCIA}d) finalizados: modo restringido.",
        }
        _licencia_cache.update({"res": res, "ts": ahora_mono})
        return res
    except Exception as e:
        log.exception("Error evaluando estado de licencia")
        res = {
            "estado": "RESTRINGIDA", "etapa": 3, "titular": "", "nif": "", "max_empleados": 0,
            "tipo": "ERROR", "expira": "", "hw_ver": "", "hw_aviso": "", "dias_restantes": 0,
            "reloj_atrasado": False, "mensaje": f"Error verificando licencia: {e}",
        }
        _licencia_cache.update({"res": res, "ts": ahora_mono})
        return res


def licencia_permite_gestion():
    """True solo en Etapa 1 (ACTIVA o PRUEBA). En Etapa 2 (GRACIA) y Etapa 3 (RESTRINGIDA) limita gestión."""
    return evaluar_licencia()["estado"] in ("ACTIVA", "PRUEBA")


def licencia_permite_auto_completo():
    """True en Etapa 1 y Etapa 2 (GRACIA). En Etapa 3 se mantiene solo SALIDA automática."""
    return evaluar_licencia()["estado"] in ("ACTIVA", "PRUEBA", "GRACIA")


def _leer_crl_cache():
    """Lee la lista de revocación cacheada (prioriza la mayor secuencia válida entre archivo y SQLite)."""
    candidatos = []
    try:
        if os.path.exists(ARCHIVO_CRL_CACHE):
            with open(ARCHIVO_CRL_CACHE, "r", encoding="utf-8") as f:
                bloque = json.load(f)
            d = bloque.get("datos", {})
            firma = bloque.get("firma", "")
            if isinstance(d, dict) and hmac.compare_digest(_firmar_registro_trial(d), firma):
                candidatos.append(d)
    except Exception:
        pass

    try:
        with closing(abrir_bd()) as conn:
            row = conn.execute("SELECT datos_json, firma_hmac FROM estado_licencia WHERE clave = 'crl_v1'").fetchone()
            if row:
                d = json.loads(row[0])
                if isinstance(d, dict) and hmac.compare_digest(_firmar_registro_trial(d), row[1]):
                    candidatos.append(d)
    except Exception:
        pass

    if not candidatos:
        return {"seq": 0, "actualizado_utc": "", "revocadas": []}
    candidatos.sort(key=lambda x: int(x.get("seq", 0)), reverse=True)
    return candidatos[0]


def _guardar_crl_cache(crl_payload):
    """Guarda la CRL validada en DIR_SEGURIDAD y SQLite firmada con HMAC-DPAPI."""
    firma = _firmar_registro_trial(crl_payload)
    escribir_json_atomico(ARCHIVO_CRL_CACHE, {"datos": crl_payload, "firma": firma})
    try:
        with closing(abrir_bd()) as conn:
            conn.execute(SQL_CREAR_ESTADO_LICENCIA)
            conn.execute(
                """
                INSERT INTO estado_licencia (clave, datos_json, firma_hmac, actualizado_utc)
                VALUES ('crl_v1', ?, ?, ?)
                ON CONFLICT(clave) DO UPDATE SET
                    datos_json = excluded.datos_json,
                    firma_hmac = excluded.firma_hmac,
                    actualizado_utc = excluded.actualizado_utc
                """,
                (json.dumps(crl_payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False), firma, a_utc_iso(ahora_local()))
            )
            conn.commit()
    except Exception:
        pass


def _comprobar_en_crl(token_str="", hw_code_lic=""):
    """Comprueba si el token o el código de hardware figura en la CRL cacheada. Devuelve (bool, motivo)."""
    crl = _leer_crl_cache()
    revocadas = crl.get("revocadas", [])
    if not isinstance(revocadas, list) or not revocadas:
        return False, ""
    h_tok = hashlib.sha256((token_str or "").strip().encode("utf-8")).hexdigest() if token_str else ""
    hw_norm = re.sub(r"[^0-9A-Fa-f]", "", (hw_code_lic or "")).upper()
    if len(hw_norm) == 24:
        hw_fmt = f"{hw_norm[:6]}-{hw_norm[6:12]}-{hw_norm[12:18]}-{hw_norm[18:24]}"
    elif len(hw_norm) == 18:
        hw_fmt = f"{hw_norm[:6]}-{hw_norm[6:12]}-{hw_norm[12:18]}"
    else:
        hw_fmt = ""
    h_hw = hashlib.sha256(f"ACE_REV_HW:{hw_fmt}".encode("utf-8")).hexdigest() if hw_fmt else ""

    for item in revocadas:
        if not isinstance(item, dict):
            continue
        if h_tok and item.get("hash_token") and hmac.compare_digest(h_tok, str(item["hash_token"]).lower()):
            return True, str(item.get("motivo") or "Clave revocada por el proveedor.")
        if h_hw and item.get("hw_hash") and hmac.compare_digest(h_hw, str(item["hw_hash"]).lower()):
            return True, str(item.get("motivo") or "Equipo revocado por el proveedor.")
    return False, ""


def sincronizar_crl_github(timeout=4.0):
    """Descarga ace_crl.json desde GitHub, verifica firma Ed25519 y secuencia anti-downgrade.
    Devuelve (ok, mensaje)."""
    if not _CRYPTO_ED25519_OK:
        return False, "Librería cryptography no disponible."
    if len(CLAVE_PUBLICA_ED25519_HEX) != 64 or not re.fullmatch(r"[0-9a-fA-F]{64}", CLAVE_PUBLICA_ED25519_HEX):
        return False, "Clave pública Ed25519 pendiente de configurar."
    url = (URL_REVOCACIONES or "").strip()
    if not url.startswith("https://"):
        return False, "URL de revocaciones no configurada o no es HTTPS."
    try:
        ctx = ssl.create_default_context()
        req = urllib.request.Request(url, headers={"User-Agent": f"ControlHorarioACE/{VERSION}", "Cache-Control": "no-cache"})
        with urllib.request.build_opener(SafeRedirectHandler(), urllib.request.HTTPSHandler(context=ctx)).open(req, timeout=timeout) as resp:
            raw_http = resp.read(262_144)  # máximo 256 KB
        env = json.loads(raw_http.decode("utf-8"))
        raw_bytes = base64.urlsafe_b64decode(env["data"].encode("ascii"))
        sig_bytes = base64.urlsafe_b64decode(env["sig"].encode("ascii"))
        pub_key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(CLAVE_PUBLICA_ED25519_HEX))
        pub_key.verify(sig_bytes, raw_bytes)
        crl_payload = json.loads(raw_bytes.decode("utf-8"))
        if crl_payload.get("app") != "ControlHorarioACE" or not isinstance(crl_payload.get("revocadas"), list):
            return False, "Formato de lista de revocaciones no válido."
        actual = _leer_crl_cache()
        seq_nueva = int(crl_payload.get("seq", 0))
        seq_actual = int(actual.get("seq", 0))
        if seq_nueva < seq_actual:
            return False, f"Lista remota obsoleta (seq {seq_nueva} < {seq_actual})."
        _guardar_crl_cache(crl_payload)
        _invalidar_cache_licencia()
        return True, f"Lista de revocaciones sincronizada (CRL #{seq_nueva}, {len(crl_payload['revocadas'])} entrada(s))."
    except urllib.error.HTTPError as e:
        return False, f"Servidor GitHub devolvió HTTP {e.code}."
    except Exception as e:
        return False, f"Sin conexión o error consultando revocaciones: {e}"


def bucle_crl():
    """Hilo en segundo plano: sincroniza revocaciones de GitHub al arrancar y cada 30 minutos."""
    time.sleep(8)
    while True:
        ok, _ = sincronizar_crl_github()
        if ok:
            try:
                ventana.after(0, actualizar_botones)
            except Exception:
                pass
        time.sleep(1800)


# >>> FIN DEL NÚCLEO (lógica sin interfaz) <<<


# ==============================================================================
# 16c. ADAPTACIÓN DE TODAS LAS VENTANAS AL MONITOR Y DESPLAZAMIENTO UNIVERSAL
# ==============================================================================
_lienzos_desplazables = {}   # toplevel -> canvas que se desplaza con la rueda del ratón


def _area_trabajo_pantalla(ref=None):
    """Devuelve (x0, y0, ancho, alto) del área útil del monitor (sin barra de tareas)."""
    if sys.platform == "win32":
        try:
            rect = wintypes.RECT()
            if ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0):
                w = rect.right - rect.left
                h = rect.bottom - rect.top
                if w > 200 and h > 200:
                    return rect.left, rect.top, w, h
        except Exception:
            pass
    w_ref = ref or globals().get("ventana")
    if w_ref is not None:
        try:
            return 0, 0, w_ref.winfo_screenwidth(), max(360, w_ref.winfo_screenheight() - 60)
        except Exception:
            pass
    return 0, 0, 1280, 720


def _ajustar_geometria_pantalla(geom_guardada, ref=None, min_w=320, min_h=240):
    """Ajusta ancho, alto y posición de cualquier ventana al área útil de la pantalla."""
    x0, y0, uw, uh = _area_trabajo_pantalla(ref)
    m = re.fullmatch(r"(\d+)x(\d+)([+-]\d+)?([+-]\d+)?", (geom_guardada or "").strip())
    w = int(m.group(1)) if m else 460
    h = int(m.group(2)) if m else 800
    max_w = max(280, uw - 20)
    max_h = max(240, uh - 42)
    eff_min_w = min(min_w, max_w)
    eff_min_h = min(min_h, max_h)
    w = max(eff_min_w, min(w, max_w))
    h = max(eff_min_h, min(h, max_h))
    if m and m.group(3) and m.group(4):
        x = int(m.group(3))
        y = int(m.group(4))
        x = max(x0, min(x, x0 + uw - w))
        y = max(y0, min(y, y0 + uh - h - 32))
    else:
        x = x0 + max(0, (uw - w) // 2)
        y = y0 + max(0, (uh - h - 32) // 2)
    return f"{w}x{h}+{x}+{y}"


def _configurar_ventana_adaptable(win, ancho, alto, min_w=340, min_h=260,
                                  desplazable=False, padx=12, pady=10):
    """Adapta una ventana secundaria al monitor (centrada, redimensionable y opcionalmente con scroll)."""
    _, _, uw, uh = _area_trabajo_pantalla(win)
    eff_min_w = min(min_w, max(280, uw - 20))
    eff_min_h = min(min_h, max(240, uh - 42))
    win.resizable(True, True)
    win.minsize(eff_min_w, eff_min_h)
    win.geometry(_ajustar_geometria_pantalla(f"{ancho}x{alto}", win, min_w=eff_min_w, min_h=eff_min_h))
    if not desplazable:
        return win

    lienzo = tk.Canvas(win, highlightthickness=0)
    barra = ttk.Scrollbar(win, orient="vertical", command=lienzo.yview)
    cuerpo = tk.Frame(lienzo, padx=padx, pady=pady)
    id_cuerpo = lienzo.create_window((0, 0), window=cuerpo, anchor="nw")
    cuerpo.bind("<Configure>", lambda e: lienzo.configure(scrollregion=lienzo.bbox("all")))
    lienzo.bind(
        "<Configure>",
        lambda e: lienzo.itemconfigure(id_cuerpo, width=max(e.width, cuerpo.winfo_reqwidth())),
    )
    lienzo.configure(yscrollcommand=barra.set)
    barra.pack(side="right", fill="y")
    lienzo.pack(side="left", fill="both", expand=True)
    clave_win = str(win)
    _lienzos_desplazables[clave_win] = lienzo
    win.bind("<Prior>", lambda e: lienzo.yview_scroll(-1, "pages"))
    win.bind("<Next>", lambda e: lienzo.yview_scroll(1, "pages"))
    win.bind("<Control-Home>", lambda e: lienzo.yview_moveto(0))
    win.bind("<Control-End>", lambda e: lienzo.yview_moveto(1))
    win.bind("<Destroy>", lambda e: _lienzos_desplazables.pop(clave_win, None) if e.widget is win else None, add="+")
    return cuerpo


def _centrar_dialogo_en_pantalla(win):
    """Centra un diálogo pequeño asegurando que no quede fuera del área útil de la pantalla."""
    try:
        win.update_idletasks()
        w = max(win.winfo_reqwidth(), 240)
        h = max(win.winfo_reqheight(), 100)
        win.geometry(_ajustar_geometria_pantalla(f"{w}x{h}", win, min_w=200, min_h=90))
    except Exception:
        pass


# ==============================================================================
# 17. DIÁLOGOS DE SEGURIDAD (CON VISUALIZACIÓN DE CONTRASEÑA ADMIN)
# ==============================================================================
_admin_valido_hasta = 0.0


def restaurar_foco_entrada(widget_destino=None):
    """Garantiza que los campos de empleado y clave estén habilitados y con foco activo de teclado."""
    try:
        if ventana.grab_current() is not None:
            ventana.grab_current().grab_release()
        entry_num.config(state="normal")
        entry_clave.config(state="normal")
        ventana.deiconify()
        ventana.lift()
        ventana.focus_force()
        objetivo = widget_destino if widget_destino is not None else entry_clave
        objetivo.focus_set()
    except Exception:
        pass


def boton_ver_clave(contenedor, entry, fuente=("Segoe UI", 8, "bold")):
    """Crea el botón conmutador Ver/Ocultar para un Entry de contraseña (el llamador lo empaqueta)."""
    def alternar():
        oculto = entry.cget("show") != ""
        entry.config(show="" if oculto else "*")
        btn.config(text="🔒 Ocultar" if oculto else "👁 Ver")
    btn = tk.Button(contenedor, text="👁 Ver", font=fuente, command=alternar, cursor="hand2")
    return btn


def pedir_secreto_dialogo(parent, titulo, mensaje):
    """Diálogo modal para contraseñas o frases de paso, con botón Ver/Ocultar. Devuelve el texto o None."""
    resultado = {"valor": None}
    d = tk.Toplevel(parent)
    d.title(titulo)
    d.resizable(False, False)
    d.transient(parent)
    d.grab_set()
    tk.Label(d, text=mensaje, font=("Segoe UI", 9, "bold"), justify="left").pack(padx=15, pady=(12, 4))
    marco = tk.Frame(d)
    marco.pack(padx=15, pady=4)
    e = tk.Entry(marco, show="*", width=28, font=("Segoe UI", 10))
    e.pack(side="left", padx=(0, 5))
    d.lift()
    d.focus_force()
    e.focus_set()
    boton_ver_clave(marco, e).pack(side="left")

    def cerrar_dialogo():
        try:
            d.grab_release()
        except Exception:
            pass
        d.destroy()

    def on_ok(event=None):
        resultado["valor"] = e.get()
        cerrar_dialogo()

    def on_cancel(event=None):
        cerrar_dialogo()

    d.protocol("WM_DELETE_WINDOW", on_cancel)
    e.bind("<Return>", on_ok)
    e.bind("<Escape>", on_cancel)
    botones = tk.Frame(d)
    botones.pack(pady=(10, 12))
    tk.Button(botones, text="Aceptar", width=10, bg="#1976D2", fg="white", font=("Segoe UI", 8, "bold"),
              command=on_ok).pack(side="left", padx=5)
    tk.Button(botones, text="Cancelar", width=10, command=on_cancel).pack(side="left", padx=5)
    _centrar_dialogo_en_pantalla(d)
    d.wait_window()
    return resultado["valor"]


def pedir_admin_dialogo(parent, motivo):
    """Diálogo modal con botón conmutador para ver/ocultar la contraseña del administrador."""
    resultado = {"clave": None}
    d = tk.Toplevel(parent)
    d.title("Seguridad - Administrador")
    d.resizable(False, False)
    d.transient(parent)
    d.grab_set()

    tk.Label(d, text=motivo, font=("Segoe UI", 9, "bold")).pack(padx=15, pady=(12, 4))
    marco_entry = tk.Frame(d)
    marco_entry.pack(padx=15, pady=4)

    e_pwd = tk.Entry(marco_entry, show="*", width=24, font=("Segoe UI", 10))
    e_pwd.pack(side="left", padx=(0, 5))
    d.lift()
    d.focus_force()
    e_pwd.focus_set()

    var_ver = tk.BooleanVar(value=False)

    def toggle_ver():
        var_ver.set(not var_ver.get())
        if var_ver.get():
            e_pwd.config(show="")
            btn_ver.config(text="🔒 Ocultar")
        else:
            e_pwd.config(show="*")
            btn_ver.config(text="👁 Ver")

    btn_ver = tk.Button(marco_entry, text="👁 Ver", font=("Segoe UI", 8, "bold"), command=toggle_ver, cursor="hand2")
    btn_ver.pack(side="left")

    def cerrar_dialogo():
        try:
            d.grab_release()
        except Exception:
            pass
        d.destroy()

    def on_ok(event=None):
        resultado["clave"] = e_pwd.get()
        cerrar_dialogo()

    def on_cancel(event=None):
        cerrar_dialogo()

    d.protocol("WM_DELETE_WINDOW", on_cancel)
    e_pwd.bind("<Return>", on_ok)
    e_pwd.bind("<Escape>", on_cancel)

    marco_botones = tk.Frame(d)
    marco_botones.pack(pady=(10, 12))
    tk.Button(marco_botones, text="Aceptar", width=10, bg="#1976D2", fg="white", font=("Segoe UI", 8, "bold"),
              command=on_ok).pack(side="left", padx=5)
    tk.Button(marco_botones, text="Cancelar", width=10, command=on_cancel).pack(side="left", padx=5)

    _centrar_dialogo_en_pantalla(d)
    d.wait_window()
    return resultado["clave"]


def pedir_admin(parent=None, motivo="Contraseña de administrador:", forzar=False):
    """Pide la contraseña de administrador (con bloqueo persistente y botón ver contraseña)."""
    global _admin_valido_hasta
    if not forzar and time.monotonic() < _admin_valido_hasta:
        return True
    bloq, resto = _bloqueado(("admin",))
    if bloq:
        messagebox.showerror("Acceso bloqueado", f"Demasiados intentos fallidos. Espere {resto} s.")
        return False
    pwd = pedir_admin_dialogo(parent or ventana, motivo)
    if pwd is None:
        return False
    res = comprobar_admin(pwd)
    if res == "ok":
        _admin_valido_hasta = time.monotonic() + 60
        return True
    if res == "bloqueado":
        messagebox.showerror("Acceso bloqueado", "Demasiados intentos fallidos. Espere unos minutos.")
    elif res == "sin_clave":
        messagebox.showerror("Seguridad", "No hay contraseña de administrador configurada.")
    else:
        messagebox.showerror("Acceso Denegado", "Contraseña incorrecta.")
    return False


def asegurar_admin():
    # FIX ALTO-03 y SEC-01: Evitar bypass de admin borrando seguridad.json o fallando por ruta relativa
    if not os.path.exists(ARCHIVO_SEGURIDAD):
        try:
            with closing(abrir_bd()) as conn:
                c = conn.cursor()
                c.execute("SELECT COUNT(*) FROM registros")
                count = c.fetchone()[0]
                if count > 0:
                    raise Exception("ALERTA DE SEGURIDAD: seguridad.json ha sido eliminado pero existen registros. El programa se bloqueará para prevenir la toma de control.")
        except Exception as e:
            if "ALERTA" in str(e): raise e
            pass # Si la BD aún no existe, permitir creación normal

    """Primer arranque: obliga a crear la contraseña de administrador con opción a visualizarla."""
    if admin_configurado():
        return
    messagebox.showinfo(
        "Configuración inicial",
        "No hay contraseña de administrador.\nCree ahora una contraseña segura (mínimo 12 caracteres).\n"
        "Guárdela en lugar seguro: sin ella no se podrán gestionar empleados ni consultar registros.",
        parent=ventana)
    while True:
        p1 = pedir_admin_dialogo(ventana, "Introduzca la nueva contraseña de Administrador:")
        if p1 is None:
            ventana.destroy()
            sys.exit(0)
        error = clave_admin_valida_formato(p1)
        if error:
            messagebox.showwarning("Contraseña no válida", error, parent=ventana)
            continue
        p2 = pedir_admin_dialogo(ventana, "Repita la nueva contraseña de Administrador:")
        if p2 != p1:
            messagebox.showwarning("No coinciden", "Las contraseñas no coinciden.", parent=ventana)
            continue
        establecer_admin(p1)
        messagebox.showinfo("Listo", "Contraseña de administrador establecida.", parent=ventana)
        restaurar_foco_entrada(entry_clave)
        return


def validar_autenticacion_empleado(num_emp):
    """Autenticación OBLIGATORIA del empleado con su clave (hasta 15 caracteres)."""
    if not num_emp:
        messagebox.showwarning("Aviso", "Por favor, introduce el número de empleado.")
        restaurar_foco_entrada(entry_num)
        return False
    emp = empleados_db.get(num_emp)
    if not emp:
        messagebox.showerror("Empleado desconocido",
                             f"El Nº de empleado no existe en la empresa «{nombre_empresa(separar_clave_empleado(num_emp)[0])}».\n"
                             "Compruebe la empresa elegida. Solo el administrador puede dar de alta empleados.")
        restaurar_foco_entrada(entry_num)
        return False
    if not emp.get("clave"):
        messagebox.showerror("Sin clave",
                             "Este empleado no tiene clave asignada.\nSolicite al administrador que se la asigne.")
        restaurar_foco_entrada(entry_num)
        return False
    clave = entry_clave.get().strip()
    if not clave:
        clave = pedir_secreto_dialogo(
            ventana, "Autenticación Requerida",
            f"Introduce la clave del empleado {separar_clave_empleado(num_emp)[1]} "
            f"({nombre_empresa(separar_clave_empleado(num_emp)[0])}):")
        if clave is None:
            restaurar_foco_entrada(entry_clave)
            return False
        clave = clave.strip()
    res = comprobar_clave_empleado(num_emp, clave)
    if res == "ok":
        return True
    if res == "sin_clave_servidor":
        messagebox.showerror(
            "Clave pendiente de migrar al servidor",
            _ultimo_error_login_emp or
            "Tu clave aún no está migrada al servidor.\n"
            "Solicite al administrador que la actualice en Gestionar empleados.")
    elif res == "bloqueado_nube":
        messagebox.showerror(
            "Acceso bloqueado temporalmente",
            _ultimo_error_login_emp or "Demasiados intentos fallidos. Espera unos minutos.")
    elif res == "falta_v44b":
        messagebox.showerror(
            "Parche v4.4B pendiente en Supabase",
            _ultimo_error_login_emp or "Aplica el parche v4.4B (Sesiones) en Supabase SQL Editor.")
    elif res == "sin_conexion":
        messagebox.showerror(
            "Sin conexión con el servidor",
            _ultimo_error_login_emp or "Comprueba la conexión a Internet e inténtalo de nuevo.")
    elif res == "formato_inseguro":
        messagebox.showerror(
            "Clave antigua no admitida",
            "Por seguridad, la clave de este empleado no está en formato cifrado (pbkdf2).\n"
            "Solicite al administrador que la actualice antes de fichar.")
    elif res == "bloqueado":
        _, resto = _bloqueado(("emp", num_emp))
        messagebox.showerror("Acceso bloqueado",
                             f"Demasiados intentos fallidos para este empleado.\nEspere {resto} s o avise al administrador.")
    else:
        messagebox.showerror("Acceso Denegado", "Clave de usuario incorrecta. Operación no autorizada.")
    entry_clave.delete(0, tk.END)
    restaurar_foco_entrada(entry_clave)
    return False


# ==============================================================================
# 18. PANTALLA DE FICHAJE: CAMPOS DE SOLO LECTURA, ESTADO Y BOTONES
# ==============================================================================
def num_fichaje():
    """Código interno del empleado según la empresa elegida y el Nº escrito."""
    try:
        cod = cod_de_etiqueta(combo_empresa.get())
    except NameError:
        cod = empresa_activa()
    if not empresa_esta_activa(cod):
        return ""
    return clave_empleado(cod, entry_num.get())


def aplicar_empresa_activa():
    """Pone el icono ENCIMA del nombre de la empresa (con su ancho y alto configurados) y actualiza la ventana."""
    try:
        cod = empresa_activa()
        nom = nombre_empresa(cod) if cod else "Sin empresas activas"
        icono = icono_empresa_tk(cod) if cod else None
        lbl_titulo_empresa.config(text=nom, image=icono or "", compound="top" if icono else "none")
        lbl_titulo_empresa.image = icono
        ventana.title(f"{nom} - Control Horario Legal [{VERSION}]")
        icono_barra = icono_empresa_tk(cod, tam=32) if cod else None
        if icono_barra is not None:
            ventana.iconphoto(False, icono_barra)
            ventana._icono_barra = icono_barra

        def abrir_icono_ampliado(event):
            if not cod:
                return
            b64 = empresas_cfg().get(str(cod), {}).get("icono_png_b64")
            if not b64:
                return
            v_img = tk.Toplevel(ventana)
            v_img.title(f"Logo - {nom}")
            im = Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGBA")
            im = _redimensionar_imagen_pil(im, 300, 300, True)
            img_ampliada = ImageTk.PhotoImage(im)
            lbl = tk.Label(v_img, image=img_ampliada)
            lbl.image = img_ampliada
            lbl.pack(padx=20, pady=20, expand=True)
            _centrar_dialogo_en_pantalla(v_img)

        lbl_titulo_empresa.bind("<Button-1>", abrir_icono_ampliado)
        lbl_titulo_empresa.config(cursor="hand2")
    except (NameError, tk.TclError):
        pass


def refrescar_combo_empresas():
    try:
        cod = empresa_activa()
        if cod and cod != config.get("empresa_activa"):
            config["empresa_activa"] = cod
            guardar_configuracion()
        combo_empresa["values"] = [etiqueta_empresa(c) for c, _ in empresas_ordenadas(solo_activas=True)]
        combo_empresa.set(etiqueta_empresa(cod) if cod else "")
    except (NameError, tk.TclError):
        pass
    aplicar_empresa_activa()


def al_cambiar_empresa(event=None):
    cod = cod_de_etiqueta(combo_empresa.get())
    if cod and cod != config.get("empresa_activa"):
        config["empresa_activa"] = cod
        guardar_configuracion()
    aplicar_empresa_activa()
    al_cambiar_numero_empleado(None)
    restaurar_foco_entrada(entry_num)


def fijar_entry(entry, texto):
    entry.config(state="normal")
    entry.delete(0, tk.END)
    entry.insert(0, texto)
    entry.config(state="readonly")


_num_desbloqueado = None     # Nº de empleado cuyos datos personales se muestran (solo tras validar su clave)
_id_ocultar_datos = None
_cloud_admin_session = None  # {"clave": ..., "rol": ..., "empresa_alcance": ...}
SEGUNDOS_DATOS_VISIBLES = 20


def _ocultar_datos(refrescar=True, cerrar_token=True):
    """Oculta los datos personales y cancela el temporizador de ocultación."""
    global _num_desbloqueado, _id_ocultar_datos
    if _id_ocultar_datos is not None:
        try:
            ventana.after_cancel(_id_ocultar_datos)
        except Exception:
            pass
        _id_ocultar_datos = None
    _num_desbloqueado = None
    if cerrar_token:
        _cerrar_token_empleado_nube()
    if refrescar:
        buscar_empleado_fichaje()


def verificar_clave_y_mostrar_datos(event=None):
    """Intro en el campo de clave: valida la clave y, solo si es correcta, muestra los datos del empleado."""
    global _num_desbloqueado, _id_ocultar_datos
    num = num_fichaje()
    if not num or not entry_clave.get().strip():
        return
    if not validar_autenticacion_empleado(num):    # reutiliza los mensajes y el bloqueo persistente
        return
    _ocultar_datos(refrescar=False, cerrar_token=False)
    _num_desbloqueado = num
    buscar_empleado_fichaje()
    _id_ocultar_datos = ventana.after(SEGUNDOS_DATOS_VISIBLES * 1000, _ocultar_datos)


def buscar_empleado_fichaje(event=None):
    try:
        num = num_fichaje()
        emp = empleados_db.get(num)
        for e in (entry_nombre, entry_dep, entry_h_manana, entry_h_tarde):
            fijar_entry(e, "")
        var_jornada.set("Normal")
        lbl_permisos_hoy.config(text="")
        if emp and _num_desbloqueado == num:   # FIX RGPD: los datos se muestran solo tras validar la clave (la clave sigue siendo obligatoria para fichar)
            fijar_entry(entry_nombre, emp.get("nombre", ""))
            fijar_entry(entry_dep, emp.get("departamento", ""))
            var_jornada.set(emp.get("jornada", "Normal"))
            fijar_entry(entry_h_manana, emp.get("horario_manana", ""))
            fijar_entry(entry_h_tarde, emp.get("horario_tarde", ""))
            try:
                hoy_es = ahora_local().strftime("%d/%m/%Y")
                with closing(abrir_bd()) as conn:
                    perms_hoy = [p for p in _cargar_permisos_sqlite(conn, num) if p["fecha"] == hoy_es]
                if perms_hoy:
                    partes_p = []
                    for p in perms_hoy:
                        h_ini = p["hora_inicio"][:5] if p["hora_inicio"] else "--:--"
                        h_fin = f"–{p['hora_fin'][:5]}" if p["hora_fin"] else " (en curso)"
                        partes_p.append(f"{p['concepto_nombre']} {h_ini}{h_fin} [{p['estado']}]")
                    lbl_permisos_hoy.config(text="Permisos hoy: " + " | ".join(partes_p))
            except Exception:
                log.exception("buscar_empleado_fichaje permisos hoy")
        actualizar_botones()
    except Exception:
        log.exception("buscar_empleado_fichaje")


def al_cambiar_numero_empleado(event=None):
    if event is not None and event.keysym in ("Tab", "Shift_L", "Shift_R", "Control_L", "Control_R",
                                              "Alt_L", "Alt_R", "Left", "Right", "Up", "Down", "Return"):
        return
    entry_clave.delete(0, tk.END)
    _ocultar_datos(refrescar=False)
    buscar_empleado_fichaje()


def _poner_botones(entrada, ini_pausa, fin_pausa, salida, permiso=False, en_permiso=False):
    gris = "#d3d3d3"
    btn_fin_pausa.config(text="FIN PERMISO / REINC." if en_permiso else "FIN PAUSA")
    for btn, activo, color in ((btn_entrada, entrada, "#4CAF50"), (btn_inicio_pausa, ini_pausa, "#FF9800"),
                               (btn_fin_pausa, fin_pausa, "#2196F3"), (btn_salida, salida, "#F44336")):
        if activo:
            btn.config(state=tk.NORMAL, bg=color, cursor="hand2")
        else:
            btn.config(state=tk.DISABLED, bg=gris, cursor="arrow")
    if permiso:
        btn_permiso_salida.config(state=tk.NORMAL, bg="#0F3D6E", fg="white", cursor="hand2")
    else:
        btn_permiso_salida.config(state=tk.DISABLED, bg=gris, fg="#666666", cursor="arrow")


def actualizar_botones(event=None):
    try:
        # FIX: Tormenta de hilos eliminada. Se delega en bucle_nube.
        num_emp = num_fichaje()
        if not num_emp:
            _poner_botones(False, False, False, False, permiso=False, en_permiso=False)
            if not empresa_activa():
                lbl_estado.config(text="No hay ninguna empresa activa: avise al administrador.", fg="#C62828")
            else:
                lbl_estado.config(text="Introduce tu Nº de empleado", fg="#777")
            return
        emp = empleados_db.get(num_emp)
        if not emp:
            _poner_botones(False, False, False, False, permiso=False, en_permiso=False)
            lbl_estado.config(text=f"Empleado no registrado en {nombre_empresa(separar_clave_empleado(num_emp)[0])}. "
                                   "Revisa la empresa o contacta con el administrador.", fg="#C62828")
            return
        if ES_MODO_JEFE:
            _poner_botones(False, False, False, False, permiso=False, en_permiso=False)
            lbl_estado.config(text="Modo consulta (__JEFE__): solo lectura", fg="#0F3D6E")
            return
        cod_emp_act = separar_clave_empleado(num_emp)[0]
        if _num_desbloqueado != num_emp:
            # SEC-07: Mantener neutro si no hay clave
            with closing(abrir_bd()) as conn:
                hay_conceptos = len(_conceptos_disponibles_empresa(cod_emp_act, solo_activos=True, conn=conn)) > 0
            _poner_botones(True, True, True, True, permiso=hay_conceptos, en_permiso=False)
            lbl_estado.config(text="Introduce tu clave para fichar o ver tu estado.", fg="#555")
            return
        if not emp.get("activo", True):
            _poner_botones(False, False, False, False, permiso=False, en_permiso=False)
            lbl_estado.config(text="Empleado de baja.", fg="#C62828")
            return
        with closing(abrir_bd()) as conn:
            estado, ultimo, pausa_ya_hecha, permiso_activo = estado_empleado_completo(conn, num_emp)
            hay_conceptos = len(_conceptos_disponibles_empresa(cod_emp_act, solo_activos=True, conn=conn)) > 0
        if estado == "FUERA":
            _poner_botones(True, False, False, False, permiso=False, en_permiso=False)
            est_lic = evaluar_licencia()
            if est_lic["estado"] == "ACTIVA":
                lbl_estado.config(text="Estado: FUERA de jornada", fg="#555")
            elif est_lic["estado"] == "PRUEBA":
                lbl_estado.config(text=f"Estado: FUERA de jornada ({est_lic['mensaje']})", fg="#555")
            else:
                lbl_estado.config(text="Estado: FUERA de jornada (avise a administración: licencia pendiente)", fg="#EF6C00")
        elif estado == "DENTRO":
            # Si ya completó la pausa en la jornada actual, el botón INICIO PAUSA queda inactivo
            _poner_botones(False, not pausa_ya_hecha, False, True, permiso=hay_conceptos, en_permiso=False)
            if pausa_ya_hecha:
                lbl_estado.config(text="Estado: TRABAJANDO (pausa completada)", fg="#2E7D32")
            else:
                lbl_estado.config(text="Estado: TRABAJANDO", fg="#2E7D32")
        elif estado == "PAUSA":
            en_perm = bool(permiso_activo is not None or (ultimo is not None and ultimo.get("origen") == "PERMISO_SALIDA"))
            _poner_botones(False, False, True, False, permiso=False, en_permiso=en_perm)
            if en_perm:
                nom_p = permiso_activo["concepto_nombre"] if permiso_activo else "Permiso / Salida autorizada"
                lbl_estado.config(text=f"Estado: EN PERMISO ({nom_p})", fg="#0F3D6E")
            else:
                lbl_estado.config(text="Estado: EN PAUSA", fg="#EF6C00")
        else:
            _poner_botones(False, False, False, False, permiso=False, en_permiso=False)
            lbl_estado.config(text="Jornada anterior SIN CERRAR: avisa al administrador", fg="#C62828")
    except Exception:
        log.exception("actualizar_botones")
        _poner_botones(False, False, False, False, permiso=False, en_permiso=False)
        lbl_estado.config(text="Error al consultar el estado (ver control_horario.log)", fg="#C62828")


# ==============================================================================
# 19. REGISTRO DE EVENTO DE FICHAJE (INTERFAZ)
# ==============================================================================
def registrar(tipo):
    if ES_MODO_JEFE:
        messagebox.showwarning("Modo consulta (JEFE)", "El perfil __JEFE__ es de solo lectura y no permite registrar fichajes.")
        return
    num = num_fichaje()
    if not validar_autenticacion_empleado(num):
        return
    try:
        res = registrar_evento(num, tipo)
    except ErrorFichaje as e:
        messagebox.showwarning("No se puede fichar", str(e))
        actualizar_botones()
        restaurar_foco_entrada(entry_clave)
        return
    except (sqlite3.Error, OSError) as e:
        log.exception("Error guardando el fichaje")
        messagebox.showerror("Error", f"Hubo un problema al guardar en la base de datos:\n{e}")
        restaurar_foco_entrada(entry_clave)
        return

    aviso_reloj = "" if res["desvio"] is not None else "\n(Hora no contrastada con servidor horario)"
    op_txt = "FIN PERMISO / REINCORPORACIÓN" if res.get("origen") == "PERMISO_REGRESO" else tipo
    texto_ok = (f"Fichaje guardado: {op_txt}\nNº registro: {res['id']}\nHora: {res['hora']}\nModalidad: {res['jornada']}\n"
                f"Sellado de Tiempo: {res['ts'][:19]}\nSello: {res['hash'][:16]}...{aviso_reloj}")
    fuera = False
    if tipo in ("ENTRADA", "SALIDA"):
        try:
            emp_f = empleados_db.get(num, {})
            fuera = evento_fuera_de_horario(num, emp_f, parse_local(res["fecha"], res["hora"]))
        except Exception:
            log.exception("Aviso de fichaje fuera de horario")
    if fuera:
        hor_txt = " / ".join(x for x in (emp_f.get("horario_manana", ""), emp_f.get("horario_tarde", "")) if x)
        registrar_auditoria(f"Empleado {num}", "FUERA_HORARIO", f"{tipo} a las {res['hora']} (horario {hor_txt})")
        messagebox.showwarning(
            "Fichaje FUERA DE HORARIO",
            texto_ok + f"\n\nATENCIÓN: este fichaje está FUERA de su horario ({hor_txt}).\n"
                       "Queda registrado y marcado como incidencia «Fichaje fuera de horario».")
    else:
        messagebox.showinfo("Registro Correcto", texto_ok)
    entry_clave.delete(0, tk.END)
    entry_num.delete(0, tk.END)
    if clave_empleado(empresa_activa(), EMPLEADO_POR_DEFECTO) in empleados_db:
        entry_num.insert(0, EMPLEADO_POR_DEFECTO)
    _ocultar_datos(refrescar=False)
    buscar_empleado_fichaje()
    restaurar_foco_entrada(entry_clave)


def abrir_dialogo_permiso_salida():
    if ES_MODO_JEFE:
        messagebox.showwarning("Modo consulta (JEFE)", "El perfil __JEFE__ es de solo lectura y no permite registrar fichajes.")
        return
    num = num_fichaje()
    if not validar_autenticacion_empleado(num):
        return
    try:
        with closing(abrir_bd()) as conn:
            estado, _, _, _ = estado_empleado_completo(conn, num)
            cod_emp = separar_clave_empleado(num)[0]
            conceptos = _conceptos_disponibles_empresa(cod_emp, solo_activos=True, conn=conn)
    except sqlite3.Error as e:
        log.exception("abrir_dialogo_permiso_salida")
        messagebox.showerror("Error", f"No se pudieron cargar los conceptos de permiso:\n{e}")
        restaurar_foco_entrada(entry_clave)
        return

    if estado != "DENTRO":
        messagebox.showwarning(
            "No disponible",
            f"Tu estado actual es «{estado}».\nDebes estar TRABAJANDO (dentro de jornada) para registrar una salida por permiso.",
        )
        actualizar_botones()
        restaurar_foco_entrada(entry_clave)
        return
    if not conceptos:
        messagebox.showwarning(
            "Sin conceptos activos",
            "No hay conceptos de permiso activos configurados para esta empresa.",
        )
        actualizar_botones()
        restaurar_foco_entrada(entry_clave)
        return

    d = tk.Toplevel(ventana)
    d.title("Permiso / Salida autorizada")
    d.transient(ventana)
    d.grab_set()
    d.resizable(False, False)

    emp_nombre = empleados_db.get(num, {}).get("nombre", num)
    tk.Label(d, text="Registrar salida por permiso o gestión externa",
             font=("Segoe UI", 10, "bold"), fg="#0F3D6E").pack(anchor="w", padx=14, pady=(12, 2))
    tk.Label(d, text=f"Trabajador: {num} · {emp_nombre}",
             font=("Segoe UI", 8, "bold"), fg="#444").pack(anchor="w", padx=14, pady=(0, 8))

    frm = tk.Frame(d)
    frm.pack(fill="x", padx=14, pady=2)

    tk.Label(frm, text="Concepto de permiso:", font=("Segoe UI", 8, "bold")).pack(anchor="w")
    etiquetas_c = [f"{c['nombre']} ({etiqueta_computo_permiso(c['computo'])})" for c in conceptos]
    combo_c = ttk.Combobox(frm, state="readonly", width=46, values=etiquetas_c)
    combo_c.current(0)
    combo_c.pack(fill="x", pady=(2, 4))

    lbl_regla_c = tk.Label(frm, text="", font=("Segoe UI", 8), fg="#0F3D6E", justify="left", wraplength=380)
    lbl_regla_c.pack(anchor="w", pady=(0, 8))

    tk.Label(frm, text="Motivo / Destino:", font=("Segoe UI", 8, "bold")).pack(anchor="w")
    entry_mot = tk.Entry(frm, width=48, font=("Segoe UI", 9))
    entry_mot.pack(fill="x", pady=(2, 6))

    tk.Label(frm, text="Justificante / referencia (opcional):", font=("Segoe UI", 8, "bold")).pack(anchor="w")
    entry_just = tk.Entry(frm, width=48, font=("Segoe UI", 9))
    entry_just.pack(fill="x", pady=(2, 6))

    def _refrescar_hint_concepto(event=None):
        idx = combo_c.current()
        c = conceptos[idx if idx >= 0 else 0]
        aprob = "Requiere aprobación (o enlace con preautorización)" if c.get("requiere_aprobacion", True) else "Aprobado automáticamente"
        just = "Motivo/justificante obligatorio" if c.get("requiere_justificante") else "Motivo opcional"
        lbl_regla_c.config(text=f"{aprob} · {just}")

    combo_c.bind("<<ComboboxSelected>>", _refrescar_hint_concepto)
    _refrescar_hint_concepto()

    def _cerrar():
        try:
            d.grab_release()
        except Exception:
            pass
        d.destroy()

    def _confirmar(event=None):
        idx = combo_c.current()
        c = conceptos[idx if idx >= 0 else 0]
        mot = entry_mot.get().strip()
        just = entry_just.get().strip()
        if c.get("requiere_justificante") and not mot and not just:
            messagebox.showwarning(
                "Justificante requerido",
                f"El concepto «{c['nombre']}» requiere indicar motivo o referencia de justificante.",
                parent=d,
            )
            entry_mot.focus_set()
            return
        try:
            res = registrar_evento(
                num,
                "INICIO PAUSA",
                origen="PERMISO_SALIDA",
                permiso_opts={"concepto": c, "motivo": mot, "justificante": just},
            )
        except ErrorFichaje as e:
            messagebox.showwarning("No se pudo iniciar la salida por permiso", str(e), parent=d)
            return
        except (sqlite3.Error, OSError) as e:
            log.exception("Error guardando permiso")
            messagebox.showerror("Error", f"Hubo un problema al guardar en la base de datos:\n{e}", parent=d)
            return

        _cerrar()
        aviso_reloj = "" if res["desvio"] is not None else "\n(Hora no contrastada con servidor horario)"
        nota_aprob = (
            "Pendiente de aprobación (o enlace con preautorización)"
            if c.get("requiere_aprobacion", True)
            else "Aprobado automáticamente"
        )
        messagebox.showinfo(
            "Salida por permiso registrada",
            f"Concepto: {c['nombre']} ({etiqueta_computo_permiso(c['computo'])})\n"
            f"Nº registro: {res['id']}\nHora: {res['hora']}\n{nota_aprob}.\n"
            f"Al regresar pulsa «FIN PERMISO / REINC.».\nSello: {res['hash'][:16]}...{aviso_reloj}",
        )
        entry_clave.delete(0, tk.END)
        entry_num.delete(0, tk.END)
        if clave_empleado(empresa_activa(), EMPLEADO_POR_DEFECTO) in empleados_db:
            entry_num.insert(0, EMPLEADO_POR_DEFECTO)
        _ocultar_datos(refrescar=False)
        buscar_empleado_fichaje()
        restaurar_foco_entrada(entry_clave)

    d.protocol("WM_DELETE_WINDOW", _cerrar)
    d.bind("<Escape>", lambda e: _cerrar())
    entry_mot.bind("<Return>", lambda e: _confirmar())
    entry_just.bind("<Return>", lambda e: _confirmar())

    marco_b = tk.Frame(d)
    marco_b.pack(fill="x", padx=14, pady=(6, 12))
    tk.Button(marco_b, text="Confirmar salida por permiso", bg="#0F3D6E", fg="white",
              font=("Segoe UI", 9, "bold"), command=_confirmar, cursor="hand2").pack(side="left", expand=True, fill="x", padx=(0, 6))
    tk.Button(marco_b, text="Cancelar", font=("Segoe UI", 9),
              command=_cerrar, cursor="hand2").pack(side="left")

    _centrar_dialogo_en_pantalla(d)
    entry_mot.focus_set()
    d.wait_window()


# ==============================================================================
# 20. COPIA DE SEGURIDAD PERIÓDICA
# ==============================================================================
def programar_backup_automatico():
    realizar_copia_seguridad(silencioso=True)
    ventana.after(14400000, programar_backup_automatico)


# ==============================================================================
# 21. PANEL DE ADMINISTRACIÓN: GESTIÓN DE EMPLEADOS Y AJUSTES
# ==============================================================================
def abrir_festivos(padre, num_inicial=""):
    """Ventana para introducir y consultar los días festivos de UN código de empleado (se abre desde
    Gestión de empleados). Los festivos se aplican solo al código seleccionado."""
    if not empleados_db:
        messagebox.showwarning("Festivos", "No hay empleados dados de alta.", parent=padre)
        return
    vf = tk.Toplevel(padre)
    vf.title("Días festivos por código de empleado")
    vf.transient(padre)
    cuerpo_f = _configurar_ventana_adaptable(vf, 540, 680, min_w=380, min_h=300, desplazable=True, padx=10, pady=10)

    etiquetas = {}   # texto del combo -> código de empleado
    for n in sorted(empleados_db, key=orden_empleado):
        etiquetas[f"{texto_empleado(n)}  [{empleados_db[n].get('jornada', 'Normal')}]"] = n
    tk.Label(cuerpo_f, text="Código de empleado al que se aplican los festivos:",
             font=("Segoe UI", 9, "bold")).pack(anchor="w", pady=(0, 2))
    combo_emp = ttk.Combobox(cuerpo_f, state="readonly", values=list(etiquetas), width=56)
    combo_emp.pack(fill="x")
    inicial = next((t for t, n in etiquetas.items() if n == str(num_inicial)), None)
    combo_emp.set(inicial or next(iter(etiquetas)))

    def num_sel():
        return etiquetas.get(combo_emp.get(), "")

    tk.Label(cuerpo_f, text="Días sueltos (DD/MM/AAAA). Puede escribir varios separados\n"
                            "por coma, punto y coma o espacio:", justify="left").pack(anchor="w", pady=(10, 2))
    marco_sueltos = tk.Frame(cuerpo_f)
    marco_sueltos.pack(fill="x")
    e_fechas = tk.Entry(marco_sueltos)
    e_fechas.pack(side="left", fill="x", expand=True)
    btn_sueltos = tk.Button(marco_sueltos, text="Añadir día(s)", bg="#4CAF50", fg="white",
                            font=("Segoe UI", 9, "bold"))
    btn_sueltos.pack(side="left", padx=(6, 0))

    tk.Label(cuerpo_f, text="Intervalo de días (ambos incluidos, formato DD/MM/AAAA):",
             justify="left").pack(anchor="w", pady=(10, 2))
    marco_int = tk.Frame(cuerpo_f)
    marco_int.pack(fill="x")
    tk.Label(marco_int, text="Desde").pack(side="left")
    e_desde = tk.Entry(marco_int, width=12)
    e_desde.pack(side="left", padx=(4, 10))
    tk.Label(marco_int, text="Hasta").pack(side="left")
    e_hasta = tk.Entry(marco_int, width=12)
    e_hasta.pack(side="left", padx=(4, 6))
    btn_intervalo = tk.Button(marco_int, text="Añadir intervalo", bg="#4CAF50", fg="white",
                              font=("Segoe UI", 9, "bold"))
    btn_intervalo.pack(side="left", padx=(6, 0))

    tk.Label(cuerpo_f, text="Descripción (opcional, se aplica a lo que añada):").pack(anchor="w", pady=(10, 2))
    e_desc = tk.Entry(cuerpo_f)
    e_desc.pack(fill="x")

    tk.Label(cuerpo_f, text="Festivos de este código (puede seleccionar varios):").pack(anchor="w", pady=(10, 2))
    marco_lista = tk.Frame(cuerpo_f)
    marco_lista.pack(fill="both", expand=True, pady=(0, 8))
    barra = tk.Scrollbar(marco_lista)
    lista = tk.Listbox(marco_lista, yscrollcommand=barra.set, font=("Consolas", 10), exportselection=False,
                       selectmode="extended")
    barra.config(command=lista.yview)
    barra.pack(side="right", fill="y")
    lista.pack(side="left", fill="both", expand=True)
    claves = []

    def refrescar():
        lista.delete(0, "end")
        del claves[:]
        n_sel = num_sel()
        fest = _festivos(n_sel)
        for f in festivos_ordenados(n_sel):
            claves.append(f)
            desc = fest.get(f, "")
            lista.insert("end", f"{f}  {desc}".rstrip())

    def mostrar(res):
        refrescar()
        hubo = bool(res["nuevos"] or res["existentes"])
        if res.get("error_empleado"):
            messagebox.showwarning("Festivos", res["error_empleado"], parent=vf)
            return False
        if not hubo:
            messagebox.showwarning("Festivos", resumen_festivos(res) or "No se reconoció ninguna fecha válida.",
                                   parent=vf)
        elif res["invalidas"] or res["omitidos"] or res["errores"] or res["error_intervalo"]:
            messagebox.showwarning("Festivos", resumen_festivos(res), parent=vf)
        else:
            messagebox.showinfo("Festivos", resumen_festivos(res), parent=vf)
        return hubo

    def anadir_sueltos(event=None):
        texto = e_fechas.get().strip()
        if not texto:
            messagebox.showwarning("Festivos", "Escriba al menos una fecha (DD/MM/AAAA).", parent=vf)
            return
        if mostrar(anadir_festivos(num_sel(), texto, e_desc.get())):
            e_fechas.delete(0, "end")
        e_fechas.focus_set()

    def anadir_intervalo(event=None):
        desde, hasta = e_desde.get().strip(), e_hasta.get().strip()
        if not desde or not hasta:
            messagebox.showwarning("Festivos", "Indique las fechas Desde y Hasta (DD/MM/AAAA).", parent=vf)
            return
        res = anadir_festivos(num_sel(), "", e_desc.get(), intervalo=(desde, hasta))
        if mostrar(res):
            e_desde.delete(0, "end")
            e_hasta.delete(0, "end")
        e_desde.focus_set()

    def quitar():
        sel = lista.curselection()
        if not sel:
            messagebox.showwarning("Festivos", "Seleccione uno o varios festivos de la lista.", parent=vf)
            return
        fechas = [claves[i] for i in sel]
        n_sel = num_sel()
        if messagebox.askyesno("Quitar festivos",
                               f"¿Quitar {len(fechas)} festivo(s) ({_texto_fechas(fechas)}) del empleado {n_sel}?\n"
                               "Solo se quitan de este código. Los marcajes automáticos ya anulados NO se "
                               "restauran.", parent=vf):
            for f in fechas:
                quitar_festivo(n_sel, f)
            refrescar()

    combo_emp.bind("<<ComboboxSelected>>", lambda ev: refrescar())
    btn_sueltos.config(command=anadir_sueltos)
    btn_intervalo.config(command=anadir_intervalo)
    e_fechas.bind("<Return>", anadir_sueltos)
    e_desde.bind("<Return>", anadir_intervalo)
    e_hasta.bind("<Return>", anadir_intervalo)
    marco_btn = tk.Frame(cuerpo_f)
    marco_btn.pack(fill="x", pady=(0, 4))
    tk.Button(marco_btn, text="Quitar seleccionados", command=quitar).pack(side="left", fill="x", expand=True,
                                                                           padx=(0, 4))
    tk.Button(marco_btn, text="Cerrar", command=vf.destroy).pack(side="left", fill="x", expand=True, padx=(4, 0))
    refrescar()
    e_fechas.focus_set()




_refresco_gestor = None   # refresco de la ventana de gestión abierta (cambios llegados de la nube)


def abrir_empresas(padre, al_cambiar=None):
    """Alta, nombre, icono (con ancho/alto ajustables), activa/inactiva y baja de empresas."""
    ve = tk.Toplevel(padre)
    ve.title("Empresas")
    ve.transient(padre)
    ve.grab_set()
    cuerpo_e = _configurar_ventana_adaptable(ve, 640, 680, min_w=420, min_h=320, desplazable=True, padx=12, pady=10)
    estado = {"icono": ""}

    tk.Label(cuerpo_e, text="Empresas dadas de alta", font=("Segoe UI", 10, "bold")).pack(anchor="w")
    marco_lista = tk.Frame(cuerpo_e)
    marco_lista.pack(fill="both", expand=True, pady=4)
    lista = tk.Listbox(marco_lista, height=7, font=("Segoe UI", 9), exportselection=False)
    barra = ttk.Scrollbar(marco_lista, orient="vertical", command=lista.yview)
    lista.configure(yscrollcommand=barra.set)
    barra.pack(side="right", fill="y")
    lista.pack(side="left", fill="both", expand=True)

    marco = tk.Frame(cuerpo_e)
    marco.pack(fill="x", pady=4)
    tk.Label(marco, text="Nº empresa (letras y números):").grid(row=0, column=0, sticky="e", padx=4, pady=2)
    e_cod = tk.Entry(marco, width=24)
    e_cod.grid(row=0, column=1, sticky="w", padx=4, pady=2)
    tk.Label(marco, text="Nombre:").grid(row=1, column=0, sticky="e", padx=4, pady=2)
    e_nom = tk.Entry(marco, width=36)
    e_nom.grid(row=1, column=1, sticky="w", padx=4, pady=2)
    v_activa = tk.BooleanVar(value=True)
    tk.Checkbutton(marco, text="Empresa ACTIVA (permite fichar)",
                   variable=v_activa).grid(row=2, column=1, sticky="w", padx=4, pady=2)
    v_auto_e = tk.BooleanVar(value=True)
    tk.Checkbutton(marco, text="Marcaje automático en esta empresa", variable=v_auto_e).grid(
        row=3, column=1, sticky="w", padx=4, pady=2)
    tk.Label(marco, text="Tolerancia (min):").grid(row=4, column=0, sticky="e", padx=4, pady=2)
    fila_tol = tk.Frame(marco)
    fila_tol.grid(row=4, column=1, sticky="w", padx=4, pady=2)
    e_tol = tk.Entry(fila_tol, width=6)
    e_tol.pack(side="left")
    tk.Label(fila_tol, text="vacío = la general del sistema", font=("Segoe UI", 8), fg="#666").pack(side="left", padx=6)

    tk.Label(marco, text="Icono / Logo:").grid(row=5, column=0, sticky="ne", padx=4, pady=4)
    fila_ico = tk.Frame(marco)
    fila_ico.grid(row=5, column=1, sticky="w", padx=4, pady=4)
    lbl_ico = tk.Label(fila_ico, text="(sin icono)", relief="groove", padx=6, pady=4)
    lbl_ico.pack(side="left", padx=(0, 8))

    tk.Label(marco, text="Tamaño icono (px):").grid(row=6, column=0, sticky="e", padx=4, pady=2)
    fila_dim = tk.Frame(marco)
    fila_dim.grid(row=6, column=1, sticky="w", padx=4, pady=2)
    tk.Label(fila_dim, text="Ancho:").pack(side="left")
    v_ico_w = tk.StringVar(value="64")
    sp_ico_w = tk.Spinbox(fila_dim, from_=16, to=300, width=5, textvariable=v_ico_w)
    sp_ico_w.pack(side="left", padx=(2, 8))
    tk.Label(fila_dim, text="Alto:").pack(side="left")
    v_ico_h = tk.StringVar(value="64")
    sp_ico_h = tk.Spinbox(fila_dim, from_=16, to=300, width=5, textvariable=v_ico_h)
    sp_ico_h.pack(side="left", padx=(2, 8))
    v_ico_prop = tk.BooleanVar(value=True)
    tk.Checkbutton(fila_dim, text="Mantener proporción", variable=v_ico_prop).pack(side="left")

    def _dims_icono_form():
        return (
            _norm_dim_icono(v_ico_w.get(), 64),
            _norm_dim_icono(v_ico_h.get(), 64),
            bool(v_ico_prop.get()),
        )

    def mostrar_icono(*_):
        img = None
        if estado["icono"] and ImageTk is not None:
            try:
                w, h, mp = _dims_icono_form()
                im = Image.open(io.BytesIO(base64.b64decode(estado["icono"]))).convert("RGBA")
                im = _redimensionar_imagen_pil(im, w, h, mp)
                # En la vista previa limitamos a 180x100 para no desbordar el diálogo
                if im.width > 180 or im.height > 100:
                    im = _redimensionar_imagen_pil(im, 180, 100, True)
                img = ImageTk.PhotoImage(im)
            except Exception:
                img = None
        lbl_ico.config(image=img or "", text="" if img else "(sin icono)")
        lbl_ico.image = img

    sp_ico_w.config(command=mostrar_icono)
    sp_ico_h.config(command=mostrar_icono)
    sp_ico_w.bind("<KeyRelease>", mostrar_icono)
    sp_ico_h.bind("<KeyRelease>", mostrar_icono)
    v_ico_prop.trace_add("write", mostrar_icono)

    def elegir_icono():
        ruta = filedialog.askopenfilename(
            title="Icono de la empresa", parent=ve,
            filetypes=[("Imágenes", "*.png *.jpg *.jpeg *.gif *.bmp *.ico"), ("Todos", "*.*")])
        if not ruta:
            return
        try:
            estado["icono"] = preparar_icono_empresa(ruta)
        except Exception as e:
            messagebox.showerror("Icono", f"No se pudo leer la imagen:\n{e}", parent=ve)
            return
        mostrar_icono()

    def quitar_icono():
        estado["icono"] = ""
        mostrar_icono()

    btns_ico = tk.Frame(fila_ico)
    btns_ico.pack(side="left")
    tk.Button(btns_ico, text="Elegir imagen...", font=("Segoe UI", 8), command=elegir_icono).pack(side="left")
    tk.Button(btns_ico, text="Quitar", font=("Segoe UI", 8), command=quitar_icono).pack(side="left", padx=4)

    def recargar():
        lista.delete(0, tk.END)
        for c, d in empresas_ordenadas():
            num_emp = sum(1 for k in empleados_db if separar_clave_empleado(k)[0] == c)
            marca = ("" if d["activa"] else "   [INACTIVA]") + ("" if d.get("marcaje_auto", True) else "   [sin marcaje auto]")
            lista.insert(tk.END, f"{c} - {d['nombre']}   ({num_emp} empleado/s){marca}")

    def limpiar():
        e_cod.config(state="normal")
        e_cod.delete(0, tk.END)
        e_nom.delete(0, tk.END)
        v_activa.set(True)
        v_auto_e.set(True)
        e_tol.delete(0, tk.END)
        v_ico_w.set("64")
        v_ico_h.set("64")
        v_ico_prop.set(True)
        quitar_icono()
        lista.selection_clear(0, tk.END)

    def al_seleccionar(event=None):
        sel = lista.curselection()
        if not sel:
            return
        cod = lista.get(sel[0]).split(" - ")[0]
        d = empresas_cfg().get(cod)
        if not d:
            return
        e_cod.config(state="normal")
        e_cod.delete(0, tk.END)
        e_cod.insert(0, cod)
        e_cod.config(state="readonly")   # el código no se cambia (los empleados dependen de él)
        e_nom.delete(0, tk.END)
        e_nom.insert(0, d["nombre"])
        v_activa.set(d["activa"])
        v_auto_e.set(d.get("marcaje_auto", True))
        e_tol.delete(0, tk.END)
        if d.get("tolerancia_min") is not None:
            e_tol.insert(0, str(d["tolerancia_min"]))
        v_ico_w.set(str(_norm_dim_icono(d.get("icono_ancho"), 64)))
        v_ico_h.set(str(_norm_dim_icono(d.get("icono_alto"), 64)))
        v_ico_prop.set(bool(d.get("icono_mantener_prop", True)))
        estado["icono"] = d["icono_png_b64"]
        mostrar_icono()

    def notificar():
        recargar()
        nube_disparar()
        if al_cambiar:
            al_cambiar()

    def guardar_empresa():
        if ES_MODO_JEFE:
            messagebox.showinfo(
                "Solo lectura",
                "Este equipo está en modo consulta (JEFE — solo lectura).\n"
                "Las empresas se gestionan desde Supabase.",
                parent=ve,
            )
            return
        cod = e_cod.get().strip().upper()
        nom = e_nom.get().strip()
        if CLAVE_ID_CLOUD and cod != EMPRESA_BASE:
            messagebox.showwarning(
                "Empresa",
                f"Este equipo solo puede modificar su propia empresa ({EMPRESA_BASE}).\n"
                "Las empresas nuevas se dan de alta desde Supabase.",
                parent=ve,
            )
            return
        if not validar_codigo_empresa(cod):
            messagebox.showwarning("Empresa", "El Nº de empresa solo admite letras y números (sin espacios ni "
                                   "símbolos), con la longitud que desee.", parent=ve)
            return
        if not nom or len(nom) > 80:
            messagebox.showwarning("Empresa", "Indique un nombre (máximo 80 caracteres).", parent=ve)
            return
        txt_tol = e_tol.get().strip()
        if txt_tol and (not txt_tol.isdigit() or not 1 <= int(txt_tol) <= 240):
            messagebox.showwarning("Empresa", "La tolerancia debe ser un número de minutos entre 1 y 240 (o vacía).",
                                   parent=ve)
            return
        try:
            ico_w = int(v_ico_w.get().strip())
            ico_h = int(v_ico_h.get().strip())
            if not (16 <= ico_w <= 300 and 16 <= ico_h <= 300):
                raise ValueError
        except ValueError:
            messagebox.showwarning("Empresa", "El ancho y el alto del icono deben estar entre 16 y 300 píxeles.",
                                   parent=ve)
            return
        todas = empresas_todas()
        previa = todas.get(cod)
        accion = "Modificada" if previa and not previa["eliminada"] else "Alta de"
        if accion == "Alta de" and e_cod.cget("state") == "readonly":
            accion = "Modificada"
        todas[cod] = {"nombre": nom, "activa": bool(v_activa.get()), "icono_png_b64": estado["icono"],
                      "actualizado": utc_ahora_iso(), "eliminada": False, "marcaje_auto": bool(v_auto_e.get()),
                      "tolerancia_min": int(txt_tol) if txt_tol else None,
                      "icono_ancho": ico_w, "icono_alto": ico_h,
                      "icono_mantener_prop": bool(v_ico_prop.get())}
        config["empresas"] = todas
        guardar_configuracion()
        registrar_auditoria("Admin", "EMPRESA", f"{accion} empresa {cod} - {nom} "
                            f"({'activa' if v_activa.get() else 'INACTIVA'}, marcaje auto "
                            f"{'sí' if v_auto_e.get() else 'no'}, tolerancia {txt_tol or 'general'}, "
                            f"icono {ico_w}x{ico_h})")
        log.info("%s empresa %s - %s (activa=%s, icono=%sx%s)", accion, cod, nom, v_activa.get(), ico_w, ico_h)
        notificar()
        limpiar()

    def eliminar_empresa():
        cod = e_cod.get().strip().upper()
        todas = empresas_todas()
        if cod not in todas or todas[cod]["eliminada"]:
            return
        if ES_MODO_JEFE:
            messagebox.showinfo(
                "Solo lectura",
                "Este equipo está en modo consulta (JEFE — solo lectura).",
                parent=ve,
            )
            return
        if cod == EMPRESA_BASE:
            messagebox.showwarning("Empresa", f"La empresa {EMPRESA_BASE} no se puede eliminar (puede cambiar su nombre o "
                                   "marcarla como inactiva).", parent=ve)
            return
        if any(separar_clave_empleado(k)[0] == cod for k in empleados_db):
            messagebox.showwarning("Empresa", "La empresa tiene empleados: no se puede eliminar.\n"
                                   "Márquela como INACTIVA para que no se pueda fichar.", parent=ve)
            return
        if not messagebox.askyesno("Empresa", f"¿Eliminar la empresa {cod} - {todas[cod]['nombre']}?", parent=ve):
            return
        nom = todas[cod]["nombre"]
        todas[cod].update({"eliminada": True, "activa": False, "actualizado": utc_ahora_iso()})
        config["empresas"] = todas
        if config.get("empresa_activa") == cod:
            config["empresa_activa"] = empresa_activa()
        guardar_configuracion()
        registrar_auditoria("Admin", "EMPRESA", f"Eliminada empresa {cod} - {nom}")
        notificar()
        limpiar()

    lista.bind("<<ListboxSelect>>", al_seleccionar)
    if ES_MODO_JEFE:
        tk.Label(
            cuerpo_e,
            text="Modo consulta (JEFE — solo lectura): las empresas se gestionan desde Supabase.",
            fg="#B71C1C", font=("Segoe UI", 8, "italic"),
        ).pack(anchor="w", pady=(2, 2))
    elif CLAVE_ID_CLOUD:
        tk.Label(
            cuerpo_e,
            text=f"Empresa asignada a este equipo: {EMPRESA_BASE}. Las empresas nuevas se dan de alta desde Supabase.",
            fg="#1565C0", font=("Segoe UI", 8, "italic"),
        ).pack(anchor="w", pady=(2, 2))

    botones = tk.Frame(cuerpo_e)
    botones.pack(fill="x", pady=(6, 0))
    btn_guardar = tk.Button(botones, text="Guardar empresa", bg="#4CAF50", fg="white", font=("Segoe UI", 9, "bold"),
                            command=guardar_empresa)
    btn_guardar.pack(side="left", padx=(0, 6))
    btn_nueva = tk.Button(botones, text="Nueva", font=("Segoe UI", 9), command=limpiar)
    btn_eliminar = tk.Button(botones, text="Eliminar", font=("Segoe UI", 9), command=eliminar_empresa)
    if not CLAVE_ID_CLOUD:
        btn_nueva.pack(side="left", padx=(0, 6))
        btn_eliminar.pack(side="left")
    elif ES_MODO_JEFE:
        btn_guardar.config(state="disabled")

    def cerrar():
        try:
            ve.grab_release()
        except Exception:
            pass
        ve.destroy()

    tk.Button(botones, text="Cerrar", font=("Segoe UI", 9), command=cerrar).pack(side="right")
    ve.protocol("WM_DELETE_WINDOW", cerrar)
    recargar()
    if CLAVE_ID_CLOUD and lista.size() > 0:
        lista.selection_set(0)
        al_seleccionar()


ARCHIVO_REINICIOS = os.path.join(BASE_DIR, "ARCHIVO_REINICIOS")


def reiniciar_datos_dialogo(padre, cerrar_gestor=None):
    if ES_MODO_JEFE:
        messagebox.showwarning("Denegado", "El modo JEFE no puede reiniciar los datos.")
        return
    """Borra fichajes, correcciones, empleados, empresas y festivos (PC y nube) para empezar de cero.
    Antes hace una copia cifrada y deja un ARCHIVO legal (conservación 4 años, art. 34.9 ET).
    Conserva la licencia, la clave de sellado, la contraseña de administrador y los ajustes."""
    global _nube_bloqueo_reinicio, _nube_hash_empleados
    if not pedir_admin(padre, "Contraseña de administrador para REINICIAR TODOS LOS DATOS:", forzar=True):
        return
    solo_local = _nube_bloqueo_reinicio
    nube_conectada = False
    if not solo_local and _CLOUD_SYNC_DISPONIBLE:
        nube_conectada = _nube_reintentar_conexion()
        if nube_conectada and not hasattr(nube_ace, "vaciar_nube"):
            messagebox.showerror("Reiniciar datos", "El ace_cloud_sync.py instalado es antiguo: instale el de la "
                                 "actualizado antes de reiniciar.", parent=padre)
            return
    if solo_local:
        alcance = ("SOLO ESTE EQUIPO. La nube ya fue reiniciada desde otro equipo: después se descargarán "
                   "las empresas, empleados y fichajes nuevos de la nube.")
    elif nube_conectada:
        alcance = ("ESTE EQUIPO y LA NUBE (afecta a TODOS los equipos y tablets). Los demás PC quedarán "
                   "bloqueados hasta que pulsen también «Reiniciar datos».")
    else:
        if not messagebox.askyesno(
                "Reiniciar datos - sin nube",
                "No hay conexión con la nube.\n\nSi este equipo usa la nube, NO continúe: al reconectar volvería a "
                "descargar los datos antiguos. Reinicie cuando haya conexión.\n\n¿Continuar SOLO en este equipo?",
                icon="warning", default="no", parent=padre):
            return
        alcance = "SOLO ESTE EQUIPO (sin nube)."
    texto = simpledialog.askstring(
        "Reiniciar datos",
        "Se BORRARÁN todos los fichajes, correcciones, empleados, empresas y festivos.\n"
        f"Alcance: {alcance}\n\n"
        "Antes se hará una copia cifrada y un archivo en la carpeta ARCHIVO_REINICIOS (consérvelo 4 años, "
        "art. 34.9 ET). Se conservan la licencia, la contraseña de administrador y los ajustes.\n\n"
        "Escriba BORRAR para confirmar:", parent=padre)
    if (texto or "").strip().upper() != "BORRAR":
        messagebox.showinfo("Reiniciar datos", "Operación cancelada. No se ha borrado nada.", parent=padre)
        return
    clave_nube = None
    if nube_conectada:
        tiene_rpc = hasattr(nube_ace, "reiniciar_nube_rpc")
        if not tiene_rpc:
            try:
                tiene_rpc = hasattr(nube_ace, "existe_rpc_reinicio") and bool(nube_ace.existe_rpc_reinicio())
            except Exception as e:
                log.warning("No se pudo comprobar la función de reinicio de la nube: %s", e)
                tiene_rpc = hasattr(nube_ace, "reiniciar_nube_rpc")
        if tiene_rpc:
            clave_nube = pedir_secreto_dialogo(
                padre, "Clave de reinicio de la nube",
                "Escriba la CLAVE DE REINICIO DE LA NUBE\n(configurada en Supabase):")
            if not clave_nube:
                messagebox.showinfo("Reiniciar datos", "Operación cancelada. No se ha borrado nada.", parent=padre)
                return
    if not _nube_lock.acquire(timeout=60):
        messagebox.showerror("Reiniciar datos", "La sincronización con la nube está ocupada. Inténtelo de nuevo.",
                             parent=padre)
        return
    sello = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    carpeta = os.path.join(ARCHIVO_REINICIOS, f"reinicio_{sello}")
    try:
        if not realizar_copia_seguridad(silencioso=True):
            if not messagebox.askyesno("Reiniciar datos", "La copia cifrada ha dado errores (ver log).\n"
                                       "¿Continuar de todos modos? Se guardará igualmente el archivo sin cifrar.",
                                       icon="warning", default="no", parent=padre):
                return
        os.makedirs(carpeta, exist_ok=True)
        for ruta in (ARCHIVO_CONFIG, ARCHIVO_ANCLA, ARCHIVO_VERSION):
            if os.path.exists(ruta):
                shutil.copy2(ruta, carpeta)
        filas_lic = []
        if os.path.exists(ARCHIVO_BD):
            with closing(abrir_bd()) as conn:
                filas_lic = conn.execute(
                    "SELECT clave, datos_json, firma_hmac, actualizado_utc FROM estado_licencia").fetchall()
        # 1) Nube primero: si falla, no se toca nada local
        epoch = _nube_epoch_remota if solo_local else ""
        if nube_conectada:
            epoch = uuid.uuid4().hex
            if clave_nube is not None:
                nube_ace.reiniciar_nube_rpc(clave_nube, epoch, utc_ahora_iso())
            else:
                nube_ace.vaciar_nube()
                nube_ace.escribir_epoch(epoch, utc_ahora_iso())
        # 2) Archivo de los datos locales (se mueven, no se copian)
        for ruta in (ARCHIVO_BD, ARCHIVO_EMPLEADOS, ARCHIVO_EMPLEADOS + ".bak", ARCHIVO_REGISTRO):
            if os.path.exists(ruta):
                os.replace(ruta, os.path.join(carpeta, os.path.basename(ruta)))
        # 3) Base de datos nueva, conservando el estado de licencia/prueba
        if not inicializar_base_datos():
            raise OSError("No se pudo crear la base de datos nueva.")
        with closing(abrir_bd()) as conn:
            conn.executemany("INSERT OR REPLACE INTO estado_licencia (clave, datos_json, firma_hmac, actualizado_utc) "
                             "VALUES (?,?,?,?)", filas_lic)
            conn.commit()
        # 4) Anclas: solo se conservan las de licencia (L|...)
        if os.path.exists(ARCHIVO_ANCLA):
            with open(ARCHIVO_ANCLA, "r", encoding="utf-8", errors="replace") as f:
                lineas = [ln for ln in f if ln.startswith("L|")]
            with open(ARCHIVO_ANCLA, "w", encoding="utf-8") as f:
                f.writelines(lineas)
        try:
            if os.path.exists(ARCHIVO_MARCA_BD):
                os.remove(ARCHIVO_MARCA_BD)
        except OSError:
            pass
        # 5) Empleados, empresas y festivos a cero
        empleados_db.clear()
        escribir_json_atomico(ARCHIVO_EMPLEADOS, {})
        config["empresas"] = {EMPRESA_BASE: _norm_empresa({"nombre": "ACE", "actualizado": utc_ahora_iso()})}
        config["empresa_activa"] = EMPRESA_BASE
        config["festivos"] = {}
        config["nube_epoch"] = epoch
        guardar_configuracion()
        _nube_bloqueo_reinicio = False
        _nube_hash_empleados = None
        while not _nube_cola.empty():
            _nube_cola.get_nowait()
        _invalidar_cache_licencia()
        registrar_auditoria("Admin", "REINICIO", f"Datos reiniciados ({alcance}) Archivo: {carpeta}")
        log.warning("REINICIO DE DATOS realizado. Alcance: %s Archivo: %s", alcance, carpeta)
    except Exception as e:
        log.exception("Reinicio de datos")
        txt = str(e)
        if "28P01" in txt or "incorrecta" in txt.lower():
            detalle = "La clave de reinicio de la nube es incorrecta. No se ha borrado nada."
        elif "P0001" in txt or "inalterable" in txt.lower():
            detalle = ("La nube protege los registros contra borrado y no tiene la función ace_reiniciar_nube.\n"
                       "Revise la función de reinicio en Supabase y vuelva a pulsar Reiniciar datos.\n"
                       "No se ha borrado nada en este equipo.")
        else:
            detalle = f"{txt}\n\nCopia de la configuración en:\n{carpeta}"
        messagebox.showerror("Reiniciar datos", f"No se pudo completar el reinicio:\n{detalle}", parent=padre)
        return
    finally:
        _nube_lock.release()
    if cerrar_gestor:
        try:
            cerrar_gestor()
        except Exception:
            pass
    refrescar_combo_empresas()
    try:
        entry_clave.delete(0, tk.END)
        buscar_empleado_fichaje()
    except (NameError, tk.TclError):
        pass
    nube_disparar()
    messagebox.showinfo(
        "Datos reiniciados",
        f"Reinicio completado ({alcance})\n\nArchivo de los datos anteriores (consérvelo 4 años):\n{carpeta}\n\n"
        "Siguientes pasos:\n · Gestionar empleados > Empresas...: cambie el nombre de la empresa 1 y añada las demás.\n"
        " · Dé de alta los empleados.\n · En cada tablet: Ajustes > Aplicaciones > Control Horario > Almacenamiento > "
        "Borrar datos, y vuelva a conectar la nube.\n · En los demás PC: pulse también «Reiniciar datos».")


def abrir_gestor_empleados():
    global ventana_gestor_ref
    if ventana_gestor_ref is not None and ventana_gestor_ref.winfo_exists():
        messagebox.showwarning("Aviso", "La ventana de Gestión de Empleados ya se encuentra abierta.")
        ventana_gestor_ref.lift()
        ventana_gestor_ref.focus_force()
        return
    if not pedir_admin():
        restaurar_foco_entrada()
        return
    
    registrar_auditoria("Admin", "ACCESO", "Apertura de Gestión de Empleados")

    vent_admin = tk.Toplevel(ventana)
    ventana_gestor_ref = vent_admin
    vent_admin.title("Gestión de Empleados")
    cuerpo = _configurar_ventana_adaptable(vent_admin, 620, 910, min_w=420, min_h=300, desplazable=True, padx=15, pady=15)
    vent_admin.lift()
    vent_admin.focus_force()

    def on_close_gestor():
        global ventana_gestor_ref, _refresco_gestor, _admin_valido_hasta, _cloud_admin_session
        ventana_gestor_ref = None
        _refresco_gestor = None
        _admin_valido_hasta = 0.0  # SEC-09: Invalidar sesión al salir
        _cloud_admin_session = None
        _lienzos_desplazables.pop(str(vent_admin), None)
        vent_admin.destroy()
        restaurar_foco_entrada()

    vent_admin.protocol("WM_DELETE_WINDOW", on_close_gestor)

    tk.Label(cuerpo, text="Listado y Modificación de Empleados", font=("Segoe UI", 12, "bold")).pack(pady=(0, 8))

    marco_emp_g = tk.Frame(cuerpo)
    marco_emp_g.pack(fill="x", pady=4)
    tk.Label(marco_emp_g, text="Empresa:", font=("Segoe UI", 9, "bold"), width=12, anchor="w").pack(side="left", padx=5)
    combo_emp_g = ttk.Combobox(marco_emp_g, state="readonly", width=28)
    combo_emp_g.pack(side="left", padx=5)

    marco_select = tk.Frame(cuerpo)
    marco_select.pack(fill="x", pady=4)
    tk.Label(marco_select, text="Seleccionar:", font=("Segoe UI", 9, "bold"), width=12, anchor="w").pack(side="left", padx=5)
    combo_empleados = ttk.Combobox(marco_select, state="readonly", width=32)
    combo_empleados.pack(side="left", padx=5)

    def empresa_gestor():
        return cod_de_etiqueta(combo_emp_g.get())

    def clave_formulario(num_local=None):
        return clave_empleado(empresa_gestor(), e_num.get() if num_local is None else num_local)

    def actualizar_combo_emp_g():
        combo_emp_g['values'] = [etiqueta_empresa(c, marcar_inactiva=True) for c, _ in empresas_ordenadas()]
        actual = empresa_gestor() or empresa_activa() or EMPRESA_BASE
        combo_emp_g.set(etiqueta_empresa(actual, marcar_inactiva=True))

    def actualizar_lista_combo():
        cod = empresa_gestor()
        previo = combo_empleados.get()
        valores = [f"{separar_clave_empleado(n)[1]} - {d.get('nombre', '')}"
                   for n, d in sorted(empleados_db.items()) if separar_clave_empleado(n)[0] == cod]
        combo_empleados['values'] = valores
        combo_empleados.set(previo if previo in valores else "")

    actualizar_combo_emp_g()
    actualizar_lista_combo()

    tk.Frame(cuerpo, height=2, bd=1, relief="sunken").pack(fill="x", pady=8)
    marco = tk.Frame(cuerpo)
    marco.pack(fill="x")

    tk.Label(marco, text="Nº Empleado:").grid(row=0, column=0, sticky="e", pady=4, padx=5)
    e_num = tk.Entry(marco, width=22)
    e_num.grid(row=0, column=1, sticky="w", pady=4, padx=5)
    tk.Label(marco, text="Nombre y Apellidos:").grid(row=1, column=0, sticky="e", pady=4, padx=5)
    e_nom = tk.Entry(marco, width=30)
    e_nom.grid(row=1, column=1, sticky="w", pady=4, padx=5)
    tk.Label(marco, text="Departamento:").grid(row=2, column=0, sticky="e", pady=4, padx=5)
    e_dep = tk.Entry(marco, width=30)
    e_dep.grid(row=2, column=1, sticky="w", pady=4, padx=5)

    tk.Label(marco, text="Jornada Base:").grid(row=3, column=0, sticky="e", pady=6, padx=5)
    mj = tk.Frame(marco)
    mj.grid(row=3, column=1, sticky="w", pady=4, padx=5)
    v_jor_admin = tk.StringVar(value="Normal")
    for texto in TIPOS_JORNADA:
        tk.Radiobutton(mj, text=texto, variable=v_jor_admin, value=texto).pack(side="left", padx=2)

    tk.Label(marco, text="Horario Mañana (HH:MM-HH:MM):").grid(row=4, column=0, sticky="e", pady=4, padx=5)
    e_man = tk.Entry(marco, width=22)
    e_man.grid(row=4, column=1, sticky="w", pady=4, padx=5)
    tk.Label(marco, text="Horario Tarde (HH:MM-HH:MM):").grid(row=5, column=0, sticky="e", pady=4, padx=5)
    e_tar = tk.Entry(marco, width=22)
    e_tar.grid(row=5, column=1, sticky="w", pady=4, padx=5)
    tk.Label(marco, text="Horas/día pactadas (p. ej. 8):").grid(row=6, column=0, sticky="e", pady=4, padx=5)
    e_horas = tk.Entry(marco, width=10)
    e_horas.grid(row=6, column=1, sticky="w", pady=4, padx=5)

    tk.Label(marco, text="Clave Usuario (8-15):").grid(row=7, column=0, sticky="e", pady=4, padx=5)
    marco_pwd = tk.Frame(marco)
    marco_pwd.grid(row=7, column=1, sticky="w", pady=4, padx=5)
    e_pwd = tk.Entry(marco_pwd, width=16, show="*")
    e_pwd.pack(side="left", padx=(0, 4))
    ver_clave_var = tk.BooleanVar(value=False)

    def alternar_ver_clave():
        ver_clave_var.set(not ver_clave_var.get())
        e_pwd.config(show="" if ver_clave_var.get() else "*")
        btn_ver_clave.config(text="🔒 Ocultar" if ver_clave_var.get() else "👁 Ver")

    btn_ver_clave = tk.Button(marco_pwd, text="👁 Ver", font=("Segoe UI", 7, "bold"),
                              command=alternar_ver_clave, cursor="hand2")
    btn_ver_clave.pack(side="left")
    lbl_clave_estado = tk.Label(marco, text="", font=("Segoe UI", 8, "italic"), fg="#555")
    lbl_clave_estado.grid(row=8, column=1, sticky="w", padx=5)

    v_activo = tk.BooleanVar(value=True)
    tk.Checkbutton(marco, text="Empleado activo (si no, no puede fichar)",
                   variable=v_activo).grid(row=9, column=1, sticky="w", padx=5, pady=4)

    v_auto_emp = tk.BooleanVar(value=True)
    tk.Checkbutton(marco, text="Marcaje automático si no ficha",
                   variable=v_auto_emp).grid(row=10, column=1, sticky="w", padx=5, pady=4)

    def cargar_en_formulario(n):
        emp = empleados_db.get(n)
        if not emp:
            lbl_clave_estado.config(text="")
            return
        for e, k in ((e_nom, "nombre"), (e_dep, "departamento"), (e_man, "horario_manana"), (e_tar, "horario_tarde")):
            e.delete(0, tk.END)
            e.insert(0, emp.get(k, ""))
        v_jor_admin.set(emp.get("jornada", "Normal"))
        e_horas.delete(0, tk.END)
        if emp.get("jornada_horas") is not None:
            e_horas.insert(0, str(emp["jornada_horas"]))
        e_pwd.delete(0, tk.END)
        v_activo.set(bool(emp.get("activo", True)))
        v_auto_emp.set(bool(emp.get("marcaje_auto", True)))
        lbl_clave_estado.config(
            text="Clave asignada (deja el campo vacío para mantenerla)" if emp.get("clave") else "SIN CLAVE: asigna una")

    def limpiar_formulario():
        for e in (e_num, e_nom, e_dep, e_man, e_tar, e_horas, e_pwd):
            e.delete(0, tk.END)
        v_jor_admin.set("Normal")
        v_activo.set(True)
        v_auto_emp.set(True)
        lbl_clave_estado.config(text="")

    def seleccionar_de_lista(event):
        seleccion = combo_empleados.get()
        if seleccion:
            num_sel = seleccion.split(" - ")[0]
            e_num.delete(0, tk.END)
            e_num.insert(0, num_sel)
            cargar_en_formulario(clave_formulario(num_sel))

    def cambiar_empresa_gestor(event=None):
        limpiar_formulario()
        actualizar_lista_combo()

    combo_empleados.bind("<<ComboboxSelected>>", seleccionar_de_lista)
    combo_emp_g.bind("<<ComboboxSelected>>", cambiar_empresa_gestor)
    e_num.bind("<KeyRelease>", lambda ev: cargar_en_formulario(clave_formulario()))

    def guardar():
        if ES_MODO_JEFE:
            messagebox.showwarning("Solo lectura", "Modo JEFE no permite modificar empleados.", parent=vent_admin)
            return
        n_local = e_num.get().strip()
        nom = e_nom.get().strip()
        if not empresa_gestor():
            messagebox.showwarning("Aviso", "Elija primero la empresa del trabajador.", parent=vent_admin)
            return
        if not n_local or not nom:
            messagebox.showwarning("Aviso", "Introduce al menos el número y el nombre.", parent=vent_admin)
            return
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,10}", n_local):
            messagebox.showwarning("Aviso", "El Nº de empleado admite letras, números, guion y guion bajo (máx. 10).",
                                   parent=vent_admin)
            return
        cod_emp = empresa_gestor()
        n = clave_empleado(cod_emp, n_local)
        man, tar = e_man.get().strip(), e_tar.get().strip()
        if not validar_horario_texto(man) or not validar_horario_texto(tar):
            messagebox.showwarning("Horario no válido", "Use el formato HH:MM-HH:MM (por ejemplo 08:00-14:00).",
                                   parent=vent_admin)
            return
        horas = None
        txt_h = e_horas.get().strip().replace(",", ".")
        if txt_h:
            try:
                horas = float(txt_h)
                if not 0 < horas <= 24:
                    raise ValueError
            except ValueError:
                messagebox.showwarning("Horas no válidas", "Las horas/día deben ser un número entre 0 y 24.",
                                       parent=vent_admin)
                return
        nueva = e_pwd.get().strip()
        existente = empleados_db.get(n, {}).get("clave", "")
        if nueva:
            if not 8 <= len(nueva) <= 15:
                messagebox.showwarning("Clave no válida", "La clave debe tener entre 8 y 15 caracteres.",
                                       parent=vent_admin)
                return
            clave_final = hash_clave(nueva)
        elif existente:
            clave_final = existente
        else:
            messagebox.showwarning("Clave obligatoria", "Introduce una clave de usuario (8 a 15 caracteres).",
                                   parent=vent_admin)
            return

        registro = {
            "nombre": nom, "departamento": e_dep.get().strip(), "jornada": v_jor_admin.get(),
            "horario_manana": man, "horario_tarde": tar, "clave": clave_final, "activo": bool(v_activo.get()),
            "marcaje_auto": bool(v_auto_emp.get()),
            "empresa": cod_emp, "num_local": n_local, "actualizado": utc_ahora_iso(),
        }
        if horas is not None:
            registro["jornada_horas"] = horas
        prev_emp = empleados_db.get(n)
        es_alta_o_reactivacion_activa = bool(registro["activo"]) and (prev_emp is None or not prev_emp.get("activo", True))
        if not licencia_permite_gestion():
            # En Etapa 2 (GRACIA) o Etapa 3 (RESTRINGIDA) solo se permite dar de baja (desactivar) empleados existentes
            if prev_emp is None or registro["activo"]:
                messagebox.showwarning(
                    "Gestión restringida por licencia",
                    f"{evaluar_licencia()['mensaje']}\n\n"
                    "No se permite dar de alta ni modificar empleados activos hasta activar la licencia "
                    "(solo se permite marcar empleados como inactivos/baja).",
                    parent=vent_admin
                )
                return
        if es_alta_o_reactivacion_activa:
            max_e = int(evaluar_licencia().get("max_empleados") or 0)
            if max_e > 0:
                activos_actuales = sum(1 for k_e, v_e in empleados_db.items() if k_e != n and v_e.get("activo", True))
                if activos_actuales + 1 > max_e:
                    messagebox.showwarning(
                        "Límite de licencia alcanzado",
                        f"Su licencia permite un máximo de {max_e} código(s) de empleado activo(s) "
                        f"(actualmente tiene {activos_actuales} activo(s)).\n\n"
                        "Dé de baja otro código o amplíe su licencia.",
                        parent=vent_admin
                    )
                    return
        empleados_db[n] = registro
        if not guardar_base_empleados():
            cargar_empleados()
            return
        migrado_nube = False
        if (
            nueva
            and nube_ace is not None
            and nube_ace.activo
            and not ES_MODO_JEFE
            and _cloud_admin_session is not None
            and hasattr(nube_ace, "admin_establecer_clave_empleado")
        ):
            try:
                nube_ace.admin_establecer_clave_empleado(_cloud_admin_session["clave"], n, nueva)
                empleados_db[n]["clave"] = "__SERVER_AUTH__"
                guardar_base_empleados()
                migrado_nube = True
            except Exception as e_mig:
                log.warning("Clave guardada en local pero no migrada a servidor para %s: %s", n, e_mig)
                messagebox.showwarning(
                    "Clave no migrada a la nube",
                    f"El empleado se guardó en local, pero no se pudo actualizar su clave en el servidor:\n"
                    f"{nube_ace.extraer_mensaje_error(e_mig)}",
                    parent=vent_admin,
                )
        nube_disparar(forzar_empleados=True)
        registrar_auditoria("Admin", "MODIFICAR_EMPLEADO", f"Modificado/Creado empleado {n} (empresa {cod_emp} - {nombre_empresa(cod_emp)})")
        log.info("Empleado %s guardado/modificado por el administrador.", n)
        msg_ok = (
            "Empleado guardado y clave protegida en el servidor (bcrypt)."
            if migrado_nube
            else "Empleado guardado correctamente."
        )
        messagebox.showinfo("Éxito", msg_ok, parent=vent_admin)
        e_pwd.delete(0, tk.END)
        actualizar_lista_combo()
        combo_empleados.set(f"{n_local} - {nom}")
        cargar_en_formulario(n)
        buscar_empleado_fichaje()

    def migrar_clave_nube_actual():
        if ES_MODO_JEFE:
            messagebox.showwarning("Solo lectura", "Modo JEFE no permite cambiar claves.", parent=vent_admin)
            return
        if nube_ace is None or not nube_ace.activo:
            messagebox.showwarning("Nube no disponible", "Conecta Supabase antes de migrar la clave al servidor.", parent=vent_admin)
            return
        n_local = e_num.get().strip()
        if not empresa_gestor() or not n_local:
            messagebox.showwarning("Empleado requerido", "Selecciona un empleado primero.", parent=vent_admin)
            return
        nueva = e_pwd.get().strip()
        if not 8 <= len(nueva) <= 15:
            messagebox.showwarning(
                "Clave requerida",
                "Escribe la contraseña del empleado (8 a 15 caracteres) en el campo Clave antes de migrarla al servidor.",
                parent=vent_admin,
            )
            return
        sesion = _obtener_sesion_admin_nube(vent_admin)
        if not sesion:
            return
        n = clave_empleado(empresa_gestor(), n_local)
        try:
            nube_ace.admin_establecer_clave_empleado(sesion["clave"], n, nueva)
            if n in empleados_db:
                empleados_db[n]["clave"] = "__SERVER_AUTH__"
                empleados_db[n]["actualizado"] = utc_ahora_iso()
                guardar_base_empleados()
            e_pwd.delete(0, tk.END)
            messagebox.showinfo(
                "Clave migrada",
                f"La clave de {n} ya está protegida en el servidor (bcrypt v4.4B).",
                parent=vent_admin,
            )
        except Exception as e_mig:
            messagebox.showerror("Error migrando clave", nube_ace.extraer_mensaje_error(e_mig), parent=vent_admin)

    tk.Button(cuerpo, text="GUARDAR CAMBIOS", bg="#4CAF50", fg="white",
              font=("Segoe UI", 10, "bold"), command=guardar).pack(fill="x", pady=(10, 4))
    tk.Button(cuerpo, text="🔒 Migrar clave al servidor (Nube v4.4B)", bg="#0F3D6E", fg="white",
              font=("Segoe UI", 8, "bold"), cursor="hand2", command=migrar_clave_nube_actual).pack(fill="x", pady=(0, 6))

    def tras_cambiar_empresas():
        try:
            actualizar_combo_emp_g()
            actualizar_lista_combo()
        except tk.TclError:
            pass
        refrescar_combo_empresas()

    global _refresco_gestor
    _refresco_gestor = tras_cambiar_empresas

    tk.Button(cuerpo, text="🏢 Empresas... (alta, icono, activa/inactiva)", bg="#3949AB", fg="white",
              font=("Segoe UI", 9, "bold"), cursor="hand2",
              command=lambda: abrir_empresas(vent_admin, tras_cambiar_empresas)).pack(fill="x", pady=(0, 4))

    tk.Frame(cuerpo, height=2, bd=1, relief="sunken").pack(fill="x", pady=8)
    tk.Label(cuerpo, text="Ajustes del sistema", font=("Segoe UI", 10, "bold")).pack(anchor="w")

    v_pausa = tk.BooleanVar(value=bool(config.get("pausa_computa_como_trabajo", False)))

    def cambiar_pausa():
        config["pausa_computa_como_trabajo"] = bool(v_pausa.get())
        guardar_configuracion()
        registrar_auditoria("Admin", "CONFIG", f"Pausa computa como trabajo = {v_pausa.get()}")
        log.info("Ajuste pausa_computa_como_trabajo=%s", v_pausa.get())

    tk.Checkbutton(cuerpo, text="La pausa cuenta como tiempo de trabajo efectivo (según convenio)",
                   variable=v_pausa, command=cambiar_pausa).pack(anchor="w", pady=2)

    v_auto = tk.BooleanVar(value=bool(config.get("auto_marcaje_activo", True)))

    def cambiar_auto():
        config["auto_marcaje_activo"] = bool(v_auto.get())
        guardar_configuracion()
        registrar_auditoria("Admin", "CONFIG", f"Marcaje automático activo = {v_auto.get()}")
        log.info("Ajuste auto_marcaje_activo=%s", v_auto.get())

    tk.Checkbutton(cuerpo, text="Marcaje automático de ENTRADA/SALIDA no fichadas",
                   variable=v_auto, command=cambiar_auto).pack(anchor="w", pady=2)

    marco_tol = tk.Frame(cuerpo)
    marco_tol.pack(anchor="w", pady=2)
    tk.Label(marco_tol, text="Tolerancia general del marcaje automático (min):").pack(side="left")
    v_tol = tk.StringVar(value=str(config.get("auto_marcaje_tolerancia_min", 15)))

    def guardar_tolerancia(event=None, avisar=True):
        actual = config.get("auto_marcaje_tolerancia_min", 15)
        try:
            minutos = int(v_tol.get().strip())
            if not 1 <= minutos <= 240:
                raise ValueError
        except ValueError:
            v_tol.set(str(actual))
            if avisar:
                messagebox.showwarning("Tolerancia no válida",
                                       "Indique un número entero de minutos entre 1 y 240.", parent=vent_admin)
            return
        if minutos != actual:
            config["auto_marcaje_tolerancia_min"] = minutos
            guardar_configuracion()
            registrar_auditoria("Admin", "CONFIG", f"Tolerancia del marcaje automático = {minutos} min")
            log.info("Ajuste auto_marcaje_tolerancia_min=%s", minutos)

    spin_tol = tk.Spinbox(marco_tol, from_=1, to=240, width=5, textvariable=v_tol, command=guardar_tolerancia)
    spin_tol.pack(side="left", padx=4)
    spin_tol.bind("<Return>", guardar_tolerancia)
    spin_tol.bind("<FocusOut>", lambda ev: guardar_tolerancia(avisar=False))

    marco_fh = tk.Frame(cuerpo)
    marco_fh.pack(anchor="w", pady=2)
    tk.Label(marco_fh, text="Margen para avisar de fichaje fuera de horario (min):").pack(side="left")
    v_fh = tk.StringVar(value=str(config.get("fuera_horario_margen_min", 15)))

    def guardar_margen_fh(event=None, avisar=True):
        actual = config.get("fuera_horario_margen_min", 15)
        try:
            minutos = int(v_fh.get().strip())
            if not 0 <= minutos <= 240:
                raise ValueError
        except ValueError:
            v_fh.set(str(actual))
            if avisar:
                messagebox.showwarning("Margen no válido", "Indique un número entero de minutos entre 0 y 240.",
                                       parent=vent_admin)
            return
        if minutos != actual:
            config["fuera_horario_margen_min"] = minutos
            guardar_configuracion()
            registrar_auditoria("Admin", "CONFIG", f"Margen de aviso fuera de horario = {minutos} min")

    spin_fh = tk.Spinbox(marco_fh, from_=0, to=240, width=5, textvariable=v_fh, command=guardar_margen_fh)
    spin_fh.pack(side="left", padx=4)
    spin_fh.bind("<Return>", guardar_margen_fh)
    spin_fh.bind("<FocusOut>", lambda ev: guardar_margen_fh(avisar=False))

    def abrir_festivos_controlado():
        if not licencia_permite_gestion():
            messagebox.showwarning(
                "Gestión restringida por licencia",
                f"{evaluar_licencia()['mensaje']}\n\n"
                "La gestión de días festivos requiere una licencia activa o en periodo de prueba.",
                parent=vent_admin
            )
            return
        sel = combo_empleados.get().split(" - ")[0].strip()
        abrir_festivos(vent_admin, clave_formulario(sel) if sel else "")

    tk.Button(cuerpo, text="Días festivos...",
              command=abrir_festivos_controlado,
              font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)

    def _obtener_sesion_admin_nube(padre):
        global _cloud_admin_session
        if nube_ace is None or not nube_ace.activo:
            messagebox.showwarning(
                "Nube no configurada",
                "Conecta primero la sincronización con Supabase (cloud_secreto.json) para gestionar conceptos y permisos.",
                parent=padre,
            )
            return None
        if ES_MODO_JEFE:
            messagebox.showwarning(
                "Modo consulta (__JEFE__)",
                "La sesión __JEFE__ es de solo lectura. Inicia desde una empresa con clave de administración o __SUPER__.",
                parent=padre,
            )
            return None
        try:
            est = nube_ace.admin_estado_acceso()
        except Exception as e:
            messagebox.showerror("Error de conexión", nube_ace.extraer_mensaje_error(e), parent=padre)
            return None
        if not est.get("v4_disponible"):
            messagebox.showwarning(
                "SQL v4 requerido",
                "La base de datos Supabase aún no tiene desplegado el esquema v4 de administración (supabase_admin_v4.sql).",
                parent=padre,
            )
            return None

        if _cloud_admin_session is not None:
            return _cloud_admin_session

        if CLAVE_ID_CLOUD == "__SUPER__":
            try:
                res = nube_ace.admin_verificar(nube_ace.secreto)
                _cloud_admin_session = {
                    "clave": nube_ace.secreto,
                    "rol": res.get("rol") or "__SUPER__",
                    "empresa_alcance": res.get("empresa") or "",
                }
                return _cloud_admin_session
            except Exception as e:
                messagebox.showerror("Acceso __SUPER__", nube_ace.extraer_mensaje_error(e), parent=padre)
                return None

        if not est.get("empresa_admin_configurado"):
            messagebox.showwarning(
                "Administrador no configurado",
                f"La empresa {EMPRESA_BASE} aún no tiene administrador en la nube.\n"
                "Por seguridad, el alta inicial debe realizarla el superadministrador (__SUPER__).",
                parent=padre,
            )
            return None

        clave_admin = pedir_admin_dialogo(
            padre,
            f"Contraseña de administración en la nube ({EMPRESA_BASE}):",
        )
        if clave_admin is None:
            return None
        try:
            res = nube_ace.admin_verificar(clave_admin.strip())
            _cloud_admin_session = {
                "clave": clave_admin.strip(),
                "rol": res.get("rol") or "EMPRESA",
                "empresa_alcance": res.get("empresa") or EMPRESA_BASE,
            }
            return _cloud_admin_session
        except Exception as e:
            messagebox.showerror("Acceso denegado", nube_ace.extraer_mensaje_error(e), parent=padre)
            return None

    def abrir_permisos_y_conceptos(padre):
        global _cloud_admin_session
        if not licencia_permite_gestion():
            messagebox.showwarning(
                "Gestión restringida por licencia",
                f"{evaluar_licencia()['mensaje']}\n\n"
                "La gestión de conceptos y permisos requiere una licencia activa o en periodo de prueba.",
                parent=padre,
            )
            return
        sesion = _obtener_sesion_admin_nube(padre)
        if not sesion:
            return

        vp = tk.Toplevel(padre)
        vp.title("Conceptos de Permiso y Salidas Autorizadas (Nube)")
        vp.transient(padre)
        _configurar_ventana_adaptable(vp, 1120, 720, min_w=640, min_h=420, desplazable=False)
        vp.lift()
        vp.focus_force()

        es_super = (sesion["rol"] == "__SUPER__")
        alcance_ses = sesion["empresa_alcance"] or EMPRESA_BASE
        emp_filtro_panel = None if es_super else alcance_ses

        estado_vp = {
            "conceptos": [],
            "permisos": [],
            "perm_sel_id": None,
            "conc_edit_id": "",
        }

        cab_vp = tk.Frame(vp, padx=12, pady=8)
        cab_vp.pack(fill="x")
        lbl_titulo_vp = tk.Label(
            cab_vp,
            text=f"Permisos y Conceptos · {'Superusuario (Todas las empresas)' if es_super else f'Empresa {alcance_ses}'}",
            font=("Segoe UI", 11, "bold"),
            fg="#0F3D6E",
        )
        lbl_titulo_vp.pack(side="left")

        nb = ttk.Notebook(vp)
        nb.pack(fill="both", expand=True, padx=10, pady=(0, 10))

        tab_sol = tk.Frame(nb, padx=10, pady=10)
        tab_pre = tk.Frame(nb, padx=12, pady=12)
        tab_cat = tk.Frame(nb, padx=10, pady=10)
        nb.add(tab_sol, text="Solicitudes y permisos")
        nb.add(tab_pre, text="Preautorizar / Clasificar")
        nb.add(tab_cat, text="Catálogo de conceptos")

        # --- TAB 1: SOLICITUDES Y PERMISOS ---
        frm_f_perm = tk.Frame(tab_sol)
        frm_f_perm.pack(fill="x", pady=(0, 6))
        tk.Label(frm_f_perm, text="Filtrar estado:", font=("Segoe UI", 9, "bold")).pack(side="left", padx=(0, 6))
        combo_est_perm = ttk.Combobox(frm_f_perm, state="readonly", width=16,
                                      values=("PENDIENTE", "TODOS", "APROBADO", "RECHAZADO"))
        combo_est_perm.set("PENDIENTE")
        combo_est_perm.pack(side="left", padx=(0, 10))

        cols_perm = ("Fecha", "Horario", "Duración", "Empleado", "Concepto", "Cómputo", "Estado", "Origen", "Motivo / Ref")
        tv_perm = ttk.Treeview(tab_sol, columns=cols_perm, show="headings", height=11)
        anchos_p = [82, 95, 65, 190, 165, 130, 88, 135, 210]
        for c_n, w_p in zip(cols_perm, anchos_p):
            tv_perm.heading(c_n, text=c_n)
            tv_perm.column(c_n, width=w_p, anchor="w" if c_n in ("Empleado", "Concepto", "Motivo / Ref") else "center")
        sb_p_y = ttk.Scrollbar(tab_sol, orient="vertical", command=tv_perm.yview)
        tv_perm.configure(yscrollcommand=sb_p_y.set)
        marco_tv_p = tk.Frame(tab_sol)
        marco_tv_p.pack(fill="both", expand=True)
        sb_p_y.pack(in_=marco_tv_p, side="right", fill="y")
        tv_perm.pack(in_=marco_tv_p, side="left", fill="both", expand=True)

        frm_acc_perm = tk.LabelFrame(tab_sol, text=" Resolución / Reclasificación ", font=("Segoe UI", 9, "bold"), padx=10, pady=8)
        frm_acc_perm.pack(fill="x", pady=(8, 0))
        lbl_det_perm = tk.Label(frm_acc_perm, text="Selecciona una solicitud en la tabla para aprobar, rechazar o reclasificar.",
                                font=("Segoe UI", 8), fg="#444", anchor="w", justify="left")
        lbl_det_perm.pack(fill="x", pady=(0, 6))

        frm_recl = tk.Frame(frm_acc_perm)
        frm_recl.pack(fill="x")
        tk.Label(frm_recl, text="Reclasificar concepto:", font=("Segoe UI", 8, "bold")).grid(row=0, column=0, sticky="w", padx=(0, 4))
        combo_recl_conc = ttk.Combobox(frm_recl, state="readonly", width=36)
        combo_recl_conc.grid(row=0, column=1, sticky="w", padx=(0, 10))
        tk.Label(frm_recl, text="Justificante / nota:", font=("Segoe UI", 8, "bold")).grid(row=0, column=2, sticky="w", padx=(0, 4))
        entry_recl_just = tk.Entry(frm_recl, width=28, font=("Segoe UI", 9))
        entry_recl_just.grid(row=0, column=3, sticky="we", padx=(0, 8))
        frm_recl.columnconfigure(3, weight=1)

        frm_btns_p = tk.Frame(frm_acc_perm)
        frm_btns_p.pack(fill="x", pady=(8, 0))

        # --- TAB 2: PREAUTORIZAR / CLASIFICAR ---
        frm_pre = tk.LabelFrame(tab_pre, text=" Preautorizar salida o registrar permiso directamente ",
                                font=("Segoe UI", 9, "bold"), padx=12, pady=10)
        frm_pre.pack(fill="x")

        tk.Label(frm_pre, text="Empleado:", font=("Segoe UI", 8, "bold")).grid(row=0, column=0, sticky="w", pady=4, padx=4)
        combo_pre_emp = ttk.Combobox(frm_pre, state="readonly", width=38)
        combo_pre_emp.grid(row=0, column=1, sticky="we", pady=4, padx=4)

        tk.Label(frm_pre, text="Concepto:", font=("Segoe UI", 8, "bold")).grid(row=0, column=2, sticky="w", pady=4, padx=4)
        combo_pre_conc = ttk.Combobox(frm_pre, state="readonly", width=38)
        combo_pre_conc.grid(row=0, column=3, sticky="we", pady=4, padx=4)

        tk.Label(frm_pre, text="Fecha (DD/MM/AAAA):", font=("Segoe UI", 8, "bold")).grid(row=1, column=0, sticky="w", pady=4, padx=4)
        entry_pre_fecha = tk.Entry(frm_pre, width=14, font=("Segoe UI", 9))
        entry_pre_fecha.insert(0, ahora_local().strftime("%d/%m/%Y"))
        entry_pre_fecha.grid(row=1, column=1, sticky="w", pady=4, padx=4)

        frm_horas_pre = tk.Frame(frm_pre)
        frm_horas_pre.grid(row=1, column=2, columnspan=2, sticky="w", pady=4, padx=4)
        tk.Label(frm_horas_pre, text="Desde (HH:MM):", font=("Segoe UI", 8, "bold")).pack(side="left", padx=(0, 4))
        entry_pre_hini = tk.Entry(frm_horas_pre, width=8, font=("Segoe UI", 9))
        entry_pre_hini.insert(0, "09:00")
        entry_pre_hini.pack(side="left", padx=(0, 12))
        tk.Label(frm_horas_pre, text="Hasta (HH:MM):", font=("Segoe UI", 8, "bold")).pack(side="left", padx=(0, 4))
        entry_pre_hfin = tk.Entry(frm_horas_pre, width=8, font=("Segoe UI", 9))
        entry_pre_hfin.insert(0, "10:00")
        entry_pre_hfin.pack(side="left")

        tk.Label(frm_pre, text="Tipo de registro:", font=("Segoe UI", 8, "bold")).grid(row=2, column=0, sticky="w", pady=4, padx=4)
        combo_pre_orig = ttk.Combobox(frm_pre, state="readonly", width=32,
                                      values=("ADMIN_PREAUTORIZADO - Preautorizado (franja futura)",
                                              "ADMIN_CLASIFICADO - Clasificación de intervalo"))
        combo_pre_orig.current(0)
        combo_pre_orig.grid(row=2, column=1, sticky="w", pady=4, padx=4)

        tk.Label(frm_pre, text="Estado inicial:", font=("Segoe UI", 8, "bold")).grid(row=2, column=2, sticky="w", pady=4, padx=4)
        combo_pre_est = ttk.Combobox(frm_pre, state="readonly", width=18, values=("APROBADO", "PENDIENTE"))
        combo_pre_est.current(0)
        combo_pre_est.grid(row=2, column=3, sticky="w", pady=4, padx=4)

        tk.Label(frm_pre, text="Motivo (opcional):", font=("Segoe UI", 8, "bold")).grid(row=3, column=0, sticky="w", pady=4, padx=4)
        entry_pre_mot = tk.Entry(frm_pre, width=40, font=("Segoe UI", 9))
        entry_pre_mot.grid(row=3, column=1, sticky="we", pady=4, padx=4)

        tk.Label(frm_pre, text="Justificante / ref:", font=("Segoe UI", 8, "bold")).grid(row=3, column=2, sticky="w", pady=4, padx=4)
        entry_pre_just = tk.Entry(frm_pre, width=40, font=("Segoe UI", 9))
        entry_pre_just.grid(row=3, column=3, sticky="we", pady=4, padx=4)

        frm_pre.columnconfigure(1, weight=1)
        frm_pre.columnconfigure(3, weight=1)

        # --- TAB 3: CATÁLOGO DE CONCEPTOS ---
        frm_cat = tk.LabelFrame(tab_cat, text=" Configurar concepto de permiso ", font=("Segoe UI", 9, "bold"), padx=10, pady=8)
        frm_cat.pack(fill="x", pady=(0, 8))

        tk.Label(frm_cat, text="Ámbito:", font=("Segoe UI", 8, "bold")).grid(row=0, column=0, sticky="w", pady=3, padx=4)
        combo_cat_emp = ttk.Combobox(frm_cat, state="readonly", width=26)
        combo_cat_emp.grid(row=0, column=1, sticky="w", pady=3, padx=4)

        tk.Label(frm_cat, text="Código interno:", font=("Segoe UI", 8, "bold")).grid(row=0, column=2, sticky="w", pady=3, padx=4)
        entry_cat_cod = tk.Entry(frm_cat, width=22, font=("Segoe UI", 9))
        entry_cat_cod.grid(row=0, column=3, sticky="w", pady=3, padx=4)

        tk.Label(frm_cat, text="Nombre visible:", font=("Segoe UI", 8, "bold")).grid(row=1, column=0, sticky="w", pady=3, padx=4)
        entry_cat_nom = tk.Entry(frm_cat, width=32, font=("Segoe UI", 9))
        entry_cat_nom.grid(row=1, column=1, sticky="we", pady=3, padx=4)

        tk.Label(frm_cat, text="Cómputo:", font=("Segoe UI", 8, "bold")).grid(row=1, column=2, sticky="w", pady=3, padx=4)
        mapa_computos = {
            "Trabajo efectivo (100% trabajado)": "TRABAJO_EFECTIVO",
            "Permiso retribuido (computa)": "PERMISO_RETRIBUIDO",
            "A descontar (no retribuido)": "DESCONTAR",
        }
        inv_computos = {v: k for k, v in mapa_computos.items()}
        combo_cat_comp = ttk.Combobox(frm_cat, state="readonly", width=30, values=list(mapa_computos.keys()))
        combo_cat_comp.set("Permiso retribuido (computa)")
        combo_cat_comp.grid(row=1, column=3, sticky="w", pady=3, padx=4)

        var_cat_aprob = tk.BooleanVar(value=True)
        var_cat_just = tk.BooleanVar(value=False)
        var_cat_act = tk.BooleanVar(value=True)
        frm_chk_cat = tk.Frame(frm_cat)
        frm_chk_cat.grid(row=2, column=0, columnspan=4, sticky="w", pady=4)
        tk.Checkbutton(frm_chk_cat, text="Requiere aprobación previa/posterior", variable=var_cat_aprob).pack(side="left", padx=(0, 12))
        tk.Checkbutton(frm_chk_cat, text="Exigir motivo/justificante al fichar", variable=var_cat_just).pack(side="left", padx=(0, 12))
        tk.Checkbutton(frm_chk_cat, text="Concepto activo", variable=var_cat_act).pack(side="left")

        frm_btns_cat = tk.Frame(frm_cat)
        frm_btns_cat.grid(row=3, column=0, columnspan=4, sticky="w", pady=(4, 0))
        frm_cat.columnconfigure(1, weight=1)

        cols_cat = ("Ámbito", "Código", "Concepto", "Cómputo", "Reglas", "Estado")
        tv_cat = ttk.Treeview(tab_cat, columns=cols_cat, show="headings", height=10)
        anchos_c = [90, 150, 230, 160, 230, 80]
        for c_n, w_c in zip(cols_cat, anchos_c):
            tv_cat.heading(c_n, text=c_n)
            tv_cat.column(c_n, width=w_c, anchor="w" if c_n in ("Código", "Concepto", "Reglas") else "center")
        sb_c_y = ttk.Scrollbar(tab_cat, orient="vertical", command=tv_cat.yview)
        tv_cat.configure(yscrollcommand=sb_c_y.set)
        marco_tv_c = tk.Frame(tab_cat)
        marco_tv_c.pack(fill="both", expand=True)
        sb_c_y.pack(in_=marco_tv_c, side="right", fill="y")
        tv_cat.pack(in_=marco_tv_c, side="left", fill="both", expand=True)

        # --- HELPERS PANEL ---
        mapa_pre_emps = {}
        mapa_pre_concs = {}
        mapa_recl_concs = {}

        def _conceptos_visibles():
            cs = list(estado_vp["conceptos"])
            cs.sort(key=lambda c: (0 if c["empresa"] != "__GLOBAL__" else 1, c["empresa"], c["nombre"].lower()))
            return cs

        def _sincronizar_cache_local():
            try:
                with closing(abrir_bd()) as conn:
                    with conn:
                        _reemplazar_conceptos_sqlite(conn, estado_vp["conceptos"])
                        _merge_permisos_sqlite(conn, estado_vp["permisos"])
                actualizar_botones()
                buscar_empleado_fichaje()
            except Exception:
                log.exception("sincronizar cache local permisos/conceptos")

        def _poblar_ui():
            vis = _conceptos_visibles()
            activos = [c for c in vis if c["activo"]]

            # Empleados disponibles para preautorización
            mapa_pre_emps.clear()
            vals_e = []
            for n_k in sorted(empleados_db, key=orden_empleado):
                cod_k = separar_clave_empleado(n_k)[0]
                if emp_filtro_panel and cod_k != emp_filtro_panel:
                    continue
                lbl_e = f"{n_k} - {empleados_db[n_k].get('nombre', '')}"
                mapa_pre_emps[lbl_e] = n_k
                vals_e.append(lbl_e)
            combo_pre_emp["values"] = vals_e
            if vals_e and combo_pre_emp.get() not in mapa_pre_emps:
                combo_pre_emp.current(0)

            mapa_pre_concs.clear()
            vals_pc = []
            for c in activos:
                lbl_c = f"{c['nombre']} · {etiqueta_computo_permiso(c['computo'])}"
                if lbl_c in mapa_pre_concs:
                    lbl_c = f"{lbl_c} [{c['empresa']}]"
                mapa_pre_concs[lbl_c] = c["id"]
                vals_pc.append(lbl_c)
            combo_pre_conc["values"] = vals_pc
            if vals_pc and combo_pre_conc.get() not in mapa_pre_concs:
                combo_pre_conc.current(0)

            mapa_recl_concs.clear()
            vals_rc = []
            for c in vis:
                lbl_c = f"{c['nombre']} ({etiqueta_computo_permiso(c['computo'])})"
                if lbl_c in mapa_recl_concs:
                    lbl_c = f"{lbl_c} [{c['empresa']}]"
                mapa_recl_concs[lbl_c] = c["id"]
                vals_rc.append(lbl_c)
            combo_recl_conc["values"] = vals_rc
            if vals_rc and combo_recl_conc.get() not in mapa_recl_concs:
                combo_recl_conc.current(0)

            # Solicitudes
            for item in tv_perm.get_children():
                tv_perm.delete(item)
            est_f = combo_est_perm.get()
            pendientes_n = sum(1 for p in estado_vp["permisos"] if p["estado"] == "PENDIENTE")
            nb.tab(0, text=f"Solicitudes y permisos ({pendientes_n})" if pendientes_n > 0 else "Solicitudes y permisos")
            lista_p = [p for p in estado_vp["permisos"] if est_f == "TODOS" or p["estado"] == est_f]
            lista_p.sort(
                key=lambda p: _parse_fecha_hora_perm(p["fecha"], p["hora_inicio"] or "00:00:00") or datetime.datetime.min,
                reverse=True,
            )
            for p in lista_p:
                h_ini = p["hora_inicio"][:5] if p["hora_inicio"] else "--:--"
                h_fin = p["hora_fin"][:5] if p["hora_fin"] else ""
                hor_p = f"{h_ini}–{h_fin}" if h_fin else f"{h_ini} (en curso)"
                t_i = _parse_fecha_hora_perm(p["fecha"], p["hora_inicio"])
                t_f = _parse_fecha_hora_perm(p["fecha"], p["hora_fin"]) if p["hora_fin"] else None
                dur_txt = fmt_hm((t_f - t_i).total_seconds()) if (t_i and t_f and t_f > t_i) else "—"
                emp_nom = empleados_db.get(p["num_empleado"], {}).get("nombre", "")
                emp_txt = f"{p['num_empleado']} · {emp_nom}" if emp_nom else p["num_empleado"]
                mot_txt = p["motivo"] or ""
                if p["justificante"]:
                    mot_txt = f"{mot_txt} · Ref: {p['justificante']}" if mot_txt else f"Ref: {p['justificante']}"
                tv_perm.insert("", tk.END, iid=p["id"], values=(
                    p["fecha"], hor_p, dur_txt, emp_txt, p["concepto_nombre"],
                    etiqueta_computo_permiso(p["computo"]), p["estado"], p["origen"], mot_txt or "—",
                ))

            # Catálogo conceptos
            for item in tv_cat.get_children():
                tv_cat.delete(item)
            for c in vis:
                amb = "Global" if c["empresa"] == "__GLOBAL__" else f"Emp. {c['empresa']}"
                reg_t = "Con aprobación" if c["requiere_aprobacion"] else "Autoaprobado"
                if c["requiere_justificante"]:
                    reg_t += " · Justif. obligatorio"
                tv_cat.insert("", tk.END, iid=c["id"], values=(
                    amb, c["codigo"], c["nombre"], etiqueta_computo_permiso(c["computo"]),
                    reg_t, "Activo" if c["activo"] else "Inactivo",
                ))

            # Ámbitos disponibles
            if es_super:
                ambs = ["__GLOBAL__"] + sorted(empresas_db)
            else:
                ambs = [alcance_ses]
            combo_cat_emp["values"] = ambs
            if not estado_vp["conc_edit_id"]:
                combo_cat_emp.set(ambs[0] if ambs else alcance_ses)

        def _recargar_panel_nube():
            try:
                panel = nube_ace.admin_obtener_panel(sesion["clave"], emp_filtro_panel)
            except Exception as e:
                messagebox.showerror("Error consultando la nube", nube_ace.extraer_mensaje_error(e), parent=vp)
                return False
            estado_vp["conceptos"] = [_norm_concepto_permiso(c) for c in (panel.get("conceptos_permiso") or [])]
            estado_vp["permisos"] = [_norm_permiso(p) for p in (panel.get("permisos") or [])]
            _sincronizar_cache_local()
            _poblar_ui()
            return True

        def _al_seleccionar_perm(event=None):
            sel = tv_perm.selection()
            if not sel:
                estado_vp["perm_sel_id"] = None
                return
            pid = sel[0]
            estado_vp["perm_sel_id"] = pid
            p = next((x for x in estado_vp["permisos"] if x["id"] == pid), None)
            if not p:
                return
            lbl_det_perm.config(
                text=f"{p['num_empleado']} · {p['fecha']} {p['hora_inicio'][:5]}"
                     f"{('–' + p['hora_fin'][:5]) if p['hora_fin'] else ' (en curso)'} · "
                     f"{p['concepto_nombre']} [{p['estado']}]"
                     + (f" · Motivo: {p['motivo']}" if p["motivo"] else "")
            )
            entry_recl_just.delete(0, tk.END)
            entry_recl_just.insert(0, p["justificante"] or "")
            for lbl_c, cid in mapa_recl_concs.items():
                if cid == p["concepto_id"]:
                    combo_recl_conc.set(lbl_c)
                    break

        tv_perm.bind("<<TreeviewSelect>>", _al_seleccionar_perm)
        combo_est_perm.bind("<<ComboboxSelected>>", lambda e: _poblar_ui())

        def _resolver_seleccionado(nuevo_estado, usar_reclasif=False):
            pid = estado_vp.get("perm_sel_id")
            if not pid:
                messagebox.showwarning("Sin selección", "Selecciona primero un permiso de la lista.", parent=vp)
                return
            cid = None
            just_ov = None
            if usar_reclasif:
                cid = mapa_recl_concs.get(combo_recl_conc.get())
                just_ov = entry_recl_just.get().strip()
            try:
                nube_ace.admin_resolver_permiso(sesion["clave"], pid, nuevo_estado, concepto_id=cid, justificante=just_ov)
                _recargar_panel_nube()
                messagebox.showinfo("Hecho", f"Permiso actualizado a {nuevo_estado}.", parent=vp)
            except Exception as e:
                messagebox.showerror("Error", nube_ace.extraer_mensaje_error(e), parent=vp)

        tk.Button(frm_btns_p, text="✓ Aprobar", bg="#2E7D32", fg="white", font=("Segoe UI", 8, "bold"),
                  command=lambda: _resolver_seleccionado("APROBADO"), cursor="hand2").pack(side="left", padx=(0, 6))
        tk.Button(frm_btns_p, text="✕ Rechazar", bg="#C62828", fg="white", font=("Segoe UI", 8, "bold"),
                  command=lambda: _resolver_seleccionado("RECHAZADO"), cursor="hand2").pack(side="left", padx=(0, 6))
        tk.Button(frm_btns_p, text="💾 Guardar reclasificación y aprobar", bg="#0F3D6E", fg="white",
                  font=("Segoe UI", 8, "bold"),
                  command=lambda: _resolver_seleccionado("APROBADO", usar_reclasif=True), cursor="hand2").pack(side="left")

        def _guardar_permiso_admin():
            num_e = mapa_pre_emps.get(combo_pre_emp.get())
            cid = mapa_pre_concs.get(combo_pre_conc.get())
            f_es = entry_pre_fecha.get().strip()
            hi = entry_pre_hini.get().strip()
            hf = entry_pre_hfin.get().strip()
            if not num_e or not cid:
                messagebox.showwarning("Faltan datos", "Selecciona empleado y concepto.", parent=vp)
                return
            hi_norm = f"{hi}:00" if len(hi) == 5 else hi
            hf_norm = f"{hf}:00" if len(hf) == 5 else hf
            t_i = _parse_fecha_hora_perm(f_es, hi_norm)
            t_f = _parse_fecha_hora_perm(f_es, hf_norm) if hf_norm else None
            if t_i is None or (hf_norm and (t_f is None or t_f <= t_i)):
                messagebox.showwarning(
                    "Fecha u hora no válida",
                    "Usa formato DD/MM/AAAA y HH:MM. La hora de fin debe ser posterior a la de inicio.",
                    parent=vp,
                )
                return
            orig = combo_pre_orig.get().split(" - ")[0].strip()
            est_i = combo_pre_est.get().strip()
            try:
                nube_ace.admin_guardar_permiso(sesion["clave"], {
                    "num_empleado": num_e,
                    "concepto_id": cid,
                    "fecha": f_es,
                    "hora_inicio": hi_norm,
                    "hora_fin": hf_norm,
                    "motivo": entry_pre_mot.get().strip(),
                    "justificante": entry_pre_just.get().strip(),
                    "origen": orig,
                    "estado": est_i,
                })
                entry_pre_mot.delete(0, tk.END)
                entry_pre_just.delete(0, tk.END)
                _recargar_panel_nube()
                messagebox.showinfo("Guardado", f"Permiso guardado para {num_e} ({f_es} {hi_norm[:5]}).", parent=vp)
            except Exception as e:
                messagebox.showerror("Error", nube_ace.extraer_mensaje_error(e), parent=vp)

        tk.Button(frm_pre, text="Guardar permiso", bg="#0F3D6E", fg="white", font=("Segoe UI", 9, "bold"),
                  command=_guardar_permiso_admin, cursor="hand2").grid(row=4, column=0, columnspan=4, sticky="w", pady=(8, 2), padx=4)

        def _limpiar_form_concepto():
            estado_vp["conc_edit_id"] = ""
            combo_cat_emp.config(state="readonly")
            combo_cat_emp.set("__GLOBAL__" if es_super else alcance_ses)
            entry_cat_cod.delete(0, tk.END)
            entry_cat_nom.delete(0, tk.END)
            combo_cat_comp.set("Permiso retribuido (computa)")
            var_cat_aprob.set(True)
            var_cat_just.set(False)
            var_cat_act.set(True)
            btn_cat_guardar.config(text="Añadir concepto")

        def _cargar_concepto_sel(event=None):
            sel = tv_cat.selection()
            if not sel:
                return
            cid = sel[0]
            c = next((x for x in estado_vp["conceptos"] if x["id"] == cid), None)
            if not c:
                return
            if c["empresa"] == "__GLOBAL__" and not es_super:
                messagebox.showinfo("Solo lectura", "Los conceptos __GLOBAL__ solo pueden ser editados por __SUPER__.", parent=vp)
                return
            estado_vp["conc_edit_id"] = c["id"]
            combo_cat_emp.set(c["empresa"])
            combo_cat_emp.config(state="disabled")
            entry_cat_cod.delete(0, tk.END)
            entry_cat_cod.insert(0, c["codigo"])
            entry_cat_nom.delete(0, tk.END)
            entry_cat_nom.insert(0, c["nombre"])
            combo_cat_comp.set(inv_computos.get(c["computo"], "Permiso retribuido (computa)"))
            var_cat_aprob.set(bool(c["requiere_aprobacion"]))
            var_cat_just.set(bool(c["requiere_justificante"]))
            var_cat_act.set(bool(c["activo"]))
            btn_cat_guardar.config(text="Actualizar concepto")

        tv_cat.bind("<Double-1>", _cargar_concepto_sel)

        def _guardar_concepto():
            cod = re.sub(r"\s+", "_", entry_cat_cod.get().strip().upper())
            nom = entry_cat_nom.get().strip()
            if not cod or not nom:
                messagebox.showwarning("Faltan datos", "Indica código interno y nombre visible del concepto.", parent=vp)
                return
            emp_t = combo_cat_emp.get().strip().upper() if es_super else alcance_ses
            payload = {
                "empresa": emp_t or "__GLOBAL__",
                "codigo": cod,
                "nombre": nom,
                "computo": mapa_computos.get(combo_cat_comp.get(), "PERMISO_RETRIBUIDO"),
                "requiere_aprobacion": bool(var_cat_aprob.get()),
                "requiere_justificante": bool(var_cat_just.get()),
                "activo": bool(var_cat_act.get()),
            }
            if estado_vp["conc_edit_id"]:
                payload["id"] = estado_vp["conc_edit_id"]
            try:
                nube_ace.admin_guardar_concepto(sesion["clave"], payload)
                _limpiar_form_concepto()
                _recargar_panel_nube()
                messagebox.showinfo("Guardado", f"Concepto «{nom}» guardado en Supabase.", parent=vp)
            except Exception as e:
                messagebox.showerror("Error", nube_ace.extraer_mensaje_error(e), parent=vp)

        def _eliminar_concepto():
            sel = tv_cat.selection()
            if not sel:
                messagebox.showwarning("Sin selección", "Selecciona un concepto de la tabla para eliminar.", parent=vp)
                return
            c = next((x for x in estado_vp["conceptos"] if x["id"] == sel[0]), None)
            if not c:
                return
            if c["empresa"] == "__GLOBAL__" and not es_super:
                messagebox.showwarning("Solo lectura", "Solo __SUPER__ puede eliminar conceptos __GLOBAL__.", parent=vp)
                return
            if not messagebox.askyesno("Eliminar concepto", f"¿Eliminar el concepto «{c['nombre']}»?", parent=vp):
                return
            try:
                nube_ace.admin_eliminar_concepto(sesion["clave"], c["id"])
                if estado_vp["conc_edit_id"] == c["id"]:
                    _limpiar_form_concepto()
                _recargar_panel_nube()
            except Exception as e:
                messagebox.showerror("Error", nube_ace.extraer_mensaje_error(e), parent=vp)

        btn_cat_guardar = tk.Button(frm_btns_cat, text="Añadir concepto", bg="#0F3D6E", fg="white",
                                    font=("Segoe UI", 8, "bold"), command=_guardar_concepto, cursor="hand2")
        btn_cat_guardar.pack(side="left", padx=(0, 6))
        tk.Button(frm_btns_cat, text="Editar seleccionado", font=("Segoe UI", 8),
                  command=_cargar_concepto_sel, cursor="hand2").pack(side="left", padx=(0, 6))
        tk.Button(frm_btns_cat, text="Nuevo / Limpiar", font=("Segoe UI", 8),
                  command=_limpiar_form_concepto, cursor="hand2").pack(side="left", padx=(0, 6))
        tk.Button(frm_btns_cat, text="Eliminar", bg="#C62828", fg="white", font=("Segoe UI", 8, "bold"),
                  command=_eliminar_concepto, cursor="hand2").pack(side="left")

        tk.Button(cab_vp, text="⟳ Sincronizar ahora", bg="#1976D2", fg="white",
                  font=("Segoe UI", 8, "bold"), command=_recargar_panel_nube, cursor="hand2").pack(side="right")

        _recargar_panel_nube()

    tk.Button(cuerpo, text="📋 Conceptos y Permisos (Nube)...",
              command=lambda: abrir_permisos_y_conceptos(vent_admin),
              bg="#0F3D6E", fg="white", font=("Segoe UI", 8, "bold"), cursor="hand2").pack(fill="x", pady=2)

    def cambiar_pwd_admin():
        if not pedir_admin(vent_admin, "Confirma la contraseña de administrador actual:", forzar=True):
            return
        p1 = pedir_admin_dialogo(vent_admin, "Nueva contraseña de Administrador (mín. 12):")
        if p1 is None:
            return
        err = clave_admin_valida_formato(p1)
        if err:
            messagebox.showwarning("Contraseña no válida", err, parent=vent_admin)
            return
        p2 = pedir_admin_dialogo(vent_admin, "Repita la nueva contraseña de Administrador:")
        if p1 != p2:
            messagebox.showwarning("No coinciden", "Las contraseñas no coinciden.", parent=vent_admin)
            return
        establecer_admin(p1)
        registrar_auditoria("Admin", "SEGURIDAD", "Contraseña de administrador cambiada")
        messagebox.showinfo("Hecho", "Contraseña de administrador cambiada.", parent=vent_admin)

    def elegir_carpeta_externa():
        carpeta = filedialog.askdirectory(title="Carpeta de copia externa (USB, red o nube sincronizada)",
                                          parent=vent_admin)
        if carpeta:
            config["carpeta_backup_externa"] = carpeta
            guardar_configuracion()
            log.info("Carpeta de copia externa configurada: %s", carpeta)
            messagebox.showinfo("Copia externa", f"Carpeta configurada:\n{carpeta}", parent=vent_admin)

    tk.Button(cuerpo, text="Cambiar contraseña de administrador", command=cambiar_pwd_admin,
              font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)
    tk.Button(cuerpo, text="Configurar carpeta de COPIA EXTERNA", command=elegir_carpeta_externa,
              font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)

    def abrir_config_backup_gmail():
        if not pedir_admin(vent_admin, "Contraseña de administrador para configurar copia por Gmail:", forzar=True):
            return
        vg = tk.Toplevel(vent_admin)
        vg.title("Copia de seguridad por Gmail (multiempresa)")
        vg.transient(vent_admin)
        vg.grab_set()
        cuerpo_g = _configurar_ventana_adaptable(vg, 560, 540, min_w=400, min_h=300, desplazable=True, padx=14, pady=12)

        def cerrar_vg():
            try:
                vg.grab_release()
            except Exception:
                pass
            vg.destroy()

        vg.protocol("WM_DELETE_WINDOW", cerrar_vg)
        cod_emp, nom_emp = _empresa_para_backup()

        tk.Label(cuerpo_g, text="Envío automático de copias cifradas por Gmail",
                 font=("Segoe UI", 11, "bold"), fg="#1976D2").pack(anchor="w")
        tk.Label(
            cuerpo_g,
            text=f"Empresa de este equipo: {cod_emp} - {nom_emp}. "
                 "Cada empresa envía un ZIP cifrado con su propio código en el asunto y en el nombre del archivo.",
            font=("Segoe UI", 8), fg="#444", wraplength=505, justify="left"
        ).pack(anchor="w", pady=(2, 8))

        v_act = tk.BooleanVar(value=bool(config.get("backup_gmail_activo", False)))
        tk.Checkbutton(cuerpo_g, text="Activar envío automático de copia cifrada por Gmail",
                       variable=v_act, font=("Segoe UI", 9, "bold")).pack(anchor="w", pady=(0, 6))

        frm = tk.Frame(cuerpo_g)
        frm.pack(fill="x", pady=2)
        tk.Label(frm, text="Cuenta Gmail remitente:", font=("Segoe UI", 8, "bold")).grid(row=0, column=0, sticky="e", padx=4, pady=4)
        e_rem = tk.Entry(frm, width=36)
        e_rem.insert(0, config.get("backup_gmail_remitente", ""))
        e_rem.grid(row=0, column=1, sticky="w", padx=4, pady=4)

        tk.Label(frm, text="Contraseña de aplicación:", font=("Segoe UI", 8, "bold")).grid(row=1, column=0, sticky="e", padx=4, pady=4)
        f_pwd = tk.Frame(frm)
        f_pwd.grid(row=1, column=1, sticky="w", padx=4, pady=4)
        e_pass = tk.Entry(f_pwd, width=26, show="*")
        e_pass.pack(side="left", padx=(0, 4))
        boton_ver_clave(f_pwd, e_pass, ("Segoe UI", 7, "bold")).pack(side="left")
        lbl_pwd_info = tk.Label(
            frm,
            text=("Guardada cifrada (déjela vacía para mantenerla)" if _tiene_pass_gmail()
                  else "Use una Contraseña de aplicación de Google (16 letras)"),
            font=("Segoe UI", 7, "italic"), fg="#555"
        )
        lbl_pwd_info.grid(row=2, column=1, sticky="w", padx=4)

        tk.Label(frm, text="Email destino (opcional):", font=("Segoe UI", 8, "bold")).grid(row=3, column=0, sticky="e", padx=4, pady=4)
        e_dest = tk.Entry(frm, width=36)
        e_dest.insert(0, config.get("backup_gmail_destino", ""))
        e_dest.grid(row=3, column=1, sticky="w", padx=4, pady=4)
        tk.Label(frm, text="Si se deja vacío, se enviará a la misma cuenta remitente.",
                 font=("Segoe UI", 7, "italic"), fg="#555").grid(row=4, column=1, sticky="w", padx=4)

        v_plus = tk.BooleanVar(value=bool(config.get("backup_gmail_etiqueta_plus", True)))
        tk.Checkbutton(
            cuerpo_g,
            text=f"Separar por empresa en el mismo Gmail usando +emp{re.sub(r'[^A-Za-z0-9]', '', cod_emp).lower() or '001'}",
            variable=v_plus, font=("Segoe UI", 8)
        ).pack(anchor="w", pady=(8, 2))

        lbl_prev = tk.Label(cuerpo_g, text="", font=("Consolas", 8), fg="#2E7D32", wraplength=505, justify="left")
        lbl_prev.pack(anchor="w", padx=4, pady=(0, 6))

        def actualizar_prev(*_):
            dest_raw = e_dest.get().strip() or e_rem.get().strip() or "tucuenta@gmail.com"
            dest_fmt = _destino_gmail_empresa(dest_raw, cod_emp, v_plus.get())
            lbl_prev.config(
                text=f"Destino efectivo: {dest_fmt}\nAsunto: [ACE-BACKUP][EMP-{cod_emp}][{nom_emp}] Copia cifrada ..."
            )

        e_rem.bind("<KeyRelease>", actualizar_prev)
        e_dest.bind("<KeyRelease>", actualizar_prev)
        v_plus.trace_add("write", actualizar_prev)
        actualizar_prev()

        f_frec = tk.Frame(cuerpo_g)
        f_frec.pack(fill="x", pady=4)
        tk.Label(f_frec, text="Frecuencia:", font=("Segoe UI", 8, "bold")).pack(side="left", padx=(0, 8))
        v_frec = tk.StringVar(value=(config.get("backup_gmail_frecuencia") or "DIARIO").upper())
        tk.Radiobutton(f_frec, text="1 vez al día (recomendado)", variable=v_frec, value="DIARIO").pack(side="left", padx=4)
        tk.Radiobutton(f_frec, text="En cada copia (cada 4 h)", variable=v_frec, value="SIEMPRE").pack(side="left", padx=4)

        def guardar_gmail(mostrar_ok=True):
            rem = e_rem.get().strip()
            dest = e_dest.get().strip()
            pwd = e_pass.get().strip()
            if v_act.get():
                if not rem or "@" not in rem:
                    messagebox.showwarning("Gmail", "Indique una cuenta Gmail remitente válida.", parent=vg)
                    return False
                if not pwd and not _tiene_pass_gmail():
                    messagebox.showwarning("Gmail", "Introduzca la contraseña de aplicación de Gmail.", parent=vg)
                    return False
            if pwd:
                try:
                    _guardar_pass_gmail(pwd)
                except Exception as ex:
                    messagebox.showerror("Gmail", f"No se pudo guardar la contraseña cifrada:\n{ex}", parent=vg)
                    return False
            config["backup_gmail_activo"] = bool(v_act.get())
            config["backup_gmail_remitente"] = rem
            config["backup_gmail_destino"] = dest
            config["backup_gmail_etiqueta_plus"] = bool(v_plus.get())
            config["backup_gmail_frecuencia"] = v_frec.get()
            guardar_configuracion()
            registrar_auditoria("Admin", "CONFIG", f"Backup Gmail {'activado' if v_act.get() else 'desactivado'} ({rem})")
            if mostrar_ok:
                messagebox.showinfo("Gmail", "Configuración de copia por Gmail guardada.", parent=vg)
            return True

        def probar_gmail():
            rem = e_rem.get().strip()
            dest = e_dest.get().strip() or rem
            pwd = e_pass.get().strip() or None
            if not rem or "@" not in rem:
                messagebox.showwarning("Gmail", "Indique primero la cuenta Gmail remitente.", parent=vg)
                return
            if pwd is None and not _tiene_pass_gmail():
                messagebox.showwarning("Gmail", "Introduzca la contraseña de aplicación de Gmail.", parent=vg)
                return
            try:
                os.makedirs(CARPETA_BACKUP, exist_ok=True)
                sellos = listar_sellos_backup(CARPETA_BACKUP)
                if not sellos:
                    realizar_copia_seguridad(silencioso=True)
                    sellos = listar_sellos_backup(CARPETA_BACKUP)
                if not sellos:
                    raise RuntimeError("No se pudo generar una copia local para la prueba.")
                vg.config(cursor="wait")
                vg.update_idletasks()
                dest_ok = enviar_backup_gmail(
                    sellos[0], remitente=rem, clave_app=pwd, destino=dest,
                    usar_plus=bool(v_plus.get()), marcar_enviado=False
                )
                messagebox.showinfo(
                    "Prueba correcta",
                    f"Copia cifrada enviada correctamente a:\n{dest_ok}\n\n"
                    "Revise su buzón (y la carpeta de enviados/spam si es la primera vez).",
                    parent=vg
                )
            except Exception as ex:
                messagebox.showerror(
                    "Error al enviar",
                    f"No se pudo enviar el correo de prueba:\n{ex}\n\n"
                    "Compruebe que usa una Contraseña de aplicación de Google (con verificación en 2 pasos activada).",
                    parent=vg
                )
            finally:
                try:
                    vg.config(cursor="")
                except tk.TclError:
                    pass

        f_btn = tk.Frame(cuerpo_g)
        f_btn.pack(fill="x", pady=(14, 0))
        tk.Button(f_btn, text="Guardar", bg="#4CAF50", fg="white", font=("Segoe UI", 9, "bold"),
                  command=lambda: guardar_gmail(True) and cerrar_vg()).pack(side="left", padx=(0, 6))
        tk.Button(f_btn, text="📨 Enviar prueba ahora", bg="#1976D2", fg="white", font=("Segoe UI", 9, "bold"),
                  command=probar_gmail).pack(side="left", padx=(0, 6))
        tk.Button(f_btn, text="Cerrar", font=("Segoe UI", 9), command=cerrar_vg).pack(side="right")

    tk.Button(cuerpo, text="📧 Configurar copia por EMAIL (Gmail)", command=abrir_config_backup_gmail,
              font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)

    def exportar_clave_rec():
        if not pedir_admin(vent_admin, "Contraseña de administrador para exportar la clave de recuperación:", forzar=True):
            return
        carpeta = filedialog.askdirectory(title="Carpeta EXTERNA donde guardar la clave de recuperación",
                                          parent=vent_admin)
        if not carpeta:
            return
        f1 = pedir_secreto_dialogo(vent_admin, "Clave de recuperación", "Frase de paso (mínimo 12 caracteres).\n"
                                   "Guárdela fuera de este equipo; sin ella no hay recuperación:")
        if not f1:
            return
        f2 = pedir_secreto_dialogo(vent_admin, "Clave de recuperación", "Repita la frase de paso:")
        if f1 != f2:
            messagebox.showerror("Error", "Las frases de paso no coinciden.", parent=vent_admin)
            return
        try:
            ruta = exportar_clave_recuperacion(f1, carpeta)
        except (ValueError, OSError, ErrorSistema) as e:
            messagebox.showerror("Error", str(e), parent=vent_admin)
            return
        registrar_auditoria("Admin", "SEGURIDAD", "Clave de recuperación exportada")
        messagebox.showinfo("Hecho", f"Clave de recuperación guardada en:\n{ruta}", parent=vent_admin)

    def importar_clave_rec():
        if not pedir_admin(vent_admin, "Contraseña de administrador para importar la clave de recuperación:", forzar=True):
            return
        ruta = filedialog.askopenfilename(title="Archivo de clave de recuperación (.ace)",
                                          filetypes=[("Clave de recuperación", "*.ace")], parent=vent_admin)
        if not ruta:
            return
        frase = pedir_secreto_dialogo(vent_admin, "Clave de recuperación", "Frase de paso:")
        if not frase:
            return
        sobrescribir = False
        if os.path.exists(ARCHIVO_CLAVE_HMAC):
            sobrescribir = messagebox.askyesno(
                "Sustituir clave", "Ya existe una clave de sellado en este equipo.\n\n"
                "Sustitúyala SOLO si va a restaurar la base de datos de la copia. Se conservará una copia previa.\n\n"
                "¿Sustituir?", parent=vent_admin)
            if not sobrescribir:
                return
        try:
            importar_clave_recuperacion(frase, ruta, sobrescribir=sobrescribir)
        except (ValueError, OSError, ErrorSistema) as e:
            messagebox.showerror("Error", str(e), parent=vent_admin)
            return
        registrar_auditoria("Admin", "SEGURIDAD", "Clave de recuperación importada (instalada en equipo)")
        messagebox.showinfo("Hecho", "Clave de sellado instalada y protegida con DPAPI en este equipo.", parent=vent_admin)

    def restaurar_copia_dialogo():
        if not pedir_admin(vent_admin, "Contraseña de administrador para restaurar una copia:", forzar=True):
            return
        origen = filedialog.askdirectory(title="Carpeta que contiene las copias cifradas (.enc)", parent=vent_admin)
        if not origen:
            return
        try:
            sellos = listar_sellos_backup(origen)
        except OSError as e:
            messagebox.showerror("Error", str(e), parent=vent_admin)
            return
        if not sellos:
            messagebox.showerror("Error", "No hay copias cifradas en esa carpeta.", parent=vent_admin)
            return
        sello = simpledialog.askstring(
            "Restaurar copia", "Copias disponibles (más reciente primero):\n" + "\n".join(sellos[:10]) +
            "\n\nIdentificador a restaurar:", initialvalue=sellos[0], parent=vent_admin)
        if not sello:
            return
        destino = filedialog.askdirectory(title="Carpeta de destino VACÍA (no se sobrescribe nada)", parent=vent_admin)
        if not destino:
            return
        try:
            archivos = restaurar_copia(origen, sello.strip(), destino)
        except (ValueError, OSError, ErrorSistema) as e:
            messagebox.showerror("Error al restaurar", str(e), parent=vent_admin)
            return
        registrar_auditoria("Admin", "SISTEMA", f"Copia de seguridad restaurada (sello: {sello})")
        messagebox.showinfo("Copia restaurada", "Archivos verificados y descifrados en:\n" + destino + "\n\n" +
                            "\n".join(archivos) + "\n\nCierre la aplicación y sustituya manualmente los archivos en uso.",
                            parent=vent_admin)

    tk.Button(cuerpo, text="Exportar CLAVE DE RECUPERACIÓN (copia externa)", command=exportar_clave_rec,
              font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)
    tk.Button(cuerpo, text="Importar clave de recuperación (equipo nuevo)", command=importar_clave_rec,
              font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)
    tk.Button(cuerpo, text="Restaurar copia cifrada a una carpeta", command=restaurar_copia_dialogo,
              font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)
    def abrir_dialogo_licencia():
        vl = tk.Toplevel(vent_admin)
        vl.title("Licencia y Activación (HW2) - ACE")
        vl.transient(vent_admin)
        vl.grab_set()
        cuerpo_l = _configurar_ventana_adaptable(vl, 610, 560, min_w=420, min_h=320, desplazable=True, padx=16, pady=14)

        def cerrar_vl():
            try:
                vl.grab_release()
            except Exception:
                pass
            vl.destroy()

        vl.protocol("WM_DELETE_WINDOW", cerrar_vl)

        tk.Label(cuerpo_l, text="Estado de Licencia y Activación", font=("Segoe UI", 12, "bold"), fg="#1976D2").pack(pady=(0, 6))
        lbl_lic_actual = tk.Label(cuerpo_l, text="", font=("Segoe UI", 9, "bold"), wraplength=550, justify="left")
        lbl_lic_actual.pack(fill="x", pady=(0, 8))

        def refrescar_estado_vl():
            info = evaluar_licencia(forzar=True)
            color = "#2E7D32" if info["estado"] == "ACTIVA" else ("#EF6C00" if info["estado"] in ("PRUEBA", "GRACIA") else "#C62828")
            texto_est = f"Estado: {info['estado']} (Etapa {info.get('etapa', 1)}) — {info['mensaje']}"
            if info.get("hw_aviso"):
                texto_est += f"\nNota: {info['hw_aviso']}"
            if info.get("reloj_atrasado"):
                texto_est += "\nAviso: El reloj del sistema está atrasado respecto al último registro sellado."
            lbl_lic_actual.config(text=texto_est, fg=color)
            actualizar_botones()

        marco_hw = tk.LabelFrame(cuerpo_l, text=" 1. Código de este Equipo HW2 (envíelo al proveedor para solicitar su clave) ",
                                 font=("Segoe UI", 8, "bold"), padx=10, pady=8)
        marco_hw.pack(fill="x", pady=4)
        fila_hw = tk.Frame(marco_hw)
        fila_hw.pack(fill="x")
        cod_actual = codigo_solicitud_equipo()
        e_cod_hw = tk.Entry(fila_hw, font=("Consolas", 11, "bold"), width=32, justify="center")
        e_cod_hw.insert(0, cod_actual)
        e_cod_hw.config(state="readonly")
        e_cod_hw.pack(side="left", padx=(0, 8))
        if cod_actual.startswith("000000-"):
            cod_hw1 = cod_actual.split("-", 1)[1]
            tk.Label(
                marco_hw,
                text=f"Nota: Este equipo no expone UUID SMBIOS. Código alternativo HW1: {cod_hw1}",
                font=("Segoe UI", 8, "italic"), fg="#EF6C00"
            ).pack(anchor="w", pady=(4, 0))

        def copiar_hw():
            vl.clipboard_clear()
            vl.clipboard_append(codigo_solicitud_equipo())
            messagebox.showinfo("Copiado", f"Código de equipo HW2 copiado al portapapeles:\n{codigo_solicitud_equipo()}", parent=vl)

        tk.Button(fila_hw, text="📋 Copiar código", bg="#1976D2", fg="white", font=("Segoe UI", 8, "bold"),
                  command=copiar_hw, cursor="hand2").pack(side="left")

        marco_act = tk.LabelFrame(cuerpo_l, text=" 2. Introducir Clave de Activación o Cargar Archivo (.lic) ",
                                  font=("Segoe UI", 8, "bold"), padx=10, pady=8)
        marco_act.pack(fill="both", expand=True, pady=6)
        tk.Label(marco_act, text="Pegue aquí la Clave de Activación recibida:", font=("Segoe UI", 8)).pack(anchor="w")
        txt_clave_lic = tk.Text(marco_act, height=6, font=("Consolas", 9), wrap="char")
        txt_clave_lic.pack(fill="both", expand=True, pady=4)

        def activar_desde_caja():
            token = txt_clave_lic.get("1.0", tk.END).strip()
            if not token:
                messagebox.showwarning("Aviso", "Pegue primero la clave de activación.", parent=vl)
                return
            try:
                payload = instalar_licencia_desde_texto(token)
            except ErrorFichaje as ex:
                messagebox.showerror("Activación no válida", str(ex), parent=vl)
                return
            refrescar_estado_vl()
            nif_info = f"\nNIF/CIF: {payload['nif']}" if payload.get("nif") else ""
            lim_info = f"\nEmpleados activos máx.: {payload['max_empleados']}" if payload.get("max_empleados") else ""
            messagebox.showinfo(
                "Licencia Activada",
                f"Licencia activada correctamente.\n\nTitular: {payload.get('titular', '')}{nif_info}\n"
                f"Modalidad: {payload.get('tipo', '')} ({payload.get('_hw_ver_efectiva', 'HW2')}){lim_info}",
                parent=vl
            )

        def cargar_archivo_lic():
            ruta = filedialog.askopenfilename(
                title="Seleccionar archivo de licencia (.lic / .txt)",
                filetypes=[("Archivo de Licencia", "*.lic *.txt"), ("Todos", "*.*")],
                parent=vl
            )
            if not ruta:
                return
            try:
                with open(ruta, "r", encoding="utf-8") as f:
                    contenido = f.read().strip()
                txt_clave_lic.delete("1.0", tk.END)
                txt_clave_lic.insert("1.0", contenido)
                activar_desde_caja()
            except OSError as ex:
                messagebox.showerror("Error", f"No se pudo leer el archivo:\n{ex}", parent=vl)

        fila_act_btn = tk.Frame(marco_act)
        fila_act_btn.pack(fill="x", pady=(4, 0))
        tk.Button(fila_act_btn, text="✅ Activar con clave pegada", bg="#4CAF50", fg="white",
                  font=("Segoe UI", 9, "bold"), command=activar_desde_caja, cursor="hand2").pack(side="left", padx=(0, 6))
        tk.Button(fila_act_btn, text="📂 Cargar archivo .lic", bg="#00897B", fg="white",
                  font=("Segoe UI", 9, "bold"), command=cargar_archivo_lic, cursor="hand2").pack(side="left", padx=(0, 6))

        def comprobar_crl_manual():
            ok_c, msg_c = sincronizar_crl_github()
            refrescar_estado_vl()
            if ok_c:
                messagebox.showinfo("Comprobación completada", msg_c, parent=vl)
            else:
                messagebox.showwarning("Aviso de red", msg_c, parent=vl)

        tk.Button(fila_act_btn, text="🔄 Comprobar revocaciones", bg="#455A64", fg="white",
                  font=("Segoe UI", 8, "bold"), command=comprobar_crl_manual, cursor="hand2").pack(side="right")

        refrescar_estado_vl()

    tk.Button(cuerpo, text="🔑 Licencia y Activación...", command=abrir_dialogo_licencia,
              bg="#5E35B1", fg="white", font=("Segoe UI", 8, "bold")).pack(fill="x", pady=2)

    tk.Frame(cuerpo, height=2, bd=1, relief="sunken").pack(fill="x", pady=8)
    tk.Button(cuerpo, text="⚠ REINICIAR DATOS (Admin) - borrar fichajes, empleados y empresas",
              bg="#B71C1C", fg="white", font=("Segoe UI", 8, "bold"), cursor="hand2",
              command=lambda: reiniciar_datos_dialogo(vent_admin, on_close_gestor)).pack(fill="x", pady=(2, 6))


def abrir_registros():
    if not pedir_admin():
        restaurar_foco_entrada()
        return
    registrar_auditoria("Admin", "ACCESO", "Apertura de Panel de Registros de Horas")
    mostrar_visor_formateado()


# ==============================================================================
# 22. INFORME DE INTEGRIDAD
# ==============================================================================
def mostrar_informe_integridad(parent=None):
    try:
        v = verificar_integridad()
    except Exception as e:
        log.exception("verificar_integridad")
        messagebox.showerror("Error", f"No se pudo verificar la integridad:\n{e}")
        return
    vent = tk.Toplevel(parent or ventana)
    vent.title("Verificación de integridad de los registros")
    _configurar_ventana_adaptable(vent, 720, 460, min_w=400, min_h=280, desplazable=False)
    sb_int = ttk.Scrollbar(vent, orient="vertical")
    txt = tk.Text(vent, wrap="word", font=("Consolas", 9), padx=8, pady=8, yscrollcommand=sb_int.set)
    sb_int.config(command=txt.yview)
    sb_int.pack(side="right", fill="y")
    txt.pack(side="left", fill="both", expand=True)
    estado = "CORRECTA: no se han detectado alteraciones" if not v["problemas"] else "¡ATENCIÓN! SE HAN DETECTADO INCIDENCIAS"
    txt.insert("1.0",
               f"{estado}\n\nFecha: {datetime.datetime.now():%d/%m/%Y %H:%M:%S}\n"
               f"Registros verificados: {v['total_registros']}\nCorrecciones verificadas: {v['total_correcciones']}\n\n")
    if v["problemas"]:
        txt.insert(tk.END, "INCIDENCIAS:\n" + "\n".join(f" - {p}" for p in v["problemas"][:200]) + "\n\n")
        txt.insert(tk.END, "Conserve la base de datos tal cual y restaure la copia de seguridad verificada más reciente "
                           "si procede. No se corrijan datos a mano: use el procedimiento de correcciones.\n\n")
    if v["avisos"]:
        txt.insert(tk.END, "AVISOS:\n" + "\n".join(f" - {a}" for a in v["avisos"]) + "\n")
    txt.config(state="disabled")
    log.info("Verificación de integridad: %s incidencias", len(v["problemas"]))


# ==============================================================================
# 23. VISOR DE EVENTOS Y CORRECCIONES TRAZABLES (SUSTITUYE AL EDITOR CON UPDATE)
# ==============================================================================
def abrir_formulario_correccion(parent, prefill=None, on_done=None):
    global ventana_correccion_ref
    if ventana_correccion_ref is not None and ventana_correccion_ref.winfo_exists():
        messagebox.showwarning("Aviso", "Ya hay un formulario de corrección abierto.", parent=parent)
        ventana_correccion_ref.lift()
        return
    if not pedir_admin(parent):
        return
    prefill = prefill or {}
    v = tk.Toplevel(parent)
    ventana_correccion_ref = v
    v.title("Nueva corrección trazable")
    cuerpo_c = _configurar_ventana_adaptable(v, 480, 640, min_w=360, min_h=300, desplazable=True, padx=14, pady=12)

    def cerrar():
        global ventana_correccion_ref
        ventana_correccion_ref = None
        v.destroy()

    v.protocol("WM_DELETE_WINDOW", cerrar)

    tk.Label(cuerpo_c, text="El registro original NO se modifica: la corrección queda sellada y encadenada.",
             font=("Segoe UI", 8, "italic"), fg="#C62828", wraplength=430).pack(anchor="w", pady=(0, 8))

    def campo(etiqueta, valor=""):
        tk.Label(cuerpo_c, text=etiqueta, font=("Segoe UI", 8, "bold")).pack(anchor="w")
        e = tk.Entry(cuerpo_c, width=52)
        e.insert(0, valor)
        e.pack(fill="x", pady=2)
        return e

    e_num = campo("Nº Empleado:", prefill.get("num", ""))
    tk.Label(cuerpo_c, text="Acción:", font=("Segoe UI", 8, "bold")).pack(anchor="w")
    cb_acc = ttk.Combobox(cuerpo_c, values=["ALTA", "ANULAR", "MODIFICAR"], state="readonly", width=49)
    cb_acc.set(prefill.get("accion", "ALTA"))
    cb_acc.pack(fill="x", pady=2)
    e_rid = campo("ID del registro original (ANULAR/MODIFICAR):", str(prefill.get("registro_id", "")))
    e_cref = campo("ID de corrección a anular (solo para anular una ALTA/MODIFICAR):", "")
    e_f = campo("Fecha correcta (DD/MM/AAAA) - ALTA/MODIFICAR:", datetime.datetime.now().strftime("%d/%m/%Y"))
    e_h = campo("Hora correcta (HH:MM:SS) - ALTA/MODIFICAR:", "")
    tk.Label(cuerpo_c, text="Tipo de registro - ALTA/MODIFICAR:", font=("Segoe UI", 8, "bold")).pack(anchor="w")
    cb_tipo = ttk.Combobox(cuerpo_c, values=list(TIPOS_VALIDOS), state="readonly", width=49)
    cb_tipo.set("SALIDA")
    cb_tipo.pack(fill="x", pady=2)
    e_mot = campo("Motivo (obligatorio, descriptivo):", "")
    e_doc = campo("Documento justificativo / referencia:", "")
    tk.Label(cuerpo_c, text="Clave del trabajador (conformidad, opcional):", font=("Segoe UI", 8, "bold")).pack(anchor="w")
    fila_clave_t = tk.Frame(cuerpo_c)
    fila_clave_t.pack(anchor="w", pady=2)
    e_clave_t = tk.Entry(fila_clave_t, width=44, show="*")
    e_clave_t.pack(side="left")
    boton_ver_clave(fila_clave_t, e_clave_t, ("Segoe UI", 7, "bold")).pack(side="left", padx=(4, 0))

    def guardar():
        num = e_num.get().strip()
        accion = cb_acc.get()
        try:
            rid = int(e_rid.get().strip()) if e_rid.get().strip() else None
            cref = int(e_cref.get().strip()) if e_cref.get().strip() else None
        except ValueError:
            messagebox.showwarning("Aviso", "Los ID deben ser números.", parent=v)
            return
        conforme = False
        clave_t = e_clave_t.get().strip()
        if clave_t:
            if comprobar_clave_empleado(num, clave_t) != "ok":
                messagebox.showerror("Conformidad", "La clave del trabajador no es correcta o está bloqueada.", parent=v)
                return
            conforme = True
        if not messagebox.askyesno(
                "Confirmar corrección",
                f"Se registrará una corrección «{accion}» del empleado {num}.\nEsta operación NO se puede deshacer "
                f"(solo compensar con otra corrección).\n\n¿Continuar?", parent=v):
            return
        try:
            autor = f"ADMIN ({getpass.getuser()})"
        except Exception:
            autor = "ADMIN"
        try:
            cid = registrar_correccion(
                accion, num, e_mot.get(), autor, registro_id=rid, correccion_ref=cref,
                fecha=e_f.get().strip(), hora=e_h.get().strip(), tipo=cb_tipo.get(),
                documento=e_doc.get().strip(), conforme=conforme)
        except ErrorFichaje as e:
            messagebox.showwarning("No se pudo registrar", str(e), parent=v)
            return
        except (sqlite3.Error, ErrorSistema, OSError) as e:
            log.exception("registrar_correccion")
            messagebox.showerror("Error", f"No se pudo guardar la corrección:\n{e}", parent=v)
            return
        messagebox.showinfo("Corrección registrada",
                            f"Corrección nº {cid} sellada correctamente."
                            + ("" if conforme else "\n(Sin conformidad del trabajador: constará como tal en los informes.)"),
                            parent=v)
        cerrar()
        actualizar_botones()
        if on_done:
            on_done()

    tk.Button(cuerpo_c, text="REGISTRAR CORRECCIÓN", bg="#4CAF50", fg="white", font=("Segoe UI", 9, "bold"),
              command=guardar).pack(pady=12)


def abrir_editor_oculto_registros():
    """Visor de solo lectura de eventos y correcciones + alta de correcciones. Requiere administrador."""
    global ventana_editor_ref
    if ventana_editor_ref is not None and ventana_editor_ref.winfo_exists():
        messagebox.showwarning("Aviso", "El visor de eventos y correcciones ya se encuentra abierto.")
        ventana_editor_ref.lift()
        ventana_editor_ref.focus_force()
        return
    if not pedir_admin():
        restaurar_foco_entrada()
        return

    registrar_auditoria("Admin", "ACCESO", "Apertura de Eventos Sellados y Correcciones")

    vent = tk.Toplevel(ventana)
    ventana_editor_ref = vent
    vent.title("Eventos sellados y correcciones trazables (solo lectura)")
    _configurar_ventana_adaptable(vent, 1240, 620, min_w=520, min_h=360, desplazable=False)
    vent.lift()
    vent.focus_force()

    def on_close():
        global ventana_editor_ref, _admin_valido_hasta
        ventana_editor_ref = None
        _admin_valido_hasta = 0.0
        vent.destroy()
        restaurar_foco_entrada()

    vent.protocol("WM_DELETE_WINDOW", on_close)

    tk.Label(vent, text="Los registros son inalterables. Para rectificar un dato use «Nueva corrección».",
             font=("Segoe UI", 10, "bold")).pack(pady=6)

    marco_filtros = tk.Frame(vent)
    marco_filtros.pack(pady=4)
    tk.Label(marco_filtros, text="Desde (DD/MM/AAAA):", font=("Segoe UI", 8)).pack(side="left", padx=(0, 2))
    e_desde = tk.Entry(marco_filtros, width=12)
    e_desde.pack(side="left", padx=(0, 8))
    tk.Label(marco_filtros, text="Hasta (DD/MM/AAAA):", font=("Segoe UI", 8)).pack(side="left", padx=(0, 2))
    e_hasta = tk.Entry(marco_filtros, width=12)
    e_hasta.pack(side="left", padx=(0, 8))
    tk.Label(marco_filtros, text="Nº Empleado:", font=("Segoe UI", 8)).pack(side="left", padx=(0, 2))
    e_emp = tk.Entry(marco_filtros, width=10)
    e_emp.pack(side="left", padx=(0, 8))

    nb = ttk.Notebook(vent)
    nb.pack(fill="both", expand=True, padx=8, pady=4)
    tab_ev = tk.Frame(nb)
    tab_co = tk.Frame(nb)
    nb.add(tab_ev, text="Eventos de fichaje")
    nb.add(tab_co, text="Correcciones")

    cols_ev = ("ID", "Fecha", "Hora", "Tipo", "Nº", "Nombre", "Jornada", "Sellado Tiempo", "Desvío reloj (s)",
               "Versión", "Origen", "Hash / sello")
    tree_ev = ttk.Treeview(tab_ev, columns=cols_ev, show="headings")
    anchos = [50, 80, 70, 100, 50, 150, 80, 190, 90, 60, 90, 300]
    for c, a in zip(cols_ev, anchos):
        tree_ev.heading(c, text=c)
        tree_ev.column(c, width=a, anchor="w" if c in ("Nombre", "Hash / sello") else "center")
    sb1 = ttk.Scrollbar(tab_ev, orient="vertical", command=tree_ev.yview)
    sb1x = ttk.Scrollbar(tab_ev, orient="horizontal", command=tree_ev.xview)
    tree_ev.configure(yscrollcommand=sb1.set, xscrollcommand=sb1x.set)
    sb1.pack(side="right", fill="y")
    sb1x.pack(side="bottom", fill="x")
    tree_ev.pack(fill="both", expand=True)

    cols_co = ("ID", "Sellado Tiempo", "Acción", "Reg. orig.", "Corr. ref.", "Nº", "Nombre", "Fecha", "Hora", "Tipo",
               "Motivo", "Documento", "Conforme", "Autor")
    tree_co = ttk.Treeview(tab_co, columns=cols_co, show="headings")
    for c, a in zip(cols_co, [45, 170, 80, 70, 70, 50, 130, 80, 70, 90, 260, 120, 70, 140]):
        tree_co.heading(c, text=c)
        tree_co.column(c, width=a, anchor="w" if c in ("Nombre", "Motivo", "Documento", "Autor") else "center")
    sb2 = ttk.Scrollbar(tab_co, orient="vertical", command=tree_co.yview)
    sb2x = ttk.Scrollbar(tab_co, orient="horizontal", command=tree_co.xview)
    tree_co.configure(yscrollcommand=sb2.set, xscrollcommand=sb2x.set)
    sb2.pack(side="right", fill="y")
    sb2x.pack(side="bottom", fill="x")
    tree_co.pack(fill="both", expand=True)

    def cargar():
        for t in (tree_ev, tree_co):
            for item in t.get_children():
                t.delete(item)

        d_txt, h_txt, emp_txt = e_desde.get().strip(), e_hasta.get().strip(), e_emp.get().strip()
        desde_dt = _parse_fecha_filtro(d_txt) if d_txt else None
        hasta_dt = _parse_fecha_filtro(h_txt) if h_txt else None

        def en_rango(f_str):
            if not f_str: return False
            try:
                d = datetime.datetime.strptime(f_str, "%d/%m/%Y").date()
                if desde_dt and d < desde_dt: return False
                if hasta_dt and d > hasta_dt: return False
                return True
            except ValueError:
                return False

        with closing(abrir_bd()) as conn:
            for r in conn.execute(
                    "SELECT id, fecha, hora, tipo_registro, num_empleado, nombre_apellidos, tipo_jornada, "
                    "timestamp_sellado, desvio_reloj_s, hash_ver, origen, hash_evento FROM registros ORDER BY id ASC"):
                if emp_txt and r[4] != emp_txt: continue
                if (desde_dt or hasta_dt) and not en_rango(r[1]): continue
                tree_ev.insert("", tk.END, values=r)

            for r in conn.execute(
                    "SELECT id, timestamp_sellado, accion, registro_id, correccion_ref, num_empleado, nombre_apellidos, "
                    "fecha, hora, tipo_registro, motivo, documento, conforme_trabajador, autor FROM correcciones "
                    "ORDER BY id ASC"):
                if emp_txt and r[5] != emp_txt: continue
                f_ev = r[7]
                if not f_ev:
                    try:
                        f_ev = datetime.datetime.fromisoformat(r[1]).strftime("%d/%m/%Y")
                    except:
                        f_ev = ""
                if (desde_dt or hasta_dt) and not en_rango(f_ev): continue

                fila = list(r)
                fila[12] = "Sí" if fila[12] else "No"
                tree_co.insert("", tk.END, values=fila)

    tk.Button(marco_filtros, text="🔍 Filtrar", bg="#1976D2", fg="white", font=("Segoe UI", 8, "bold"),
              command=cargar).pack(side="left", padx=4)

    cargar()

    def imprimir_editor():
        registrar_auditoria("Admin", "IMPRESIÓN", "Impresión de eventos y correcciones filtrados")
        archivo_temp = os.path.join(tempfile.gettempdir(), "temp_impresion_editor_ace.html")
        esc = lambda v: html.escape(str(v)) if v is not None else ""
        try:
            filtro_txt = esc(f"Desde: {e_desde.get() or 'Inicio'} | Hasta: {e_hasta.get() or 'Fin'} | Empleado: {e_emp.get() or 'Todos'}")
            cuerpo_ev = "".join("<tr>" + "".join(f"<td>{esc(c)}</td>" for c in tree_ev.item(item, "values")) + "</tr>" for item in tree_ev.get_children())
            cuerpo_co = "".join("<tr>" + "".join(f"<td>{esc(c)}</td>" for c in tree_co.item(item, "values")) + "</tr>" for item in tree_co.get_children())

            cab_ev = "".join(f"<th>{esc(c)}</th>" for c in cols_ev)
            cab_co = "".join(f"<th>{esc(c)}</th>" for c in cols_co)

            contenido = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Eventos y Correcciones ACE</title>
<style>
@page {size:landscape;margin:10mm;}
body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 10px; color: #222; }
h2 { text-align: center; color: #1976D2; margin-bottom: 2px; }
h4 { text-align: center; color: #555; margin-top: 0; }
p { text-align: center; font-size: 10px; color: #666; margin-top: 2px; }
table { width: 100%; border-collapse: collapse; margin-top: 10px; margin-bottom: 20px; }
th, td { border: 1px solid #ccc; padding: 4px; text-align: left; }
th { background-color: #f5f5f5; }
</style></head><body>""" + f"""
<h2>ACE</h2>
<h4>Eventos Sellados y Correcciones Trazables</h4>
<p>{filtro_txt} | Emisión: {datetime.datetime.now():%d/%m/%Y %H:%M:%S}</p>
<h4>Eventos de Fichaje</h4>
<table><thead><tr>{cab_ev}</tr></thead><tbody>{cuerpo_ev}</tbody></table>
<h4>Correcciones</h4>
<table><thead><tr>{cab_co}</tr></thead><tbody>{cuerpo_co}</tbody></table>
<script>window.onload = function() {{ window.print(); }};</script>
</body></html>"""
            with open(archivo_temp, "w", encoding="utf-8") as f:
                f.write(contenido)
            webbrowser.open(pathlib.Path(archivo_temp).as_uri())
            # FIX MEDIO-05: Eliminar archivo temporal tras imprimir para no dejar rastros
            threading.Timer(10.0, lambda: os.remove(archivo_temp) if os.path.exists(archivo_temp) else None).start()
        except OSError as e:
            messagebox.showerror("Error", f"No se pudo preparar la impresión:\n{e}", parent=vent)

    def nueva_correccion():
        prefill = {}
        sel = tree_ev.selection() if nb.index(nb.select()) == 0 else ()
        if sel:
            v = tree_ev.item(sel[0], "values")
            prefill = {"num": v[4], "registro_id": v[0], "accion": "MODIFICAR"}
        abrir_formulario_correccion(vent, prefill, on_done=cargar)

    barra = tk.Frame(vent)
    barra.pack(pady=8)
    tk.Button(barra, text="➕ Nueva corrección", bg="#4CAF50", fg="white", font=("Segoe UI", 9, "bold"),
              command=nueva_correccion).pack(side="left", padx=6)
    tk.Button(barra, text="🖨️ Imprimir Selección", bg="#00897B", fg="white", font=("Segoe UI", 9, "bold"),
              command=imprimir_editor).pack(side="left", padx=6)
    tk.Button(barra, text="🛡 Verificar integridad", bg="#1976D2", fg="white", font=("Segoe UI", 9, "bold"),
              command=lambda: mostrar_informe_integridad(vent)).pack(side="left", padx=6)


def activar_funcion_secreta(event):
    global clicks_copyright
    ahora = time.time()
    if ahora - clicks_copyright[1] > 1.0:
        clicks_copyright[0] = 1
    else:
        clicks_copyright[0] += 1
    clicks_copyright[1] = ahora
    if clicks_copyright[0] >= 3:
        clicks_copyright[0] = 0
        abrir_editor_oculto_registros()


# ==============================================================================
# 24. HISTORIAL DE VERSIONES (CONTROL DE CAMBIOS)
# ==============================================================================
def mostrar_control_cambios(event=None):
    global ventana_cambios_ref
    if ventana_cambios_ref is not None and ventana_cambios_ref.winfo_exists():
        messagebox.showwarning("Aviso", "La ventana de Control de Cambios ya se encuentra abierta.")
        ventana_cambios_ref.lift()
        ventana_cambios_ref.focus_force()
        return
    vent_v = tk.Toplevel(ventana)
    ventana_cambios_ref = vent_v
    vent_v.title("Control de Cambios - Historial de Versiones")
    _configurar_ventana_adaptable(vent_v, 560, 440, min_w=360, min_h=280, desplazable=False)
    vent_v.lift()
    vent_v.focus_force()
    vent_v.configure(padx=15, pady=15)

    def on_close_cambios():
        global ventana_cambios_ref
        ventana_cambios_ref = None
        vent_v.destroy()

    vent_v.protocol("WM_DELETE_WINDOW", on_close_cambios)
    tk.Label(vent_v, text="Evolución de Versiones (Control de Cambios)",
             font=("Segoe UI", 11, "bold"), fg="#1976D2").pack(pady=(0, 10))
    txt_box = tk.Text(vent_v, wrap="word", font=("Segoe UI", 10), padx=10, pady=10)
    scrollbar_v = ttk.Scrollbar(vent_v, orient="vertical", command=txt_box.yview)
    txt_box.configure(yscrollcommand=scrollbar_v.set)
    scrollbar_v.pack(side="right", fill="y")
    txt_box.pack(fill="both", expand=True)
    if os.path.exists(ARCHIVO_VERSION):
        try:
            with open(ARCHIVO_VERSION, "r", encoding="utf-8", errors="replace") as f:
                txt_box.insert("1.0", f.read())
        except OSError as e:
            txt_box.insert("1.0", f"No se pudo leer version.txt:\n{e}")
    else:
        txt_box.insert("1.0", "No se encontró el archivo version.txt.")
    txt_box.config(state="disabled")


# ==============================================================================
# 25. VISOR DE REGISTROS (ADMIN: todos | EMPLEADO: solo los suyos)
# ==============================================================================
COLUMNAS_VISOR = (
    "Fecha", "Nº", "Nombre y Apellidos", "Departamento", "Jornada",
    "Entrada M", "Salida M", "Pausa", "Entrada T", "Salida T",
    "Permisos", "Trabajadas", "Computable", "Extra", "Incidencias",
)
COLUMNAS_MENSUAL = (
    "Mes", "Nº", "Nombre y Apellidos", "Días", "Trabajadas",
    "Perm. retrib.", "A descontar", "Computable", "Permisos (desglose)",
    "Extra", "Incid.",
)
CABECERA_CSV_RESUMEN = (
    "Fecha", "Nº Empleado", "Nombre y Apellidos", "Departamento", "Jornada",
    "Entrada Mañana", "Salida Mañana", "Inicio Pausa", "Fin Pausa",
    "Entrada Tarde", "Salida Tarde", "Trabajadas Efectivas", "Permisos",
    "Permisos Retribuidos", "Permisos a Descontar", "Total Computable",
    "Horas Extra", "Incidencias",
)
CABECERA_CSV_MENSUAL = (
    "Mes", "Nº Empleado", "Nombre y Apellidos", "Días trabajados",
    "Trabajadas Efectivas", "Permisos Retribuidos", "Permisos a Descontar",
    "Total Computable", "Detalle Permisos", "Horas Extra", "Días con Incidencias",
)


def valores_fila(f):
    pausa_txt = f"{f['ini_p']}–{f['fin_p']}" if f["ini_p"] != "--:--" else "—"
    trab_txt = fmt_hm(f["trabajo_s"])
    if f.get("permiso_descontar_s", 0) > 0:
        trab_txt += f" (-{fmt_hm(f['permiso_descontar_s'])} desc.)"
    comp_txt = fmt_hm(f.get("computable_s", f["trabajo_s"]))
    if f.get("permiso_retribuido_s", 0) > 0:
        comp_txt += f" (+{fmt_hm(f['permiso_retribuido_s'])} retrib.)"
    extra = fmt_hm(f["extra_s"]) if f["extra_s"] is not None else "—"
    perm_txt = f.get("permisos_resumen") or "—"
    return (
        f["fecha"], f["num"], f["nombre"], f["dep"], f["jornada"],
        f["ent_m"], f["sal_m"], pausa_txt, f["ent_t"], f["sal_t"],
        perm_txt, trab_txt, comp_txt, extra, f["incid"],
    )


def valores_fila_csv(f):
    extra = fmt_hm(f["extra_s"]) if f["extra_s"] is not None else "—"
    return (
        f["fecha"], f["num"], f["nombre"], f["dep"], f["jornada"],
        f["ent_m"], f["sal_m"], f["ini_p"], f["fin_p"], f["ent_t"], f["sal_t"],
        fmt_hm(f["trabajo_s"]), f.get("permisos_resumen") or "—",
        fmt_hm(f.get("permiso_retribuido_s", 0.0)),
        fmt_hm(f.get("permiso_descontar_s", 0.0)),
        fmt_hm(f.get("computable_s", f["trabajo_s"])),
        extra, f["incid"],
    )


def valores_mensual(r):
    retrib = fmt_hm(r["permiso_retribuido_s"]) if r.get("permiso_retribuido_s", 0) > 0 else "—"
    desc = fmt_hm(r["permiso_descontar_s"]) if r.get("permiso_descontar_s", 0) > 0 else "—"
    extra = fmt_hm(r["extra_s"]) if r.get("extra_definido") else "—"
    return (
        r["mes"], r["num"], r["nombre"], r["dias"],
        fmt_hm(r["trabajo_s"]), retrib, desc,
        fmt_hm(r.get("computable_s", r["trabajo_s"])),
        r.get("permisos_resumen") or "—", extra, r["incidencias"],
    )


def valores_mensual_csv(r):
    return (
        r["mes"], r["num"], r["nombre"], str(r["dias"]),
        fmt_hm(r["trabajo_s"]),
        fmt_hm(r.get("permiso_retribuido_s", 0.0)),
        fmt_hm(r.get("permiso_descontar_s", 0.0)),
        fmt_hm(r.get("computable_s", r["trabajo_s"])),
        r.get("permisos_resumen") or "—",
        fmt_hm(r["extra_s"]) if r.get("extra_definido") else "—",
        str(r["incidencias"]),
    )


def mostrar_visor_formateado(num_fijo=None):
    global ventana_registros_ref
    if ventana_registros_ref is not None and ventana_registros_ref.winfo_exists():
        messagebox.showwarning("Aviso", "El Panel de Registros ya se encuentra abierto.")
        ventana_registros_ref.lift()
        ventana_registros_ref.focus_force()
        return

    vent_visor = tk.Toplevel(ventana)
    ventana_registros_ref = vent_visor
    if num_fijo:
        nombre_emp = empleados_db.get(num_fijo, {}).get("nombre", num_fijo)
        vent_visor.title(f"Mis registros - {nombre_emp}")
    else:
        vent_visor.title("Panel de Registros - ACE (Turno Partido con Pausas y Permisos)")
    _configurar_ventana_adaptable(vent_visor, 1460, 680, min_w=560, min_h=380, desplazable=False)
    vent_visor.lift()
    vent_visor.focus_force()

    def on_close_visor():
        global ventana_registros_ref, _admin_valido_hasta
        ventana_registros_ref = None
        _admin_valido_hasta = 0.0
        vent_visor.destroy()
        restaurar_foco_entrada()

    vent_visor.protocol("WM_DELETE_WINDOW", on_close_visor)
    datos = {"filas": [], "mensual": [], "fila_por_iid": {}}

    marco_btn = tk.Frame(vent_visor)
    marco_btn.pack(fill="x", padx=10, pady=(8, 4))
    marco_filtros = tk.LabelFrame(vent_visor, text=" Filtrar por Intervalo de Fechas y Empleado ",
                                  font=("Segoe UI", 9, "bold"), padx=10, pady=6)
    marco_filtros.pack(fill="x", padx=10, pady=4)

    tk.Label(marco_filtros, text="Desde (DD/MM/AAAA):", font=("Segoe UI", 8)).pack(side="left", padx=(0, 4))
    entry_f_desde = tk.Entry(marco_filtros, width=12, font=("Segoe UI", 9))
    entry_f_desde.pack(side="left", padx=(0, 10))
    tk.Label(marco_filtros, text="Hasta (DD/MM/AAAA):", font=("Segoe UI", 8)).pack(side="left", padx=(0, 4))
    entry_f_hasta = tk.Entry(marco_filtros, width=12, font=("Segoe UI", 9))
    entry_f_hasta.pack(side="left", padx=(0, 10))
    tk.Label(marco_filtros, text="Empleado:", font=("Segoe UI", 8)).pack(side="left", padx=(0, 4))
    combo_filtro_emp = ttk.Combobox(marco_filtros, state="readonly", width=34)
    mapa_filtro_emp = {texto_empleado(n): n for n in sorted(empleados_db, key=orden_empleado)}
    if num_fijo:
        combo_filtro_emp['values'] = [texto_empleado(num_fijo)]
        combo_filtro_emp.current(0)
        combo_filtro_emp.config(state="disabled")
    else:
        combo_filtro_emp['values'] = ["TODOS"] + list(mapa_filtro_emp)
        combo_filtro_emp.set("TODOS")
    combo_filtro_emp.pack(side="left", padx=(0, 10))

    lbl_resumen_periodo = tk.Label(vent_visor, text="", font=("Segoe UI", 9, "bold"), fg="#0F3D6E", anchor="w")
    lbl_resumen_periodo.pack(fill="x", padx=12, pady=(2, 2))

    nb_visor = ttk.Notebook(vent_visor)
    nb_visor.pack(fill="both", expand=True, padx=10, pady=(4, 8))
    tab_jornadas = tk.Frame(nb_visor)
    tab_mensual = tk.Frame(nb_visor)
    nb_visor.add(tab_jornadas, text="Jornadas")
    nb_visor.add(tab_mensual, text="Resumen mensual")

    def _ordenar_tree(tree, estado_dict, col):
        reverse = estado_dict.get(col, False)
        elementos = [(tree.set(k, col), k) for k in tree.get_children('')]

        def criterio(tup):
            v = tup[0]
            for fmt in ("%d/%m/%Y", "%H:%M", "%Y-%m"):
                try:
                    return (0, datetime.datetime.strptime(v, fmt))
                except ValueError:
                    pass
            try:
                return (0, float(v))
            except ValueError:
                return (1, v.lower())

        try:
            elementos.sort(key=criterio, reverse=reverse)
        except TypeError:
            elementos.sort(key=lambda t: t[0].lower(), reverse=reverse)
        for index, (_, k) in enumerate(elementos):
            tree.move(k, '', index)
        estado_dict[col] = not reverse

    tabla = ttk.Treeview(tab_jornadas, columns=COLUMNAS_VISOR, show="headings")
    orden_estado = {}
    anchos = [78, 52, 150, 95, 65, 72, 72, 95, 72, 72, 195, 118, 122, 68, 190]
    for col, ancho in zip(COLUMNAS_VISOR, anchos):
        tabla.heading(col, text=col, command=lambda _c=col: _ordenar_tree(tabla, orden_estado, _c))
        tabla.column(col, width=ancho, anchor="w" if col in ("Nombre y Apellidos", "Permisos", "Incidencias") else "center")
    scrollbar = ttk.Scrollbar(tab_jornadas, orient="vertical", command=tabla.yview)
    scrollbar_x = ttk.Scrollbar(tab_jornadas, orient="horizontal", command=tabla.xview)
    tabla.configure(yscrollcommand=scrollbar.set, xscrollcommand=scrollbar_x.set)

    tabla_mensual = ttk.Treeview(tab_mensual, columns=COLUMNAS_MENSUAL, show="headings")
    orden_mensual = {}
    anchos_m = [78, 58, 190, 52, 95, 95, 95, 98, 280, 75, 58]
    for col, ancho in zip(COLUMNAS_MENSUAL, anchos_m):
        tabla_mensual.heading(col, text=col, command=lambda _c=col: _ordenar_tree(tabla_mensual, orden_mensual, _c))
        tabla_mensual.column(col, width=ancho, anchor="w" if col in ("Nombre y Apellidos", "Permisos (desglose)") else "center")
    sb_m_y = ttk.Scrollbar(tab_mensual, orient="vertical", command=tabla_mensual.yview)
    sb_m_x = ttk.Scrollbar(tab_mensual, orient="horizontal", command=tabla_mensual.xview)
    tabla_mensual.configure(yscrollcommand=sb_m_y.set, xscrollcommand=sb_m_x.set)

    def _ver_detalle_fila(event=None):
        sel = tabla.selection()
        if not sel:
            return
        f = datos["fila_por_iid"].get(sel[0])
        if not f or not f.get("permisos_detalle"):
            return
        lineas = []
        for d in f["permisos_detalle"]:
            est_lbl = (
                "Pendiente" if d["estado"] == "PENDIENTE"
                else "Rechazado" if d["estado"] == "RECHAZADO"
                else etiqueta_computo_permiso(d["computo"])
            )
            h_txt = d["hora_inicio"][:5] + (f"–{d['hora_fin'][:5]}" if d["hora_fin"] else " (en curso)")
            lin = f"• {d['concepto_nombre']} | {h_txt} ({fmt_hm(d['duracion_s'])}) | {est_lbl}"
            if d.get("motivo"):
                lin += f"\n   Motivo: {d['motivo']}"
            if d.get("justificante"):
                lin += f"\n   Justificante: {d['justificante']}"
            lineas.append(lin)
        messagebox.showinfo(
            f"Permisos del {f['fecha']} · {f['num']}",
            "\n\n".join(lineas),
            parent=vent_visor,
        )

    tabla.bind("<Double-1>", _ver_detalle_fila)

    def filtros_actuales():
        desde = _parse_fecha_filtro(entry_f_desde.get())
        hasta = _parse_fecha_filtro(entry_f_hasta.get())
        sel = combo_filtro_emp.get().strip()
        num = num_fijo or (mapa_filtro_emp.get(sel) if sel and sel != "TODOS" else None)
        return desde, hasta, num

    def recargar_tabla():
        if nube_ace is not None and nube_ace.activo:
            _descargar_nube_completo()
        try:
            desde, hasta, num = filtros_actuales()
        except ValueError:
            messagebox.showwarning("Formato de Fecha", "Usa el formato DD/MM/AAAA en las fechas.", parent=vent_visor)
            return
        try:
            with closing(abrir_bd()) as conn:
                datos["filas"] = construir_filas(conn, desde, hasta, num)
        except sqlite3.Error as e:
            log.exception("recargar_tabla")
            messagebox.showerror("Error", f"No se pudieron leer los registros:\n{e}", parent=vent_visor)
            return
        datos["mensual"] = resumen_mensual(datos["filas"])
        datos["fila_por_iid"] = {}

        for item in tabla.get_children():
            tabla.delete(item)
        for idx, f in enumerate(datos["filas"]):
            iid = f"f_{idx}"
            datos["fila_por_iid"][iid] = f
            tabla.insert("", tk.END, iid=iid, values=valores_fila(f))

        for item in tabla_mensual.get_children():
            tabla_mensual.delete(item)
        for r in datos["mensual"]:
            tabla_mensual.insert("", tk.END, values=valores_mensual(r))

        tot_trab = sum(f["trabajo_s"] for f in datos["filas"])
        tot_ret = sum(f.get("permiso_retribuido_s", 0.0) for f in datos["filas"])
        tot_desc = sum(f.get("permiso_descontar_s", 0.0) for f in datos["filas"])
        tot_comp = sum(f.get("computable_s", f["trabajo_s"]) for f in datos["filas"])
        desc_part = f" · {fmt_hm(tot_desc)} a descontar" if tot_desc > 0 else ""
        lbl_resumen_periodo.config(
            text=f"{len(datos['filas'])} jornadas · {fmt_hm(tot_trab)} trab. efectivas · "
                 f"{fmt_hm(tot_ret)} perm. retribuidos{desc_part} · {fmt_hm(tot_comp)} total computable"
        )

    def exportar_resumen():
        carpeta = filedialog.askdirectory(title="Selecciona la carpeta de destino", parent=vent_visor)
        if not carpeta:
            return
        ruta = os.path.join(carpeta, f"Registros_Horarios_ACE_{datetime.datetime.now():%Y%m%d_%H%M%S}.csv")
        try:
            escribir_csv(ruta, CABECERA_CSV_RESUMEN, [valores_fila_csv(f) for f in datos["filas"]])
            messagebox.showinfo("Exportación Correcta", f"Archivo exportado con los filtros aplicados en:\n\n{ruta}",
                                parent=vent_visor)
        except OSError as e:
            messagebox.showerror("Error al Exportar", f"No se pudo guardar el archivo:\n{e}", parent=vent_visor)

    def exportar_eventos():
        try:
            desde, hasta, num = filtros_actuales()
        except ValueError:
            messagebox.showwarning("Formato de Fecha", "Usa el formato DD/MM/AAAA en las fechas.", parent=vent_visor)
            return
        carpeta = filedialog.askdirectory(title="Selecciona la carpeta de destino", parent=vent_visor)
        if not carpeta:
            return
        ruta = os.path.join(carpeta, f"Eventos_Sellados_ACE_{datetime.datetime.now():%Y%m%d_%H%M%S}.csv")
        cab = ("ID", "Fecha", "Hora", "Tipo", "Nº", "Nombre y Apellidos", "Departamento", "Jornada", "Horario",
               "Sellado de tiempo", "Sellado UTC", "Desvío reloj (s)", "Versión sello", "Origen", "Hash anterior",
               "Hash / sello")
        ruta_c = ruta.replace("Eventos_Sellados_ACE_", "Correcciones_Selladas_ACE_")
        try:
            with closing(abrir_bd()) as conn:
                filas = consulta_eventos_crudos(conn, desde, hasta, num)
                filas_c = consulta_correcciones_crudas(conn, desde, hasta, num)
            escribir_csv(ruta, cab, filas)
            escribir_csv(ruta_c, CABECERA_CSV_CORRECCIONES, filas_c)
            messagebox.showinfo("Exportación Correcta",
                                "Exportados para la Inspección de Trabajo:\n\n"
                                f"Eventos sellados ({len(filas)}):\n{ruta}\n\n"
                                f"Correcciones selladas ({len(filas_c)}):\n{ruta_c}",
                                parent=vent_visor)
        except (OSError, sqlite3.Error) as e:
            messagebox.showerror("Error al Exportar", f"No se pudo guardar el archivo:\n{e}", parent=vent_visor)

    def exportar_mensual():
        carpeta = filedialog.askdirectory(title="Selecciona la carpeta de destino", parent=vent_visor)
        if not carpeta:
            return
        ruta = os.path.join(carpeta, f"Resumen_Mensual_ACE_{datetime.datetime.now():%Y%m%d_%H%M%S}.csv")
        filas_m = [valores_mensual_csv(r) for r in datos["mensual"]]
        try:
            escribir_csv(ruta, CABECERA_CSV_MENSUAL, filas_m)
            messagebox.showinfo("Exportación Correcta", f"Resumen mensual exportado en:\n\n{ruta}", parent=vent_visor)
        except OSError as e:
            messagebox.showerror("Error al Exportar", f"No se pudo guardar el archivo:\n{e}", parent=vent_visor)

    def imprimir_tabla():
        archivo_temp = os.path.join(tempfile.gettempdir(), "temp_impresion_registros_ace.html")
        esc = lambda v: html.escape(str(v))
        try:
            desde_t = entry_f_desde.get().strip() or "Inicio"
            hasta_t = entry_f_hasta.get().strip() or "Hoy"
            tot_trab = sum(f["trabajo_s"] for f in datos["filas"])
            tot_ret = sum(f.get("permiso_retribuido_s", 0.0) for f in datos["filas"])
            tot_desc = sum(f.get("permiso_descontar_s", 0.0) for f in datos["filas"])
            tot_comp = sum(f.get("computable_s", f["trabajo_s"]) for f in datos["filas"])
            tot_line = (
                f"Trabajadas: {fmt_hm(tot_trab)} · Perm. retrib.: {fmt_hm(tot_ret)} · "
                f"Total computable: {fmt_hm(tot_comp)}"
                + (f" · A descontar: {fmt_hm(tot_desc)}" if tot_desc > 0 else "")
            )
            filtro_txt = esc(f"Periodo: {desde_t} a {hasta_t} | Empleado: {combo_filtro_emp.get()}")

            filas_html = []
            for f in datos["filas"]:
                pausa_t = f"{f['ini_p']}–{f['fin_p']}" if f["ini_p"] != "--:--" else "—"
                if not f.get("permisos_detalle"):
                    perm_html = "—"
                else:
                    items_p = []
                    for d in f["permisos_detalle"]:
                        est_l = (
                            "Pendiente" if d["estado"] == "PENDIENTE"
                            else "Rechazado" if d["estado"] == "RECHAZADO"
                            else etiqueta_computo_permiso(d["computo"])
                        )
                        h_d = d["hora_inicio"][:5] + (f"–{d['hora_fin'][:5]}" if d["hora_fin"] else "")
                        items_p.append(
                            f"<li><b>{esc(d['concepto_nombre'])}</b> {esc(h_d)} ({esc(fmt_hm(d['duracion_s']))}) · {esc(est_l)}</li>"
                        )
                    perm_html = "<ul class='perm-list'>" + "".join(items_p) + "</ul>"
                trab_h = esc(fmt_hm(f["trabajo_s"]))
                if f.get("permiso_descontar_s", 0) > 0:
                    trab_h += f"<br><span class='desc'>-{esc(fmt_hm(f['permiso_descontar_s']))} desc.</span>"
                comp_h = f"<b>{esc(fmt_hm(f.get('computable_s', f['trabajo_s'])))}</b>"
                if f.get("permiso_retribuido_s", 0) > 0:
                    comp_h += f"<br><span class='retrib'>+{esc(fmt_hm(f['permiso_retribuido_s']))} retrib.</span>"
                extra_h = esc(fmt_hm(f["extra_s"]) if f["extra_s"] is not None else "—")
                filas_html.append(
                    "<tr>"
                    f"<td>{esc(f['fecha'])}</td><td>{esc(f['num'])}</td><td>{esc(f['nombre'])}</td>"
                    f"<td>{esc(f['dep'])}</td><td>{esc(f['jornada'])}</td>"
                    f"<td>{esc(f['ent_m'])}</td><td>{esc(f['sal_m'])}</td><td>{esc(pausa_t)}</td>"
                    f"<td>{esc(f['ent_t'])}</td><td>{esc(f['sal_t'])}</td>"
                    f"<td>{perm_html}</td><td>{trab_h}</td><td>{comp_h}</td>"
                    f"<td>{extra_h}</td><td>{esc(f['incid'])}</td>"
                    "</tr>"
                )
            cuerpo = "".join(filas_html)
            cab = "".join(f"<th>{esc(c)}</th>" for c in COLUMNAS_VISOR)
            cab_m = "".join(f"<th>{esc(c)}</th>" for c in COLUMNAS_MENSUAL)
            filas_m = "".join(
                "<tr>" + "".join(f"<td>{esc(v)}</td>" for v in valores_mensual(r)) + "</tr>"
                for r in datos["mensual"]
            )
            contenido = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Registro Legal de Jornada ACE</title>
<style>
@page { size: landscape; margin: 10mm; }
body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 10.5px; color: #222; }
h2 { text-align: center; color: #0F3D6E; margin-bottom: 2px; }
h4 { text-align: center; color: #444; margin-top: 0; }
p { text-align: center; font-size: 10px; color: #555; margin: 2px 0; }
table { width: 100%; border-collapse: collapse; margin-top: 10px; }
th, td { border: 1px solid #ccc; padding: 4px 6px; text-align: left; vertical-align: top; }
th { background-color: #f3f6fa; color: #0F3D6E; }
.perm-list { margin: 0; padding-left: 14px; }
.desc { color: #b91c1c; font-size: 9.5px; }
.retrib { color: #0369a1; font-size: 9.5px; }
</style></head><body>""" + f"""
<h2>Registro Legal de Jornada Laboral (Art. 34.9 ET)</h2>
<h4>Panel de Registros - Control Horario ACE</h4>
<p>{filtro_txt} | Emisión: {datetime.datetime.now():%d/%m/%Y %H:%M:%S}</p>
<p><b>{esc(tot_line)}</b></p>
<table><thead><tr>{cab}</tr></thead><tbody>{cuerpo}</tbody></table>
<h4 style="margin-top:24px">Resumen mensual (copia para el trabajador - art. 35.5 ET)</h4>
<table><thead><tr>{cab_m}</tr></thead><tbody>{filas_m}</tbody></table>
<script>window.onload = function() {{ window.print(); }};</script>
</body></html>"""
            with open(archivo_temp, "w", encoding="utf-8") as f:
                f.write(contenido)
            webbrowser.open(pathlib.Path(archivo_temp).as_uri())
            # FIX MEDIO-05: Eliminar archivo temporal tras imprimir para no dejar rastros
            threading.Timer(10.0, lambda: os.remove(archivo_temp) if os.path.exists(archivo_temp) else None).start()
        except OSError as e:
            messagebox.showerror("Error", f"No se pudo preparar la impresión:\n{e}", parent=vent_visor)

    tk.Button(marco_btn, text="🖨️ IMPRIMIR REGISTROS", bg="#4CAF50", fg="white", font=("Segoe UI", 9, "bold"),
              command=imprimir_tabla, cursor="hand2").pack(side="left", pady=2)
    tk.Button(marco_btn, text="📊 EXPORTAR RESUMEN", bg="#2196F3", fg="white", font=("Segoe UI", 9, "bold"),
              command=exportar_resumen, cursor="hand2").pack(side="left", padx=6, pady=2)
    tk.Button(marco_btn, text="🗓 RESUMEN MENSUAL", bg="#00897B", fg="white", font=("Segoe UI", 9, "bold"),
              command=exportar_mensual, cursor="hand2").pack(side="left", padx=6, pady=2)
    tk.Button(marco_btn, text="📑 EVENTOS SELLADOS (ITSS)", bg="#5E35B1", fg="white", font=("Segoe UI", 9, "bold"),
              command=exportar_eventos, cursor="hand2").pack(side="left", padx=6, pady=2)
    if not num_fijo:
        tk.Button(marco_btn, text="🛡 VERIFICAR INTEGRIDAD", bg="#1976D2", fg="white", font=("Segoe UI", 9, "bold"),
                  command=lambda: mostrar_informe_integridad(vent_visor), cursor="hand2").pack(side="left", padx=6, pady=2)
        tk.Button(marco_btn, text="✏️ EVENTOS / CORRECCIONES", bg="#FFC107", fg="black", font=("Segoe UI", 9, "bold"),
                  command=abrir_editor_oculto_registros, cursor="hand2").pack(side="left", padx=6, pady=2)

    def restablecer_filtros():
        entry_f_desde.delete(0, tk.END)
        entry_f_hasta.delete(0, tk.END)
        if not num_fijo:
            combo_filtro_emp.set("TODOS")
        recargar_tabla()

    tk.Button(marco_filtros, text="🔍 FILTRAR INTERVALO", bg="#1976D2", fg="white", font=("Segoe UI", 8, "bold"),
              command=recargar_tabla, cursor="hand2").pack(side="left", padx=4)
    tk.Button(marco_filtros, text="🔄 VER TODOS", bg="#757575", fg="white", font=("Segoe UI", 8, "bold"),
              command=restablecer_filtros, cursor="hand2").pack(side="left", padx=4)

    scrollbar.pack(side="right", fill="y")
    scrollbar_x.pack(side="bottom", fill="x")
    tabla.pack(fill="both", expand=True)

    sb_m_y.pack(side="right", fill="y")
    sb_m_x.pack(side="bottom", fill="x")
    tabla_mensual.pack(fill="both", expand=True)

    recargar_tabla()


def ver_mis_registros():
    num_emp = num_fichaje()
    if not validar_autenticacion_empleado(num_emp):
        return
    entry_clave.delete(0, tk.END)
    mostrar_visor_formateado(num_fijo=num_emp)


# ==============================================================================
# 26. VISUALIZACIÓN DE HORAS ACUMULADAS HOY (MISMO CÁLCULO QUE EL VISOR)
# ==============================================================================
def ver_horas_hoy():
    num_emp = num_fichaje()
    if not validar_autenticacion_empleado(num_emp):
        return
    hoy = datetime.date.today()
    try:
        with closing(abrir_bd()) as conn:
            filas = construir_filas(conn, desde=hoy - datetime.timedelta(days=2), num_filtro=num_emp)
    except sqlite3.Error as e:
        log.exception("ver_horas_hoy")
        messagebox.showerror("Error", f"No se pudieron calcular las horas de hoy:\n{e}")
        restaurar_foco_entrada(entry_clave)
        return
    relevantes = [f for f in filas if f["date"] == hoy or f["en_curso"]]
    total_trab = sum(f["trabajo_s"] for f in relevantes)
    total_ret = sum(f.get("permiso_retribuido_s", 0.0) for f in relevantes)
    total_desc = sum(f.get("permiso_descontar_s", 0.0) for f in relevantes)
    total_comp = sum(f.get("computable_s", f["trabajo_s"]) for f in relevantes)
    extra = "\n*(Sigue sumando tiempo actualmente)*" if any(f["en_curso"] for f in relevantes) else ""
    lineas = [f"Trabajadas efectivas: {fmt_hm(total_trab)}"]
    if total_ret > 0:
        lineas.append(f"Permisos retribuidos: +{fmt_hm(total_ret)}")
    if total_desc > 0:
        lineas.append(f"Permisos a descontar: -{fmt_hm(total_desc)}")
    lineas.append(f"Total computable hoy: {fmt_hm(total_comp)}")
    messagebox.showinfo("Horas de Hoy", "Resumen acumulado hoy:\n\n" + "\n".join(lineas) + extra)
    entry_clave.delete(0, tk.END)
    restaurar_foco_entrada(entry_clave)


# ==============================================================================
# 27. AVISOS DE FICHAJE (solo si realmente falta el fichaje)
# ==============================================================================
# FIX MEDIO-05 y SEC-16: Aviso no modal a nivel de módulo
def show_non_blocking_warning(title, msg):
    try:
        tw = tk.Toplevel(ventana)
        tw.title(title)
        _configurar_ventana_adaptable(tw, 320, 140, min_w=260, min_h=110, desplazable=False)
        tw.attributes('-topmost', True)
        tk.Label(tw, text="⚠️ " + title, font=("Segoe UI", 10, "bold"), fg="red").pack(pady=5)
        tk.Label(tw, text=msg, font=("Segoe UI", 9), wraplength=280).pack(pady=5)
        tk.Button(tw, text="Entendido", command=tw.destroy).pack(pady=5)
        ventana.after(15000, lambda: tw.destroy() if tw.winfo_exists() else None)
    except Exception:
        pass

def comprobar_avisos_fichaje():
    global avisos_fecha
    try:
        ahora = datetime.datetime.now()
        hoy_str = ahora.strftime("%d/%m/%Y")
        if avisos_fecha != hoy_str:
            avisos_enviados_hoy.clear()
            avisos_fecha = hoy_str
        num_emp = num_fichaje()
        emp = empleados_db.get(num_emp)
        if emp and emp.get("activo", True):
            minutos_ahora = ahora.hour * 60 + ahora.minute
            with closing(abrir_bd()) as conn:
                estado, _ = estado_empleado(conn, num_emp)
            for clave_h in ("horario_manana", "horario_tarde"):
                partes = emp.get(clave_h, "").strip().split("-")
                if len(partes) != 2 or not validar_horario_texto(emp.get(clave_h, "").strip()):
                    continue
                ent_str, sal_str = partes[0].strip(), partes[1].strip()
                t_ent = datetime.datetime.strptime(ent_str, "%H:%M")
                t_sal = datetime.datetime.strptime(sal_str, "%H:%M")
                min_aviso_ent = t_ent.hour * 60 + t_ent.minute + 5
                min_aviso_sal = t_sal.hour * 60 + t_sal.minute - 5
                k_ent = f"{hoy_str}_{num_emp}_ENT_{ent_str}"
                k_sal = f"{hoy_str}_{num_emp}_SAL_{sal_str}"
                if estado == "FUERA" and abs(minutos_ahora - min_aviso_ent) <= 1 and k_ent not in avisos_enviados_hoy:
                    avisos_enviados_hoy.add(k_ent)
                    show_non_blocking_warning("AVISO DE FICHAJE", "Han pasado 5 minutos desde el inicio de tu jornada.\n¡TIENES QUE FICHAR!")
                if estado in ("DENTRO", "PAUSA") and abs(minutos_ahora - min_aviso_sal) <= 1 \
                        and k_sal not in avisos_enviados_hoy:
                    avisos_enviados_hoy.add(k_sal)
                    show_non_blocking_warning("AVISO DE FICHAJE", "Faltan 5 minutos para que acabe tu turno.\n¡RECUERDA FICHAR LA SALIDA!")
    except Exception:
        log.exception("comprobar_avisos_fichaje")
    ventana.after(60000, comprobar_avisos_fichaje)


def comprobar_marcajes_automaticos():
    """Cada AUTO_INTERVALO_MS revisa si algún empleado superó la tolerancia sin fichar y genera su marcaje."""
    try:
        solo_sal = not licencia_permite_auto_completo()
        if procesar_marcajes_automaticos(solo_salida=solo_sal):
            actualizar_botones()
    except Exception:
        log.exception("comprobar_marcajes_automaticos")
    ventana.after(AUTO_INTERVALO_MS, comprobar_marcajes_automaticos)


# ==============================================================================
# 28. BANDEJA DEL SISTEMA, SALIDA PROTEGIDA Y REVISIÓN INICIAL
# ==============================================================================
def ocultar_ventana():
    ventana.withdraw()


def mostrar_ventana(icon, item):
    ventana.after(0, lambda: (ventana.deiconify(), restaurar_foco_entrada()))


def apagar_completo():
    """Cierre real del programa (solo administrador): evita que se apague para dejar de registrar."""
    if not pedir_admin(ventana, "Contraseña de administrador para cerrar el programa:", forzar=True):
        restaurar_foco_entrada()
        return
    guardar_configuracion(ventana)
    try:
        realizar_copia_seguridad(silencioso=True)
    except Exception:
        log.exception("copia final")
    if tray_icon:
        try:
            tray_icon.visible = False
            tray_icon.stop()
        except Exception:
            pass
    registrar_auditoria("Admin", "SISTEMA", "Programa apagado por administrador")
    log.info("Programa cerrado por el administrador.")
    ventana.quit()


# ==============================================================================
# 28b. DIAGNÓSTICO DE BASE DE DATOS + ACTUALIZACIÓN AUTOMÁTICA
# ==============================================================================
def _estado_bd_actual():
    with closing(abrir_bd()) as conn:
        r = conn.execute("SELECT COUNT(*), COALESCE(MAX(id),0) FROM registros").fetchone()
        c = conn.execute("SELECT COUNT(*), COALESCE(MAX(id),0) FROM correcciones").fetchone()
    return {"ruta": os.path.normcase(os.path.abspath(ARCHIVO_BD)), "n_reg": int(r[0]), "max_reg": int(r[1]),
            "n_corr": int(c[0]), "max_corr": int(c[1]), "utc": utc_ahora_iso()}


def guardar_marca_bd_segura():
    """Guarda (fuera de la carpeta del programa) la ruta y el tamaño de la BD para detectar sustituciones."""
    try:
        escribir_json_atomico(ARCHIVO_MARCA_BD, _estado_bd_actual())
    except Exception:
        log.exception("No se pudo guardar la marca de la base de datos")


def comprobar_ruta_bd():
    """Devuelve un aviso si la BD es otra (ruta distinta) o tiene MENOS registros que la última vez."""
    aviso = ""
    actual = _estado_bd_actual()
    log.info("Base de datos: %s | registros=%s (id máx %s) correcciones=%s", ARCHIVO_BD, actual["n_reg"],
             actual["max_reg"], actual["n_corr"])
    previa = None
    if os.path.exists(ARCHIVO_MARCA_BD):
        try:
            with open(ARCHIVO_MARCA_BD, "r", encoding="utf-8") as f:
                previa = json.load(f)
        except (OSError, ValueError):
            previa = None
    if previa:
        if previa.get("ruta") != actual["ruta"]:
            aviso = ("BASE DE DATOS DISTINTA: la última vez el programa usaba\n   %s\n"
                     "y ahora usa\n   %s\n"
                     "Si ha copiado o movido el programa, los fichajes recientes pueden estar en la otra carpeta."
                     % (previa.get("ruta"), actual["ruta"]))
        elif (actual["max_reg"] < int(previa.get("max_reg", 0)) or actual["n_reg"] < int(previa.get("n_reg", 0))
              or actual["n_corr"] < int(previa.get("n_corr", 0))):
            aviso = ("LA BASE DE DATOS TIENE MENOS REGISTROS QUE LA ÚLTIMA VEZ (antes: %s registros, id máx %s; "
                     "ahora: %s, id máx %s). Posible sustitución por una copia antigua o reinicio. "
                     "Conserve control_horario.log y la carpeta ARCHIVO_REINICIOS."
                     % (previa.get("n_reg"), previa.get("max_reg"), actual["n_reg"], actual["max_reg"]))
    guardar_marca_bd_segura()
    return aviso


_act_lock = threading.Lock()
_act_build_rechazada = 0
ACT_MAX_BYTES = 200 * 1024 * 1024


def _act_validar_json(datos):
    """Valida estructura y FIRMA Ed25519 del ace_update.json. Devuelve datos limpios o lanza ValueError."""
    if not _CRYPTO_ED25519_OK:
        raise ValueError("Librería cryptography no disponible.")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", CLAVE_PUBLICA_ACTUALIZACIONES_HEX or ""):
        raise ValueError("Clave pública de actualizaciones sin configurar en el programa.")
    if not isinstance(datos, dict) or datos.get("app") != "ControlHorarioACE":
        raise ValueError("Formato no válido.")
    try:
        build = int(datos["build"])
        version = str(datos["version"])
        url = str(datos["url"])
        sha = str(datos["sha256"]).lower()
        firma = bytes.fromhex(str(datos["firma"]))
    except (KeyError, ValueError, TypeError):
        raise ValueError("Faltan campos o no son válidos.")
    if not url.startswith("https://") or len(url) > 500:
        raise ValueError("La URL de descarga debe ser https.")
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise ValueError("Hash SHA-256 no válido.")
    mensaje = ("%d|%s|%s|%s" % (build, version, url, sha)).encode("utf-8")
    try:
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(CLAVE_PUBLICA_ACTUALIZACIONES_HEX)).verify(firma, mensaje)
    except Exception:
        raise ValueError("FIRMA NO VÁLIDA: la actualización no se instalará.")
    return {"build": build, "version": version, "url": url, "sha256": sha, "notas": str(datos.get("notas", ""))[:500], "hash_updater": str(datos.get("hash_updater", ""))}


def consultar_actualizacion(timeout=6.0):
    """('nueva', datos) | ('al_dia', None) | ('error', texto)."""
    try:
        ctx = ssl.create_default_context()
        req = urllib.request.Request(URL_ACTUALIZACION, headers={
            "User-Agent": f"ControlHorarioACE/{VERSION}", "Cache-Control": "no-cache"})
        with urllib.request.build_opener(SafeRedirectHandler(), urllib.request.HTTPSHandler(context=ctx)).open(req, timeout=timeout) as resp:
            crudo = resp.read(65536)
        datos = _act_validar_json(json.loads(crudo.decode("utf-8")))
    except Exception as e:
        return "error", str(e)
    if datos["build"] <= BUILD_ACTUAL:
        return "al_dia", None
    return "nueva", datos


def _act_descargar(datos):
    """Descarga el zip, comprueba el SHA-256 firmado y devuelve la ruta local."""
    carpeta = os.path.join(DIR_SEGURIDAD, "actualizaciones")
    os.makedirs(carpeta, exist_ok=True)
    destino = os.path.join(carpeta, "ace_update_%d.zip" % datos["build"])
    tmp = destino + ".part"
    h = hashlib.sha256()
    total = 0
    ctx = ssl.create_default_context()
    req = urllib.request.Request(datos["url"], headers={"User-Agent": f"ControlHorarioACE/{VERSION}"})
    try:
        with urllib.request.build_opener(SafeRedirectHandler(), urllib.request.HTTPSHandler(context=ctx)).open(req, timeout=30) as resp, open(tmp, "wb") as f:
            while True:
                bloque = resp.read(65536)
                if not bloque:
                    break
                total += len(bloque)
                if total > ACT_MAX_BYTES:
                    raise ValueError("El archivo supera el tamaño máximo permitido.")
                h.update(bloque)
                f.write(bloque)
        if h.hexdigest().lower() != datos["sha256"]:
            raise ValueError("El archivo descargado no coincide con el hash firmado (corrupto o manipulado).")
        os.replace(tmp, destino)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
    return destino


def _cerrar_para_actualizar():
    """Como apagar_completo(), pero sin pedir contraseña (el administrador ya se validó)."""
    try:
        guardar_configuracion(ventana)
        realizar_copia_seguridad(silencioso=True)
    except Exception:
        log.exception("copia previa a la actualización")
    if tray_icon:
        try:
            tray_icon.visible = False
            tray_icon.stop()
        except Exception:
            pass
    registrar_auditoria("Admin", "SISTEMA", "Programa cerrado para actualizar")
    log.info("Programa cerrado para instalar una actualización.")
    t = threading.Timer(15.0, lambda: os._exit(0))   # por si algún hilo impide la salida normal
    t.daemon = True
    t.start()
    ventana.quit()


def _act_lanzar(zip_path, datos):
    import subprocess
    # Nuitka no siempre define sys.frozen: se detecta también por __compiled__.
    compilado = bool(getattr(sys, "frozen", False)) or ("__compiled__" in globals())
    exe_upd = os.path.join(BASE_DIR, "updater_ace.exe")
    if compilado and os.path.exists(exe_upd):
        lanzador = [exe_upd]
        principal = sys.executable
        python_exe = ""
    else:
        pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
        python_exe = pyw if os.path.exists(pyw) else sys.executable
        lanzador = [python_exe, os.path.join(BASE_DIR, "updater_ace.py")]
        principal = sys.executable if compilado else os.path.abspath(__file__)
    faltan = [x for x in lanzador if not os.path.exists(x)]
    if faltan:
        _act_lock.release()
        log.error("Actualizador: no existe %s (compilado=%s, sys.executable=%s)", faltan, compilado, sys.executable)
        messagebox.showerror("Actualización", "Falta en la carpeta del programa:\n%s\n"
                             "No se ha modificado nada." % "\n".join(faltan), parent=ventana)
        restaurar_foco_entrada(entry_clave)
        return
        
    # FIX SEC-05: Verificar hash SHA-256 del actualizador para evitar Hijacking (si se proporcionó su hash en update.json)
    hash_updater_esperado = datos.get("hash_updater", "")
    if hash_updater_esperado:
        try:
            with open(lanzador[0], "rb") as f_upd:
                hash_calc = hashlib.sha256(f_upd.read()).hexdigest().lower()
            if not hmac.compare_digest(hash_calc, hash_updater_esperado.lower()):
                raise ValueError("El hash del archivo actualizador no coincide con el autorizado.")
        except Exception as e:
            _act_lock.release()
            log.critical(f"Seguridad comprometida: {e}")
            messagebox.showerror("Actualización bloqueada", f"El actualizador ({lanzador[0]}) ha sido modificado o no es válido.\nNo se instalará la actualización por seguridad.", parent=ventana)
            restaurar_foco_entrada(entry_clave)
            return
    cmd = lanzador + ["--zip", zip_path, "--sha256", datos["sha256"], "--dir", BASE_DIR,
                      "--pid", str(os.getpid()), "--principal", principal,
                      "--resultado", os.path.join(DIR_SEGURIDAD, "update_result.json"),
                      "--version", datos["version"], "--python", python_exe]
    log.info("Lanzando actualizador (compilado=%s): %s", compilado, cmd)
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
        subprocess.Popen(cmd, cwd=BASE_DIR, creationflags=flags, close_fds=True)
    except Exception as e:
        _act_lock.release()
        log.exception("No se pudo lanzar el actualizador")
        messagebox.showerror("Actualización", "No se pudo iniciar el actualizador:\n%s\nNo se ha modificado nada." % e,
                             parent=ventana)
        restaurar_foco_entrada(entry_clave)
        return
    registrar_auditoria("Admin", "ACTUALIZACIÓN", "Se inicia la actualización a %s (build %s)"
                        % (datos["version"], datos["build"]))
    ventana.after(300, _cerrar_para_actualizar)


def _act_ejecutar(datos):
    if not _act_lock.acquire(blocking=False):
        return
    top = tk.Toplevel(ventana)
    top.title("Actualización")
    top.transient(ventana)
    top.resizable(False, False)
    top.protocol("WM_DELETE_WINDOW", lambda: None)
    tk.Label(top, text="Descargando y verificando la actualización...\nNo cierre el programa.",
             padx=24, pady=18, font=("Segoe UI", 10)).pack()
    _centrar_dialogo_en_pantalla(top)
    resultado = {}

    def terminar():
        try:
            top.destroy()
        except tk.TclError:
            pass
        if "error" in resultado:
            _act_lock.release()
            log.error("Descarga de la actualización fallida: %s", resultado["error"])
            messagebox.showerror("Actualización", "No se pudo descargar la actualización:\n%s\n\n"
                                 "No se ha modificado nada." % resultado["error"], parent=ventana)
            restaurar_foco_entrada(entry_clave)
            return
        _act_lanzar(resultado["zip"], datos)

    def trabajo():
        try:
            resultado["zip"] = _act_descargar(datos)
        except Exception as e:
            resultado["error"] = str(e)
        ventana.after(0, terminar)

    threading.Thread(target=trabajo, daemon=True).start()


def _act_proponer(datos, manual=False):
    global _act_build_rechazada
    if not manual:
        if datos["build"] <= _act_build_rechazada:
            return
        try:
            if ventana.state() != "normal":      # en bandeja: no interrumpir; se reintenta en 30 min
                ventana.after(1800000, lambda: _act_proponer(datos))
                return
        except Exception:
            pass
    notas = ("\n\n" + datos["notas"]) if datos.get("notas") else ""
    if not messagebox.askyesno(
            "Actualización disponible",
            f"Hay una nueva versión: {datos['version']}\n(instalada: {VERSION}){notas}\n\n"
            "Se pedirá la contraseña de administrador, el programa se cerrará unos segundos y se reiniciará solo. "
            "Se hace una copia previa y NO se tocan los registros, empleados ni la configuración.\n\n"
            "¿Instalar ahora?", default="no", parent=ventana):
        _act_build_rechazada = datos["build"]
        restaurar_foco_entrada(entry_clave)
        return
    if not pedir_admin(ventana, "Contraseña de administrador para instalar la actualización:", forzar=True):
        restaurar_foco_entrada(entry_clave)
        return
    _act_ejecutar(datos)


def buscar_actualizacion_manual():
    if not pedir_admin(ventana, "Contraseña de administrador para buscar actualizaciones:"):
        restaurar_foco_entrada(entry_clave)
        return

    def trabajo():
        estado, datos = consultar_actualizacion(timeout=10.0)
        ventana.after(0, lambda: _act_resultado_manual(estado, datos))

    threading.Thread(target=trabajo, daemon=True).start()


def _act_resultado_manual(estado, datos):
    if estado == "nueva":
        _act_proponer(datos, manual=True)
    elif estado == "al_dia":
        messagebox.showinfo("Actualizaciones", f"Ya tiene la última versión ({VERSION}).", parent=ventana)
    else:
        messagebox.showwarning("Actualizaciones", f"No se pudo comprobar:\n{datos}", parent=ventana)
    restaurar_foco_entrada(entry_clave)


def bucle_actualizaciones():
    """Hilo: comprueba al arrancar (25 s) y cada 12 h. Sin ace_update.json o sin clave configurada, no hace nada."""
    time.sleep(25)
    while True:
        estado, datos = consultar_actualizacion()
        if estado == "nueva":
            try:
                ventana.after(0, lambda d=datos: _act_proponer(d))
            except Exception:
                pass
        elif estado == "error":
            log.info("Comprobación de actualizaciones: %s", datos)
        time.sleep(43200)


def mostrar_resultado_actualizacion():
    ruta = os.path.join(DIR_SEGURIDAD, "update_result.json")
    if not os.path.exists(ruta):
        return
    try:
        with open(ruta, "r", encoding="utf-8") as f:
            r = json.load(f)
        os.remove(ruta)
    except (OSError, ValueError):
        return
    if r.get("ok"):
        registrar_auditoria("SISTEMA", "ACTUALIZACIÓN", f"Actualizado a {r.get('version')}")
        log.info("Actualización instalada: %s", r.get("version"))
        messagebox.showinfo("Actualización", f"Programa actualizado a {r.get('version')}.", parent=ventana)
    else:
        registrar_auditoria("SISTEMA", "ACTUALIZACIÓN", "Fallida: " + str(r.get("mensaje", ""))[:200])
        log.error("Actualización fallida: %s", r.get("mensaje"))
        messagebox.showwarning("Actualización", f"{r.get('mensaje', '')}\n\nCopia previa: {r.get('backup', '')}\n"
                               "Detalle en update_log.txt (carpeta %APPDATA%\\ControlHorarioACE).", parent=ventana)
    restaurar_foco_entrada(entry_clave)


def salir_programa(icon, item):
    ventana.after(0, lambda: (ventana.deiconify(), apagar_completo()))


def configurar_tray():
    try:
        image = Image.new('RGB', (64, 64), color=(25, 118, 210))
        d = ImageDraw.Draw(image)
        d.rectangle([16, 16, 48, 48], fill=(255, 255, 255))
        menu = pystray.Menu(
            pystray.MenuItem("Restaurar", mostrar_ventana, default=True),
            pystray.MenuItem("Salir (administrador)", salir_programa)
        )
        global tray_icon
        tray_icon = pystray.Icon("ControlHorario", image, "Control Horario", menu)
        threading.Thread(target=tray_icon.run, daemon=True).start()
    except Exception as e:
        log.warning("System Tray: %s", e)


def minimizar_a_bandeja(event=None):
    ocultar_ventana()


def revision_inicial():
    """Al arrancar: integridad de la cadena + jornadas antiguas sin cerrar."""
    mensajes = []
    try:
        aviso_bd = comprobar_ruta_bd()
        if aviso_bd:
            mensajes.append(aviso_bd + "\n")
    except Exception:
        log.exception("comprobar_ruta_bd")
    try:
        v = verificar_integridad()
        if v["problemas"]:
            mensajes.append("INTEGRIDAD: se han detectado %d incidencias en los registros (ver «Verificar integridad»)."
                            % len(v["problemas"]))
            for p in v["problemas"][:5]:
                mensajes.append("   · " + p)
        with closing(abrir_bd()) as conn:
            abiertas = [f for f in construir_filas(conn) if "Jornada sin cerrar" in f["incid"]]
        if abiertas:
            mensajes.append(f"\nJORNADAS SIN CERRAR: {len(abiertas)} (los empleados afectados no podrán fichar hasta que el "
                            "administrador las regularice). Acceda a Registros para más detalle.")
    except Exception:
        log.exception("revision_inicial")
    try:
        est_lic = evaluar_licencia(forzar=True)
        if est_lic["estado"] in ("GRACIA", "RESTRINGIDA", "MANIPULADA"):
            mensajes.append("\nLICENCIA: " + est_lic["mensaje"] +
                            "\nEl fichaje diario y la SALIDA automática siguen activos para cumplir la ley, pero "
                            "las altas de empleados y festivos están limitadas. Gestione su clave en Gestión de Empleados > Licencia y Activación.")
        elif est_lic["estado"] == "PRUEBA" and (est_lic.get("dias_restantes") or 0) <= 2:
            mensajes.append("\nAVISO DE LICENCIA: " + est_lic["mensaje"] +
                            "\nSolicite su clave de activación en Gestión de Empleados > Licencia y Activación.")
    except Exception:
        log.exception("revision_inicial licencia")
    if _clave_hmac_recien_creada:
        mensajes.append("\nSe ha creado la clave de sellado protegida con DPAPI:\n" + ARCHIVO_CLAVE_HMAC +
                        "\nHaga una copia de seguridad EXTERNA de ese archivo (se incluye al configurar la copia externa).")
    antiguos = empleados_codigo_antiguo()
    if antiguos:
        mensajes.append("\nCÓDIGOS ANTIGUOS: hay %d empleado(s) con código sin empresa (%s). Todos los "
                        "códigos son EMPRESA.Nº: pulse Gestionar empleados > Reiniciar datos y vuelva a darlos de alta."
                        % (len(antiguos), ", ".join(antiguos[:5])))
    if mensajes:
        log.warning("Revisión inicial: %s", " | ".join(mensajes))
        messagebox.showwarning("Revisión inicial del registro", "\n".join(mensajes), parent=ventana)
    restaurar_foco_entrada(entry_clave)


# ==============================================================================
# 29. INICIALIZACIÓN DE LA VENTANA PRINCIPAL TKINTER
# ==============================================================================
try:
    ventana = tk.Tk()
    ventana.title(f"{nombre_empresa(empresa_activa()) or 'ACE'} - Control Horario Legal [{VERSION}]")
    ventana.report_callback_exception = lambda exc, val, tb: log.error("Error en la interfaz", exc_info=(exc, val, tb))

    _, _, _uw_ini, _uh_ini = _area_trabajo_pantalla(ventana)
    ventana.minsize(min(360, max(280, _uw_ini - 20)), min(380, max(260, _uh_ini - 42)))
    ventana.geometry(_ajustar_geometria_pantalla(config.get("geometry", "460x800"), ventana, min_w=360, min_h=380))
    ventana.resizable(True, True)

    ventana.protocol("WM_DELETE_WINDOW", minimizar_a_bandeja)
    ventana.bind("<Unmap>", lambda e: minimizar_a_bandeja() if (e.widget is ventana and ventana.state() == 'iconic') else None)

    main_canvas = tk.Canvas(ventana, highlightthickness=0)
    scrollbar_main = ttk.Scrollbar(ventana, orient="vertical", command=main_canvas.yview)
    scrollable_frame = tk.Frame(main_canvas, padx=15, pady=8)
    id_main_frame = main_canvas.create_window((0, 0), window=scrollable_frame, anchor="nw")
    scrollable_frame.bind("<Configure>", lambda e: main_canvas.configure(scrollregion=main_canvas.bbox("all")))
    main_canvas.bind(
        "<Configure>",
        lambda e: main_canvas.itemconfigure(id_main_frame, width=max(e.width, scrollable_frame.winfo_reqwidth())),
    )
    main_canvas.configure(yscrollcommand=scrollbar_main.set)
    main_canvas.pack(side="left", fill="both", expand=True)
    scrollbar_main.pack(side="right", fill="y")

    def _desplazar_canvas(lienzo, pasos):
        try:
            top_v, bot_v = lienzo.yview()
            if top_v <= 0.0 and bot_v >= 1.0:
                return
            lienzo.yview_scroll(pasos, "units")
        except tk.TclError:
            pass

    def _on_mousewheel(event):
        try:
            if isinstance(event.widget, (tk.Listbox, tk.Text, ttk.Treeview)):
                return
            top = event.widget.winfo_toplevel()
        except Exception:
            return
        pasos = int(-1 * (event.delta / 120)) * 3
        if pasos == 0:
            pasos = -3 if event.delta > 0 else 3
        if top is ventana:
            _desplazar_canvas(main_canvas, pasos)
        else:
            lienzo = _lienzos_desplazables.get(str(top))     # ventanas secundarias desplazables
            if lienzo is not None:
                _desplazar_canvas(lienzo, pasos)

    main_canvas.bind_all("<MouseWheel>", _on_mousewheel)
    ventana.bind("<Prior>", lambda e: main_canvas.yview_scroll(-1, "pages"))
    ventana.bind("<Next>", lambda e: main_canvas.yview_scroll(1, "pages"))
    ventana.bind("<Control-Home>", lambda e: main_canvas.yview_moveto(0))
    ventana.bind("<Control-End>", lambda e: main_canvas.yview_moveto(1))

    lbl_titulo_empresa = tk.Label(scrollable_frame, text=nombre_empresa(empresa_activa()), font=("Segoe UI", 16, "bold"),
                                  fg="#1976D2", wraplength=400, padx=6)
    lbl_titulo_empresa.pack(pady=(0, 1))
    tk.Label(scrollable_frame, text="Fichaje de Jornada Legal", font=("Segoe UI", 10, "italic"),
             fg="#555").pack(pady=(0, 4))

    lbl_reloj = tk.Label(scrollable_frame, text="", font=("Segoe UI", 10, "bold"), fg="#222")
    lbl_reloj.pack(pady=(0, 6))

    def actualizar_reloj():
        lbl_reloj.config(text=datetime.datetime.now().strftime("%d/%m/%Y  -  %H:%M:%S"))
        ventana.after(1000, actualizar_reloj)

    actualizar_reloj()

    marco_id = tk.Frame(scrollable_frame)
    marco_id.pack(pady=2)
    fila_emp = tk.Frame(marco_id)
    fila_emp.pack()
    tk.Label(fila_emp, text="Empresa:", font=("Segoe UI", 9, "bold")).grid(row=0, column=0, padx=4)
    tk.Label(fila_emp, text="Nº de Empleado:", font=("Segoe UI", 9, "bold")).grid(row=0, column=1, padx=4)
    combo_empresa = ttk.Combobox(fila_emp, state="readonly", width=18, font=("Segoe UI", 10))
    combo_empresa.grid(row=1, column=0, padx=4, pady=2)
    combo_empresa.bind("<<ComboboxSelected>>", al_cambiar_empresa)
    entry_num = tk.Entry(fila_emp, width=10, font=("Segoe UI", 12), justify="center", state="normal")
    entry_num.grid(row=1, column=1, padx=4, pady=2)
    refrescar_combo_empresas()
    entry_num.bind("<KeyRelease>", al_cambiar_numero_empleado)
    entry_num.bind("<Button-1>", lambda e: (ventana.focus_force(), entry_num.focus_set()))

    tk.Label(marco_id, text="Clave de Usuario (máx. 15 car.):", font=("Segoe UI", 9, "bold")).pack(pady=(3, 0))
    fila_clave = tk.Frame(marco_id)
    fila_clave.pack(pady=2)
    entry_clave = tk.Entry(fila_clave, width=16, font=("Segoe UI", 12), justify="center", show="*", state="normal")
    entry_clave.pack(side="left")
    boton_ver_clave(fila_clave, entry_clave).pack(side="left", padx=(4, 0))
    entry_clave.bind("<Return>", verificar_clave_y_mostrar_datos)
    entry_clave.bind("<Button-1>", lambda e: (ventana.focus_force(), entry_clave.focus_set()))

    lbl_estado = tk.Label(scrollable_frame, text="", font=("Segoe UI", 9, "bold"), fg="#555", wraplength=380)
    lbl_estado.pack(pady=(2, 2))
    def _nube_reintentar_manual(event=None):
        if _nube_bloqueo_reinicio:
            return
        _nube_set_estado("gris", "☁ Nube: sincronizando…", nube_estado["pendientes"])
        try:
            lbl_nube.config(text=nube_estado["texto"], fg="#777")
        except tk.TclError:
            pass
        nube_disparar()

    lbl_nube = tk.Label(scrollable_frame, text=nube_estado["texto"], font=("Segoe UI", 8), fg="#777",
                        wraplength=400, cursor="hand2")
    lbl_nube.pack(pady=(0, 2))
    lbl_nube.bind("<Button-1>", _nube_reintentar_manual)

    def refrescar_estado_nube():
        colores = {"verde": "#2E7D32", "naranja": "#E65100", "rojo": "#C62828", "gris": "#777"}
        try:
            lbl_nube.config(text=nube_estado["texto"], fg=colores.get(nube_estado["nivel"], "#777"))
            try:
                aplicar_cambios_nube()
            except Exception:
                log.exception("aplicar_cambios_nube")
            ventana.after(2000, refrescar_estado_nube)
        except tk.TclError:
            pass

    marco_info = tk.LabelFrame(scrollable_frame, text=" Datos del Trabajador y Jornada (solo lectura) ",
                               font=("Segoe UI", 9, "bold"), padx=8, pady=6)
    marco_info.pack(fill="x", padx=4, pady=3)
    tk.Label(marco_info, text="Nombre y Apellidos:", font=("Segoe UI", 8)).pack(anchor="w", padx=4, pady=(1, 0))
    entry_nombre = tk.Entry(marco_info, width=34, font=("Segoe UI", 9), state="readonly")
    entry_nombre.pack(padx=4, pady=1)
    tk.Label(marco_info, text="Departamento:", font=("Segoe UI", 8)).pack(anchor="w", padx=4, pady=(1, 0))
    entry_dep = tk.Entry(marco_info, width=34, font=("Segoe UI", 9), state="readonly")
    entry_dep.pack(padx=4, pady=1)

    marco_jor = tk.Frame(marco_info)
    marco_jor.pack(pady=2)
    tk.Label(marco_jor, text="Tipo:", font=("Segoe UI", 8, "bold")).pack(side="left", padx=4)
    var_jornada = tk.StringVar(value="Normal")
    for texto in TIPOS_JORNADA:
        tk.Radiobutton(marco_jor, text=texto, variable=var_jornada, value=texto,
                       state=tk.DISABLED).pack(side="left", padx=3)

    marco_h = tk.Frame(marco_info)
    marco_h.pack(pady=2)
    tk.Label(marco_h, text="Mañana:", font=("Segoe UI", 8)).grid(row=0, column=0, padx=2)
    entry_h_manana = tk.Entry(marco_h, width=12, font=("Segoe UI", 8), state="readonly")
    entry_h_manana.grid(row=0, column=1, padx=2)
    tk.Label(marco_h, text="Tarde:", font=("Segoe UI", 8)).grid(row=0, column=2, padx=2)
    entry_h_tarde = tk.Entry(marco_h, width=12, font=("Segoe UI", 8), state="readonly")
    entry_h_tarde.grid(row=0, column=3, padx=2)
    lbl_permisos_hoy = tk.Label(marco_info, text="", font=("Segoe UI", 8), fg="#0F3D6E",
                                wraplength=340, justify="left")
    lbl_permisos_hoy.pack(fill="x", padx=4, pady=(2, 0))

    marco_botones = tk.Frame(scrollable_frame)
    marco_botones.pack(fill="x", pady=4)
    btn_entrada = tk.Button(marco_botones, text="FICHAR ENTRADA", height=1, font=("Segoe UI", 9, "bold"),
                            command=lambda: registrar("ENTRADA"))
    btn_entrada.pack(fill='x', pady=2)
    btn_inicio_pausa = tk.Button(marco_botones, text="INICIO PAUSA", height=1, font=("Segoe UI", 9, "bold"),
                                 command=lambda: registrar("INICIO PAUSA"))
    btn_inicio_pausa.pack(fill='x', pady=2)
    btn_fin_pausa = tk.Button(marco_botones, text="FIN PAUSA", height=1, font=("Segoe UI", 9, "bold"),
                              command=lambda: registrar("FIN PAUSA"))
    btn_fin_pausa.pack(fill='x', pady=2)
    btn_salida = tk.Button(marco_botones, text="FICHAR SALIDA", height=1, font=("Segoe UI", 9, "bold"),
                           command=lambda: registrar("SALIDA"))
    btn_salida.pack(fill='x', pady=2)
    btn_permiso_salida = tk.Button(marco_botones, text="PERMISO / SALIDA AUTORIZADA", height=1,
                                   font=("Segoe UI", 9, "bold"), bg="#0F3D6E", fg="white",
                                   command=abrir_dialogo_permiso_salida)
    btn_permiso_salida.pack(fill='x', pady=2)

    tk.Frame(scrollable_frame, height=2, bd=1, relief="sunken").pack(fill='x', pady=3)
    tk.Label(scrollable_frame, text="Opciones", font=("Segoe UI", 8, "italic"), fg="gray").pack()

    tk.Button(scrollable_frame, text="VER MIS HORAS DE HOY", bg="#607D8B", fg="white", font=("Segoe UI", 8, "bold"),
              height=1, cursor="hand2", command=ver_horas_hoy).pack(fill='x', pady=1)
    tk.Button(scrollable_frame, text="VER MIS REGISTROS / RESUMEN MENSUAL", bg="#00897B", fg="white",
              font=("Segoe UI", 8, "bold"), height=1, cursor="hand2", command=ver_mis_registros).pack(fill='x', pady=1)
    tk.Button(scrollable_frame, text="GESTIONAR EMPLEADOS (Admin)", bg="#2196F3", fg="white",
              font=("Segoe UI", 8, "bold"), height=1, cursor="hand2", command=abrir_gestor_empleados).pack(fill='x', pady=1)
    tk.Button(scrollable_frame, text="ABRIR REGISTROS (Admin)", bg="#FFC107", fg="black",
              font=("Segoe UI", 8, "bold"), height=1, cursor="hand2", command=abrir_registros).pack(fill='x', pady=1)
    tk.Button(scrollable_frame, text="💾 COPIA DE SEGURIDAD (Backup)", bg="#795548", fg="white",
              font=("Segoe UI", 8, "bold"), height=1, cursor="hand2",
              command=lambda: realizar_copia_seguridad(silencioso=False)).pack(fill='x', pady=1)
    tk.Button(scrollable_frame, text="⟳ BUSCAR ACTUALIZACIÓN (Admin)", bg="#5E35B1", fg="white",
              font=("Segoe UI", 8, "bold"), height=1, cursor="hand2",
              command=buscar_actualizacion_manual).pack(fill='x', pady=1)
    tk.Button(scrollable_frame, text="APAGAR PROGRAMA (Admin)", bg="#424242", fg="white",
              font=("Segoe UI", 8, "bold"), height=1, cursor="hand2", command=apagar_completo).pack(fill='x', pady=1)

    marco_inferior = tk.Frame(scrollable_frame)
    marco_inferior.pack(fill="x", pady=6)
    lbl_copyright = tk.Label(marco_inferior, text=f"(c) SERVICIOS TECNOLOGICOS AI, SL 2026  [{VERSION}]",
                             font=("Segoe UI", 7), fg="gray", cursor="hand2")
    lbl_copyright.pack(anchor="center", expand=True)
    lbl_copyright.bind("<Control-Button-1>", activar_funcion_secreta)
    lbl_copyright.bind("<Button-3>", mostrar_control_cambios)

    # Inicialización de subsistemas y arranque
    if inicializar_base_datos():
        try:
            obtener_clave_hmac()
        except ErrorSistema as e:
            messagebox.showerror("Clave de sellado no disponible", str(e), parent=ventana)
    inicializar_version_txt()
    cargar_empleados()
    migrar_festivos()
    if nube_ace is not None and nube_ace.activo:
        try:
            _nube_comprobar_epoch()
        except Exception as e:
            log.warning("No se pudo comprobar la marca de reinicio de la nube: %s", e)
    asegurar_admin()
    if not entry_num.get().strip() and clave_empleado(empresa_activa(), EMPLEADO_POR_DEFECTO) in empleados_db:
        entry_num.insert(0, EMPLEADO_POR_DEFECTO)
    buscar_empleado_fichaje()
    threading.Thread(target=bucle_ntp, daemon=True).start()
    threading.Thread(target=bucle_crl, daemon=True).start()
    threading.Thread(target=bucle_nube, daemon=True).start()
    threading.Thread(target=bucle_conectividad_nube, daemon=True).start()
    threading.Thread(target=bucle_actualizaciones, daemon=True).start()
    refrescar_estado_nube()
    configurar_tray()
    ventana.after(150, lambda: restaurar_foco_entrada(entry_clave))
    ventana.after(200, revision_inicial)
    ventana.after(2500, mostrar_resultado_actualizacion)
    comprobar_avisos_fichaje()
    ventana.after(5000, comprobar_marcajes_automaticos)
    programar_backup_automatico()

    ventana.mainloop()

except Exception as err:
    log.exception("Error crítico de inicio")
    try:
        messagebox.showerror("Error Crítico de Inicio", f"La aplicación no pudo arrancar:\n{err}")
    except Exception:
        print(f"Error crítico: {err}")
    sys.exit(1)
