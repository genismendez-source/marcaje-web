-- Parche de seguridad ACE / Control Horario (v4.2)
-- Ejecutar UNA sola vez en Supabase -> SQL Editor.
-- Cierra los hallazgos 1, 2, 6, 7 y avisa si __SUPER__ sigue con la clave de ejemplo (hallazgo 8).

-- 1. Tabla interna de bloqueo progresivo por intentos fallidos de administración
CREATE TABLE IF NOT EXISTS public._ace_admin_intentos (
  clave TEXT PRIMARY KEY,
  intentos INTEGER NOT NULL DEFAULT 0,
  bloqueado_hasta TIMESTAMPTZ,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public._ace_admin_intentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._ace_admin_intentos FROM PUBLIC, anon, authenticated;

-- 2. _ace_resolver_admin con bloqueo progresivo (5 fallos -> 15 min, 10 -> 60 min)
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
  v_cid TEXT := upper(btrim(COALESCE(p_clave_id, '')));
  v_sec TEXT := btrim(COALESCE(p_secreto, ''));
  v_adm TEXT := btrim(COALESCE(p_admin_clave, ''));
  v_hash TEXT;
  v_intento public._ace_admin_intentos%ROWTYPE;
  v_clave_lim TEXT := 'ADM:' || COALESCE(NULLIF(upper(btrim(COALESCE(p_clave_id, ''))), ''), 'ANON');
  v_intentos_nuevo INTEGER := 0;
  v_bloq_min INTEGER := 0;
BEGIN
  SELECT * INTO v_intento FROM public._ace_admin_intentos WHERE clave = v_clave_lim LIMIT 1;
  IF FOUND AND v_intento.bloqueado_hasta IS NOT NULL AND v_intento.bloqueado_hasta > now() THEN
    RAISE EXCEPTION 'Demasiados intentos fallidos. Espera hasta % UTC para volver a intentarlo.',
      to_char(v_intento.bloqueado_hasta AT TIME ZONE 'UTC', 'HH24:MI:SS');
  END IF;

  IF v_cid = '__SUPER__' THEN
    SELECT secreto_hash INTO v_hash FROM public._ace_admin_credenciales WHERE rol = '__SUPER__';
    IF v_hash IS NULL THEN
      RAISE EXCEPTION 'El rol __SUPER__ aún no está inicializado en _ace_admin_credenciales.';
    END IF;
    IF (v_sec <> '' AND crypt(v_sec, v_hash) = v_hash)
       OR (v_adm <> '' AND crypt(v_adm, v_hash) = v_hash) THEN
      DELETE FROM public._ace_admin_intentos WHERE clave = v_clave_lim;
      RETURN QUERY SELECT '__SUPER__'::TEXT, NULL::TEXT;
      RETURN;
    END IF;
    v_intentos_nuevo := COALESCE(v_intento.intentos, 0) + 1;
    v_bloq_min := CASE WHEN v_intentos_nuevo >= 10 THEN 60 WHEN v_intentos_nuevo >= 5 THEN 15 ELSE 0 END;
    INSERT INTO public._ace_admin_intentos (clave, intentos, bloqueado_hasta, actualizado)
    VALUES (v_clave_lim, v_intentos_nuevo, CASE WHEN v_bloq_min > 0 THEN now() + make_interval(mins => v_bloq_min) ELSE NULL END, now())
    ON CONFLICT (clave) DO UPDATE SET intentos = EXCLUDED.intentos, bloqueado_hasta = EXCLUDED.bloqueado_hasta, actualizado = now();
    RAISE EXCEPTION 'Secreto de Superusuario incorrecto.';
  END IF;

  IF v_cid = '' OR v_cid = '__JEFE__' THEN
    RAISE EXCEPTION 'El perfil % no tiene permisos de administración.', COALESCE(NULLIF(v_cid, ''), 'vacío');
  END IF;

  PERFORM public._ace_validar_empresa_nube(v_cid, v_sec);

  SELECT secreto_hash INTO v_hash FROM public._ace_admin_credenciales WHERE rol = v_cid;
  IF v_hash IS NULL THEN
    RAISE EXCEPTION 'Esta empresa aún no tiene contraseña de administrador configurada.';
  END IF;
  IF v_adm = '' OR crypt(v_adm, v_hash) <> v_hash THEN
    v_intentos_nuevo := COALESCE(v_intento.intentos, 0) + 1;
    v_bloq_min := CASE WHEN v_intentos_nuevo >= 10 THEN 60 WHEN v_intentos_nuevo >= 5 THEN 15 ELSE 0 END;
    INSERT INTO public._ace_admin_intentos (clave, intentos, bloqueado_hasta, actualizado)
    VALUES (v_clave_lim, v_intentos_nuevo, CASE WHEN v_bloq_min > 0 THEN now() + make_interval(mins => v_bloq_min) ELSE NULL END, now())
    ON CONFLICT (clave) DO UPDATE SET intentos = EXCLUDED.intentos, bloqueado_hasta = EXCLUDED.bloqueado_hasta, actualizado = now();
    RAISE EXCEPTION 'Contraseña de administrador de empresa incorrecta.';
  END IF;

  DELETE FROM public._ace_admin_intentos WHERE clave = v_clave_lim;
  RETURN QUERY SELECT 'EMPRESA'::TEXT, v_cid;
END;
$$;

-- 3. Desactivar auto-alta de administrador de empresa (solo __SUPER__)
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

-- 4. Exigir mínimo 12 caracteres al guardar credenciales de administrador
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

-- 5. Impedir que el cliente PC auto-active o modifique _ace_licencias_empresa sin firma Ed25519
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
  v_max_emp INTEGER := GREATEST(COALESCE(p_max_empleados, 0), 0);
  v_titular TEXT := btrim(COALESCE(p_titular, ''));
  v_hw TEXT := btrim(COALESCE(p_equipo_hw, ''));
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

  PERFORM public._ace_registrar_auditoria_sql(
    v_emp,
    'PC:' || COALESCE(NULLIF(v_hw, ''), v_emp),
    'TELEMETRIA_LICENCIA_PC',
    'Tipo=' || v_tipo || COALESCE(', Expira=' || NULLIF(v_exp_raw, ''), ', Perpetua')
  );

  RETURN jsonb_build_object('ok', true, 'solo_telemetria', true, 'licencia', public._ace_evaluar_licencia_empresa(v_emp));
END;
$$;

-- 6. Revocar ejecución pública/anon/authenticated de TODAS las funciones internas _ace_*
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname LIKE '\_ace\_%' ESCAPE '\'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
  END LOOP;
END $$;

-- 7. Comprobación automática de la clave de ejemplo en __SUPER__
DO $$
DECLARE
  v_hash TEXT;
BEGIN
  SELECT secreto_hash INTO v_hash FROM public._ace_admin_credenciales WHERE rol = '__SUPER__';
  IF v_hash IS NOT NULL AND crypt('PON_AQUI_TU_SECRETO_SUPER_SEGURO', v_hash) = v_hash THEN
    RAISE WARNING 'ATENCION: __SUPER__ sigue usando la clave de ejemplo PON_AQUI_TU_SECRETO_SUPER_SEGURO. Cambiala inmediatamente.';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
