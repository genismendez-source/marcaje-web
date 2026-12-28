import type {
  CloudConfig,
  CorreccionV3,
  DispositivoNube,
  Empleado,
  Empresa,
  RegistroV3,
} from './types';

export const SUPABASE_HOST_FIJO = 'zjpyafuyuccwnukhcmlk.supabase.co';
export const GITHUB_INFO_URL =
  'https://raw.githubusercontent.com/genismendez-source/ace-licencias/main/ace_info.json';

export function esUrlSupabaseValida(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:' || !host || parsed.username || parsed.password) {
      return false;
    }
    return host === SUPABASE_HOST_FIJO;
  } catch {
    return false;
  }
}

export function nubeConfigurada(cfg: CloudConfig): boolean {
  return (
    esUrlSupabaseValida(cfg.supabaseUrl) &&
    cfg.supabaseAnonKey.trim().length > 20 &&
    cfg.claveId.trim().length > 0 &&
    cfg.secreto.trim().length > 0
  );
}

export async function descubrirDesdeGithub(): Promise<{
  supabaseUrl: string;
  supabaseAnonKey: string;
}> {
  const resp = await fetch(GITHUB_INFO_URL, {
    cache: 'no-store',
    headers: {Accept: 'application/json'},
  });
  if (!resp.ok) {
    throw new Error(`GitHub devolvió HTTP ${resp.status} al leer ace_info.json.`);
  }
  const data = (await resp.json()) as Record<string, unknown>;
  const url = String(data.cloud_supabase_url ?? '').trim().replace(/\/+$/, '');
  const key = String(data.cloud_supabase_anon_key ?? '').trim();
  if (!esUrlSupabaseValida(url) || key.length <= 20) {
    throw new Error('ace_info.json no contiene credenciales válidas de Supabase.');
  }
  return {supabaseUrl: url, supabaseAnonKey: key};
}

export async function llamarRpc<T>(
  cfg: CloudConfig,
  nombre: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<T> {
  if (!nubeConfigurada(cfg)) {
    throw new Error('Faltan credenciales de nube (URL, anon key, clave_id y secreto).');
  }
  const baseUrl = cfg.supabaseUrl.trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${baseUrl}/rest/v1/rpc/${nombre}`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        apikey: cfg.supabaseAnonKey.trim(),
        Authorization: `Bearer ${cfg.supabaseAnonKey.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        p_clave_id: cfg.claveId.trim(),
        p_secreto: cfg.secreto.trim(),
        ...params,
      }),
    });

    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${text.slice(0, 300)}`);
    }
    if (!text) return null as T;
    return JSON.parse(text) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function listarEmpresasNube(cfg: CloudConfig): Promise<Empresa[]> {
  const rows = (await llamarRpc<Array<Record<string, unknown>>>(cfg, 'ace_listar_empresas')) || [];
  return rows
    .filter((r) => r.codigo && !String(r.codigo).startsWith('__') && !r.eliminada)
    .map((r) => ({
      codigo: String(r.codigo),
      nombre: String(r.nombre ?? `Empresa ${r.codigo}`),
      activa: r.activa !== false,
      icono_png_b64: String(r.icono_png_b64 ?? ''),
      actualizado: String(r.actualizado ?? ''),
      eliminada: Boolean(r.eliminada),
      marcaje_auto: r.marcaje_auto !== false,
      tolerancia_min: typeof r.tolerancia_min === 'number' ? r.tolerancia_min : null,
    }));
}

export async function listarEmpleadosNube(
  cfg: CloudConfig,
  empresa?: string,
): Promise<Record<string, Empleado>> {
  const params = empresa ? {p_empresa: empresa} : {};
  const rows = (await llamarRpc<Array<Record<string, unknown>>>(cfg, 'ace_listar_empleados', params)) || [];
  const map: Record<string, Empleado> = {};
  for (const r of rows) {
    const num = String(r.num_empleado ?? '').trim();
    if (!num) continue;
    map[num] = {
      num_empleado: num,
      nombre: String(r.nombre ?? ''),
      departamento: String(r.departamento ?? ''),
      jornada: String(r.jornada ?? 'Normal'),
      horario_manana: String(r.horario_manana ?? ''),
      horario_tarde: String(r.horario_tarde ?? ''),
      jornada_horas: typeof r.jornada_horas === 'number' ? r.jornada_horas : 8,
      clave: String(r.clave ?? ''),
      activo: r.activo !== false,
      marcaje_auto: r.marcaje_auto !== false,
      empresa: String(r.empresa ?? ''),
      actualizado: String(r.actualizado ?? ''),
    };
  }
  return map;
}

export async function subirEventosRegistrosV3(
  cfg: CloudConfig,
  eventos: RegistroV3[],
): Promise<{conflictos: number; insertados?: number; rechazados?: number}> {
  if (eventos.length === 0) return {conflictos: 0, insertados: 0, rechazados: 0};
  const payload = eventos.map((r) => ({
    evento_uuid: r.evento_uuid,
    equipo_id: r.equipo_id,
    seq: r.seq,
    firma: r.firma,
    fecha: r.fecha,
    hora: r.hora,
    tipo_registro: r.tipo_registro,
    num_empleado: r.num_empleado,
    nombre_apellidos: r.nombre_apellidos,
    departamento: r.departamento,
    tipo_jornada: r.tipo_jornada,
    horario: r.horario,
    timestamp_sellado: r.timestamp_sellado,
    hash_evento: r.hash_evento,
    hash_anterior: r.hash_anterior,
    timestamp_utc: r.timestamp_utc,
    desvio_reloj_s: r.desvio_reloj_s,
    hash_ver: 3,
    origen: r.origen || 'FICHAJE_MOVIL',
  }));
  const res = await llamarRpc<Record<string, unknown> | null>(
    cfg,
    'ace_v3_subir_eventos',
    {p_tabla: 'registros', p_eventos: payload},
    30_000,
  );
  const conflictos = Number(res?.conflictos ?? 0);
  const insertados = res?.insertados != null ? Number(res.insertados) : undefined;
  const rechazados = res?.rechazados != null ? Number(res.rechazados) : undefined;
  if (rechazados && rechazados > 0) {
    throw new Error(
      `El servidor rechazó ${rechazados} marcaje(s). Comprueba que este dispositivo esté enrolado en _ace_dispositivos.`,
    );
  }
  return {conflictos, insertados, rechazados};
}

export async function descargarEventosV3(
  cfg: CloudConfig,
  tabla: 'registros' | 'correcciones',
  desdeId: number,
): Promise<{filas: Array<Record<string, unknown>>; nuevoDesdeId: number}> {
  const filas: Array<Record<string, unknown>> = [];
  let cursor = desdeId;
  const limite = 500;
  for (let page = 0; page < 20; page++) {
    const lote =
      (await llamarRpc<Array<Record<string, unknown>>>(
        cfg,
        'ace_v3_listar_eventos',
        {p_tabla: tabla, p_desde_id: cursor, p_limite: limite},
        25_000,
      )) || [];
    filas.push(...lote);
    if (lote.length > 0) {
      const maxId = Math.max(...lote.map((r) => Number(r.id ?? 0)));
      if (maxId <= cursor) break;
      cursor = maxId;
    }
    if (lote.length < limite) break;
  }
  return {filas, nuevoDesdeId: cursor};
}

async function descargarLegadosPaginado(
  cfg: CloudConfig,
  fn: string,
  extraParams: Record<string, unknown>,
  desdeId = 0,
): Promise<Array<Record<string, unknown>>> {
  const filas: Array<Record<string, unknown>> = [];
  let cursor = desdeId;
  const limite = 1000;
  for (let page = 0; page < 20; page++) {
    const lote =
      (await llamarRpc<Array<Record<string, unknown>>>(
        cfg,
        fn,
        {p_desde_id: cursor, p_limite: limite, ...extraParams},
        20_000,
      )) || [];
    filas.push(...lote);
    if (lote.length > 0) {
      const maxId = Math.max(...lote.map((r) => Number(r.id ?? 0)));
      if (maxId <= cursor) break;
      cursor = maxId;
    }
    if (lote.length < limite) break;
  }
  return filas;
}

export async function descargarEventosLegados(
  cfg: CloudConfig,
  tabla: 'registros' | 'correcciones',
  desdeId = 0,
  empresasCodigos: string[] = [],
): Promise<Array<Record<string, unknown>>> {
  const fn = tabla === 'registros' ? 'ace_listar_registros' : 'ace_listar_correcciones';
  const esJefe = cfg.claveId.trim().toUpperCase() === '__JEFE__';

  // Try signature with p_empresa: null first (matches consultar_jefe_registros in ace_cloud_sync.py),
  // then fall back to 4-parameter signature without p_empresa.
  let filas: Array<Record<string, unknown>> = [];
  let falloConEmpresa = false;
  try {
    filas = await descargarLegadosPaginado(cfg, fn, {p_empresa: null}, desdeId);
  } catch {
    falloConEmpresa = true;
    try {
      filas = await descargarLegadosPaginado(cfg, fn, {}, desdeId);
    } catch {
      filas = [];
    }
  }

  // If in __JEFE__ mode and global query returned nothing, try per-company queries
  if (esJefe && filas.length === 0 && !falloConEmpresa && empresasCodigos.length > 0) {
    const porEmpresa = await Promise.all(
      empresasCodigos.map((cod) =>
        descargarLegadosPaginado(cfg, fn, {p_empresa: cod}, desdeId).catch(() => []),
      ),
    );
    for (const arr of porEmpresa) {
      filas.push(...arr);
    }
  }

  return filas;
}

export async function listarDispositivosV3(cfg: CloudConfig): Promise<{
  dispositivos: DispositivoNube[];
  aprobados: string[];
}> {
  const raw = await llamarRpc<
    | {dispositivos?: Array<Record<string, unknown>>; aprobados?: Array<unknown>}
    | Array<Record<string, unknown>>
    | null
  >(cfg, 'ace_v3_listar_dispositivos', {}, 20_000);

  const listaDispRaw = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.dispositivos)
      ? raw.dispositivos
      : [];

  const dispositivos: DispositivoNube[] = listaDispRaw
    .map((d) => ({
      equipo_id: String(d.equipo_id ?? '').trim(),
      empresa: d.empresa ? String(d.empresa).trim() : undefined,
      clave_publica: String(d.clave_publica ?? '').trim().toLowerCase(),
      tipo: String(d.tipo ?? 'MOVIL').trim().toUpperCase(),
      nombre: String(d.nombre ?? '').trim(),
      revocado_en: d.revocado_en ? String(d.revocado_en).trim() : null,
    }))
    .filter((d) => d.equipo_id.length > 0);

  const aprobRaw = !Array.isArray(raw) && Array.isArray(raw?.aprobados) ? raw.aprobados : [];
  const aprobados: string[] = aprobRaw
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object' && 'equipo_id' in item) {
        return String((item as Record<string, unknown>).equipo_id ?? '').trim();
      }
      return '';
    })
    .filter((id) => id.length > 0);

  return {dispositivos, aprobados};
}

export function normalizarRegistroRemoto(r: Record<string, unknown>): RegistroV3 | null {
  const uuid = String(r.evento_uuid ?? '').trim();
  const fecha = String(r.fecha ?? '').trim();
  const hora = String(r.hora ?? '').trim();
  if (!fecha || !hora) return null;
  return {
    id: r.id != null ? Number(r.id) : undefined,
    evento_uuid: uuid || `legacy-r-${r.id}`,
    equipo_id: String(r.equipo_id ?? '').trim(),
    seq: Number(r.seq ?? 0),
    firma: String(r.firma ?? '').trim(),
    fecha,
    hora,
    tipo_registro: String(r.tipo_registro ?? 'ENTRADA').trim() as RegistroV3['tipo_registro'],
    num_empleado: String(r.num_empleado ?? '').trim(),
    nombre_apellidos: String(r.nombre_apellidos ?? '').trim(),
    departamento: String(r.departamento ?? '').trim(),
    tipo_jornada: String(r.tipo_jornada ?? 'Normal').trim(),
    horario: String(r.horario ?? '').trim(),
    timestamp_sellado: String(r.timestamp_sellado ?? '').trim(),
    hash_evento: String(r.hash_evento ?? '').trim(),
    hash_anterior: String(r.hash_anterior ?? '').trim(),
    timestamp_utc: String(r.timestamp_utc ?? '').trim(),
    desvio_reloj_s: typeof r.desvio_reloj_s === 'number' ? r.desvio_reloj_s : null,
    hash_ver: Number(r.hash_ver ?? 3),
    origen: String(r.origen ?? 'FICHAJE_NUBE').trim(),
    recibido_utc: r.recibido_utc ? String(r.recibido_utc).trim() : undefined,
    subido: true,
  };
}

export function normalizarCorreccionRemota(c: Record<string, unknown>): CorreccionV3 {
  return {
    id: c.id != null ? Number(c.id) : undefined,
    evento_uuid: c.evento_uuid ? String(c.evento_uuid).trim() : undefined,
    equipo_id: c.equipo_id ? String(c.equipo_id).trim() : undefined,
    seq: c.seq != null ? Number(c.seq) : undefined,
    firma: c.firma ? String(c.firma).trim() : undefined,
    hash_ver: c.hash_ver != null ? Number(c.hash_ver) : 3,
    ref_uuid: c.ref_uuid ? String(c.ref_uuid).trim() : '',
    momento_utc: c.momento_utc ? String(c.momento_utc).trim() : '',
    timestamp_sellado: String(c.timestamp_sellado ?? '').trim(),
    timestamp_utc: String(c.timestamp_utc ?? '').trim(),
    accion: String(c.accion ?? 'ALTA').trim() as CorreccionV3['accion'],
    registro_id: c.registro_id != null ? Number(c.registro_id) : null,
    correccion_ref: c.correccion_ref != null ? Number(c.correccion_ref) : null,
    num_empleado: String(c.num_empleado ?? '').trim(),
    nombre_apellidos: String(c.nombre_apellidos ?? '').trim(),
    fecha: String(c.fecha ?? '').trim(),
    hora: String(c.hora ?? '').trim(),
    tipo_registro: String(c.tipo_registro ?? '').trim(),
    motivo: String(c.motivo ?? '').trim(),
    documento: String(c.documento ?? '').trim(),
    conforme_trabajador: Number(c.conforme_trabajador ?? 0),
    autor: String(c.autor ?? '').trim(),
    hash_evento: String(c.hash_evento ?? '').trim(),
    hash_anterior: String(c.hash_anterior ?? '').trim(),
    recibido_utc: c.recibido_utc ? String(c.recibido_utc).trim() : undefined,
  };
}

export function normalizarEmpresaRemota(r: Record<string, unknown>): Empresa {
  return {
    codigo: String(r.codigo ?? ''),
    nombre: String(r.nombre ?? `Empresa ${r.codigo ?? ''}`),
    activa: r.activa !== false,
    icono_png_b64: String(r.icono_png_b64 ?? ''),
    actualizado: String(r.actualizado ?? ''),
    eliminada: Boolean(r.eliminada),
    marcaje_auto: r.marcaje_auto !== false,
    tolerancia_min: typeof r.tolerancia_min === 'number' ? r.tolerancia_min : null,
  };
}

export function normalizarEmpleadoRemoto(r: Record<string, unknown>): Empleado {
  return {
    num_empleado: String(r.num_empleado ?? '').trim(),
    nombre: String(r.nombre ?? ''),
    departamento: String(r.departamento ?? ''),
    jornada: String(r.jornada ?? 'Normal'),
    horario_manana: String(r.horario_manana ?? ''),
    horario_tarde: String(r.horario_tarde ?? ''),
    jornada_horas: typeof r.jornada_horas === 'number' ? r.jornada_horas : 8,
    clave: String(r.clave ?? ''),
    activo: r.activo !== false,
    marcaje_auto: r.marcaje_auto !== false,
    empresa: String(r.empresa ?? ''),
    actualizado: String(r.actualizado ?? ''),
  };
}

export function esErrorFaltaSqlV4(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('Could not find the function') ||
    msg.includes('PGRST202') ||
    msg.includes('42883') ||
    msg.includes('404')
  );
}

export async function listarReglasYFestivosNube(cfg: CloudConfig): Promise<{
  festivos: import('./types').FestivoNube[];
  reglas: import('./types').ReglaEmpresaNube[];
}> {
  const res =
    (await llamarRpc<{
      festivos?: import('./types').FestivoNube[];
      reglas?: import('./types').ReglaEmpresaNube[];
    } | null>(cfg, 'ace_listar_reglas_y_festivos', {})) || {};
  return {
    festivos: Array.isArray(res.festivos) ? res.festivos : [],
    reglas: Array.isArray(res.reglas) ? res.reglas : [],
  };
}

export async function adminEstadoAcceso(
  cfg: CloudConfig,
): Promise<import('./types').AdminEstadoAcceso> {
  try {
    const res = await llamarRpc<import('./types').AdminEstadoAcceso | null>(
      cfg,
      'ace_admin_estado_acceso',
      {},
      12_000,
    );
    return {
      v4_disponible: Boolean(res?.v4_disponible),
      super_configurado: Boolean(res?.super_configurado),
      empresa_admin_configurado: Boolean(res?.empresa_admin_configurado),
    };
  } catch (err) {
    if (esErrorFaltaSqlV4(err)) {
      return {
        v4_disponible: false,
        super_configurado: false,
        empresa_admin_configurado: false,
      };
    }
    throw err;
  }
}

export async function adminBootstrapEmpresa(
  cfg: CloudConfig,
  adminClaveNueva: string,
): Promise<import('./types').AdminSession> {
  const res = await llamarRpc<{ok: boolean; rol: import('./types').AdminRole; empresa: string}>(
    cfg,
    'ace_admin_bootstrap_empresa',
    {p_admin_clave_nueva: adminClaveNueva},
    15_000,
  );
  return {
    rol: res.rol,
    empresaAlcance: res.empresa,
    adminClave: adminClaveNueva,
    etiqueta: `Administrador ${res.empresa}`,
    nubeClaveId: cfg.claveId.trim(),
    nubeSecreto: cfg.secreto.trim(),
  };
}

export async function adminVerificarAcceso(
  cfg: CloudConfig,
  adminClave: string,
): Promise<import('./types').AdminSession> {
  const res = await llamarRpc<{
    ok: boolean;
    rol?: import('./types').AdminRole;
    empresa?: string | null;
    etiqueta?: string;
    error?: string;
  }>(cfg, 'ace_admin_verificar', {p_admin_clave: adminClave}, 15_000);
  if (!res || res.ok === false || !res.rol) {
    throw new Error(res?.error || 'Contraseña de administrador incorrecta.');
  }
  return {
    rol: res.rol,
    empresaAlcance: res.empresa ?? null,
    adminClave,
    etiqueta: res.etiqueta || (res.rol === '__SUPER__' ? 'Superusuario Global' : `Admin ${res.empresa}`),
    nubeClaveId: cfg.claveId.trim(),
    nubeSecreto: cfg.secreto.trim(),
  };
}

export interface EmpleadoSesionResult {
  ok: boolean;
  code?: string;
  error?: string;
  token?: string;
  expira_en?: string;
  empleado?: Omit<Empleado, 'clave'>;
  permisos?: import('./types').PermisoNube[];
}

export async function empleadoIniciarSesion(
  cfg: CloudConfig,
  numEmpleado: string,
  clave: string,
  equipoId = '',
): Promise<EmpleadoSesionResult> {
  const res = await llamarRpc<{
    ok?: boolean;
    code?: string;
    error?: string;
    token?: string;
    expira_en?: string;
    empleado?: Record<string, unknown>;
    permisos?: Array<Record<string, unknown>>;
  }>(
    cfg,
    'ace_empleado_iniciar_sesion',
    {
      p_num_empleado: numEmpleado.trim(),
      p_clave: clave,
      p_equipo_id: equipoId,
    },
    15_000,
  );
  if (!res || !res.ok || !res.token) {
    return {
      ok: false,
      code: res?.code,
      error: res?.error || 'No se pudo verificar la identidad del empleado.',
    };
  }
  const e = res.empleado || {};
  return {
    ok: true,
    token: res.token,
    expira_en: res.expira_en,
    empleado: {
      num_empleado: String(e.num_empleado ?? numEmpleado),
      nombre: String(e.nombre ?? ''),
      departamento: String(e.departamento ?? ''),
      jornada: String(e.jornada ?? 'Normal'),
      horario_manana: String(e.horario_manana ?? ''),
      horario_tarde: String(e.horario_tarde ?? ''),
      jornada_horas: typeof e.jornada_horas === 'number' ? e.jornada_horas : 8,
      activo: e.activo !== false,
      marcaje_auto: e.marcaje_auto !== false,
      empresa: String(e.empresa ?? ''),
    },
    permisos: Array.isArray(res.permisos) ? res.permisos.map(normalizarPermiso) : [],
  };
}

export async function empleadoCerrarSesion(cfg: CloudConfig, token: string): Promise<void> {
  if (!token) return;
  try {
    await llamarRpc(cfg, 'ace_empleado_cerrar_sesion', {p_token: token}, 8_000);
  } catch {
    // Best-effort logout; local token is always cleared
  }
}

export async function empleadoMisPermisos(
  cfg: CloudConfig,
  token: string,
): Promise<import('./types').PermisoNube[]> {
  if (!token) return [];
  const res = await llamarRpc<{
    ok?: boolean;
    permisos?: Array<Record<string, unknown>>;
  }>(cfg, 'ace_empleado_mis_permisos', {p_token: token}, 12_000);
  if (!res?.ok || !Array.isArray(res.permisos)) return [];
  return res.permisos.map(normalizarPermiso);
}

export async function empleadoRegistrarPermisoNube(
  cfg: CloudConfig,
  token: string,
  permiso: import('./types').PermisoNube,
): Promise<import('./types').PermisoNube | null> {
  const res = await llamarRpc<{ok?: boolean; permiso?: Record<string, unknown>}>(
    cfg,
    'ace_empleado_registrar_permiso',
    {
      p_token: token,
      p_payload: {
        id: permiso.id,
        accion: permiso.pendienteAccion || (permiso.hora_fin ? 'FINALIZAR' : 'INICIAR'),
        concepto_id: permiso.concepto_id || '',
        fecha: permiso.fecha,
        hora_inicio: permiso.hora_inicio,
        hora_fin: permiso.hora_fin,
        reg_inicio_uuid: permiso.reg_inicio_uuid,
        reg_fin_uuid: permiso.reg_fin_uuid,
        motivo: permiso.motivo,
        justificante: permiso.justificante,
      },
    },
    15_000,
  );
  return res?.permiso ? normalizarPermiso(res.permiso) : null;
}

export function normalizarConceptoPermiso(r: Record<string, unknown>): import('./types').ConceptoPermisoNube {
  const computoRaw = String(r.computo ?? 'PERMISO_RETRIBUIDO').trim().toUpperCase();
  const computo: import('./types').ComputoPermiso =
    computoRaw === 'TRABAJO_EFECTIVO' || computoRaw === 'DESCONTAR'
      ? computoRaw
      : 'PERMISO_RETRIBUIDO';
  return {
    id: String(r.id ?? ''),
    empresa: String(r.empresa ?? '__GLOBAL__').trim().toUpperCase(),
    codigo: String(r.codigo ?? '').trim(),
    nombre: String(r.nombre ?? '').trim(),
    computo,
    requiere_aprobacion: r.requiere_aprobacion !== false,
    requiere_justificante: Boolean(r.requiere_justificante),
    activo: r.activo !== false,
    actualizado: r.actualizado ? String(r.actualizado) : undefined,
  };
}

export function normalizarPermiso(r: Record<string, unknown>): import('./types').PermisoNube {
  const computoRaw = String(r.computo ?? 'PERMISO_RETRIBUIDO').trim().toUpperCase();
  const computo: import('./types').ComputoPermiso =
    computoRaw === 'TRABAJO_EFECTIVO' || computoRaw === 'DESCONTAR'
      ? computoRaw
      : 'PERMISO_RETRIBUIDO';
  const estadoRaw = String(r.estado ?? 'PENDIENTE').trim().toUpperCase();
  const estado: import('./types').EstadoPermiso =
    estadoRaw === 'APROBADO' || estadoRaw === 'RECHAZADO' ? estadoRaw : 'PENDIENTE';
  const origenRaw = String(r.origen ?? 'EMPLEADO').trim().toUpperCase();
  const origen: import('./types').OrigenPermiso =
    origenRaw === 'ADMIN_PREAUTORIZADO' || origenRaw === 'ADMIN_CLASIFICADO'
      ? origenRaw
      : 'EMPLEADO';
  return {
    id: String(r.id ?? ''),
    empresa: String(r.empresa ?? '').trim().toUpperCase(),
    num_empleado: String(r.num_empleado ?? '').trim(),
    concepto_id: r.concepto_id ? String(r.concepto_id) : null,
    concepto_codigo: String(r.concepto_codigo ?? '').trim(),
    concepto_nombre: String(r.concepto_nombre ?? '').trim(),
    computo,
    fecha: String(r.fecha ?? '').trim(),
    hora_inicio: String(r.hora_inicio ?? '').trim(),
    hora_fin: String(r.hora_fin ?? '').trim(),
    reg_inicio_uuid: String(r.reg_inicio_uuid ?? '').trim(),
    reg_fin_uuid: String(r.reg_fin_uuid ?? '').trim(),
    motivo: String(r.motivo ?? '').trim(),
    justificante: String(r.justificante ?? '').trim(),
    estado,
    origen,
    aprobado_por: String(r.aprobado_por ?? '').trim(),
    creado_utc: r.creado_utc ? String(r.creado_utc) : undefined,
    actualizado: r.actualizado ? String(r.actualizado) : undefined,
    subido: true,
  };
}

export async function listarConceptosYPermisosNube(cfg: CloudConfig): Promise<{
  conceptos_permiso: import('./types').ConceptoPermisoNube[];
  permisos: import('./types').PermisoNube[];
}> {
  const res =
    (await llamarRpc<{
      conceptos_permiso?: Array<Record<string, unknown>>;
      permisos?: Array<Record<string, unknown>>;
    } | null>(cfg, 'ace_listar_conceptos_y_permisos', {})) || {};
  return {
    conceptos_permiso: Array.isArray(res.conceptos_permiso)
      ? res.conceptos_permiso.map(normalizarConceptoPermiso).filter((c) => c.id && c.nombre)
      : [],
    permisos: Array.isArray(res.permisos)
      ? res.permisos.map(normalizarPermiso).filter((p) => p.id && p.num_empleado)
      : [],
  };
}

export async function registrarPermisoEmpleadoNube(
  cfg: CloudConfig,
  permiso: import('./types').PermisoNube,
): Promise<import('./types').PermisoNube | null> {
  const res = await llamarRpc<{ok?: boolean; permiso?: Record<string, unknown>}>(
    cfg,
    'ace_registrar_permiso_empleado',
    {
      p_payload: {
        id: permiso.id,
        accion: permiso.pendienteAccion || (permiso.hora_fin ? 'FINALIZAR' : 'INICIAR'),
        num_empleado: permiso.num_empleado,
        concepto_id: permiso.concepto_id || '',
        fecha: permiso.fecha,
        hora_inicio: permiso.hora_inicio,
        hora_fin: permiso.hora_fin,
        reg_inicio_uuid: permiso.reg_inicio_uuid,
        reg_fin_uuid: permiso.reg_fin_uuid,
        motivo: permiso.motivo,
        justificante: permiso.justificante,
      },
    },
    15_000,
  );
  return res?.permiso ? normalizarPermiso(res.permiso) : null;
}

export function normalizarLicenciaEmpresa(
  r: Record<string, unknown>,
): import('./types').LicenciaEmpresa {
  const normEstado = (v: unknown): import('./types').EstadoLicencia => {
    const s = String(v ?? 'PRUEBA').trim().toUpperCase();
    if (s === 'ACTIVA' || s === 'GRACIA' || s === 'RESTRINGIDA' || s === 'SUSPENDIDA') {
      return s;
    }
    return 'PRUEBA';
  };
  return {
    empresa: String(r.empresa ?? '').trim().toUpperCase(),
    estado_configurado: normEstado(r.estado_configurado),
    estado_efectivo: normEstado(r.estado_efectivo),
    fecha_inicio: String(r.fecha_inicio ?? '').trim(),
    fecha_expira: r.fecha_expira ? String(r.fecha_expira).trim() : null,
    dias_gracia: Number(r.dias_gracia ?? 15),
    dias_restantes: r.dias_restantes != null ? Number(r.dias_restantes) : null,
    max_empleados: Number(r.max_empleados ?? 0),
    empleados_activos: Number(r.empleados_activos ?? 0),
    permitir_web: r.permitir_web !== false,
    permitir_movil: r.permitir_movil !== false,
    permitir_auto_marcaje: r.permitir_auto_marcaje !== false,
    permitir_gestion: r.permitir_gestion !== false,
    permitir_fichaje_web: r.permitir_fichaje_web !== false,
    titular: String(r.titular ?? '').trim(),
    nif: String(r.nif ?? '').trim(),
    notas: String(r.notas ?? '').trim(),
    mensaje: String(r.mensaje ?? '').trim(),
  };
}

export async function obtenerLicenciaEmpresaNube(
  cfg: CloudConfig,
  empresa?: string,
): Promise<import('./types').LicenciaEmpresa | null> {
  const res = await llamarRpc<Record<string, unknown> | null>(
    cfg,
    'ace_obtener_licencia_empresa',
    empresa ? {p_empresa: empresa} : {},
    12_000,
  );
  return res ? normalizarLicenciaEmpresa(res) : null;
}

export async function adminGuardarLicencia(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  licencia: {
    empresa: string;
    estado: import('./types').EstadoLicencia;
    fecha_inicio?: string;
    fecha_expira: string | null;
    dias_gracia: number;
    max_empleados: number;
    permitir_web: boolean;
    permitir_movil: boolean;
    permitir_auto_marcaje: boolean;
    titular: string;
    nif: string;
    notas: string;
  },
): Promise<import('./types').LicenciaEmpresa | null> {
  const res = await llamarRpc<{ok?: boolean; licencia?: Record<string, unknown>}>(
    cfg,
    'ace_admin_guardar_licencia',
    {
      p_admin_clave: session.adminClave,
      p_licencia: licencia,
    },
    15_000,
  );
  return res?.licencia ? normalizarLicenciaEmpresa(res.licencia) : null;
}

export interface HistorialEquipoNube {
  id: string;
  equipo_uuid: string;
  empresa: string;
  version_ace: string;
  sistema_operativo: string;
  caducidad_licencia: string;
  titular: string;
  max_empleados: number;
  fecha: string;
}

export async function adminListarHistorialEquipos(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  limite = 100,
): Promise<{existeTabla: boolean; equipos: HistorialEquipoNube[]}> {
  const res = await llamarRpc<{
    ok?: boolean;
    existe_tabla?: boolean;
    equipos?: Array<Record<string, unknown>>;
  }>(
    cfg,
    'ace_admin_listar_historial_equipos',
    {
      p_admin_clave: session.adminClave,
      p_limite: limite,
    },
    15_000,
  );
  const lista = Array.isArray(res?.equipos) ? res.equipos : [];
  return {
    existeTabla: res?.existe_tabla !== false,
    equipos: lista.map((r) => ({
      id: String(r.id ?? ''),
      equipo_uuid: String(r.equipo_uuid ?? '').trim(),
      empresa: String(r.empresa ?? '').trim().toUpperCase(),
      version_ace: String(r.version_ace ?? '').trim(),
      sistema_operativo: String(r.sistema_operativo ?? '').trim(),
      caducidad_licencia: String(r.caducidad_licencia ?? '').trim(),
      titular: String(r.titular ?? '').trim(),
      max_empleados: Math.max(0, Number(r.max_empleados ?? 0) || 0),
      fecha: String(r.fecha ?? '').trim(),
    })),
  };
}

export interface PanelAdminNube {
  rol: import('./types').AdminRole;
  empresa_alcance: string | null;
  empresas: Empresa[];
  empleados: Record<string, Empleado>;
  dispositivos: DispositivoNube[];
  festivos: import('./types').FestivoNube[];
  reglas: import('./types').ReglaEmpresaNube[];
  conceptos_permiso: import('./types').ConceptoPermisoNube[];
  permisos: import('./types').PermisoNube[];
  admins_configurados: import('./types').AdminCredencialResumen[];
  auditoria: import('./types').AuditoriaNube[];
  licencias: import('./types').LicenciaEmpresa[];
}

export async function adminObtenerPanel(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  empresaFiltro?: string,
): Promise<PanelAdminNube> {
  const res = await llamarRpc<{
    rol: import('./types').AdminRole;
    empresa_alcance: string | null;
    empresas?: Array<Record<string, unknown>>;
    empleados?: Array<Record<string, unknown>>;
    dispositivos?: DispositivoNube[];
    festivos?: import('./types').FestivoNube[];
    reglas?: import('./types').ReglaEmpresaNube[];
    conceptos_permiso?: Array<Record<string, unknown>>;
    permisos?: Array<Record<string, unknown>>;
    admins_configurados?: import('./types').AdminCredencialResumen[];
    auditoria?: import('./types').AuditoriaNube[];
    licencias?: Array<Record<string, unknown>>;
  }>(
    cfg,
    'ace_admin_obtener_panel',
    {
      p_admin_clave: session.adminClave,
      p_empresa_filtro: empresaFiltro || null,
    },
    25_000,
  );

  const empresas = (res.empresas ?? []).map(normalizarEmpresaRemota);
  const empleados: Record<string, Empleado> = {};
  for (const row of res.empleados ?? []) {
    const emp = normalizarEmpleadoRemoto(row);
    if (emp.num_empleado) empleados[emp.num_empleado] = emp;
  }

  return {
    rol: res.rol,
    empresa_alcance: res.empresa_alcance,
    empresas,
    empleados,
    dispositivos: Array.isArray(res.dispositivos) ? res.dispositivos : [],
    festivos: Array.isArray(res.festivos) ? res.festivos : [],
    reglas: Array.isArray(res.reglas) ? res.reglas : [],
    conceptos_permiso: Array.isArray(res.conceptos_permiso)
      ? res.conceptos_permiso.map(normalizarConceptoPermiso).filter((c) => c.id && c.nombre)
      : [],
    permisos: Array.isArray(res.permisos)
      ? res.permisos.map(normalizarPermiso).filter((p) => p.id && p.num_empleado)
      : [],
    admins_configurados: Array.isArray(res.admins_configurados) ? res.admins_configurados : [],
    auditoria: Array.isArray(res.auditoria) ? res.auditoria : [],
    licencias: Array.isArray(res.licencias)
      ? res.licencias.map(normalizarLicenciaEmpresa).filter((l) => l.empresa)
      : [],
  };
}

export async function adminListarEventos(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  tabla: 'registros' | 'correcciones',
  empresaFiltro?: string,
): Promise<Array<Record<string, unknown>>> {
  const filas: Array<Record<string, unknown>> = [];
  let cursor = 0;
  const limite = 1000;
  for (let page = 0; page < 25; page++) {
    const lote =
      (await llamarRpc<Array<Record<string, unknown>>>(
        cfg,
        'ace_admin_listar_eventos',
        {
          p_admin_clave: session.adminClave,
          p_tabla: tabla,
          p_desde_id: cursor,
          p_limite: limite,
          p_empresa_filtro: empresaFiltro || null,
        },
        25_000,
      )) || [];
    filas.push(...lote);
    if (lote.length > 0) {
      const maxId = Math.max(...lote.map((r) => Number(r.id ?? 0)));
      if (maxId <= cursor) break;
      cursor = maxId;
    }
    if (lote.length < limite) break;
  }
  return filas;
}

export async function adminGuardarEmpresa(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  empresa: Empresa,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_guardar_empresa',
    {
      p_admin_clave: session.adminClave,
      p_codigo: empresa.codigo,
      p_nombre: empresa.nombre,
      p_activa: empresa.activa,
      p_marcaje_auto: empresa.marcaje_auto !== false,
      p_tolerancia_min: empresa.tolerancia_min ?? null,
      p_icono_png_b64: empresa.icono_png_b64 ?? '',
      p_eliminada: Boolean(empresa.eliminada),
    },
    20_000,
  );
}

export async function adminGuardarCredencialEmpresa(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  empresaObjetivo: string,
  nuevaClaveAdmin: string,
  etiqueta = '',
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_guardar_credencial_empresa',
    {
      p_admin_clave: session.adminClave,
      p_empresa_objetivo: empresaObjetivo,
      p_nueva_clave_admin: nuevaClaveAdmin,
      p_etiqueta: etiqueta,
    },
    15_000,
  );
}

export async function adminGuardarEmpleado(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  emp: Empleado,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_guardar_empleado',
    {
      p_admin_clave: session.adminClave,
      p_num_empleado: emp.num_empleado,
      p_nombre: emp.nombre,
      p_departamento: emp.departamento,
      p_jornada: emp.jornada,
      p_horario_manana: emp.horario_manana,
      p_horario_tarde: emp.horario_tarde,
      p_jornada_horas: emp.jornada_horas ?? 8,
      p_clave: emp.clave,
      p_activo: emp.activo,
      p_marcaje_auto: emp.marcaje_auto !== false,
    },
    20_000,
  );
}

export async function adminEstablecerClaveEmpleado(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  numEmpleado: string,
  claveNueva: string,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_establecer_clave_empleado',
    {
      p_admin_clave: session.adminClave,
      p_num_empleado: numEmpleado,
      p_clave_nueva: claveNueva,
    },
    20_000,
  );
}

export async function adminGuardarCorreccion(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  correccion: CorreccionV3,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_guardar_correccion',
    {
      p_admin_clave: session.adminClave,
      p_correccion: correccion,
    },
    25_000,
  );
}

export async function adminGuardarDispositivo(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  dispositivo: {
    equipo_id: string;
    empresa: string;
    clave_publica: string;
    tipo: string;
    nombre: string;
  },
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_guardar_dispositivo',
    {
      p_admin_clave: session.adminClave,
      p_equipo_id: dispositivo.equipo_id,
      p_empresa: dispositivo.empresa,
      p_clave_publica: dispositivo.clave_publica,
      p_tipo: dispositivo.tipo,
      p_nombre: dispositivo.nombre,
    },
    15_000,
  );
}

export async function adminRevocarDispositivo(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  equipoId: string,
  revocar: boolean,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_revocar_dispositivo',
    {
      p_admin_clave: session.adminClave,
      p_equipo_id: equipoId,
      p_revocar: revocar,
    },
    15_000,
  );
}

export async function adminGuardarFestivos(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  numEmpleadoDestino: string,
  fechasEs: string[],
  descripcion: string,
): Promise<number> {
  const res = await llamarRpc<{ok: boolean; guardados: number}>(
    cfg,
    'ace_admin_guardar_festivos',
    {
      p_admin_clave: session.adminClave,
      p_num_empleado: numEmpleadoDestino,
      p_fechas: fechasEs,
      p_descripcion: descripcion,
    },
    20_000,
  );
  return Number(res?.guardados ?? 0);
}

export async function adminEliminarFestivo(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  numEmpleadoDestino: string,
  fechaEs: string,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_eliminar_festivo',
    {
      p_admin_clave: session.adminClave,
      p_num_empleado: numEmpleadoDestino,
      p_fecha: fechaEs,
    },
    15_000,
  );
}

export async function adminGuardarReglas(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  regla: import('./types').ReglaEmpresaNube,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_guardar_reglas',
    {
      p_admin_clave: session.adminClave,
      p_empresa: regla.empresa,
      p_auto_activo: regla.auto_marcaje_activo,
      p_tolerancia_min: regla.auto_marcaje_tolerancia_min,
      p_dias: regla.auto_marcaje_dias,
      p_pausa_computa: regla.pausa_computa,
      p_margen_fh_min: regla.fuera_horario_margen_min,
      p_zona_horaria: regla.zona_horaria,
    },
    15_000,
  );
}

export async function adminProcesarMarcajesAutomaticos(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  empresaFiltro?: string,
): Promise<{
  total: number;
  generados: Array<{
    num_empleado: string;
    nombre: string;
    tipo: string;
    fecha: string;
    hora: string;
  }>;
}> {
  const res = await llamarRpc<{
    ok: boolean;
    total: number;
    generados: Array<{
      num_empleado: string;
      nombre: string;
      tipo: string;
      fecha: string;
      hora: string;
    }>;
  }>(
    cfg,
    'ace_procesar_marcajes_automaticos_nube',
    {
      p_admin_clave: session.adminClave,
      p_empresa_filtro: empresaFiltro || null,
    },
    30_000,
  );
  return {
    total: Number(res?.total ?? 0),
    generados: Array.isArray(res?.generados) ? res.generados : [],
  };
}

export async function adminGuardarConcepto(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  concepto: {
    id?: string;
    empresa: string;
    codigo: string;
    nombre: string;
    computo: import('./types').ComputoPermiso;
    requiere_aprobacion: boolean;
    requiere_justificante: boolean;
    activo: boolean;
  },
): Promise<import('./types').ConceptoPermisoNube | null> {
  const res = await llamarRpc<{ok: boolean; concepto?: Record<string, unknown>}>(
    cfg,
    'ace_admin_guardar_concepto',
    {
      p_admin_clave: session.adminClave,
      p_concepto: concepto,
    },
    15_000,
  );
  return res?.concepto ? normalizarConceptoPermiso(res.concepto) : null;
}

export async function adminEliminarConcepto(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  conceptoId: string,
): Promise<void> {
  await llamarRpc(
    cfg,
    'ace_admin_eliminar_concepto',
    {
      p_admin_clave: session.adminClave,
      p_id: conceptoId,
    },
    15_000,
  );
}

export async function adminGuardarPermiso(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  permiso: {
    id?: string;
    num_empleado: string;
    concepto_id: string;
    fecha: string;
    hora_inicio: string;
    hora_fin: string;
    motivo: string;
    justificante: string;
    origen: import('./types').OrigenPermiso;
    estado: import('./types').EstadoPermiso;
    reg_inicio_uuid?: string;
    reg_fin_uuid?: string;
  },
): Promise<import('./types').PermisoNube | null> {
  const res = await llamarRpc<{ok: boolean; permiso?: Record<string, unknown>}>(
    cfg,
    'ace_admin_guardar_permiso',
    {
      p_admin_clave: session.adminClave,
      p_permiso: permiso,
    },
    15_000,
  );
  return res?.permiso ? normalizarPermiso(res.permiso) : null;
}

export async function adminResolverPermiso(
  cfg: CloudConfig,
  session: import('./types').AdminSession,
  params: {
    id: string;
    estado: import('./types').EstadoPermiso;
    concepto_id?: string | null;
    justificante?: string | null;
  },
): Promise<import('./types').PermisoNube | null> {
  const res = await llamarRpc<{ok: boolean; permiso?: Record<string, unknown>}>(
    cfg,
    'ace_admin_resolver_permiso',
    {
      p_admin_clave: session.adminClave,
      p_id: params.id,
      p_estado: params.estado,
      p_concepto_id: params.concepto_id ?? null,
      p_justificante: params.justificante ?? null,
    },
    15_000,
  );
  return res?.permiso ? normalizarPermiso(res.permiso) : null;
}

