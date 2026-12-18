import {generarIdentidad} from './crypto';
import type {
  CloudConfig,
  CorreccionV3,
  DispositivoNube,
  Empleado,
  Empresa,
  IdentidadDispositivo,
  ModoEmpleadoConfig,
  RegistroV3,
  SyncCursors,
} from './types';

const KEYS = {
  IDENTIDAD: 'ace_movil_identidad_v3',
  CLOUD_CFG: 'ace_movil_cloud_cfg_v1',
  MODO_EMPLEADO: 'ace_movil_modo_empleado_v1',
  EMPRESAS: 'ace_movil_empresas_v1',
  EMPLEADOS: 'ace_movil_empleados_v1',
  REGISTROS: 'ace_movil_registros_v3',
  CORRECCIONES: 'ace_movil_correcciones_v3',
  DISPOSITIVOS: 'ace_movil_dispositivos_v3',
  APROBADOS: 'ace_movil_aprobados_v3',
  CURSORS: 'ace_movil_sync_cursors_v3',
  FESTIVOS: 'ace_movil_festivos_v4',
  REGLAS: 'ace_movil_reglas_v4',
  CONCEPTOS_PERMISO: 'ace_movil_conceptos_permiso_v4',
  PERMISOS: 'ace_movil_permisos_v4',
  LICENCIA: 'ace_movil_licencia_v4',
} as const;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  localStorage.setItem(key, JSON.stringify(value));
}

export function cargarOCrearIdentidad(): IdentidadDispositivo {
  const existing = readJson<IdentidadDispositivo | null>(KEYS.IDENTIDAD, null);
  if (
    existing &&
    typeof existing.equipo_id === 'string' &&
    existing.clave_privada_hex?.length === 64 &&
    existing.clave_publica_hex?.length === 64
  ) {
    return existing;
  }
  const nueva = generarIdentidad();
  writeJson(KEYS.IDENTIDAD, nueva);
  return nueva;
}

export function cargarCloudConfig(): CloudConfig {
  return readJson<CloudConfig>(KEYS.CLOUD_CFG, {
    supabaseUrl: '',
    supabaseAnonKey: '',
    claveId: '',
    secreto: '',
    empresaActiva: '001',
    pausaComputaComoTrabajo: false,
    fueraHorarioMargenMin: 15,
  });
}

export function guardarCloudConfig(cfg: CloudConfig): void {
  writeJson(KEYS.CLOUD_CFG, cfg);
}

export function cargarModoEmpleado(): ModoEmpleadoConfig {
  const raw = readJson<Partial<ModoEmpleadoConfig>>(KEYS.MODO_EMPLEADO, {});
  return {
    activo: Boolean(raw.activo && raw.pinHash),
    pinHash: typeof raw.pinHash === 'string' ? raw.pinHash : '',
    empleadoFijo: typeof raw.empleadoFijo === 'string' ? raw.empleadoFijo : '',
    intentosFallidos: typeof raw.intentosFallidos === 'number' ? raw.intentosFallidos : 0,
    bloqueadoHastaMs: typeof raw.bloqueadoHastaMs === 'number' ? raw.bloqueadoHastaMs : 0,
  };
}

export function guardarModoEmpleado(cfg: ModoEmpleadoConfig): void {
  writeJson(KEYS.MODO_EMPLEADO, cfg);
}

export function cargarEmpresas(): Empresa[] {
  return readJson<Empresa[]>(KEYS.EMPRESAS, []);
}

export function guardarEmpresas(empresas: Empresa[]): void {
  writeJson(KEYS.EMPRESAS, empresas);
}

export function cargarEmpleados(): Record<string, Empleado> {
  return readJson<Record<string, Empleado>>(KEYS.EMPLEADOS, {});
}

export function guardarEmpleados(empleados: Record<string, Empleado>): void {
  writeJson(KEYS.EMPLEADOS, empleados);
}

export function cargarRegistros(): RegistroV3[] {
  return readJson<RegistroV3[]>(KEYS.REGISTROS, []);
}

export function guardarRegistros(registros: RegistroV3[]): void {
  writeJson(KEYS.REGISTROS, registros);
}

export function cargarCorrecciones(): CorreccionV3[] {
  return readJson<CorreccionV3[]>(KEYS.CORRECCIONES, []);
}

export function guardarCorrecciones(correcciones: CorreccionV3[]): void {
  writeJson(KEYS.CORRECCIONES, correcciones);
}

export function cargarDispositivos(): DispositivoNube[] {
  return readJson<DispositivoNube[]>(KEYS.DISPOSITIVOS, []);
}

export function guardarDispositivos(dispositivos: DispositivoNube[]): void {
  writeJson(KEYS.DISPOSITIVOS, dispositivos);
}

export function cargarAprobados(): string[] {
  return readJson<string[]>(KEYS.APROBADOS, []);
}

export function guardarAprobados(aprobados: string[]): void {
  writeJson(KEYS.APROBADOS, aprobados);
}

export function cargarSyncCursors(): SyncCursors {
  return readJson<SyncCursors>(KEYS.CURSORS, {
    subidoSeqRegistros: 0,
    desdeIdRegistros: 0,
    desdeIdCorrecciones: 0,
    ultimoSyncUtc: '',
  });
}

export function guardarSyncCursors(cursors: SyncCursors): void {
  writeJson(KEYS.CURSORS, cursors);
}

export function cargarFestivos(): import('./types').FestivoNube[] {
  return readJson<import('./types').FestivoNube[]>(KEYS.FESTIVOS, []);
}

export function guardarFestivos(festivos: import('./types').FestivoNube[]): void {
  writeJson(KEYS.FESTIVOS, festivos);
}

export function cargarReglasEmpresa(): import('./types').ReglaEmpresaNube[] {
  return readJson<import('./types').ReglaEmpresaNube[]>(KEYS.REGLAS, []);
}

export function guardarReglasEmpresa(reglas: import('./types').ReglaEmpresaNube[]): void {
  writeJson(KEYS.REGLAS, reglas);
}

export function cargarConceptosPermiso(): import('./types').ConceptoPermisoNube[] {
  return readJson<import('./types').ConceptoPermisoNube[]>(KEYS.CONCEPTOS_PERMISO, []);
}

export function guardarConceptosPermiso(conceptos: import('./types').ConceptoPermisoNube[]): void {
  writeJson(KEYS.CONCEPTOS_PERMISO, conceptos);
}

export function cargarPermisos(): import('./types').PermisoNube[] {
  return readJson<import('./types').PermisoNube[]>(KEYS.PERMISOS, []);
}

export function guardarPermisos(permisos: import('./types').PermisoNube[]): void {
  writeJson(KEYS.PERMISOS, permisos);
}

export function mergePermisos(
  locales: import('./types').PermisoNube[],
  remotos: import('./types').PermisoNube[],
): import('./types').PermisoNube[] {
  const byId = new Map<string, import('./types').PermisoNube>();
  const idByStartUuid = new Map<string, string>();

  for (const p of remotos) {
    const clean: import('./types').PermisoNube = {...p, subido: true, pendienteAccion: undefined};
    byId.set(clean.id, clean);
    if (clean.reg_inicio_uuid) {
      idByStartUuid.set(clean.reg_inicio_uuid, clean.id);
    }
  }

  for (const p of locales) {
    if (!p.pendienteAccion && p.subido !== false) {
      continue;
    }
    const existingByStart = p.reg_inicio_uuid ? idByStartUuid.get(p.reg_inicio_uuid) : undefined;
    const targetId = existingByStart ?? p.id;
    const prevRemote = byId.get(targetId);

    if (!prevRemote) {
      byId.set(targetId, p);
      if (p.reg_inicio_uuid) idByStartUuid.set(p.reg_inicio_uuid, targetId);
    } else if (p.pendienteAccion === 'FINALIZAR' && !prevRemote.hora_fin && p.hora_fin) {
      byId.set(targetId, {
        ...prevRemote,
        hora_fin: p.hora_fin,
        reg_fin_uuid: p.reg_fin_uuid || prevRemote.reg_fin_uuid,
        justificante: p.justificante || prevRemote.justificante,
        subido: false,
        pendienteAccion: 'FINALIZAR',
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const da = a.fecha.split('/').reverse().join('-') + ' ' + (a.hora_inicio || '');
    const db = b.fecha.split('/').reverse().join('-') + ' ' + (b.hora_inicio || '');
    return db.localeCompare(da);
  });
}

export function mergeRegistros(locales: RegistroV3[], remotos: RegistroV3[]): RegistroV3[] {
  const byUuid = new Map<string, RegistroV3>();
  const uuidById = new Map<number, string>();

  for (const r of locales) {
    byUuid.set(r.evento_uuid, r);
    if (r.id != null) uuidById.set(r.id, r.evento_uuid);
  }
  for (const r of remotos) {
    const existingUuidById = r.id != null ? uuidById.get(r.id) : undefined;
    const prev = byUuid.get(r.evento_uuid) ?? (existingUuidById ? byUuid.get(existingUuidById) : undefined);

    if (!prev) {
      byUuid.set(r.evento_uuid, {...r, subido: true});
      if (r.id != null) uuidById.set(r.id, r.evento_uuid);
    } else {
      // Prefer real v3 UUID over synthetic legacy-r-<id>
      const keepKey = prev.evento_uuid.startsWith('legacy-r-') && !r.evento_uuid.startsWith('legacy-r-')
        ? r.evento_uuid
        : prev.evento_uuid;
      if (keepKey !== prev.evento_uuid) {
        byUuid.delete(prev.evento_uuid);
      }
      const merged: RegistroV3 = {
        ...prev,
        ...(r.evento_uuid.startsWith('legacy-r-') ? {} : {
          evento_uuid: r.evento_uuid,
          equipo_id: r.equipo_id || prev.equipo_id,
          seq: r.seq || prev.seq,
          firma: r.firma || prev.firma,
        }),
        id: r.id ?? prev.id,
        recibido_utc: r.recibido_utc ?? prev.recibido_utc,
        subido: true,
      };
      byUuid.set(keepKey, merged);
      if (merged.id != null) uuidById.set(merged.id, keepKey);
    }
  }
  return Array.from(byUuid.values()).sort((a, b) => {
    const ta = Date.parse(a.timestamp_utc) || 0;
    const tb = Date.parse(b.timestamp_utc) || 0;
    if (ta !== tb) return ta - tb;
    if ((a.id ?? 0) !== (b.id ?? 0)) return (a.id ?? 0) - (b.id ?? 0);
    return (a.seq ?? 0) - (b.seq ?? 0);
  });
}

export function mergeCorrecciones(
  locales: CorreccionV3[],
  remotas: CorreccionV3[],
): CorreccionV3[] {
  const byKey = new Map<string, CorreccionV3>();
  const keyById = new Map<number, string>();
  const keyOf = (c: CorreccionV3) => c.evento_uuid || `id:${c.id ?? c.hash_evento}`;

  for (const c of locales) {
    const k = keyOf(c);
    byKey.set(k, c);
    if (c.id != null) keyById.set(c.id, k);
  }
  for (const c of remotas) {
    const existingById = c.id != null ? keyById.get(c.id) : undefined;
    const k = keyOf(c);
    if (existingById && existingById !== k) {
      // Keep v3 entry (with evento_uuid) over id-only legacy entry
      if (c.evento_uuid) {
        byKey.delete(existingById);
        byKey.set(k, c);
        if (c.id != null) keyById.set(c.id, k);
      }
      continue;
    }
    byKey.set(k, c);
    if (c.id != null) keyById.set(c.id, k);
  }
  return Array.from(byKey.values()).sort((a, b) => {
    const ta = Date.parse(a.timestamp_utc) || 0;
    const tb = Date.parse(b.timestamp_utc) || 0;
    if (ta !== tb) return ta - tb;
    return (a.id ?? 0) - (b.id ?? 0);
  });
}

export function cargarLicenciaActual(): import('./types').LicenciaEmpresa | null {
  return readJson<import('./types').LicenciaEmpresa | null>(KEYS.LICENCIA, null);
}

export function guardarLicenciaActual(lic: import('./types').LicenciaEmpresa | null): void {
  if (!lic) {
    localStorage.removeItem(KEYS.LICENCIA);
    return;
  }
  writeJson(KEYS.LICENCIA, lic);
}

