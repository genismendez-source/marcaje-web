-- Parche de seguridad ACE / Control Horario (v4.4 Parte A - Bloqueo real por intentos)
-- Ejecutar UNA vez en Supabase -> SQL Editor -> Run.
-- Corrige el hallazgo 7: el contador de intentos fallidos se confirma en BD (sin rollback)
-- y protege la cuenta __SUPER__ frente a bloqueos causados por terceros desde otra IP.

CREATE TABLE IF NOT EXISTS public._ace_admin_intentos (
  clave TEXT PRIMARY KEY,
  intentos INTEGER NOT NULL DEFAULT 0,
  bloqueado_hasta TIMESTAMPTZ,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public._ace_admin_intentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._ace_admin_intentos FROM PUBLIC, anon, authenticated;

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
  IF v_ip = '' THEN
    RETURN 'noip';
  END IF;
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
    UPDATE public._ace_admin_intentos
    SET bloqueado_hasta = v_bloq, actualizado = now()
    WHERE clave = p_clave;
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
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'SIN_PERMISOS',
      'error', format('El perfil %s no tiene permisos de administración.', COALESCE(NULLIF(v_cid, ''), 'vacío'))
    );
  END IF;

  v_key_ip := 'ADM:' || v_cid || ':' || v_ip;
  v_key_glob := 'ADM:' || v_cid;

  SELECT * INTO v_int FROM public._ace_admin_intentos WHERE clave = v_key_ip LIMIT 1;
  IF FOUND AND v_int.bloqueado_hasta IS NOT NULL AND v_int.bloqueado_hasta > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'BLOQUEADO',
      'bloqueado_hasta', v_int.bloqueado_hasta,
      'error', format('Demasiados intentos fallidos. Espera hasta %s UTC para volver a intentarlo.',
        to_char(v_int.bloqueado_hasta AT TIME ZONE 'UTC', 'HH24:MI:SS'))
    );
  END IF;

  IF v_cid <> '__SUPER__' THEN
    SELECT * INTO v_int FROM public._ace_admin_intentos WHERE clave = v_key_glob LIMIT 1;
    IF FOUND AND v_int.bloqueado_hasta IS NOT NULL AND v_int.bloqueado_hasta > now() THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'BLOQUEADO',
        'bloqueado_hasta', v_int.bloqueado_hasta,
        'error', format('Cuenta temporalmente protegida. Espera hasta %s UTC para volver a intentarlo.',
          to_char(v_int.bloqueado_hasta AT TIME ZONE 'UTC', 'HH24:MI:SS'))
      );
    END IF;
  END IF;

  IF v_cid = '__SUPER__' THEN
    SELECT secreto_hash, nombre_etiqueta INTO v_hash, v_etq
    FROM public._ace_admin_credenciales
    WHERE rol = '__SUPER__';

    IF v_hash IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'NO_INICIALIZADO',
        'error', 'El rol __SUPER__ aún no está inicializado en _ace_admin_credenciales.');
    END IF;

    IF (v_sec <> '' AND crypt(v_sec, v_hash) = v_hash)
       OR (v_adm <> '' AND crypt(v_adm, v_hash) = v_hash) THEN
      DELETE FROM public._ace_admin_intentos WHERE clave = v_key_ip;
      RETURN jsonb_build_object('ok', true, 'rol', '__SUPER__', 'empresa', NULL, 'etiqueta', COALESCE(v_etq, ''));
    END IF;

    v_bloq := public._ace_registrar_fallo_intento(v_key_ip, 5, 15, 10, 60);
    RETURN jsonb_build_object(
      'ok', false,
      'code', CASE WHEN v_bloq IS NOT NULL THEN 'BLOQUEADO' ELSE 'CREDENCIALES_INVALIDAS' END,
      'bloqueado_hasta', v_bloq,
      'error', 'Secreto de Superusuario incorrecto.'
    );
  END IF;

  BEGIN
    PERFORM public._ace_validar_empresa_nube(v_cid, v_sec);
  EXCEPTION WHEN others THEN
    PERFORM public._ace_registrar_fallo_intento(v_key_ip, 5, 15, 10, 60);
    RETURN jsonb_build_object('ok', false, 'code', 'EMPRESA_INVALIDA', 'error', SQLERRM);
  END;

  SELECT secreto_hash, nombre_etiqueta INTO v_hash, v_etq
  FROM public._ace_admin_credenciales
  WHERE rol = v_cid;

  IF v_hash IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NO_CONFIGURADO',
      'error', 'Esta empresa aún no tiene contraseña de administrador configurada.');
  END IF;

  IF v_adm = '' OR crypt(v_adm, v_hash) <> v_hash THEN
    v_bloq := public._ace_registrar_fallo_intento(v_key_ip, 5, 15, 10, 60);
    PERFORM public._ace_registrar_fallo_intento(v_key_glob, 25, 15, 50, 60);
    RETURN jsonb_build_object(
      'ok', false,
      'code', CASE WHEN v_bloq IS NOT NULL THEN 'BLOQUEADO' ELSE 'CREDENCIALES_INVALIDAS' END,
      'bloqueado_hasta', v_bloq,
      'error', 'Contraseña de administrador incorrecta.'
    );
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
  -- Devuelve ok:false sin RAISE EXCEPTION para que PostgreSQL confirme el contador de intentos.
  RETURN public._ace_verificar_admin_resultado(p_clave_id, p_secreto, p_admin_clave);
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
