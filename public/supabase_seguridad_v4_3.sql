-- Parche de seguridad ACE / Control Horario (v4.3 — RGPD y permisos)
-- Ejecutar UNA sola vez en Supabase -> SQL Editor.
-- Cierra los hallazgos 3 y 5 (los detalles sensibles siguen accesibles solo en Gestión -> Permisos con clave admin).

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

NOTIFY pgrst, 'reload schema';
