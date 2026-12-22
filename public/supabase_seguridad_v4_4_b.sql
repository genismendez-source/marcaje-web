-- Parche de seguridad ACE / Control Horario (v4.4 Parte B - Autenticacion servidor y permisos por empleado)
-- Ejecutar DESPUES de la Parte A en Supabase -> SQL Editor -> Run.
-- Cierra los hallazgos 3, 4 y 5: bcrypt en servidor, sesiones cortas por empleado
-- y permisos filtrados exclusivamente por identidad autenticada.

CREATE TABLE IF NOT EXISTS public._ace_empleado_credenciales (
  num_empleado TEXT PRIMARY KEY,
  empresa TEXT NOT NULL,
  clave_hash TEXT NOT NULL,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public._ace_empleado_credenciales ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._ace_empleado_credenciales FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public._ace_empleado_sesiones (
  token_hash TEXT PRIMARY KEY,
  empresa TEXT NOT NULL,
  num_empleado TEXT NOT NULL,
  equipo_id TEXT NOT NULL DEFAULT '',
  expira_en TIMESTAMPTZ NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ace_emp_ses_expira ON public._ace_empleado_sesiones (expira_en);
ALTER TABLE public._ace_empleado_sesiones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._ace_empleado_sesiones FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._ace_validar_sesion_empleado(
  p_empresa TEXT,
  p_token TEXT
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tok TEXT := btrim(COALESCE(p_token, ''));
  v_hash TEXT;
  v_num TEXT;
BEGIN
  IF v_tok = '' THEN
    RETURN NULL;
  END IF;
  DELETE FROM public._ace_empleado_sesiones WHERE expira_en <= now();
  v_hash := encode(digest(v_tok, 'sha256'), 'hex');
  SELECT s.num_empleado INTO v_num
  FROM public._ace_empleado_sesiones s
  WHERE s.token_hash = v_hash
    AND s.empresa = upper(btrim(COALESCE(p_empresa, '')))
    AND s.expira_en > now()
  LIMIT 1;
  RETURN v_num;
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_admin_establecer_clave_empleado(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_admin_clave TEXT,
  p_num_empleado TEXT,
  p_clave_nueva TEXT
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
  v_clave TEXT := btrim(COALESCE(p_clave_nueva, ''));
BEGIN
  SELECT rol_admin, empresa_alcance INTO v_rol, v_alc
  FROM public._ace_resolver_admin(p_clave_id, p_secreto, p_admin_clave);

  IF v_num = '' OR position('.' in v_num) = 0 THEN
    RAISE EXCEPTION 'Código de empleado no válido.';
  END IF;
  IF v_rol <> '__SUPER__' AND v_emp_cod <> v_alc THEN
    RAISE EXCEPTION 'No tienes permiso para cambiar la clave de empleados de la empresa %.', v_emp_cod;
  END IF;
  IF length(v_clave) < 4 THEN
    RAISE EXCEPTION 'La clave del empleado debe tener al menos 4 caracteres.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.empleados WHERE num_empleado = v_num) THEN
    RAISE EXCEPTION 'Empleado % no encontrado.', v_num;
  END IF;

  IF v_rol <> '__SUPER__' THEN
    PERFORM public._ace_exigir_gestion_licencia(v_rol, v_emp_cod);
  END IF;

  INSERT INTO public._ace_empleado_credenciales (num_empleado, empresa, clave_hash, actualizado)
  VALUES (v_num, v_emp_cod, crypt(v_clave, gen_salt('bf', 10)), now())
  ON CONFLICT (num_empleado) DO UPDATE SET
    empresa = EXCLUDED.empresa,
    clave_hash = EXCLUDED.clave_hash,
    actualizado = now();

  UPDATE public.empleados
  SET clave = '__SERVER_AUTH__',
      actualizado = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"')
  WHERE num_empleado = v_num;

  DELETE FROM public._ace_empleado_sesiones WHERE num_empleado = v_num;

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp_cod,
    CASE WHEN v_rol = '__SUPER__' THEN 'SUPER' ELSE 'ADMIN:' || v_alc END,
    'CLAVE_EMP_SERVIDOR',
    v_num
  );

  RETURN jsonb_build_object('ok', true, 'num_empleado', v_num);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_empleado_iniciar_sesion(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_num_empleado TEXT,
  p_clave TEXT,
  p_equipo_id TEXT DEFAULT ''
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_sec TEXT := btrim(COALESCE(p_secreto, ''));
  v_num TEXT := btrim(COALESCE(p_num_empleado, ''));
  v_emp_cod TEXT := upper(split_part(v_num, '.', 1));
  v_clave TEXT := btrim(COALESCE(p_clave, ''));
  v_ip TEXT := public._ace_ip_cliente_hash();
  v_key TEXT := 'EMP:' || v_num || ':' || v_ip;
  v_int public._ace_admin_intentos%ROWTYPE;
  v_emp public.empleados%ROWTYPE;
  v_hash TEXT;
  v_tok TEXT;
  v_exp TIMESTAMPTZ;
  v_bloq TIMESTAMPTZ;
  v_perms JSONB;
BEGIN
  IF v_cid = '' OR v_cid IN ('__JEFE__', '__SUPER__') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERFIL_INVALIDO',
      'error', 'Solo las credenciales de empresa permiten iniciar sesión de empleado.');
  END IF;

  BEGIN
    PERFORM public._ace_validar_empresa_nube(v_cid, v_sec);
  EXCEPTION WHEN others THEN
    RETURN jsonb_build_object('ok', false, 'code', 'EMPRESA_INVALIDA', 'error', SQLERRM);
  END;

  IF v_num = '' OR v_emp_cod <> v_cid THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NO_ENCONTRADO', 'error', 'Empleado no encontrado en esta empresa.');
  END IF;

  SELECT * INTO v_int FROM public._ace_admin_intentos WHERE clave = v_key LIMIT 1;
  IF FOUND AND v_int.bloqueado_hasta IS NOT NULL AND v_int.bloqueado_hasta > now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO', 'bloqueado_hasta', v_int.bloqueado_hasta,
      'error', format('Demasiados intentos fallidos. Espera hasta %s UTC.', to_char(v_int.bloqueado_hasta AT TIME ZONE 'UTC', 'HH24:MI:SS')));
  END IF;

  SELECT * INTO v_emp FROM public.empleados WHERE num_empleado = v_num LIMIT 1;
  IF NOT FOUND OR NOT COALESCE(v_emp.activo, false) THEN
    PERFORM public._ace_registrar_fallo_intento(v_key, 5, 10, 10, 30);
    RETURN jsonb_build_object('ok', false, 'code', 'NO_AUTORIZADO', 'error', 'Empleado no encontrado o dado de baja.');
  END IF;

  SELECT clave_hash INTO v_hash FROM public._ace_empleado_credenciales WHERE num_empleado = v_num;
  IF v_hash IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SIN_CLAVE_SERVIDOR',
      'error', 'Tu clave aún no está migrada al servidor. Pide al administrador que la actualice en Gestión → Empleados.');
  END IF;

  IF v_clave = '' OR crypt(v_clave, v_hash) <> v_hash THEN
    v_bloq := public._ace_registrar_fallo_intento(v_key, 5, 10, 10, 30);
    RETURN jsonb_build_object('ok', false,
      'code', CASE WHEN v_bloq IS NOT NULL THEN 'BLOQUEADO' ELSE 'CLAVE_INCORRECTA' END,
      'bloqueado_hasta', v_bloq,
      'error', 'Clave incorrecta.');
  END IF;

  DELETE FROM public._ace_admin_intentos WHERE clave = v_key;
  DELETE FROM public._ace_empleado_sesiones WHERE expira_en <= now();

  v_tok := encode(gen_random_bytes(32), 'hex');
  v_exp := now() + interval '15 minutes';
  INSERT INTO public._ace_empleado_sesiones (token_hash, empresa, num_empleado, equipo_id, expira_en)
  VALUES (encode(digest(v_tok, 'sha256'), 'hex'), v_cid, v_num, btrim(COALESCE(p_equipo_id, '')), v_exp);

  SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_perms FROM (
    SELECT p.id, p.empresa, p.num_empleado, p.concepto_id, p.concepto_codigo, p.concepto_nombre,
           p.computo, p.fecha, p.hora_inicio, p.hora_fin, p.reg_inicio_uuid, p.reg_fin_uuid,
           ''::TEXT AS motivo, ''::TEXT AS justificante, p.estado, p.origen,
           ''::TEXT AS aprobado_por, p.creado_utc, p.actualizado
    FROM public._ace_permisos p
    WHERE p.empresa = v_cid AND p.num_empleado = v_num
    ORDER BY p.creado_utc DESC LIMIT 120
  ) t;

  RETURN jsonb_build_object(
    'ok', true,
    'token', v_tok,
    'expira_en', v_exp,
    'empleado', jsonb_build_object(
      'num_empleado', v_emp.num_empleado,
      'nombre', v_emp.nombre,
      'departamento', v_emp.departamento,
      'jornada', v_emp.jornada,
      'horario_manana', v_emp.horario_manana,
      'horario_tarde', v_emp.horario_tarde,
      'jornada_horas', v_emp.jornada_horas,
      'activo', v_emp.activo,
      'marcaje_auto', v_emp.marcaje_auto,
      'empresa', v_emp.empresa
    ),
    'permisos', v_perms
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_empleado_cerrar_sesion(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_token TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_tok TEXT := btrim(COALESCE(p_token, ''));
BEGIN
  PERFORM public._ace_validar_empresa_nube(v_cid, btrim(COALESCE(p_secreto, '')));
  IF v_tok <> '' THEN
    DELETE FROM public._ace_empleado_sesiones
    WHERE token_hash = encode(digest(v_tok, 'sha256'), 'hex') AND empresa = v_cid;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_empleado_mis_permisos(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_token TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_num TEXT;
  v_perms JSONB;
BEGIN
  PERFORM public._ace_validar_empresa_nube(v_cid, btrim(COALESCE(p_secreto, '')));
  v_num := public._ace_validar_sesion_empleado(v_cid, p_token);
  IF v_num IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SESION_EXPIRADA', 'error', 'Sesión de empleado no válida o expirada.', 'permisos', '[]'::jsonb);
  END IF;
  SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_perms FROM (
    SELECT p.id, p.empresa, p.num_empleado, p.concepto_id, p.concepto_codigo, p.concepto_nombre,
           p.computo, p.fecha, p.hora_inicio, p.hora_fin, p.reg_inicio_uuid, p.reg_fin_uuid,
           ''::TEXT AS motivo, ''::TEXT AS justificante, p.estado, p.origen,
           ''::TEXT AS aprobado_por, p.creado_utc, p.actualizado
    FROM public._ace_permisos p
    WHERE p.empresa = v_cid AND p.num_empleado = v_num
    ORDER BY p.creado_utc DESC LIMIT 120
  ) t;
  RETURN jsonb_build_object('ok', true, 'num_empleado', v_num, 'permisos', v_perms);
END;
$$;

CREATE OR REPLACE FUNCTION public.ace_empleado_registrar_permiso(
  p_clave_id TEXT,
  p_secreto TEXT,
  p_token TEXT,
  p_payload JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_num TEXT;
  v_payload_seguro JSONB;
BEGIN
  PERFORM public._ace_validar_empresa_nube(v_cid, btrim(COALESCE(p_secreto, '')));
  v_num := public._ace_validar_sesion_empleado(v_cid, p_token);
  IF v_num IS NULL THEN
    RAISE EXCEPTION 'Sesión de empleado no válida o expirada. Vuelve a introducir tu clave.';
  END IF;
  -- La identidad procede SIEMPRE de la sesión del servidor, ignorando cualquier num_empleado enviado.
  v_payload_seguro := COALESCE(p_payload, '{}'::jsonb) || jsonb_build_object('num_empleado', v_num);
  RETURN public.ace_registrar_permiso_empleado(p_clave_id, p_secreto, v_payload_seguro);
END;
$$;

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
    'permisos', CASE
      WHEN v_es_super THEN COALESCE((
        SELECT jsonb_agg(t) FROM (
          SELECT p.* FROM public._ace_permisos p ORDER BY p.creado_utc DESC LIMIT 800
        ) t
      ), '[]'::jsonb)
      ELSE '[]'::jsonb
    END
  );
END;
$$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname LIKE '\_ace\_%' ESCAPE '\'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
