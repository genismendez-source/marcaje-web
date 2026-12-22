-- ============================================================================
-- ACE CONTROL HORARIO LEGAL v4 - SCRIPT DE ADMINISTRACIÓN MULTIPLATAFORMA
-- Compatible con Web/PWA (iOS, macOS, Android, Linux, Windows) y ACE PC v3
-- ============================================================================
-- INSTRUCCIONES:
-- 1. Cambia 'PON_AQUI_TU_SECRETO_SUPER_SEGURO' en el paso 2 por tu clave secreta
--    de Superusuario (guárdala en lugar seguro; nunca la pongas en móviles).
-- 2. Copia y pega TODO este script en Supabase -> SQL Editor -> Run.
-- 3. (Opcional) Si quieres marcaje automático 24/7 sin ningún PC Windows,
--    habilita pg_cron en Supabase (Database -> Extensions) y ejecuta el paso 9.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Tablas auxiliares de administración multiempresa, festivos, reglas y auditoría
CREATE TABLE IF NOT EXISTS public._ace_admin_credenciales (
  rol TEXT PRIMARY KEY, -- '__SUPER__' o código de empresa ('001', '002', ...)
  secreto_hash TEXT NOT NULL,
  nombre_etiqueta TEXT NOT NULL DEFAULT '',
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public._ace_festivos (
  num_empleado TEXT NOT NULL, -- '001.001' o '__EMPRESA__:001'
  fecha TEXT NOT NULL,        -- 'DD/MM/AAAA'
  empresa TEXT NOT NULL,
  descripcion TEXT NOT NULL DEFAULT '',
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (num_empleado, fecha)
);

CREATE TABLE IF NOT EXISTS public._ace_reglas_empresa (
  empresa TEXT PRIMARY KEY, -- '__GLOBAL__' o código de empresa ('001', ...)
  auto_marcaje_activo BOOLEAN NOT NULL DEFAULT true,
  auto_marcaje_tolerancia_min INTEGER NOT NULL DEFAULT 15,
  auto_marcaje_dias INTEGER[] NOT NULL DEFAULT ARRAY[0,1,2,3,4], -- 0=Lun .. 6=Dom
  pausa_computa BOOLEAN NOT NULL DEFAULT false,
  fuera_horario_margen_min INTEGER NOT NULL DEFAULT 15,
  zona_horaria TEXT NOT NULL DEFAULT 'Europe/Madrid',
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public._ace_auditoria (
  id BIGSERIAL PRIMARY KEY,
  momento_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  empresa TEXT NOT NULL,
  actor TEXT NOT NULL,
  accion TEXT NOT NULL,
  detalle TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS public._ace_conceptos_permiso (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa TEXT NOT NULL DEFAULT '__GLOBAL__',
  codigo TEXT NOT NULL,
  nombre TEXT NOT NULL,
  computo TEXT NOT NULL CHECK (computo IN ('TRABAJO_EFECTIVO', 'PERMISO_RETRIBUIDO', 'DESCONTAR')),
  requiere_aprobacion BOOLEAN NOT NULL DEFAULT true,
  requiere_justificante BOOLEAN NOT NULL DEFAULT false,
  activo BOOLEAN NOT NULL DEFAULT true,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (empresa, codigo)
);

CREATE TABLE IF NOT EXISTS public._ace_permisos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa TEXT NOT NULL,
  num_empleado TEXT NOT NULL,
  concepto_id UUID REFERENCES public._ace_conceptos_permiso(id) ON DELETE SET NULL,
  concepto_codigo TEXT NOT NULL DEFAULT '',
  concepto_nombre TEXT NOT NULL,
  computo TEXT NOT NULL CHECK (computo IN ('TRABAJO_EFECTIVO', 'PERMISO_RETRIBUIDO', 'DESCONTAR')),
  fecha TEXT NOT NULL,
  hora_inicio TEXT NOT NULL,
  hora_fin TEXT NOT NULL DEFAULT '',
  reg_inicio_uuid TEXT NOT NULL DEFAULT '',
  reg_fin_uuid TEXT NOT NULL DEFAULT '',
  motivo TEXT NOT NULL DEFAULT '',
  justificante TEXT NOT NULL DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'APROBADO', 'RECHAZADO')),
  origen TEXT NOT NULL DEFAULT 'EMPLEADO' CHECK (origen IN ('EMPLEADO', 'ADMIN_PREAUTORIZADO', 'ADMIN_CLASIFICADO')),
  aprobado_por TEXT NOT NULL DEFAULT '',
  creado_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_ace_permisos_emp_fecha ON public._ace_permisos (empresa, num_empleado, fecha);

CREATE TABLE IF NOT EXISTS public._ace_licencias_empresa (
  empresa TEXT PRIMARY KEY,
  estado TEXT NOT NULL DEFAULT 'PRUEBA' CHECK (estado IN ('PRUEBA', 'ACTIVA', 'GRACIA', 'RESTRINGIDA', 'SUSPENDIDA')),
  fecha_inicio DATE NOT NULL DEFAULT CURRENT_DATE,
  fecha_expira DATE,
  dias_gracia INTEGER NOT NULL DEFAULT 15,
  max_empleados INTEGER NOT NULL DEFAULT 0,
  permitir_web BOOLEAN NOT NULL DEFAULT true,
  permitir_movil BOOLEAN NOT NULL DEFAULT true,
  permitir_auto_marcaje BOOLEAN NOT NULL DEFAULT true,
  titular TEXT NOT NULL DEFAULT '',
  nif TEXT NOT NULL DEFAULT '',
  notas TEXT NOT NULL DEFAULT '',
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public._ace_admin_credenciales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._ace_festivos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._ace_reglas_empresa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._ace_auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._ace_conceptos_permiso ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._ace_permisos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._ace_licencias_empresa ENABLE ROW LEVEL SECURITY;

-- Asegurar columnas modernas en empresas y empleados si hubiera un esquema previo
ALTER TABLE public.empresas ADD COLUMN IF NOT EXISTS activa BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.empresas ADD COLUMN IF NOT EXISTS icono_png_b64 TEXT NOT NULL DEFAULT '';
ALTER TABLE public.empresas ADD COLUMN IF NOT EXISTS actualizado TEXT NOT NULL DEFAULT '';
ALTER TABLE public.empresas ADD COLUMN IF NOT EXISTS eliminada BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.empresas ADD COLUMN IF NOT EXISTS marcaje_auto BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.empresas ADD COLUMN IF NOT EXISTS tolerancia_min INTEGER;

ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS departamento TEXT NOT NULL DEFAULT '';
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS jornada TEXT NOT NULL DEFAULT 'Normal';
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS horario_manana TEXT NOT NULL DEFAULT '';
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS horario_tarde TEXT NOT NULL DEFAULT '';
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS jornada_horas DOUBLE PRECISION DEFAULT 8;
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS clave TEXT NOT NULL DEFAULT '';
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS marcaje_auto BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS empresa TEXT NOT NULL DEFAULT '001';
ALTER TABLE public.empleados ADD COLUMN IF NOT EXISTS actualizado TEXT NOT NULL DEFAULT '';

ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS evento_uuid TEXT;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS equipo_id TEXT;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS seq INTEGER;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS firma TEXT;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS hash_ver INTEGER DEFAULT 2;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS ref_uuid TEXT;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS momento_utc TEXT;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS timestamp_sellado TEXT NOT NULL DEFAULT '';
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS timestamp_utc TEXT NOT NULL DEFAULT '';
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS registro_id BIGINT;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS correccion_ref BIGINT;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS documento TEXT NOT NULL DEFAULT '';
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS conforme_trabajador INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS autor TEXT NOT NULL DEFAULT '';
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS hash_evento TEXT NOT NULL DEFAULT '';
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS hash_anterior TEXT NOT NULL DEFAULT '';
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS recibido_utc TIMESTAMPTZ DEFAULT now();
ALTER TABLE public.correcciones ADD COLUMN IF NOT EXISTS empresa TEXT NOT NULL DEFAULT '';

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT table_name, column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('correcciones', 'registros')
      AND column_name <> 'id'
      AND is_nullable = 'NO'
      AND column_default IS NULL
  LOOP
    IF r.data_type IN ('text', 'character varying', 'character') THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT ''''', r.table_name, r.column_name);
    ELSIF r.data_type IN ('integer', 'bigint', 'smallint', 'numeric', 'double precision', 'real') THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT 0', r.table_name, r.column_name);
    ELSIF r.data_type = 'boolean' THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT false', r.table_name, r.column_name);
    ELSIF r.data_type LIKE 'timestamp%' THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT now()', r.table_name, r.column_name);
    ELSIF r.data_type = 'date' THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT CURRENT_DATE', r.table_name, r.column_name);
    ELSIF r.data_type = 'uuid' THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT gen_random_uuid()', r.table_name, r.column_name);
    END IF;
  END LOOP;
END $$;

UPDATE public.correcciones SET evento_uuid = NULL WHERE btrim(COALESCE(evento_uuid, '')) = '';
CREATE UNIQUE INDEX IF NOT EXISTS ux_correcciones_evento_uuid ON public.correcciones (evento_uuid);

-- 2. Credencial inicial de SUPERUSUARIO (__SUPER__)
-- IMPORTANTE: Sustituye PON_AQUI_TU_SECRETO_SUPER_SEGURO antes de ejecutar.
-- Si ya existe __SUPER__, esta sentencia NO la sobrescribe.
CREATE TABLE IF NOT EXISTS public._ace_admin_intentos (
  clave TEXT PRIMARY KEY,
  intentos INTEGER NOT NULL DEFAULT 0,
  bloqueado_hasta TIMESTAMPTZ,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public._ace_admin_intentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._ace_admin_intentos FROM PUBLIC, anon, authenticated;

INSERT INTO public._ace_admin_credenciales (rol, secreto_hash, nombre_etiqueta)
SELECT
  '__SUPER__',
  crypt(v.c, gen_salt('bf', 10)),
  'Superusuario Global'
FROM (VALUES ('PON_AQUI_TU_SECRETO_SUPER_SEGURO')) AS v(c)
WHERE v.c <> 'PON_AQUI_' || 'TU_SECRETO_SUPER_SEGURO' AND length(v.c) >= 12
ON CONFLICT (rol) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public._ace_admin_credenciales
    WHERE rol = '__SUPER__'
      AND crypt('PON_AQUI_' || 'TU_SECRETO_SUPER_SEGURO', secreto_hash) <> secreto_hash
  ) THEN
    RAISE EXCEPTION 'Debes configurar una clave segura propia para __SUPER__ (mínimo 12 caracteres) sustituyendo PON_AQUI_TU_SECRETO_SUPER_SEGURO antes de ejecutar este script.';
  END IF;
END $$;

-- Reglas globales por defecto
INSERT INTO public._ace_reglas_empresa (empresa)
VALUES ('__GLOBAL__')
ON CONFLICT (empresa) DO NOTHING;

-- Catálogo inicial global de conceptos de permiso y salidas autorizadas
INSERT INTO public._ace_conceptos_permiso (empresa, codigo, nombre, computo, requiere_aprobacion, requiere_justificante, activo)
VALUES
  ('__GLOBAL__', 'GESTION_EMPRESA', 'Gestión de empresa / Servicio exterior', 'TRABAJO_EFECTIVO', false, false, true),
  ('__GLOBAL__', 'LACTANCIA', 'Permiso de lactancia', 'PERMISO_RETRIBUIDO', true, false, true),
  ('__GLOBAL__', 'HORAS_SINDICALES', 'Horas sindicales', 'PERMISO_RETRIBUIDO', true, true, true),
  ('__GLOBAL__', 'VISITA_MEDICA', 'Visita médica / Consulta', 'PERMISO_RETRIBUIDO', true, true, true),
  ('__GLOBAL__', 'ASUNTOS_PROPIOS', 'Asuntos propios (no retribuido)', 'DESCONTAR', true, false, true)
ON CONFLICT (empresa, codigo) DO NOTHING;

-- Sembrado inicial de licencias para empresas ya existentes (30 días de evaluación por defecto, editable por __SUPER__)
INSERT INTO public._ace_licencias_empresa (empresa, estado, fecha_inicio, fecha_expira, dias_gracia, max_empleados, permitir_web, permitir_movil, permitir_auto_marcaje, titular)
SELECT
  e.codigo,
  CASE WHEN COALESCE(e.eliminada, false) OR NOT COALESCE(e.activa, true) THEN 'SUSPENDIDA' ELSE 'PRUEBA' END,
  CURRENT_DATE,
  CURRENT_DATE + 30,
  15,
  0,
  true,
  true,
  true,
  COALESCE(e.nombre, '')
FROM public.empresas e
WHERE e.codigo IS NOT NULL AND left(e.codigo, 2) <> '__'
ON CONFLICT (empresa) DO NOTHING;

-- 3. Funciones internas de validación segura
CREATE OR REPLACE FUNCTION public._ace_validar_empresa_nube(
  p_clave_id TEXT,
  p_secreto TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  -- Delega la validación del secreto de empresa a las RPCs existentes de ACE
  PERFORM 1 FROM public.ace_listar_empresas(p_clave_id, p_secreto) LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION public._ace_ip_cliente_hash()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_hdr JSONB;
  v_ip TEXT := '';
BEGIN
  BEGIN
    v_hdr := NULLIF(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN
    v_hdr := NULL;
  END;
  IF v_hdr IS NOT NULL THEN
    v_ip := btrim(COALESCE(
      NULLIF(v_hdr->>'cf-connecting-ip', ''),
      NULLIF(split_part(COALESCE(v_hdr->>'x-forwarded-for', ''), ',', 1), ''),
      NULLIF(v_hdr->>'x-real-ip', ''),
      ''
    ));
  END IF;
  IF v_ip = '' THEN RETURN 'noip'; END IF;
  RETURN left(encode(digest(v_ip, 'sha256'), 'hex'), 24);
END;
$$;

CREATE OR REPLACE FUNCTION public._ace_registrar_fallo_intento(
  p_clave TEXT,
  p_max1 INTEGER DEFAULT 5,
  p_min1 INTEGER DEFAULT 15,
  p_max2 INTEGER DEFAULT 10,
  p_min2 INTEGER DEFAULT 60
) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_n INTEGER := 0;
  v_bloq TIMESTAMPTZ := NULL;
BEGIN
  INSERT INTO public._ace_admin_intentos (clave, intentos, bloqueado_hasta, actualizado)
  VALUES (p_clave, 1, NULL, now())
  ON CONFLICT (clave) DO UPDATE SET
    intentos = CASE
      WHEN public._ace_admin_intentos.actualizado < now() - interval '60 minutes' THEN 1
      ELSE public._ace_admin_intentos.intentos + 1
    END,
    actualizado = now()
  RETURNING intentos INTO v_n;

  IF v_n >= p_max2 THEN
    v_bloq := now() + make_interval(mins => p_min2);
  ELSIF v_n >= p_max1 THEN
    v_bloq := now() + make_interval(mins => p_min1);
  END IF;

  IF v_bloq IS NOT NULL THEN
    UPDATE public._ace_admin_intentos SET bloqueado_hasta = v_bloq, actualizado = now() WHERE clave = p_clave;
  END IF;
  RETURN v_bloq;
END;
$$;

CREATE OR REPLACE FUNCTION public._ace_verificar_admin_resultado(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT DEFAULT ''
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_sec TEXT := btrim(COALESCE(p_secreto, ''));
  v_adm TEXT := btrim(COALESCE(p_admin_clave, ''));
  v_ip TEXT := public._ace_ip_cliente_hash();
  v_key_ip TEXT;
  v_key_glob TEXT;
  v_int public._ace_admin_intentos%ROWTYPE;
  v_hash TEXT;
  v_etq TEXT;
  v_bloq TIMESTAMPTZ;
BEGIN
  IF v_cid = '' OR v_cid = '__JEFE__' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SIN_PERMISOS',
      'error', format('El perfil %s no tiene permisos de administración.', COALESCE(NULLIF(v_cid, ''), 'vacío')));
  END IF;

  v_key_ip := 'ADM:' || v_cid || ':' || v_ip;
  v_key_glob := 'ADM:' || v_cid;

  SELECT * INTO v_int FROM public._ace_admin_intentos WHERE clave = v_key_ip LIMIT 1;
  IF FOUND AND v_int.bloqueado_hasta IS NOT NULL AND v_int.bloqueado_hasta > now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO', 'bloqueado_hasta', v_int.bloqueado_hasta,
      'error', format('Demasiados intentos fallidos. Espera hasta %s UTC para volver a intentarlo.',
        to_char(v_int.bloqueado_hasta AT TIME ZONE 'UTC', 'HH24:MI:SS')));
  END IF;

  IF v_cid <> '__SUPER__' THEN
    SELECT * INTO v_int FROM public._ace_admin_intentos WHERE clave = v_key_glob LIMIT 1;
    IF FOUND AND v_int.bloqueado_hasta IS NOT NULL AND v_int.bloqueado_hasta > now() THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO', 'bloqueado_hasta', v_int.bloqueado_hasta,
        'error', format('Cuenta temporalmente protegida. Espera hasta %s UTC para volver a intentarlo.',
          to_char(v_int.bloqueado_hasta AT TIME ZONE 'UTC', 'HH24:MI:SS')));
    END IF;
  END IF;

  IF v_cid = '__SUPER__' THEN
    SELECT secreto_hash, nombre_etiqueta INTO v_hash, v_etq FROM public._ace_admin_credenciales WHERE rol = '__SUPER__';
    IF v_hash IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'NO_INICIALIZADO',
        'error', 'El rol __SUPER__ aún no está inicializado en _ace_admin_credenciales.');
    END IF;
    IF (v_sec <> '' AND crypt(v_sec, v_hash) = v_hash) OR (v_adm <> '' AND crypt(v_adm, v_hash) = v_hash) THEN
      DELETE FROM public._ace_admin_intentos WHERE clave = v_key_ip;
      RETURN jsonb_build_object('ok', true, 'rol', '__SUPER__', 'empresa', NULL, 'etiqueta', COALESCE(v_etq, ''));
    END IF;
    v_bloq := public._ace_registrar_fallo_intento(v_key_ip, 5, 15, 10, 60);
    RETURN jsonb_build_object('ok', false, 'code', CASE WHEN v_bloq IS NOT NULL THEN 'BLOQUEADO' ELSE 'CREDENCIALES_INVALIDAS' END,
      'bloqueado_hasta', v_bloq, 'error', 'Secreto de Superusuario incorrecto.');
  END IF;

  BEGIN
    PERFORM public._ace_validar_empresa_nube(v_cid, v_sec);
  EXCEPTION WHEN others THEN
    PERFORM public._ace_registrar_fallo_intento(v_key_ip, 5, 15, 10, 60);
    RETURN jsonb_build_object('ok', false, 'code', 'EMPRESA_INVALIDA', 'error', SQLERRM);
  END;

  SELECT secreto_hash, nombre_etiqueta INTO v_hash, v_etq FROM public._ace_admin_credenciales WHERE rol = v_cid;
  IF v_hash IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NO_CONFIGURADO',
      'error', 'Esta empresa aún no tiene contraseña de administrador configurada.');
  END IF;

  IF v_adm = '' OR crypt(v_adm, v_hash) <> v_hash THEN
    v_bloq := public._ace_registrar_fallo_intento(v_key_ip, 5, 15, 10, 60);
    PERFORM public._ace_registrar_fallo_intento(v_key_glob, 25, 15, 50, 60);
    RETURN jsonb_build_object('ok', false, 'code', CASE WHEN v_bloq IS NOT NULL THEN 'BLOQUEADO' ELSE 'CREDENCIALES_INVALIDAS' END,
      'bloqueado_hasta', v_bloq, 'error', 'Contraseña de administrador incorrecta.');
  END IF;

  DELETE FROM public._ace_admin_intentos WHERE clave IN (v_key_ip, v_key_glob);
  RETURN jsonb_build_object('ok', true, 'rol', 'EMPRESA', 'empresa', v_cid, 'etiqueta', COALESCE(v_etq, ''));
END;
$$;

CREATE OR REPLACE FUNCTION public._ace_resolver_admin(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT DEFAULT ''
) RETURNS TABLE (rol_admin TEXT, empresa_alcance TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_res JSONB;
BEGIN
  v_res := public._ace_verificar_admin_resultado(p_clave_id, p_secreto, p_admin_clave);
  IF NOT COALESCE((v_res->>'ok')::BOOLEAN, false) THEN
    RAISE EXCEPTION '%', COALESCE(v_res->>'error', 'Acceso denegado.');
  END IF;
  RETURN QUERY SELECT v_res->>'rol', v_res->>'empresa';
END;
$$;

CREATE OR REPLACE FUNCTION public._ace_registrar_auditoria_sql(
  p_empresa TEXT,
  p_actor TEXT,
  p_accion TEXT,
  p_detalle TEXT DEFAULT ''
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public._ace_auditoria (empresa, actor, accion, detalle)
  VALUES (COALESCE(NULLIF(btrim(p_empresa), ''), '__GLOBAL__'), btrim(p_actor), btrim(p_accion), COALESCE(p_detalle, ''));
END;
$$;

CREATE OR REPLACE FUNCTION public._ace_evaluar_licencia_empresa(
  p_empresa TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp TEXT := upper(btrim(COALESCE(p_empresa, '')));
  v_hoy DATE := (now() AT TIME ZONE 'UTC')::DATE;
  v_lic public._ace_licencias_empresa%ROWTYPE;
  v_emp_row public.empresas%ROWTYPE;
  v_has_lic BOOLEAN := false;
  v_has_emp BOOLEAN := false;
  v_estado_cfg TEXT := 'PRUEBA';
  v_estado_eff TEXT := 'PRUEBA';
  v_fecha_ini DATE := v_hoy;
  v_fecha_exp DATE := v_hoy + 15;
  v_dias_gracia INTEGER := 15;
  v_max_emp INTEGER := 0;
  v_activos INTEGER := 0;
  v_perm_web BOOLEAN := true;
  v_perm_movil BOOLEAN := true;
  v_perm_auto BOOLEAN := true;
  v_dias_rest INTEGER := NULL;
  v_msg TEXT := '';
  v_titular TEXT := '';
  v_nif TEXT := '';
  v_notas TEXT := '';
BEGIN
  IF v_emp = '' OR v_emp IN ('__GLOBAL__', '__SUPER__', '__JEFE__') THEN
    RETURN jsonb_build_object(
      'empresa', v_emp,
      'estado_configurado', 'ACTIVA',
      'estado_efectivo', 'ACTIVA',
      'fecha_inicio', v_hoy::TEXT,
      'fecha_expira', NULL,
      'dias_gracia', 15,
      'dias_restantes', NULL,
      'max_empleados', 0,
      'empleados_activos', 0,
      'permitir_web', true,
      'permitir_movil', true,
      'permitir_auto_marcaje', true,
      'permitir_gestion', true,
      'permitir_fichaje_web', true,
      'titular', 'Global',
      'nif', '',
      'notas', '',
      'mensaje', 'Acceso global activo.'
    );
  END IF;

  SELECT * INTO v_emp_row FROM public.empresas WHERE codigo = v_emp LIMIT 1;
  v_has_emp := FOUND;

  SELECT * INTO v_lic FROM public._ace_licencias_empresa WHERE empresa = v_emp LIMIT 1;
  v_has_lic := FOUND;

  SELECT COUNT(*)::INTEGER INTO v_activos
  FROM public.empleados emp
  WHERE emp.activo = true
    AND upper(COALESCE(NULLIF(emp.empresa, ''), split_part(emp.num_empleado, '.', 1))) = v_emp;

  IF v_has_lic THEN
    v_estado_cfg := upper(COALESCE(v_lic.estado, 'PRUEBA'));
    v_fecha_ini := COALESCE(v_lic.fecha_inicio, v_hoy);
    v_fecha_exp := v_lic.fecha_expira;
    v_dias_gracia := GREATEST(COALESCE(v_lic.dias_gracia, 15), 0);
    v_max_emp := GREATEST(COALESCE(v_lic.max_empleados, 0), 0);
    v_perm_web := COALESCE(v_lic.permitir_web, true);
    v_perm_movil := COALESCE(v_lic.permitir_movil, true);
    v_perm_auto := COALESCE(v_lic.permitir_auto_marcaje, true);
    v_titular := COALESCE(NULLIF(v_lic.titular, ''), COALESCE(v_emp_row.nombre, ''));
    v_nif := COALESCE(v_lic.nif, '');
    v_notas := COALESCE(v_lic.notas, '');
  ELSE
    v_estado_cfg := 'PRUEBA';
    v_fecha_ini := v_hoy;
    v_fecha_exp := v_hoy + 15;
    v_dias_gracia := 15;
    v_max_emp := 0;
    v_titular := COALESCE(v_emp_row.nombre, '');
  END IF;

  IF v_has_emp AND (COALESCE(v_emp_row.eliminada, false) OR NOT COALESCE(v_emp_row.activa, true)) THEN
    v_estado_eff := 'SUSPENDIDA';
    v_msg := 'Empresa desactivada o suspendida por el proveedor.';
  ELSIF v_estado_cfg = 'SUSPENDIDA' THEN
    v_estado_eff := 'SUSPENDIDA';
    v_msg := 'Licencia suspendida. Contacte con el proveedor para reactivar el servicio.';
  ELSIF v_estado_cfg = 'RESTRINGIDA' THEN
    v_estado_eff := 'RESTRINGIDA';
    v_dias_rest := 0;
    v_msg := 'Licencia en modo restringido: altas y gestión bloqueadas hasta renovar.';
  ELSIF v_estado_cfg = 'GRACIA' THEN
    IF v_fecha_exp IS NOT NULL AND v_hoy > (v_fecha_exp + v_dias_gracia) THEN
      v_estado_eff := 'RESTRINGIDA';
      v_dias_rest := 0;
      v_msg := 'Periodo de gracia expirado: gestión administrativa bloqueada hasta renovar licencia.';
    ELSE
      v_estado_eff := 'GRACIA';
      v_dias_rest := CASE WHEN v_fecha_exp IS NOT NULL THEN GREATEST((v_fecha_exp + v_dias_gracia) - v_hoy, 0) ELSE v_dias_gracia END;
      v_msg := 'Periodo de gracia (' || v_dias_rest || ' día(s) restantes para renovar licencia).';
    END IF;
  ELSIF v_estado_cfg IN ('ACTIVA', 'PRUEBA') THEN
    IF v_estado_cfg = 'PRUEBA' AND v_fecha_exp IS NULL THEN
      v_fecha_exp := v_fecha_ini + 15;
    END IF;

    IF v_fecha_exp IS NULL THEN
      v_estado_eff := 'ACTIVA';
      v_dias_rest := NULL;
      v_msg := 'Licencia activa (perpetua).';
    ELSIF v_hoy <= v_fecha_exp THEN
      v_estado_eff := v_estado_cfg;
      v_dias_rest := (v_fecha_exp - v_hoy);
      IF v_estado_eff = 'PRUEBA' THEN
        v_msg := 'Periodo de prueba: quedan ' || v_dias_rest || ' día(s) (hasta ' || to_char(v_fecha_exp, 'DD/MM/YYYY') || ').';
      ELSE
        v_msg := 'Licencia activa hasta ' || to_char(v_fecha_exp, 'DD/MM/YYYY') || '.';
      END IF;
    ELSIF v_hoy <= (v_fecha_exp + v_dias_gracia) THEN
      v_estado_eff := 'GRACIA';
      v_dias_rest := (v_fecha_exp + v_dias_gracia) - v_hoy;
      v_msg := 'Licencia caducada el ' || to_char(v_fecha_exp, 'DD/MM/YYYY') || ' · Periodo de gracia: quedan ' || v_dias_rest || ' día(s).';
    ELSE
      v_estado_eff := 'RESTRINGIDA';
      v_dias_rest := 0;
      v_msg := 'Licencia caducada el ' || to_char(v_fecha_exp, 'DD/MM/YYYY') || ' · Gestión restringida hasta activar o renovar.';
    END IF;
  ELSE
    v_estado_eff := 'SUSPENDIDA';
    v_msg := 'Estado de licencia no válido.';
  END IF;

  RETURN jsonb_build_object(
    'empresa', v_emp,
    'estado_configurado', v_estado_cfg,
    'estado_efectivo', v_estado_eff,
    'fecha_inicio', v_fecha_ini::TEXT,
    'fecha_expira', CASE WHEN v_fecha_exp IS NOT NULL THEN v_fecha_exp::TEXT ELSE NULL END,
    'dias_gracia', v_dias_gracia,
    'dias_restantes', v_dias_rest,
    'max_empleados', v_max_emp,
    'empleados_activos', v_activos,
    'permitir_web', v_perm_web,
    'permitir_movil', v_perm_movil,
    'permitir_auto_marcaje', v_perm_auto,
    'permitir_gestion', (v_estado_eff IN ('ACTIVA', 'PRUEBA') AND v_perm_web),
    'permitir_fichaje_web', (v_estado_eff <> 'SUSPENDIDA' AND (v_perm_web OR v_perm_movil)),
    'titular', v_titular,
    'nif', v_nif,
    'notas', v_notas,
    'mensaje', v_msg
  );
END;
$$;

CREATE OR REPLACE FUNCTION public._ace_exigir_gestion_licencia(
  p_rol TEXT,
  p_empresa TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_lic JSONB;
  v_emp TEXT := upper(btrim(COALESCE(p_empresa, '')));
BEGIN
  IF p_rol = '__SUPER__' OR v_emp = '' OR v_emp = '__GLOBAL__' THEN
    RETURN;
  END IF;

  v_lic := public._ace_evaluar_licencia_empresa(v_emp);

  IF NOT COALESCE((v_lic->>'permitir_web')::BOOLEAN, false) THEN
    RAISE EXCEPTION 'La administración web no está habilitada en la licencia de la empresa %.', v_emp;
  END IF;

  IF COALESCE(v_lic->>'estado_efectivo', 'SUSPENDIDA') NOT IN ('ACTIVA', 'PRUEBA') THEN
    RAISE EXCEPTION 'Operación bloqueada por licencia (%): %', (v_lic->>'estado_efectivo'), (v_lic->>'mensaje');
  END IF;
END;
$$;

-- 4. RPCs públicas de estado y verificación de acceso administrativo
CREATE OR REPLACE FUNCTION public.ace_admin_estado_acceso(
  p_clave_id TEXT,
  p_secreto TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_super_ok BOOLEAN;
  v_emp_configurada BOOLEAN := false;
BEGIN
  SELECT EXISTS(SELECT 1 FROM public._ace_admin_credenciales WHERE rol = '__SUPER__')
    INTO v_super_ok;

  IF v_cid <> '' AND v_cid NOT IN ('__SUPER__', '__JEFE__') THEN
    PERFORM public._ace_validar_empresa_nube(v_cid, btrim(COALESCE(p_secreto, '')));
    SELECT EXISTS(SELECT 1 FROM public._ace_admin_credenciales WHERE rol = v_cid)
      INTO v_emp_configurada;
  END IF;

  RETURN jsonb_build_object(
    'v4_disponible', true,
    'super_configurado', v_super_ok,
    'empresa_admin_configurado', v_emp_configurada
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_bootstrap_empresa(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave_nueva TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  RAISE EXCEPTION 'El alta inicial de administrador de empresa está deshabilitada por seguridad. Debe crearla el Superusuario (__SUPER__).';
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_verificar(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT DEFAULT ''
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  RETURN public._ace_verificar_admin_resultado(p_clave_id, p_secreto, p_admin_clave);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_credencial_empresa(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_empresa_objetivo TEXT,
  p_nueva_clave_admin TEXT,
  p_etiqueta TEXT DEFAULT ''
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_target TEXT := upper(btrim(COALESCE(p_empresa_objetivo, '')));
  v_nueva TEXT := btrim(COALESCE(p_nueva_clave_admin, ''));
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_target = '' THEN
    RAISE EXCEPTION 'Indica la empresa o __SUPER__.';
  END IF;
  IF v_rol <> '__SUPER__' AND v_target <> v_alc THEN
    RAISE EXCEPTION 'Solo puedes cambiar la contraseña de tu propia empresa.';
  END IF;
  IF length(v_nueva) < 12 THEN
    RAISE EXCEPTION 'La contraseña debe tener al menos 12 caracteres.';
  END IF;

  INSERT INTO public._ace_admin_credenciales (rol, secreto_hash, nombre_etiqueta, actualizado)
  VALUES (v_target, crypt(v_nueva, gen_salt('bf', 10)), COALESCE(NULLIF(btrim(p_etiqueta), ''), 'Admin ' || v_target), now())
  ON CONFLICT (rol) DO UPDATE SET
    secreto_hash = EXCLUDED.secreto_hash,
    nombre_etiqueta = CASE WHEN btrim(p_etiqueta) <> '' THEN btrim(p_etiqueta) ELSE _ace_admin_credenciales.nombre_etiqueta END,
    actualizado = now();

  PERFORM public._ace_registrar_auditoria_sql(
    CASE WHEN v_target = '__SUPER__' THEN '__GLOBAL__' ELSE v_target END,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'CAMBIO_CLAVE_ADMIN',
    'Actualizada credencial de acceso para ' || v_target
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_obtener_licencia_empresa(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_empresa TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_sec TEXT := btrim(COALESCE(p_secreto, ''));
  v_emp TEXT := NULLIF(upper(btrim(COALESCE(p_empresa, ''))), '');
BEGIN
  IF v_cid = '__SUPER__' THEN
    PERFORM 1 FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_secreto);
    RETURN public._ace_evaluar_licencia_empresa(COALESCE(v_emp, '__GLOBAL__'));
  END IF;

  PERFORM public._ace_validar_empresa_nube(v_cid, v_sec);

  IF v_cid = '__JEFE__' THEN
    IF v_emp IS NOT NULL THEN
      RETURN public._ace_evaluar_licencia_empresa(v_emp);
    END IF;
    RETURN public._ace_evaluar_licencia_empresa('__GLOBAL__');
  END IF;

  RETURN public._ace_evaluar_licencia_empresa(v_cid);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_licencia(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_licencia JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp TEXT := upper(btrim(COALESCE(p_licencia->>'empresa', '')));
  v_est TEXT := upper(btrim(COALESCE(p_licencia->>'estado', 'ACTIVA')));
  v_ini DATE := COALESCE(NULLIF(btrim(p_licencia->>'fecha_inicio'), '')::DATE, CURRENT_DATE);
  v_exp DATE := NULLIF(btrim(p_licencia->>'fecha_expira'), '')::DATE;
  v_gracia INTEGER := LEAST(GREATEST(COALESCE((p_licencia->>'dias_gracia')::INTEGER, 15), 0), 180);
  v_max_emp INTEGER := GREATEST(COALESCE((p_licencia->>'max_empleados')::INTEGER, 0), 0);
  v_web BOOLEAN := COALESCE((p_licencia->>'permitir_web')::BOOLEAN, true);
  v_movil BOOLEAN := COALESCE((p_licencia->>'permitir_movil')::BOOLEAN, true);
  v_auto BOOLEAN := COALESCE((p_licencia->>'permitir_auto_marcaje')::BOOLEAN, true);
  v_titular TEXT := btrim(COALESCE(p_licencia->>'titular', ''));
  v_nif TEXT := upper(btrim(COALESCE(p_licencia->>'nif', '')));
  v_notas TEXT := btrim(COALESCE(p_licencia->>'notas', ''));
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_rol <> '__SUPER__' THEN
    RAISE EXCEPTION 'Solo el Superusuario (__SUPER__) puede modificar licencias y suscripciones.';
  END IF;

  IF v_emp = '' OR left(v_emp, 2) = '__' THEN
    RAISE EXCEPTION 'Código de empresa no válido para la licencia.';
  END IF;
  IF v_est NOT IN ('PRUEBA', 'ACTIVA', 'GRACIA', 'RESTRINGIDA', 'SUSPENDIDA') THEN
    RAISE EXCEPTION 'Estado de licencia no válido: %.', v_est;
  END IF;

  INSERT INTO public._ace_licencias_empresa (
    empresa, estado, fecha_inicio, fecha_expira, dias_gracia, max_empleados,
    permitir_web, permitir_movil, permitir_auto_marcaje, titular, nif, notas, actualizado
  )
  VALUES (
    v_emp, v_est, v_ini, v_exp, v_gracia, v_max_emp,
    v_web, v_movil, v_auto, v_titular, v_nif, v_notas, now()
  )
  ON CONFLICT (empresa) DO UPDATE SET
    estado = EXCLUDED.estado,
    fecha_inicio = EXCLUDED.fecha_inicio,
    fecha_expira = EXCLUDED.fecha_expira,
    dias_gracia = EXCLUDED.dias_gracia,
    max_empleados = EXCLUDED.max_empleados,
    permitir_web = EXCLUDED.permitir_web,
    permitir_movil = EXCLUDED.permitir_movil,
    permitir_auto_marcaje = EXCLUDED.permitir_auto_marcaje,
    titular = EXCLUDED.titular,
    nif = EXCLUDED.nif,
    notas = EXCLUDED.notas,
    actualizado = now();

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    'SUPER',
    'GUARDAR_LICENCIA',
    'Estado=' || v_est || COALESCE(', Expira=' || v_exp::TEXT, ', Perpetua') || ', MaxEmp=' || v_max_emp || ', Web=' || v_web || ', Movil=' || v_movil
  );

  RETURN jsonb_build_object('ok', true, 'licencia', public._ace_evaluar_licencia_empresa(v_emp));
END;
$$;

-- 4B. Integración con licencias de Windows (historial_equipos + sincronización automática PC -> nube)
DO $$
BEGIN
  IF to_regclass('public.historial_equipos') IS NOT NULL THEN
    ALTER TABLE public.historial_equipos ADD COLUMN IF NOT EXISTS empresa TEXT;
    ALTER TABLE public.historial_equipos ADD COLUMN IF NOT EXISTS titular TEXT;
    ALTER TABLE public.historial_equipos ADD COLUMN IF NOT EXISTS max_empleados INTEGER;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ace_sincronizar_licencia_desde_pc(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_empresa TEXT,
  p_tipo TEXT,
  p_fecha_expira TEXT DEFAULT NULL,
  p_max_empleados INTEGER DEFAULT 0,
  p_titular TEXT DEFAULT '',
  p_nif TEXT DEFAULT '',
  p_equipo_hw TEXT DEFAULT ''
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_sec TEXT := btrim(COALESCE(p_secreto, ''));
  v_emp TEXT := upper(btrim(COALESCE(p_empresa, '')));
  v_tipo TEXT := upper(btrim(COALESCE(p_tipo, 'PERPETUA')));
  v_exp_raw TEXT := btrim(COALESCE(p_fecha_expira, ''));
  v_exp DATE := NULL;
  v_max_emp INTEGER := GREATEST(COALESCE(p_max_empleados, 0), 0);
  v_titular TEXT := btrim(COALESCE(p_titular, ''));
  v_nif TEXT := upper(btrim(COALESCE(p_nif, '')));
  v_hw TEXT := btrim(COALESCE(p_equipo_hw, ''));
  v_actual public._ace_licencias_empresa%ROWTYPE;
  v_tiene_actual BOOLEAN := false;
BEGIN
  PERFORM public._ace_validar_empresa_nube(v_cid, v_sec);

  IF v_emp = '' OR left(v_emp, 2) = '__' THEN
    IF v_cid <> '__JEFE__' AND v_cid <> '__SUPER__' THEN
      v_emp := v_cid;
    ELSE
      RETURN jsonb_build_object('ok', false, 'motivo', 'EMPRESA_REQUERIDA');
    END IF;
  END IF;

  IF v_cid <> '__JEFE__' AND v_cid <> '__SUPER__' AND v_emp <> v_cid THEN
    RAISE EXCEPTION 'No puedes sincronizar la licencia de otra empresa (%).', v_emp;
  END IF;

  IF to_regclass('public.historial_equipos') IS NOT NULL AND v_hw <> '' THEN
    UPDATE public.historial_equipos
    SET
      empresa = v_emp,
      titular = COALESCE(NULLIF(v_titular, ''), titular),
      max_empleados = CASE WHEN v_max_emp > 0 THEN v_max_emp ELSE max_empleados END
    WHERE equipo_uuid = v_hw
      AND (empresa IS NULL OR btrim(empresa) = '');
  END IF;

  -- Por seguridad, el PC no puede auto-activarse ni extender su licencia en _ace_licencias_empresa
  -- sin verificación criptográfica Ed25519 en el servidor. Solo se registra la telemetría
  -- para que el Superusuario (__SUPER__) la revise e importe desde Gestión → Licencias.
  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    'PC:' || COALESCE(NULLIF(v_hw, ''), v_emp),
    'TELEMETRIA_LICENCIA_PC',
    'Tipo=' || v_tipo || COALESCE(', Expira=' || NULLIF(v_exp_raw, ''), ', Perpetua')
  );

  RETURN jsonb_build_object('ok', true, 'solo_telemetria', true, 'licencia', public._ace_evaluar_licencia_empresa(v_emp));
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_listar_historial_equipos(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_limite INTEGER DEFAULT 100
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_lim INTEGER := LEAST(GREATEST(COALESCE(p_limite, 100), 1), 300);
  v_rows JSONB := '[]'::JSONB;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_rol <> '__SUPER__' THEN
    RAISE EXCEPTION 'Solo el Superusuario (__SUPER__) puede consultar historial_equipos.';
  END IF;

  IF to_regclass('public.historial_equipos') IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'existe_tabla', false, 'equipos', '[]'::JSONB);
  END IF;

  SELECT COALESCE(jsonb_agg(sub.obj), '[]'::JSONB) INTO v_rows
  FROM (
    SELECT jsonb_build_object(
      'id', COALESCE(j->>'id', ''),
      'equipo_uuid', COALESCE(j->>'equipo_uuid', ''),
      'empresa', COALESCE(j->>'empresa', ''),
      'version_ace', COALESCE(j->>'version_ace', ''),
      'sistema_operativo', COALESCE(j->>'sistema_operativo', ''),
      'caducidad_licencia', COALESCE(j->>'caducidad_licencia', ''),
      'titular', COALESCE(j->>'titular', ''),
      'max_empleados', COALESCE(NULLIF(j->>'max_empleados', '')::INTEGER, 0),
      'fecha', COALESCE(j->>'ultima_conexion', j->>'updated_at', j->>'actualizado', j->>'created_at', j->>'fecha', '')
    ) AS obj
    FROM (
      SELECT to_jsonb(h) AS j
      FROM public.historial_equipos h
      ORDER BY h.id DESC
      LIMIT v_lim
    ) t
  ) sub;

  RETURN jsonb_build_object('ok', true, 'existe_tabla', true, 'equipos', v_rows);
END;
$$;

-- 5. Lectura unificada de datos para Panel de Gestión y sincronización ligera de reglas/festivos
CREATE OR REPLACE FUNCTION public.ace_listar_reglas_y_festivos(
  p_clave_id TEXT,
  p_secreto TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_es_global BOOLEAN := (v_cid IN ('__JEFE__', '__SUPER__'));
BEGIN
  IF v_cid = '__SUPER__' THEN
    PERFORM 1 FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_secreto);
  ELSE
    PERFORM public._ace_validar_empresa_nube(v_cid, btrim(COALESCE(p_secreto, '')));
  END IF;

  RETURN jsonb_build_object(
    'festivos', COALESCE((
      SELECT jsonb_agg(to_jsonb(f) ORDER BY f.empresa, f.num_empleado, f.fecha)
      FROM public._ace_festivos f
      WHERE v_es_global OR f.empresa = v_cid
    ), '[]'::jsonb),
    'reglas', COALESCE((
      SELECT jsonb_agg(to_jsonb(r) ORDER BY r.empresa)
      FROM public._ace_reglas_empresa r
      WHERE v_es_global OR r.empresa IN (v_cid, '__GLOBAL__')
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_obtener_panel(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT DEFAULT '',
  p_empresa_filtro TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp TEXT := NULLIF(upper(btrim(COALESCE(p_empresa_filtro, ''))), '');
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_rol <> '__SUPER__' THEN
    v_emp := v_alc;
  END IF;

  RETURN jsonb_build_object(
    'rol', v_rol,
    'empresa_alcance', v_alc,
    'empresas', COALESCE((
      SELECT jsonb_agg(to_jsonb(e) ORDER BY e.codigo)
      FROM public.empresas e
      WHERE (v_emp IS NULL OR e.codigo = v_emp)
    ), '[]'::jsonb),
    'empleados', COALESCE((
      SELECT jsonb_agg(to_jsonb(emp) ORDER BY emp.num_empleado)
      FROM public.empleados emp
      WHERE (v_emp IS NULL OR emp.empresa = v_emp OR split_part(emp.num_empleado, '.', 1) = v_emp)
    ), '[]'::jsonb),
    'dispositivos', COALESCE((
      SELECT jsonb_agg(to_jsonb(d) ORDER BY d.tipo, d.empresa, d.equipo_id)
      FROM public._ace_dispositivos d
      WHERE (v_emp IS NULL OR d.empresa = v_emp)
    ), '[]'::jsonb),
    'festivos', COALESCE((
      SELECT jsonb_agg(to_jsonb(f) ORDER BY f.empresa, f.num_empleado, f.fecha)
      FROM public._ace_festivos f
      WHERE (v_emp IS NULL OR f.empresa = v_emp)
    ), '[]'::jsonb),
    'reglas', COALESCE((
      SELECT jsonb_agg(to_jsonb(r) ORDER BY r.empresa)
      FROM public._ace_reglas_empresa r
      WHERE (v_emp IS NULL OR r.empresa IN (v_emp, '__GLOBAL__'))
    ), '[]'::jsonb),
    'conceptos_permiso', COALESCE((
      SELECT jsonb_agg(to_jsonb(cp) ORDER BY cp.empresa, cp.nombre)
      FROM public._ace_conceptos_permiso cp
      WHERE (v_emp IS NULL OR cp.empresa IN (v_emp, '__GLOBAL__'))
    ), '[]'::jsonb),
    'permisos', COALESCE((
      SELECT jsonb_agg(t) FROM (
        SELECT p.*
        FROM public._ace_permisos p
        WHERE (v_emp IS NULL OR p.empresa = v_emp)
        ORDER BY p.creado_utc DESC
        LIMIT 500
      ) t
    ), '[]'::jsonb),
    'admins_configurados', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('rol', c.rol, 'nombre_etiqueta', c.nombre_etiqueta, 'actualizado', c.actualizado) ORDER BY c.rol)
      FROM public._ace_admin_credenciales c
      WHERE (v_rol = '__SUPER__' OR c.rol = v_alc)
    ), '[]'::jsonb),
    'auditoria', COALESCE((
      SELECT jsonb_agg(t) FROM (
        SELECT a.id, a.momento_utc, a.empresa, a.actor, a.accion, a.detalle
        FROM public._ace_auditoria a
        WHERE (v_emp IS NULL OR a.empresa IN (v_emp, '__GLOBAL__'))
        ORDER BY a.id DESC
        LIMIT 200
      ) t
    ), '[]'::jsonb),
    'licencias', COALESCE((
      SELECT jsonb_agg(public._ace_evaluar_licencia_empresa(e.codigo) ORDER BY e.codigo)
      FROM public.empresas e
      WHERE COALESCE(e.eliminada, false) = false
        AND left(e.codigo, 2) <> '__'
        AND (v_emp IS NULL OR e.codigo = v_emp)
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_listar_eventos(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT DEFAULT '',
  p_tabla TEXT DEFAULT 'registros',
  p_desde_id BIGINT DEFAULT 0,
  p_limite INTEGER DEFAULT 500,
  p_empresa_filtro TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp TEXT := NULLIF(upper(btrim(COALESCE(p_empresa_filtro, ''))), '');
  v_lim INTEGER := LEAST(GREATEST(COALESCE(p_limite, 500), 1), 1000);
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_rol <> '__SUPER__' THEN
    v_emp := v_alc;
  END IF;

  IF p_tabla = 'correcciones' THEN
    RETURN COALESCE((
      SELECT jsonb_agg(t) FROM (
        SELECT c.*
        FROM public.correcciones c
        WHERE c.id > COALESCE(p_desde_id, 0)
          AND (v_emp IS NULL OR split_part(c.num_empleado, '.', 1) = v_emp)
        ORDER BY c.id ASC
        LIMIT v_lim
      ) t
    ), '[]'::jsonb);
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(t) FROM (
      SELECT r.*
      FROM public.registros r
      WHERE r.id > COALESCE(p_desde_id, 0)
        AND (v_emp IS NULL OR split_part(r.num_empleado, '.', 1) = v_emp)
      ORDER BY r.id ASC
      LIMIT v_lim
    ) t
  ), '[]'::jsonb);
END;
$$;

-- 6. Escritura de Empresas, Empleados, Correcciones, Dispositivos, Festivos y Reglas
CREATE OR REPLACE FUNCTION public.ace_admin_guardar_empresa(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_codigo TEXT,
  p_nombre TEXT,
  p_activa BOOLEAN DEFAULT true,
  p_marcaje_auto BOOLEAN DEFAULT true,
  p_tolerancia_min INTEGER DEFAULT NULL,
  p_icono_png_b64 TEXT DEFAULT '',
  p_eliminada BOOLEAN DEFAULT false
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_cod TEXT := upper(btrim(COALESCE(p_codigo, '')));
  v_nom TEXT := btrim(COALESCE(p_nombre, ''));
  v_now TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"');
  v_existe BOOLEAN;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_cod = '' OR v_cod ~ '[\.\s]' OR left(v_cod, 2) = '__' THEN
    RAISE EXCEPTION 'Código de empresa no válido.';
  END IF;
  IF v_nom = '' AND NOT p_eliminada THEN
    RAISE EXCEPTION 'El nombre de la empresa es obligatorio.';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.empresas WHERE codigo = v_cod) INTO v_existe;

  IF v_rol <> '__SUPER__' THEN
    IF v_cod <> v_alc THEN
      RAISE EXCEPTION 'Solo el Superusuario puede gestionar otras empresas.';
    END IF;
    IF NOT v_existe THEN
      RAISE EXCEPTION 'Solo el Superusuario puede dar de alta nuevas empresas.';
    END IF;
    IF p_eliminada THEN
      RAISE EXCEPTION 'Solo el Superusuario puede eliminar una empresa.';
    END IF;
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_cod);
  END IF;

  INSERT INTO public.empresas (codigo, nombre, activa, icono_png_b64, actualizado, eliminada, marcaje_auto, tolerancia_min)
  VALUES (v_cod, v_nom, CASE WHEN v_rol = '__SUPER__' THEN COALESCE(p_activa, true) ELSE true END, COALESCE(p_icono_png_b64, ''), v_now, COALESCE(p_eliminada, false), COALESCE(p_marcaje_auto, true), p_tolerancia_min)
  ON CONFLICT (codigo) DO UPDATE SET
    nombre = CASE WHEN EXCLUDED.nombre <> '' THEN EXCLUDED.nombre ELSE empresas.nombre END,
    activa = CASE WHEN v_rol = '__SUPER__' THEN EXCLUDED.activa ELSE empresas.activa END,
    icono_png_b64 = EXCLUDED.icono_png_b64,
    actualizado = EXCLUDED.actualizado,
    eliminada = CASE WHEN v_rol = '__SUPER__' THEN EXCLUDED.eliminada ELSE empresas.eliminada END,
    marcaje_auto = EXCLUDED.marcaje_auto,
    tolerancia_min = EXCLUDED.tolerancia_min;

  IF v_rol = '__SUPER__' THEN
    INSERT INTO public._ace_licencias_empresa (empresa, estado, fecha_inicio, fecha_expira, dias_gracia, max_empleados, permitir_web, permitir_movil, permitir_auto_marcaje, titular)
    VALUES (
      v_cod,
      CASE WHEN COALESCE(p_eliminada, false) OR NOT COALESCE(p_activa, true) THEN 'SUSPENDIDA' ELSE 'PRUEBA' END,
      CURRENT_DATE,
      CURRENT_DATE + 15,
      15,
      0,
      true,
      true,
      true,
      v_nom
    )
    ON CONFLICT (empresa) DO NOTHING;
  END IF;

  PERFORM public._ace_registrar_auditoria_sql(
    v_cod,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    CASE WHEN p_eliminada THEN 'BAJA_EMPRESA' WHEN v_existe THEN 'EDITAR_EMPRESA' ELSE 'ALTA_EMPRESA' END,
    v_cod || ' - ' || v_nom
  );

  RETURN jsonb_build_object('ok', true, 'codigo', v_cod, 'actualizado', v_now);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_empleado(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_num_empleado TEXT,
  p_nombre TEXT,
  p_departamento TEXT DEFAULT '',
  p_jornada TEXT DEFAULT 'Normal',
  p_horario_manana TEXT DEFAULT '',
  p_horario_tarde TEXT DEFAULT '',
  p_jornada_horas DOUBLE PRECISION DEFAULT 8,
  p_clave TEXT DEFAULT '',
  p_activo BOOLEAN DEFAULT true,
  p_marcaje_auto BOOLEAN DEFAULT true
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_num TEXT := btrim(COALESCE(p_num_empleado, ''));
  v_emp_cod TEXT := upper(split_part(v_num, '.', 1));
  v_local TEXT := split_part(v_num, '.', 2);
  v_nom TEXT := btrim(COALESCE(p_nombre, ''));
  v_now TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"');
  v_clave_actual TEXT;
  v_clave_final TEXT;
  v_lic JSONB;
  v_max_emp INTEGER := 0;
  v_otros_activos INTEGER := 0;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_emp_cod = '' OR v_local = '' OR position('.' in v_num) = 0 THEN
    RAISE EXCEPTION 'El código de empleado debe tener el formato EMPRESA.NUM (ej. 001.001).';
  END IF;
  IF v_rol <> '__SUPER__' AND v_emp_cod <> v_alc THEN
    RAISE EXCEPTION 'No tienes permiso para modificar empleados de la empresa %.', v_emp_cod;
  END IF;
  IF v_nom = '' THEN
    RAISE EXCEPTION 'El nombre y apellidos del empleado son obligatorios.';
  END IF;

  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp_cod);
    IF COALESCE(p_activo, true) THEN
      v_lic := public._ace_evaluar_licencia_empresa(v_emp_cod);
      v_max_emp := COALESCE((v_lic->>'max_empleados')::INTEGER, 0);
      IF v_max_emp > 0 THEN
        SELECT COUNT(*)::INTEGER INTO v_otros_activos
        FROM public.empleados emp
        WHERE emp.activo = true
          AND emp.num_empleado <> v_num
          AND upper(COALESCE(NULLIF(emp.empresa, ''), split_part(emp.num_empleado, '.', 1))) = v_emp_cod;
        IF v_otros_activos >= v_max_emp THEN
          RAISE EXCEPTION 'Límite de licencia alcanzado: la empresa % permite un máximo de % empleado(s) activo(s).', v_emp_cod, v_max_emp;
        END IF;
      END IF;
    END IF;
  END IF;

  SELECT clave INTO v_clave_actual FROM public.empleados WHERE num_empleado = v_num;
  v_clave_final := COALESCE(NULLIF(btrim(p_clave), ''), v_clave_actual, '');

  INSERT INTO public.empleados (
    num_empleado, nombre, departamento, jornada, horario_manana, horario_tarde,
    jornada_horas, clave, activo, marcaje_auto, empresa, actualizado
  )
  VALUES (
    v_num, v_nom, btrim(COALESCE(p_departamento, '')), COALESCE(NULLIF(btrim(p_jornada), ''), 'Normal'),
    btrim(COALESCE(p_horario_manana, '')), btrim(COALESCE(p_horario_tarde, '')),
    COALESCE(p_jornada_horas, 8), v_clave_final, COALESCE(p_activo, true), COALESCE(p_marcaje_auto, true),
    v_emp_cod, v_now
  )
  ON CONFLICT (num_empleado) DO UPDATE SET
    nombre = EXCLUDED.nombre,
    departamento = EXCLUDED.departamento,
    jornada = EXCLUDED.jornada,
    horario_manana = EXCLUDED.horario_manana,
    horario_tarde = EXCLUDED.horario_tarde,
    jornada_horas = EXCLUDED.jornada_horas,
    clave = EXCLUDED.clave,
    activo = EXCLUDED.activo,
    marcaje_auto = EXCLUDED.marcaje_auto,
    empresa = EXCLUDED.empresa,
    actualizado = EXCLUDED.actualizado;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp_cod,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    CASE WHEN v_clave_actual IS NULL THEN 'ALTA_EMPLEADO' ELSE 'EDITAR_EMPLEADO' END,
    v_num || ' - ' || v_nom
  );

  RETURN jsonb_build_object('ok', true, 'num_empleado', v_num, 'actualizado', v_now);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_correccion(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_correccion JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_num TEXT := btrim(COALESCE(p_correccion->>'num_empleado', ''));
  v_emp_cod TEXT := upper(split_part(v_num, '.', 1));
  v_accion TEXT := upper(btrim(COALESCE(p_correccion->>'accion', '')));
  v_motivo TEXT := btrim(COALESCE(p_correccion->>'motivo', ''));
  v_uuid TEXT := btrim(COALESCE(p_correccion->>'evento_uuid', ''));
  v_id BIGINT;
  v_now_utc TIMESTAMPTZ := now();
  v_recibido TEXT := to_char(v_now_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"');
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_num = '' OR v_emp_cod = '' THEN
    RAISE EXCEPTION 'Empleado no válido en la corrección.';
  END IF;
  IF v_rol <> '__SUPER__' AND v_emp_cod <> v_alc THEN
    RAISE EXCEPTION 'No tienes permiso para corregir marcajes de la empresa %.', v_emp_cod;
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp_cod);
  END IF;
  IF v_accion NOT IN ('ALTA', 'MODIFICAR', 'ANULAR') THEN
    RAISE EXCEPTION 'Acción de corrección no válida: %.', v_accion;
  END IF;
  IF length(v_motivo) < 10 THEN
    RAISE EXCEPTION 'El motivo debe tener al menos 10 caracteres.';
  END IF;
  IF v_uuid = '' THEN
    v_uuid := gen_random_uuid()::text;
  END IF;

  SELECT id INTO v_id
  FROM public.correcciones
  WHERE evento_uuid = v_uuid
  LIMIT 1;

  IF v_id IS NULL THEN
    INSERT INTO public.correcciones (
      evento_uuid, equipo_id, seq, firma, hash_ver, ref_uuid, momento_utc,
      timestamp_sellado, timestamp_utc, accion, registro_id, correccion_ref,
      num_empleado, nombre_apellidos, fecha, hora, tipo_registro, motivo,
      documento, conforme_trabajador, autor, hash_evento, hash_anterior, recibido_utc, empresa
    )
    VALUES (
      v_uuid,
      btrim(COALESCE(p_correccion->>'equipo_id', '')),
      NULLIF((p_correccion->>'seq')::INTEGER, 0),
      btrim(COALESCE(p_correccion->>'firma', '')),
      COALESCE((p_correccion->>'hash_ver')::INTEGER, 3),
      btrim(COALESCE(p_correccion->>'ref_uuid', '')),
      COALESCE(NULLIF(btrim(p_correccion->>'momento_utc'), ''), v_recibido),
      COALESCE(NULLIF(btrim(p_correccion->>'timestamp_sellado'), ''), v_recibido),
      COALESCE(NULLIF(btrim(p_correccion->>'timestamp_utc'), ''), v_recibido),
      v_accion,
      (p_correccion->>'registro_id')::BIGINT,
      (p_correccion->>'correccion_ref')::BIGINT,
      v_num,
      COALESCE(p_correccion->>'nombre_apellidos', ''),
      COALESCE(p_correccion->>'fecha', ''),
      COALESCE(p_correccion->>'hora', ''),
      COALESCE(p_correccion->>'tipo_registro', ''),
      v_motivo,
      COALESCE(p_correccion->>'documento', ''),
      COALESCE((p_correccion->>'conforme_trabajador')::INTEGER, 0),
      COALESCE(NULLIF(btrim(p_correccion->>'autor'), ''), 'Admin Web'),
      COALESCE(p_correccion->>'hash_evento', ''),
      COALESCE(p_correccion->>'hash_anterior', ''),
      v_now_utc,
      v_emp_cod
    )
    RETURNING id INTO v_id;
  END IF;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp_cod,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'CORRECCION_' || v_accion,
    v_num || ' ' || COALESCE(p_correccion->>'fecha', '') || ' ' || COALESCE(p_correccion->>'hora', '') || ' (' || v_motivo || ')'
  );

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'evento_uuid', v_uuid, 'recibido_utc', v_recibido);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_dispositivo(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_equipo_id TEXT,
  p_empresa TEXT,
  p_clave_publica TEXT,
  p_tipo TEXT DEFAULT 'MOVIL',
  p_nombre TEXT DEFAULT 'Terminal Web/Móvil'
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_eq TEXT := btrim(COALESCE(p_equipo_id, ''));
  v_emp TEXT := upper(btrim(COALESCE(p_empresa, '')));
  v_pub TEXT := lower(btrim(COALESCE(p_clave_publica, '')));
  v_tipo TEXT := upper(btrim(COALESCE(p_tipo, 'MOVIL')));
  v_lic JSONB;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_eq = '' OR length(v_pub) <> 64 THEN
    RAISE EXCEPTION 'Identidad de dispositivo o clave pública Ed25519 no válida.';
  END IF;
  IF v_rol <> '__SUPER__' THEN
    v_emp := v_alc;
  END IF;
  IF v_emp = '' THEN
    RAISE EXCEPTION 'Indica el código de empresa para el dispositivo.';
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp);
    v_lic := public._ace_evaluar_licencia_empresa(v_emp);
    IF v_tipo = 'MOVIL' AND NOT COALESCE((v_lic->>'permitir_movil')::BOOLEAN, false) THEN
      RAISE EXCEPTION 'La licencia de la empresa % no incluye dispositivos móviles.', v_emp;
    END IF;
  END IF;

  INSERT INTO public._ace_dispositivos (equipo_id, empresa, clave_publica, tipo, nombre, revocado_en)
  VALUES (v_eq, v_emp, v_pub, v_tipo, COALESCE(NULLIF(btrim(p_nombre), ''), 'Terminal Web/Móvil'), NULL)
  ON CONFLICT (equipo_id) DO UPDATE SET
    empresa = EXCLUDED.empresa,
    clave_publica = EXCLUDED.clave_publica,
    tipo = EXCLUDED.tipo,
    nombre = EXCLUDED.nombre,
    revocado_en = NULL;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'ENROLAR_DISPOSITIVO',
    v_eq || ' (' || v_tipo || ' - ' || COALESCE(p_nombre, '') || ')'
  );

  RETURN jsonb_build_object('ok', true, 'equipo_id', v_eq);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_revocar_dispositivo(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_equipo_id TEXT,
  p_revocar BOOLEAN DEFAULT true
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp_disp TEXT;
  v_now TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"');
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  SELECT empresa INTO v_emp_disp FROM public._ace_dispositivos WHERE equipo_id = p_equipo_id;
  IF v_emp_disp IS NULL THEN
    RAISE EXCEPTION 'Dispositivo no encontrado.';
  END IF;
  IF v_rol <> '__SUPER__' AND upper(v_emp_disp) <> v_alc THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar dispositivos de la empresa %.', v_emp_disp;
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, upper(v_emp_disp));
  END IF;

  UPDATE public._ace_dispositivos
  SET revocado_en = CASE WHEN p_revocar THEN v_now ELSE NULL END
  WHERE equipo_id = p_equipo_id;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp_disp,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    CASE WHEN p_revocar THEN 'REVOCAR_DISPOSITIVO' ELSE 'REACTIVAR_DISPOSITIVO' END,
    p_equipo_id
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_festivos(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_num_empleado TEXT,
  p_fechas TEXT[],
  p_descripcion TEXT DEFAULT ''
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_target TEXT := btrim(COALESCE(p_num_empleado, ''));
  v_emp TEXT;
  v_f TEXT;
  v_count INTEGER := 0;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF left(v_target, 12) = '__EMPRESA__:' THEN
    v_emp := upper(split_part(v_target, ':', 2));
  ELSE
    v_emp := upper(split_part(v_target, '.', 1));
  END IF;

  IF v_emp = '' THEN
    RAISE EXCEPTION 'Destino de festivo no válido.';
  END IF;
  IF v_rol <> '__SUPER__' AND v_emp <> v_alc THEN
    RAISE EXCEPTION 'No puedes editar festivos de otra empresa.';
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp);
  END IF;

  FOREACH v_f IN ARRAY COALESCE(p_fechas, ARRAY[]::TEXT[])
  LOOP
    v_f := btrim(v_f);
    IF v_f ~ '^\d{2}/\d{2}/\d{4}$' THEN
      INSERT INTO public._ace_festivos (num_empleado, fecha, empresa, descripcion, actualizado)
      VALUES (v_target, v_f, v_emp, btrim(COALESCE(p_descripcion, '')), now())
      ON CONFLICT (num_empleado, fecha) DO UPDATE SET
        descripcion = EXCLUDED.descripcion,
        actualizado = now();
      v_count := v_count + 1;
    END IF;
  END LOOP;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'ALTA_FESTIVOS',
    v_target || ': ' || v_count || ' fecha(s) (' || COALESCE(p_descripcion, '') || ')'
  );

  RETURN jsonb_build_object('ok', true, 'guardados', v_count);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_eliminar_festivo(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_num_empleado TEXT,
  p_fecha TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp TEXT;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  SELECT empresa INTO v_emp FROM public._ace_festivos WHERE num_empleado = p_num_empleado AND fecha = p_fecha;
  IF v_emp IS NULL THEN
    RETURN jsonb_build_object('ok', true);
  END IF;
  IF v_rol <> '__SUPER__' AND upper(v_emp) <> v_alc THEN
    RAISE EXCEPTION 'No tienes permiso para borrar festivos de otra empresa.';
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, upper(v_emp));
  END IF;

  DELETE FROM public._ace_festivos WHERE num_empleado = p_num_empleado AND fecha = p_fecha;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'BAJA_FESTIVO',
    p_num_empleado || ' · ' || p_fecha
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_reglas(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_empresa TEXT,
  p_auto_activo BOOLEAN,
  p_tolerancia_min INTEGER,
  p_dias INTEGER[],
  p_pausa_computa BOOLEAN,
  p_margen_fh_min INTEGER,
  p_zona_horaria TEXT DEFAULT 'Europe/Madrid'
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp TEXT := upper(btrim(COALESCE(p_empresa, '__GLOBAL__')));
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_rol <> '__SUPER__' THEN
    v_emp := v_alc;
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp);
  END IF;

  INSERT INTO public._ace_reglas_empresa (
    empresa, auto_marcaje_activo, auto_marcaje_tolerancia_min, auto_marcaje_dias,
    pausa_computa, fuera_horario_margen_min, zona_horaria, actualizado
  )
  VALUES (
    v_emp,
    COALESCE(p_auto_activo, true),
    LEAST(GREATEST(COALESCE(p_tolerancia_min, 15), 1), 240),
    COALESCE(p_dias, ARRAY[0,1,2,3,4]),
    COALESCE(p_pausa_computa, false),
    LEAST(GREATEST(COALESCE(p_margen_fh_min, 15), 0), 240),
    COALESCE(NULLIF(btrim(p_zona_horaria), ''), 'Europe/Madrid'),
    now()
  )
  ON CONFLICT (empresa) DO UPDATE SET
    auto_marcaje_activo = EXCLUDED.auto_marcaje_activo,
    auto_marcaje_tolerancia_min = EXCLUDED.auto_marcaje_tolerancia_min,
    auto_marcaje_dias = EXCLUDED.auto_marcaje_dias,
    pausa_computa = EXCLUDED.pausa_computa,
    fuera_horario_margen_min = EXCLUDED.fuera_horario_margen_min,
    zona_horaria = EXCLUDED.zona_horaria,
    actualizado = now();

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'CONFIG_REGLAS',
    'Auto=' || COALESCE(p_auto_activo, true) || ', Tol=' || COALESCE(p_tolerancia_min, 15) || 'm, PausaComputa=' || COALESCE(p_pausa_computa, false)
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 7. Motor de Marcaje Automático en la Nube (equivalente a procesar_marcajes_automaticos de ACE PC)
CREATE OR REPLACE FUNCTION public._ace_ejecutar_auto_marcaje_interno(
  p_empresa_filtro TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp RECORD;
  v_auto_activo BOOLEAN;
  v_regla_tol INTEGER;
  v_regla_dias INTEGER[];
  v_tz TEXT;
  v_ahora_local TIMESTAMP;
  v_hoy DATE;
  v_dia DATE;
  v_dow_py INTEGER;
  v_fecha_es TEXT;
  v_es_festivo BOOLEAN;
  v_tol INTERVAL;
  v_franja TEXT;
  v_m TEXT[];
  v_ent_t TIME;
  v_sal_t TIME;
  v_ent_dt TIMESTAMP;
  v_sal_dt TIMESTAMP;
  v_estado TEXT;
  v_ultimo_dt TIMESTAMP;
  v_ultimo_tipo TEXT;
  v_ya BOOLEAN;
  v_tiene_entrada BOOLEAN;
  v_generados JSONB := '[]'::jsonb;
  v_motivo TEXT;
  v_uuid TEXT;
  v_mom_utc TIMESTAMPTZ;
  v_now_utc TIMESTAMPTZ := now();
  v_recibido TEXT := to_char(v_now_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"');
  v_hash TEXT;
  v_solo_salida BOOLEAN;
  v_cod_emp TEXT;
  v_lic JSONB;
  v_lic_estado TEXT;
BEGIN
  FOR v_emp IN
    SELECT e.*, COALESCE(c.activa, true) AS emp_activa, COALESCE(c.eliminada, false) AS emp_elim,
           COALESCE(c.marcaje_auto, true) AS emp_auto, c.tolerancia_min AS emp_tol
    FROM public.empleados e
    LEFT JOIN public.empresas c ON c.codigo = COALESCE(NULLIF(e.empresa, ''), split_part(e.num_empleado, '.', 1))
    WHERE e.activo = true
      AND COALESCE(e.marcaje_auto, true) = true
      AND COALESCE(c.eliminada, false) = false
      AND COALESCE(c.marcaje_auto, true) = true
      AND (p_empresa_filtro IS NULL OR COALESCE(NULLIF(e.empresa, ''), split_part(e.num_empleado, '.', 1)) = p_empresa_filtro)
  LOOP
    v_cod_emp := COALESCE(NULLIF(v_emp.empresa, ''), split_part(v_emp.num_empleado, '.', 1));

    v_lic := public._ace_evaluar_licencia_empresa(v_cod_emp);
    v_lic_estado := COALESCE(v_lic->>'estado_efectivo', 'SUSPENDIDA');
    IF v_lic_estado = 'SUSPENDIDA' OR NOT COALESCE((v_lic->>'permitir_auto_marcaje')::BOOLEAN, true) THEN
      CONTINUE;
    END IF;

    -- Cargar regla de empresa o fallback global con valores seguros por defecto
    SELECT r.auto_marcaje_activo, r.auto_marcaje_tolerancia_min, r.auto_marcaje_dias, r.zona_horaria
    INTO v_auto_activo, v_regla_tol, v_regla_dias, v_tz
    FROM public._ace_reglas_empresa r
    WHERE r.empresa IN (v_cod_emp, '__GLOBAL__')
    ORDER BY CASE WHEN r.empresa = '__GLOBAL__' THEN 1 ELSE 0 END
    LIMIT 1;

    IF NOT FOUND THEN
      v_auto_activo := true;
      v_regla_tol := 15;
      v_regla_dias := ARRAY[0,1,2,3,4];
      v_tz := 'Europe/Madrid';
    END IF;

    IF COALESCE(v_auto_activo, true) = false THEN
      CONTINUE;
    END IF;

    v_tz := COALESCE(NULLIF(v_tz, ''), 'Europe/Madrid');
    v_regla_dias := COALESCE(v_regla_dias, ARRAY[0,1,2,3,4]);
    v_ahora_local := (now() AT TIME ZONE v_tz);
    v_hoy := v_ahora_local::DATE;
    v_tol := make_interval(mins => LEAST(GREATEST(COALESCE(v_emp.emp_tol, v_regla_tol, 15), 1), 240));
    v_solo_salida := (NOT COALESCE(v_emp.emp_activa, true)) OR (v_lic_estado = 'RESTRINGIDA');

    -- Revisar franjas de ayer y de hoy
    FOR v_dia IN SELECT d::DATE FROM generate_series(v_hoy - 1, v_hoy, interval '1 day') AS d
    LOOP
      -- Python weekday(): 0=Lunes .. 6=Domingo
      v_dow_py := ((EXTRACT(ISODOW FROM v_dia)::INTEGER) - 1);
      IF NOT (v_dow_py = ANY(v_regla_dias)) THEN
        CONTINUE;
      END IF;

      v_fecha_es := to_char(v_dia, 'DD/MM/YYYY');
      SELECT EXISTS(
        SELECT 1 FROM public._ace_festivos f
        WHERE f.fecha = v_fecha_es
          AND f.num_empleado IN (v_emp.num_empleado, '__EMPRESA__:' || v_cod_emp)
      ) INTO v_es_festivo;

      FOREACH v_franja IN ARRAY ARRAY[COALESCE(v_emp.horario_manana, ''), COALESCE(v_emp.horario_tarde, '')]
      LOOP
        v_m := regexp_match(btrim(v_franja), '^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$');
        IF v_m IS NULL THEN
          CONTINUE;
        END IF;

        v_ent_t := v_m[1]::TIME;
        v_sal_t := v_m[2]::TIME;
        IF v_ent_t = v_sal_t THEN
          CONTINUE;
        END IF;

        v_ent_dt := v_dia::TIMESTAMP + v_ent_t;
        v_sal_dt := v_dia::TIMESTAMP + v_sal_t;
        IF v_sal_dt <= v_ent_dt THEN
          v_sal_dt := v_sal_dt + interval '1 day';
        END IF;

        -- Calcular último estado efectivo del empleado
        v_ultimo_tipo := NULL;
        v_ultimo_dt := NULL;
        WITH anulados AS (
          SELECT ref_uuid, registro_id, correccion_ref
          FROM public.correcciones
          WHERE num_empleado = v_emp.num_empleado AND accion IN ('ANULAR', 'MODIFICAR')
        ),
        efectivos AS (
          SELECT r.tipo_registro,
                 CASE
                   WHEN NULLIF(r.timestamp_utc, '') IS NOT NULL THEN r.timestamp_utc::TIMESTAMPTZ
                   WHEN r.fecha ~ '^\d{2}/\d{2}/\d{4}$' AND r.hora ~ '^\d{2}:\d{2}(:\d{2})?$'
                     THEN (to_date(r.fecha, 'DD/MM/YYYY') + r.hora::TIME) AT TIME ZONE v_tz
                   ELSE NULL
                 END AS mom_utc
          FROM public.registros r
          WHERE r.num_empleado = v_emp.num_empleado
            AND NOT EXISTS (
              SELECT 1 FROM anulados a
              WHERE (a.ref_uuid IS NOT NULL AND a.ref_uuid <> '' AND a.ref_uuid = r.evento_uuid)
                 OR (COALESCE(a.ref_uuid, '') = '' AND a.registro_id = r.id)
            )
          UNION ALL
          SELECT c.tipo_registro,
                 CASE
                   WHEN NULLIF(c.momento_utc, '') IS NOT NULL THEN c.momento_utc::TIMESTAMPTZ
                   WHEN c.fecha ~ '^\d{2}/\d{2}/\d{4}$' AND c.hora ~ '^\d{2}:\d{2}(:\d{2})?$'
                     THEN (to_date(c.fecha, 'DD/MM/YYYY') + c.hora::TIME) AT TIME ZONE v_tz
                   ELSE NULL
                 END AS mom_utc
          FROM public.correcciones c
          WHERE c.num_empleado = v_emp.num_empleado
            AND c.accion IN ('ALTA', 'MODIFICAR')
            AND NOT EXISTS (
              SELECT 1 FROM public.correcciones a2
              WHERE a2.num_empleado = v_emp.num_empleado AND a2.accion = 'ANULAR'
                AND ((a2.ref_uuid IS NOT NULL AND a2.ref_uuid <> '' AND a2.ref_uuid = c.evento_uuid)
                  OR (COALESCE(a2.ref_uuid, '') = '' AND a2.correccion_ref = c.id))
            )
        )
        SELECT tipo_registro, (mom_utc AT TIME ZONE v_tz)
        INTO v_ultimo_tipo, v_ultimo_dt
        FROM efectivos
        WHERE mom_utc IS NOT NULL
        ORDER BY mom_utc DESC
        LIMIT 1;

        v_estado := CASE
          WHEN v_ultimo_tipo IN ('ENTRADA', 'FIN PAUSA') THEN 'DENTRO'
          WHEN v_ultimo_tipo = 'INICIO PAUSA' THEN 'PAUSA'
          ELSE 'FUERA'
        END;

        -- 1) SALIDA automática si quedó abierta dentro de esta franja (salvo permiso aprobado sobre esa salida)
        IF v_ahora_local >= (v_sal_dt + v_tol)
           AND v_estado IN ('DENTRO', 'PAUSA')
           AND v_ultimo_dt IS NOT NULL
           AND v_ultimo_dt BETWEEN (v_ent_dt - interval '120 minutes') AND v_sal_dt THEN

          SELECT EXISTS(
            SELECT 1 FROM public._ace_permisos p
            WHERE p.num_empleado = v_emp.num_empleado
              AND p.estado = 'APROBADO'
              AND p.fecha = to_char(v_sal_dt, 'DD/MM/YYYY')
              AND p.hora_inicio ~ '^\d{2}:\d{2}(:\d{2})?$'
              AND (
                v_sal_dt::TIME >= (p.hora_inicio::TIME - interval '10 minutes')
                AND (
                  btrim(COALESCE(p.hora_fin, '')) = ''
                  OR (
                    p.hora_fin ~ '^\d{2}:\d{2}(:\d{2})?$'
                    AND v_sal_dt::TIME <= (p.hora_fin::TIME + interval '10 minutes')
                  )
                )
              )
          ) INTO v_ya;

          IF NOT v_ya THEN
            SELECT EXISTS(
              SELECT 1 FROM public.correcciones
              WHERE num_empleado = v_emp.num_empleado
                AND autor = 'SISTEMA (marcaje automático)'
                AND accion = 'ALTA'
                AND tipo_registro = 'SALIDA'
                AND fecha = to_char(v_sal_dt, 'DD/MM/YYYY')
                AND hora = to_char(v_sal_dt, 'HH24:MI:SS')
            ) INTO v_ya;
          END IF;

          IF NOT v_ya THEN
            v_uuid := gen_random_uuid()::text;
            v_mom_utc := v_sal_dt AT TIME ZONE v_tz;
            v_motivo := 'Marcaje automático en la nube: no se registró SALIDA en los ' || EXTRACT(EPOCH FROM v_tol)::INTEGER / 60 || ' min siguientes a la hora programada (' || to_char(v_sal_dt, 'HH24:MI') || '). Pendiente de revisión.';
            v_hash := encode(digest('auto|' || v_uuid || '|' || v_emp.num_empleado || '|SALIDA|' || to_char(v_sal_dt, 'DD/MM/YYYY HH24:MI:SS'), 'sha256'), 'hex');

            INSERT INTO public.correcciones (
              evento_uuid, hash_ver, momento_utc, timestamp_sellado, timestamp_utc,
              accion, num_empleado, nombre_apellidos, fecha, hora, tipo_registro,
              motivo, documento, conforme_trabajador, autor, hash_evento, hash_anterior, recibido_utc, empresa
            ) VALUES (
              v_uuid, 2,
              to_char(v_mom_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"'),
              v_recibido, v_recibido, 'ALTA', v_emp.num_empleado, v_emp.nombre,
              to_char(v_sal_dt, 'DD/MM/YYYY'), to_char(v_sal_dt, 'HH24:MI:SS'),
              'SALIDA', v_motivo, 'AUTO_NUBE', 0, 'SISTEMA (marcaje automático)',
              v_hash, 'AUTO_NUBE', v_now_utc, v_cod_emp
            );

            v_generados := v_generados || jsonb_build_object(
              'num_empleado', v_emp.num_empleado,
              'nombre', v_emp.nombre,
              'tipo', 'SALIDA',
              'fecha', to_char(v_sal_dt, 'DD/MM/YYYY'),
              'hora', to_char(v_sal_dt, 'HH24:MI:SS')
            );
          END IF;
        END IF;

        -- 2) ENTRADA automática si no fichó, no es festivo ni permiso aprobado, dentro de ventana (4 h)
        IF NOT v_solo_salida
           AND NOT v_es_festivo
           AND v_estado = 'FUERA'
           AND v_ahora_local >= (v_ent_dt + v_tol)
           AND v_ahora_local <= (v_ent_dt + v_tol + interval '240 minutes')
           AND v_ahora_local < v_sal_dt
           AND (v_ultimo_dt IS NULL OR v_ultimo_dt <= v_ent_dt) THEN

          SELECT EXISTS(
            SELECT 1 FROM public._ace_permisos p
            WHERE p.num_empleado = v_emp.num_empleado
              AND p.estado = 'APROBADO'
              AND p.fecha = to_char(v_ent_dt, 'DD/MM/YYYY')
              AND p.hora_inicio ~ '^\d{2}:\d{2}(:\d{2})?$'
              AND (
                v_ent_dt::TIME >= (p.hora_inicio::TIME - interval '10 minutes')
                AND (
                  btrim(COALESCE(p.hora_fin, '')) = ''
                  OR (
                    p.hora_fin ~ '^\d{2}:\d{2}(:\d{2})?$'
                    AND v_ent_dt::TIME <= (p.hora_fin::TIME + interval '10 minutes')
                  )
                )
              )
          ) INTO v_tiene_entrada;

          IF NOT v_tiene_entrada THEN
            SELECT EXISTS(
              SELECT 1 FROM public.registros r
              WHERE r.num_empleado = v_emp.num_empleado AND r.tipo_registro = 'ENTRADA'
              AND (
                CASE
                  WHEN NULLIF(r.timestamp_utc, '') IS NOT NULL THEN r.timestamp_utc::TIMESTAMPTZ
                  WHEN r.fecha ~ '^\d{2}/\d{2}/\d{4}$' AND r.hora ~ '^\d{2}:\d{2}(:\d{2})?$'
                    THEN (to_date(r.fecha, 'DD/MM/YYYY') + r.hora::TIME) AT TIME ZONE v_tz
                  ELSE NULL
                END
              ) AT TIME ZONE v_tz >= (v_ent_dt - interval '120 minutes')
            UNION ALL
            SELECT 1 FROM public.correcciones c
            WHERE c.num_empleado = v_emp.num_empleado AND c.accion IN ('ALTA', 'MODIFICAR') AND c.tipo_registro = 'ENTRADA'
              AND (
                CASE
                  WHEN NULLIF(c.momento_utc, '') IS NOT NULL THEN c.momento_utc::TIMESTAMPTZ
                  WHEN c.fecha ~ '^\d{2}/\d{2}/\d{4}$' AND c.hora ~ '^\d{2}:\d{2}(:\d{2})?$'
                    THEN (to_date(c.fecha, 'DD/MM/YYYY') + c.hora::TIME) AT TIME ZONE v_tz
                  ELSE NULL
                END
              ) AT TIME ZONE v_tz >= (v_ent_dt - interval '120 minutes')
          ) INTO v_tiene_entrada;
          END IF;

          SELECT EXISTS(
            SELECT 1 FROM public.correcciones
            WHERE num_empleado = v_emp.num_empleado
              AND autor = 'SISTEMA (marcaje automático)'
              AND accion = 'ALTA'
              AND tipo_registro = 'ENTRADA'
              AND fecha = to_char(v_ent_dt, 'DD/MM/YYYY')
              AND hora = to_char(v_ent_dt, 'HH24:MI:SS')
          ) INTO v_ya;

          IF NOT v_tiene_entrada AND NOT v_ya THEN
            v_uuid := gen_random_uuid()::text;
            v_mom_utc := v_ent_dt AT TIME ZONE v_tz;
            v_motivo := 'Marcaje automático en la nube: no se registró ENTRADA en los ' || EXTRACT(EPOCH FROM v_tol)::INTEGER / 60 || ' min siguientes a la hora programada (' || to_char(v_ent_dt, 'HH24:MI') || '). Pendiente de revisión.';
            v_hash := encode(digest('auto|' || v_uuid || '|' || v_emp.num_empleado || '|ENTRADA|' || to_char(v_ent_dt, 'DD/MM/YYYY HH24:MI:SS'), 'sha256'), 'hex');

            INSERT INTO public.correcciones (
              evento_uuid, hash_ver, momento_utc, timestamp_sellado, timestamp_utc,
              accion, num_empleado, nombre_apellidos, fecha, hora, tipo_registro,
              motivo, documento, conforme_trabajador, autor, hash_evento, hash_anterior, recibido_utc, empresa
            ) VALUES (
              v_uuid, 2,
              to_char(v_mom_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"'),
              v_recibido, v_recibido, 'ALTA', v_emp.num_empleado, v_emp.nombre,
              to_char(v_ent_dt, 'DD/MM/YYYY'), to_char(v_ent_dt, 'HH24:MI:SS'),
              'ENTRADA', v_motivo, 'AUTO_NUBE', 0, 'SISTEMA (marcaje automático)',
              v_hash, 'AUTO_NUBE', v_now_utc, v_cod_emp
            );

            v_generados := v_generados || jsonb_build_object(
              'num_empleado', v_emp.num_empleado,
              'nombre', v_emp.nombre,
              'tipo', 'ENTRADA',
              'fecha', to_char(v_ent_dt, 'DD/MM/YYYY'),
              'hora', to_char(v_ent_dt, 'HH24:MI:SS')
            );
          END IF;
        END IF;

      END LOOP;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'generados', v_generados, 'total', jsonb_array_length(v_generados));
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_procesar_marcajes_automaticos_nube(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT DEFAULT '',
  p_empresa_filtro TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp TEXT := NULLIF(upper(btrim(COALESCE(p_empresa_filtro, ''))), '');
  v_res JSONB;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_rol <> '__SUPER__' THEN
    v_emp := v_alc;
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp);
  END IF;

  v_res := public._ace_ejecutar_auto_marcaje_interno(v_emp);

  IF COALESCE((v_res->>'total')::INTEGER, 0) > 0 THEN
    PERFORM public._ace_registrar_auditoria_sql(
      COALESCE(v_emp, '__GLOBAL__'),
      CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
      'MARCAJE_AUTO_NUBE',
      'Generados ' || (v_res->>'total') || ' marcaje(s) automático(s)'
    );
  END IF;

  RETURN v_res;
END;
$$;

-- 8. Conceptos de permiso y salidas autorizadas (v4.1)
CREATE OR REPLACE FUNCTION public.ace_listar_conceptos_y_permisos(
  p_clave_id TEXT,
  p_secreto TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_es_global BOOLEAN := (v_cid IN ('__JEFE__', '__SUPER__'));
  v_es_super BOOLEAN := (v_cid = '__SUPER__');
BEGIN
  IF v_es_super THEN
    PERFORM 1 FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_secreto);
  ELSE
    PERFORM public._ace_validar_empresa_nube(v_cid, btrim(COALESCE(p_secreto, '')));
  END IF;

  RETURN jsonb_build_object(
    'conceptos_permiso', COALESCE((
      SELECT jsonb_agg(to_jsonb(cp) ORDER BY cp.empresa, cp.nombre)
      FROM public._ace_conceptos_permiso cp
      WHERE v_es_global OR cp.empresa IN (v_cid, '__GLOBAL__')
    ), '[]'::jsonb),
    'permisos', COALESCE((
      SELECT jsonb_agg(t) FROM (
        SELECT
          p.id,
          p.empresa,
          p.num_empleado,
          p.concepto_id,
          p.concepto_codigo,
          p.concepto_nombre,
          p.computo,
          p.fecha,
          p.hora_inicio,
          p.hora_fin,
          p.reg_inicio_uuid,
          p.reg_fin_uuid,
          CASE WHEN v_es_super THEN p.motivo ELSE '' END AS motivo,
          CASE WHEN v_es_super THEN p.justificante ELSE '' END AS justificante,
          p.estado,
          p.origen,
          CASE WHEN v_es_super THEN p.aprobado_por ELSE '' END AS aprobado_por,
          p.creado_utc,
          p.actualizado
        FROM public._ace_permisos p
        WHERE v_es_global OR p.empresa = v_cid
        ORDER BY p.creado_utc DESC
        LIMIT 800
      ) t
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_registrar_permiso_empleado(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_payload JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_sec TEXT := btrim(COALESCE(p_secreto, ''));
  v_accion TEXT := upper(btrim(COALESCE(p_payload->>'accion', 'INICIAR')));
  v_num TEXT := btrim(COALESCE(p_payload->>'num_empleado', ''));
  v_emp_cod TEXT := upper(split_part(v_num, '.', 1));
  v_fecha TEXT := btrim(COALESCE(p_payload->>'fecha', ''));
  v_hora_ini TEXT := btrim(COALESCE(p_payload->>'hora_inicio', ''));
  v_hora_fin TEXT := btrim(COALESCE(p_payload->>'hora_fin', ''));
  v_reg_ini TEXT := btrim(COALESCE(p_payload->>'reg_inicio_uuid', ''));
  v_reg_fin TEXT := btrim(COALESCE(p_payload->>'reg_fin_uuid', ''));
  v_motivo TEXT := btrim(COALESCE(p_payload->>'motivo', ''));
  v_justif TEXT := btrim(COALESCE(p_payload->>'justificante', ''));
  v_id_txt TEXT := btrim(COALESCE(p_payload->>'id', ''));
  v_conc_txt TEXT := btrim(COALESCE(p_payload->>'concepto_id', ''));
  v_id UUID;
  v_conc_id UUID;
  v_concepto public._ace_conceptos_permiso%ROWTYPE;
  v_row public._ace_permisos%ROWTYPE;
  v_estado TEXT;
  v_aprobado_por TEXT := '';
  v_pre_id UUID;
  v_lic JSONB;
  v_reg_ref TEXT := '';
  v_equipo_reg TEXT := '';
BEGIN
  IF v_cid = '' OR v_cid IN ('__JEFE__', '__SUPER__') THEN
    RAISE EXCEPTION 'Solo las credenciales de empresa permiten registrar permisos desde el terminal.';
  END IF;

  PERFORM public._ace_validar_empresa_nube(v_cid, v_sec);

  v_lic := public._ace_evaluar_licencia_empresa(v_cid);
  IF NOT COALESCE((v_lic->>'permitir_fichaje_web')::BOOLEAN, false) THEN
    RAISE EXCEPTION 'Licencia %: %', COALESCE(v_lic->>'estado_efectivo', 'SUSPENDIDA'), COALESCE(v_lic->>'mensaje', 'Acceso web/móvil deshabilitado.');
  END IF;

  IF v_num = '' OR v_emp_cod <> v_cid THEN
    RAISE EXCEPTION 'El empleado % no pertenece a la empresa %.', v_num, v_cid;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.empleados e
    WHERE e.num_empleado = v_num AND e.activo = true
  ) THEN
    RAISE EXCEPTION 'Empleado % no encontrado o dado de baja.', v_num;
  END IF;

  -- Vincular el permiso a un marcaje firmado (v3) del mismo empleado en un dispositivo activo
  v_reg_ref := CASE WHEN v_accion = 'FINALIZAR' THEN COALESCE(NULLIF(v_reg_fin, ''), v_reg_ini) ELSE v_reg_ini END;
  IF v_reg_ref = '' THEN
    RAISE EXCEPTION 'Falta la referencia del marcaje firmado (reg_inicio_uuid / reg_fin_uuid) para registrar el permiso.';
  END IF;

  SELECT btrim(COALESCE(r.equipo_id, '')) INTO v_equipo_reg
  FROM public.registros r
  WHERE r.evento_uuid = v_reg_ref
    AND r.num_empleado = v_num
    AND COALESCE(r.hash_ver, 0) = 3
  LIMIT 1;

  IF NOT FOUND OR v_equipo_reg = '' THEN
    RAISE EXCEPTION 'El marcaje asociado al permiso no existe en registros v3 para el empleado %.', v_num;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public._ace_dispositivos d
    WHERE d.equipo_id = v_equipo_reg
      AND d.revocado_en IS NULL
      AND (NULLIF(btrim(COALESCE(d.empresa, '')), '') IS NULL OR upper(btrim(d.empresa)) = v_cid)
  ) THEN
    RAISE EXCEPTION 'El dispositivo (%) no está autorizado o está revocado para la empresa %.', v_equipo_reg, v_cid;
  END IF;

  BEGIN
    IF v_id_txt <> '' THEN v_id := v_id_txt::UUID; END IF;
  EXCEPTION WHEN others THEN
    v_id := NULL;
  END;

  IF v_accion = 'FINALIZAR' THEN
    IF v_hora_fin !~ '^\d{2}:\d{2}(:\d{2})?$' THEN
      RAISE EXCEPTION 'Hora de regreso no válida.';
    END IF;

    SELECT * INTO v_row
    FROM public._ace_permisos p
    WHERE p.empresa = v_cid
      AND p.num_empleado = v_num
      AND btrim(COALESCE(p.hora_fin, '')) = ''
      AND upper(COALESCE(p.estado, '')) <> 'RECHAZADO'
      AND (
        (v_id IS NOT NULL AND p.id = v_id)
        OR (v_reg_ini <> '' AND p.reg_inicio_uuid = v_reg_ini)
        OR (v_fecha <> '' AND p.fecha = v_fecha)
      )
    ORDER BY p.creado_utc DESC
    LIMIT 1;

    IF FOUND THEN
      UPDATE public._ace_permisos
      SET hora_fin = v_hora_fin,
          reg_fin_uuid = COALESCE(NULLIF(v_reg_fin, ''), reg_fin_uuid),
          justificante = CASE WHEN v_justif <> '' THEN v_justif ELSE justificante END,
          actualizado = now()
      WHERE id = v_row.id
      RETURNING * INTO v_row;

      RETURN jsonb_build_object(
        'ok', true,
        'permiso', to_jsonb(v_row) || jsonb_build_object('motivo', '', 'justificante', '', 'aprobado_por', '')
      );
    END IF;
  END IF;

  IF v_fecha !~ '^\d{2}/\d{2}/\d{4}$' OR v_hora_ini !~ '^\d{2}:\d{2}(:\d{2})?$' THEN
    RAISE EXCEPTION 'Fecha u hora de inicio del permiso no válida.';
  END IF;

  BEGIN
    IF v_conc_txt <> '' THEN v_conc_id := v_conc_txt::UUID; END IF;
  EXCEPTION WHEN others THEN
    v_conc_id := NULL;
  END;

  IF v_conc_id IS NULL THEN
    RAISE EXCEPTION 'Concepto de permiso obligatorio.';
  END IF;

  SELECT * INTO v_concepto
  FROM public._ace_conceptos_permiso cp
  WHERE cp.id = v_conc_id
    AND cp.activo = true
    AND cp.empresa IN (v_cid, '__GLOBAL__')
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El concepto de permiso seleccionado no está activo o no pertenece a esta empresa.';
  END IF;

  IF v_concepto.requiere_justificante AND v_justif = '' AND v_motivo = '' THEN
    RAISE EXCEPTION 'El concepto «%» requiere indicar motivo o referencia de justificante.', v_concepto.nombre;
  END IF;

  -- Si existe permiso ya registrado para este reg_inicio_uuid, actualizar idempotentemente solo si sigue abierto
  IF v_reg_ini <> '' THEN
    SELECT * INTO v_row
    FROM public._ace_permisos p
    WHERE p.empresa = v_cid AND p.num_empleado = v_num AND p.reg_inicio_uuid = v_reg_ini
    LIMIT 1;
    IF FOUND THEN
      IF v_hora_fin <> '' AND btrim(COALESCE(v_row.hora_fin, '')) = '' AND upper(COALESCE(v_row.estado, '')) <> 'RECHAZADO' THEN
        UPDATE public._ace_permisos
        SET hora_fin = v_hora_fin,
            reg_fin_uuid = COALESCE(NULLIF(v_reg_fin, ''), reg_fin_uuid),
            justificante = CASE WHEN v_justif <> '' THEN v_justif ELSE justificante END,
            actualizado = now()
        WHERE id = v_row.id
        RETURNING * INTO v_row;
      END IF;
      RETURN jsonb_build_object(
        'ok', true,
        'permiso', to_jsonb(v_row) || jsonb_build_object('motivo', '', 'justificante', '', 'aprobado_por', '')
      );
    END IF;
  END IF;

  -- Comprobar si existe ventana preautorizada por admin para este empleado/fecha/concepto
  SELECT p.id INTO v_pre_id
  FROM public._ace_permisos p
  WHERE p.empresa = v_cid
    AND p.num_empleado = v_num
    AND p.fecha = v_fecha
    AND p.origen = 'ADMIN_PREAUTORIZADO'
    AND p.estado = 'APROBADO'
    AND (p.concepto_id = v_concepto.id OR p.concepto_codigo = v_concepto.codigo)
    AND btrim(p.reg_inicio_uuid) = ''
    AND p.hora_inicio ~ '^\d{2}:\d{2}(:\d{2})?$'
    AND v_hora_ini::TIME >= (p.hora_inicio::TIME - interval '30 minutes')
    AND (
      btrim(p.hora_fin) = ''
      OR (p.hora_fin ~ '^\d{2}:\d{2}(:\d{2})?$' AND v_hora_ini::TIME <= (p.hora_fin::TIME + interval '30 minutes'))
    )
  ORDER BY p.creado_utc DESC
  LIMIT 1;

  IF v_pre_id IS NOT NULL THEN
    UPDATE public._ace_permisos
    SET hora_inicio = v_hora_ini,
        hora_fin = CASE WHEN v_hora_fin <> '' THEN v_hora_fin ELSE '' END,
        reg_inicio_uuid = v_reg_ini,
        reg_fin_uuid = v_reg_fin,
        motivo = CASE WHEN v_motivo <> '' THEN v_motivo ELSE motivo END,
        justificante = CASE WHEN v_justif <> '' THEN v_justif ELSE justificante END,
        actualizado = now()
    WHERE id = v_pre_id
    RETURNING * INTO v_row;

    RETURN jsonb_build_object(
      'ok', true,
      'permiso', to_jsonb(v_row) || jsonb_build_object('motivo', '', 'justificante', '', 'aprobado_por', '')
    );
  END IF;

  IF NOT v_concepto.requiere_aprobacion THEN
    v_estado := 'APROBADO';
    v_aprobado_por := 'AUTO (concepto)';
  ELSE
    v_estado := 'PENDIENTE';
    v_aprobado_por := '';
  END IF;

  INSERT INTO public._ace_permisos (
    id, empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo,
    fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid,
    motivo, justificante, estado, origen, aprobado_por, creado_utc, actualizado
  )
  VALUES (
    COALESCE(v_id, gen_random_uuid()),
    v_cid,
    v_num,
    v_concepto.id,
    v_concepto.codigo,
    v_concepto.nombre,
    v_concepto.computo,
    v_fecha,
    v_hora_ini,
    v_hora_fin,
    v_reg_ini,
    v_reg_fin,
    v_motivo,
    v_justif,
    v_estado,
    'EMPLEADO',
    v_aprobado_por,
    now(),
    now()
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'permiso', to_jsonb(v_row) || jsonb_build_object('motivo', '', 'justificante', '', 'aprobado_por', '')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_concepto(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_concepto JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_emp TEXT := upper(btrim(COALESCE(p_concepto->>'empresa', '__GLOBAL__')));
  v_nom TEXT := btrim(COALESCE(p_concepto->>'nombre', ''));
  v_cod TEXT := upper(btrim(COALESCE(p_concepto->>'codigo', '')));
  v_comp TEXT := upper(btrim(COALESCE(p_concepto->>'computo', 'PERMISO_RETRIBUIDO')));
  v_req_ap BOOLEAN := COALESCE((p_concepto->>'requiere_aprobacion')::BOOLEAN, true);
  v_req_ju BOOLEAN := COALESCE((p_concepto->>'requiere_justificante')::BOOLEAN, false);
  v_act BOOLEAN := COALESCE((p_concepto->>'activo')::BOOLEAN, true);
  v_id_txt TEXT := btrim(COALESCE(p_concepto->>'id', ''));
  v_id UUID;
  v_row public._ace_conceptos_permiso%ROWTYPE;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_rol <> '__SUPER__' THEN
    v_emp := v_alc;
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp);
  ELSIF v_emp = '' THEN
    v_emp := '__GLOBAL__';
  END IF;

  IF v_nom = '' THEN
    RAISE EXCEPTION 'El nombre del concepto es obligatorio.';
  END IF;
  IF v_comp NOT IN ('TRABAJO_EFECTIVO', 'PERMISO_RETRIBUIDO', 'DESCONTAR') THEN
    RAISE EXCEPTION 'Cómputo de permiso no válido: %.', v_comp;
  END IF;

  IF v_cod = '' THEN
    v_cod := trim(both '_' from regexp_replace(upper(v_nom), '[^A-Z0-9]+', '_', 'g'));
  ELSE
    v_cod := trim(both '_' from regexp_replace(v_cod, '[^A-Z0-9_]+', '_', 'g'));
  END IF;
  IF v_cod = '' THEN
    v_cod := 'CONCEPTO_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  END IF;

  BEGIN
    IF v_id_txt <> '' THEN v_id := v_id_txt::UUID; END IF;
  EXCEPTION WHEN others THEN
    v_id := NULL;
  END;

  IF v_id IS NOT NULL THEN
    SELECT * INTO v_row FROM public._ace_conceptos_permiso WHERE id = v_id;
    IF FOUND THEN
      IF v_rol <> '__SUPER__' AND v_row.empresa <> v_alc THEN
        RAISE EXCEPTION 'No tienes permiso para modificar conceptos globales o de otra empresa.';
      END IF;
      UPDATE public._ace_conceptos_permiso
      SET codigo = v_cod,
          nombre = v_nom,
          computo = v_comp,
          requiere_aprobacion = v_req_ap,
          requiere_justificante = v_req_ju,
          activo = v_act,
          actualizado = now()
      WHERE id = v_id
      RETURNING * INTO v_row;
    ELSE
      v_id := NULL;
    END IF;
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public._ace_conceptos_permiso (
      empresa, codigo, nombre, computo, requiere_aprobacion, requiere_justificante, activo, actualizado
    )
    VALUES (v_emp, v_cod, v_nom, v_comp, v_req_ap, v_req_ju, v_act, now())
    ON CONFLICT (empresa, codigo) DO UPDATE SET
      nombre = EXCLUDED.nombre,
      computo = EXCLUDED.computo,
      requiere_aprobacion = EXCLUDED.requiere_aprobacion,
      requiere_justificante = EXCLUDED.requiere_justificante,
      activo = EXCLUDED.activo,
      actualizado = now()
    RETURNING * INTO v_row;
  END IF;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'GUARDAR_CONCEPTO_PERMISO',
    v_row.codigo || ' - ' || v_row.nombre || ' (' || v_row.computo || ')'
  );

  RETURN jsonb_build_object('ok', true, 'concepto', to_jsonb(v_row));
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_eliminar_concepto(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_row public._ace_conceptos_permiso%ROWTYPE;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  SELECT * INTO v_row FROM public._ace_conceptos_permiso WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true);
  END IF;
  IF v_rol <> '__SUPER__' AND v_row.empresa <> v_alc THEN
    RAISE EXCEPTION 'Solo el Superusuario puede eliminar conceptos globales o de otra empresa.';
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_alc);
  END IF;

  DELETE FROM public._ace_conceptos_permiso WHERE id = p_id;

  PERFORM public._ace_registrar_auditoria_sql(
    v_row.empresa,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'ELIMINAR_CONCEPTO_PERMISO',
    v_row.codigo || ' - ' || v_row.nombre
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_guardar_permiso(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_permiso JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_num TEXT := btrim(COALESCE(p_permiso->>'num_empleado', ''));
  v_emp_cod TEXT := upper(split_part(v_num, '.', 1));
  v_fecha TEXT := btrim(COALESCE(p_permiso->>'fecha', ''));
  v_hora_ini TEXT := btrim(COALESCE(p_permiso->>'hora_inicio', ''));
  v_hora_fin TEXT := btrim(COALESCE(p_permiso->>'hora_fin', ''));
  v_motivo TEXT := btrim(COALESCE(p_permiso->>'motivo', ''));
  v_justif TEXT := btrim(COALESCE(p_permiso->>'justificante', ''));
  v_origen TEXT := upper(btrim(COALESCE(p_permiso->>'origen', 'ADMIN_PREAUTORIZADO')));
  v_estado TEXT := upper(btrim(COALESCE(p_permiso->>'estado', 'APROBADO')));
  v_conc_txt TEXT := btrim(COALESCE(p_permiso->>'concepto_id', ''));
  v_id_txt TEXT := btrim(COALESCE(p_permiso->>'id', ''));
  v_conc_id UUID;
  v_id UUID;
  v_concepto public._ace_conceptos_permiso%ROWTYPE;
  v_row public._ace_permisos%ROWTYPE;
  v_actor TEXT;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  v_actor := CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END;

  IF v_num = '' OR v_emp_cod = '' THEN
    RAISE EXCEPTION 'Empleado no válido para el permiso.';
  END IF;
  IF v_rol <> '__SUPER__' AND v_emp_cod <> v_alc THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar permisos de la empresa %.', v_emp_cod;
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp_cod);
  END IF;
  IF v_fecha !~ '^\d{2}/\d{2}/\d{4}$' OR v_hora_ini !~ '^\d{2}:\d{2}(:\d{2})?$' THEN
    RAISE EXCEPTION 'Fecha u hora de inicio no válida.';
  END IF;
  IF v_hora_fin <> '' AND v_hora_fin !~ '^\d{2}:\d{2}(:\d{2})?$' THEN
    RAISE EXCEPTION 'Hora de fin no válida.';
  END IF;
  IF v_origen NOT IN ('EMPLEADO', 'ADMIN_PREAUTORIZADO', 'ADMIN_CLASIFICADO') THEN
    v_origen := 'ADMIN_PREAUTORIZADO';
  END IF;
  IF v_estado NOT IN ('PENDIENTE', 'APROBADO', 'RECHAZADO') THEN
    v_estado := 'APROBADO';
  END IF;

  BEGIN
    IF v_conc_txt <> '' THEN v_conc_id := v_conc_txt::UUID; END IF;
  EXCEPTION WHEN others THEN
    v_conc_id := NULL;
  END;

  IF v_conc_id IS NULL THEN
    RAISE EXCEPTION 'Debes seleccionar un concepto de permiso.';
  END IF;

  SELECT * INTO v_concepto
  FROM public._ace_conceptos_permiso cp
  WHERE cp.id = v_conc_id
    AND cp.empresa IN (v_emp_cod, '__GLOBAL__')
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Concepto de permiso no encontrado para esta empresa.';
  END IF;

  BEGIN
    IF v_id_txt <> '' THEN v_id := v_id_txt::UUID; END IF;
  EXCEPTION WHEN others THEN
    v_id := NULL;
  END;

  IF v_id IS NOT NULL THEN
    UPDATE public._ace_permisos
    SET concepto_id = v_concepto.id,
        concepto_codigo = v_concepto.codigo,
        concepto_nombre = v_concepto.nombre,
        computo = v_concepto.computo,
        fecha = v_fecha,
        hora_inicio = v_hora_ini,
        hora_fin = v_hora_fin,
        motivo = v_motivo,
        justificante = v_justif,
        estado = v_estado,
        origen = v_origen,
        aprobado_por = v_actor,
        actualizado = now()
    WHERE id = v_id
      AND empresa = v_emp_cod
    RETURNING * INTO v_row;
  END IF;

  IF v_row.id IS NULL THEN
    INSERT INTO public._ace_permisos (
      empresa, num_empleado, concepto_id, concepto_codigo, concepto_nombre, computo,
      fecha, hora_inicio, hora_fin, reg_inicio_uuid, reg_fin_uuid,
      motivo, justificante, estado, origen, aprobado_por, creado_utc, actualizado
    )
    VALUES (
      v_emp_cod, v_num, v_concepto.id, v_concepto.codigo, v_concepto.nombre, v_concepto.computo,
      v_fecha, v_hora_ini, v_hora_fin,
      btrim(COALESCE(p_permiso->>'reg_inicio_uuid', '')),
      btrim(COALESCE(p_permiso->>'reg_fin_uuid', '')),
      v_motivo, v_justif, v_estado, v_origen, v_actor, now(), now()
    )
    RETURNING * INTO v_row;
  END IF;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp_cod,
    v_actor,
    'GUARDAR_PERMISO',
    v_num || ' · ' || v_row.concepto_nombre || ' · ' || v_fecha || ' ' || v_hora_ini || CASE WHEN v_hora_fin <> '' THEN '-' || v_hora_fin ELSE '' END
  );

  RETURN jsonb_build_object('ok', true, 'permiso', to_jsonb(v_row));
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_resolver_permiso(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_id UUID,
  p_estado TEXT,
  p_concepto_id UUID DEFAULT NULL,
  p_justificante TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rol TEXT;
  v_alc TEXT;
  v_est TEXT := upper(btrim(COALESCE(p_estado, '')));
  v_row public._ace_permisos%ROWTYPE;
  v_conc public._ace_conceptos_permiso%ROWTYPE;
  v_actor TEXT;
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  v_actor := CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END;

  IF v_est NOT IN ('PENDIENTE', 'APROBADO', 'RECHAZADO') THEN
    RAISE EXCEPTION 'Estado de permiso no válido: %.', v_est;
  END IF;

  SELECT * INTO v_row FROM public._ace_permisos WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permiso no encontrado.';
  END IF;
  IF v_rol <> '__SUPER__' AND v_row.empresa <> v_alc THEN
    RAISE EXCEPTION 'No tienes permiso para resolver solicitudes de otra empresa.';
  END IF;
  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_row.empresa);
  END IF;

  IF p_concepto_id IS NOT NULL THEN
    SELECT * INTO v_conc
    FROM public._ace_conceptos_permiso
    WHERE id = p_concepto_id AND empresa IN (v_row.empresa, '__GLOBAL__')
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Concepto de permiso no válido para esta empresa.';
    END IF;
  END IF;

  UPDATE public._ace_permisos
  SET estado = v_est,
      aprobado_por = CASE WHEN v_est = 'PENDIENTE' THEN '' ELSE v_actor END,
      concepto_id = COALESCE(v_conc.id, concepto_id),
      concepto_codigo = COALESCE(NULLIF(v_conc.codigo, ''), concepto_codigo),
      concepto_nombre = COALESCE(NULLIF(v_conc.nombre, ''), concepto_nombre),
      computo = COALESCE(NULLIF(v_conc.computo, ''), computo),
      justificante = CASE WHEN p_justificante IS NOT NULL THEN btrim(p_justificante) ELSE justificante END,
      actualizado = now()
  WHERE id = p_id
  RETURNING * INTO v_row;

  PERFORM public._ace_registrar_auditoria_sql(
    v_row.empresa,
    v_actor,
    'RESOLVER_PERMISO_' || v_est,
    v_row.num_empleado || ' · ' || v_row.concepto_nombre || ' (' || v_row.fecha || ' ' || v_row.hora_inicio || ')'
  );

  RETURN jsonb_build_object('ok', true, 'permiso', to_jsonb(v_row));
END;
$$;

-- Triggers de protección en servidor para fichajes Web/Móvil y correcciones v3
CREATE OR REPLACE FUNCTION public._ace_trg_validar_licencia_registro()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tipo TEXT;
  v_emp_disp TEXT;
  v_emp TEXT;
  v_lic JSONB;
BEGIN
  IF COALESCE(NEW.hash_ver, 0) <> 3 OR btrim(COALESCE(NEW.equipo_id, '')) = '' THEN
    RETURN NEW;
  END IF;

  SELECT upper(COALESCE(d.tipo, '')), upper(COALESCE(d.empresa, ''))
  INTO v_tipo, v_emp_disp
  FROM public._ace_dispositivos d
  WHERE d.equipo_id = NEW.equipo_id
  LIMIT 1;

  -- Los terminales Windows PC usan su propio sistema de licencia local Ed25519
  IF NOT FOUND OR v_tipo = 'PC' THEN
    RETURN NEW;
  END IF;

  v_emp := COALESCE(NULLIF(v_emp_disp, ''), upper(split_part(COALESCE(NEW.num_empleado, ''), '.', 1)));
  IF v_emp = '' THEN
    RETURN NEW;
  END IF;

  v_lic := public._ace_evaluar_licencia_empresa(v_emp);

  IF COALESCE(v_lic->>'estado_efectivo', 'SUSPENDIDA') = 'SUSPENDIDA' THEN
    RAISE EXCEPTION 'Licencia suspendida para la empresa %: no se admiten fichajes web/móvil.', v_emp;
  END IF;

  IF v_tipo = 'MOVIL' AND NOT COALESCE((v_lic->>'permitir_movil')::BOOLEAN, false) THEN
    RAISE EXCEPTION 'El fichaje desde móvil/PWA no está habilitado en la licencia de la empresa %.', v_emp;
  END IF;

  IF v_tipo = 'ADMIN_WEB' AND NOT COALESCE((v_lic->>'permitir_web')::BOOLEAN, false) THEN
    RAISE EXCEPTION 'El acceso web no está habilitado en la licencia de la empresa %.', v_emp;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ace_validar_licencia_registro ON public.registros;
CREATE TRIGGER trg_ace_validar_licencia_registro
  BEFORE INSERT ON public.registros
  FOR EACH ROW
  EXECUTE FUNCTION public._ace_trg_validar_licencia_registro();

CREATE OR REPLACE FUNCTION public._ace_trg_validar_licencia_correccion()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tipo TEXT;
BEGIN
  IF COALESCE(NEW.hash_ver, 0) <> 3 OR btrim(COALESCE(NEW.equipo_id, '')) = '' THEN
    RETURN NEW;
  END IF;

  SELECT upper(btrim(COALESCE(d.tipo, '')))
  INTO v_tipo
  FROM public._ace_dispositivos d
  WHERE d.equipo_id = NEW.equipo_id
  LIMIT 1;

  IF FOUND AND v_tipo NOT IN ('PC', 'ADMIN_WEB') THEN
    RAISE EXCEPTION 'CORRECCION_NO_PERMITIDA: El dispositivo (%) no es PC ni ADMIN_WEB y no puede crear correcciones.', COALESCE(NULLIF(v_tipo, ''), 'SIN_TIPO');
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ace_validar_licencia_correccion ON public.correcciones;
CREATE TRIGGER trg_ace_validar_licencia_correccion
  BEFORE INSERT ON public.correcciones
  FOR EACH ROW
  EXECUTE FUNCTION public._ace_trg_validar_licencia_correccion();

-- Permisos de ejecución: revocar funciones internas de PUBLIC, anon y authenticated
REVOKE ALL ON FUNCTION public._ace_validar_empresa_nube(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ace_resolver_admin(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ace_registrar_auditoria_sql(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ace_ejecutar_auto_marcaje_interno(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ace_evaluar_licencia_empresa(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ace_exigir_gestion_licencia(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ace_trg_validar_licencia_registro() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ace_trg_validar_licencia_correccion() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.ace_admin_estado_acceso(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_bootstrap_empresa(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_verificar(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_credencial_empresa(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_obtener_licencia_empresa(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_licencia(TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_sincronizar_licencia_desde_pc(TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_listar_historial_equipos(TEXT, TEXT, TEXT, INTEGER) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_listar_reglas_y_festivos(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_listar_conceptos_y_permisos(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_registrar_permiso_empleado(TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_obtener_panel(TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_listar_eventos(TEXT, TEXT, TEXT, TEXT, BIGINT, INTEGER, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_empresa(TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT, BOOLEAN) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_empleado(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, TEXT, BOOLEAN, BOOLEAN) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_correccion(TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_dispositivo(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_revocar_dispositivo(TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_festivos(TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_eliminar_festivo(TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_reglas(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER[], BOOLEAN, INTEGER, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_concepto(TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_eliminar_concepto(TEXT, TEXT, TEXT, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_guardar_permiso(TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_admin_resolver_permiso(TEXT, TEXT, TEXT, UUID, TEXT, UUID, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ace_procesar_marcajes_automaticos_nube(TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

-- 9. (OPCIONAL) Marcaje automático 24/7 en la nube cada 5 minutos mediante pg_cron:
-- Descomenta las líneas siguientes tras activar la extensión pg_cron en Supabase:
-- CREATE EXTENSION IF NOT EXISTS pg_cron;
-- SELECT cron.unschedule('ace_auto_marcaje_nube') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ace_auto_marcaje_nube');
-- SELECT cron.schedule('ace_auto_marcaje_nube', '*/5 * * * *', $$SELECT public._ace_ejecutar_auto_marcaje_interno(NULL);$$);
