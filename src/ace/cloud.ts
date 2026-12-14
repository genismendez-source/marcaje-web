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
    return host === SUPABASE_HOST_FIJO || host.endsWith('.supabase.co');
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
  const info =
    (await llamarRpc<{dispositivos?: DispositivoNube[]; aprobados?: string[]} | null>(
      cfg,
      'ace_v3_listar_dispositivos',
      {},
      20_000,
    )) || {};
  return {
    dispositivos: Array.isArray(info.dispositivos) ? info.dispositivos : [],
    aprobados: Array.isArray(info.aprobados) ? info.aprobados : [],
  };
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
