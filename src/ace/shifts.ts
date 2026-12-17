import {
  AUTOR_AUTO,
  ESTADO_TRAS,
  MAX_HORAS_JORNADA_ABIERTA,
  SEP_EMPRESA,
  TIPOS_VALIDOS,
  TRANSICIONES,
  type ComputoPermiso,
  type CorreccionV3,
  type Empleado,
  type EstadoEmpleado,
  type EventoEfectivo,
  type FilaJornada,
  type PermisoDetalleDia,
  type PermisoNube,
  type RegistroV3,
  type ResumenMensual,
  type TipoRegistro,
} from './types';

export function etiquetaComputoPermiso(c: ComputoPermiso): string {
  if (c === 'TRABAJO_EFECTIVO') return 'Trabajo efectivo';
  if (c === 'DESCONTAR') return 'A descontar';
  return 'Retribuido';
}

export function separarClaveEmpleado(clave: string, empresaBase = '001'): [string, string] {
  const c = String(clave || '');
  const idx = c.indexOf(SEP_EMPRESA);
  if (idx !== -1) {
    return [c.slice(0, idx), c.slice(idx + 1)];
  }
  return [empresaBase, c];
}

export function claveEmpleado(codEmpresa: string, numLocal: string): string {
  const n = (numLocal || '').trim();
  const c = (codEmpresa || '').trim();
  if (!n || !c) return '';
  return `${c}${SEP_EMPRESA}${n}`;
}

export function parseFechaHoraEs(fecha: string, hora: string): Date | null {
  const fm = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((fecha || '').trim());
  const hm = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec((hora || '').trim());
  if (!fm || !hm) return null;
  const d = new Date(
    Number(fm[3]),
    Number(fm[2]) - 1,
    Number(fm[1]),
    Number(hm[1]),
    Number(hm[2]),
    Number(hm[3] ?? '0'),
  );
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

export function dateKeyFromDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function fechaEsFromDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-');
  return `${d}/${m}/${y}`;
}

export function fmtHm(segundos: number): string {
  const s = Math.max(0, Math.floor(segundos));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m`;
}

export function esTipoRegistro(v: string): v is TipoRegistro {
  return (TIPOS_VALIDOS as readonly string[]).includes(v);
}

function parseTimestampUtcMs(raw?: string): number {
  const s = (raw || '').trim();
  if (!s) return Number.NaN;
  // Normalize PostgreSQL space separator and short offsets (+00 -> +00:00)
  let iso = s.includes(' ') && !s.includes('T') ? s.replace(' ', 'T') : s;
  if (/[+-]\d{2}$/.test(iso)) {
    iso = `${iso}:00`;
  } else if (!/(Z|[+-]\d{2}:\d{2})$/i.test(iso)) {
    // Naive UTC string must not be parsed as local time
    iso = `${iso}Z`;
  }
  return Date.parse(iso);
}

/**
 * Mirrors hora20_12_gem4.cargar_eventos_efectivos:
 * Combines registros + correcciones (ALTA, MODIFICAR, ANULAR) by id AND evento_uuid/ref_uuid.
 */
export function cargarEventosEfectivos(
  registros: RegistroV3[],
  correcciones: CorreccionV3[],
  numFiltro?: string,
): {eventos: EventoEfectivo[]; infoCorr: Set<string>} {
  const origFiltrados = numFiltro
    ? registros.filter((r) => r.num_empleado === numFiltro)
    : registros;
  const corrFiltradas = numFiltro
    ? correcciones.filter((c) => c.num_empleado === numFiltro)
    : correcciones;

  const anuladosIds = new Set<number>();
  const anuladosUuids = new Set<string>();
  const corrAnuladasIds = new Set<number>();
  const corrAnuladasUuids = new Set<string>();

  for (const c of corrFiltradas) {
    const refUuid = (c.ref_uuid || '').trim();
    if (c.accion === 'ANULAR' || c.accion === 'MODIFICAR') {
      if (refUuid) {
        // v3 correction: match exclusively by ref_uuid so a PC's local SQLite registro_id
        // cannot collide with an unrelated Supabase registros.id
        anuladosUuids.add(refUuid);
      } else if (c.registro_id != null) {
        anuladosIds.add(c.registro_id);
      }
    }
    if (c.accion === 'ANULAR') {
      if (refUuid) {
        corrAnuladasUuids.add(refUuid);
      } else if (c.correccion_ref != null) {
        corrAnuladasIds.add(c.correccion_ref);
      }
    }
  }

  // Only the latest non-annulled MODIFICAR per original record applies
  const ultimaModPorRef = new Map<string, string>();
  corrFiltradas.forEach((c, idx) => {
    const cKey = c.evento_uuid || `id:${c.id ?? idx}`;
    const anulada =
      (c.id != null && corrAnuladasIds.has(c.id)) ||
      (c.evento_uuid != null && corrAnuladasUuids.has(c.evento_uuid));
    if (c.accion === 'MODIFICAR' && !anulada) {
      const refKey = (c.ref_uuid || '').trim() || (c.registro_id != null ? `id:${c.registro_id}` : '');
      if (refKey) ultimaModPorRef.set(refKey, cKey);
    }
  });

  const eventos: EventoEfectivo[] = [];
  const infoCorr = new Set<string>();
  const ultimos = new Map<string, {nombre: string; dep: string; jornada: string; horario: string}>();

  origFiltrados.forEach((r, idx) => {
    ultimos.set(r.num_empleado, {
      nombre: r.nombre_apellidos,
      dep: r.departamento,
      jornada: r.tipo_jornada,
      horario: r.horario,
    });
    const dt = parseFechaHoraEs(r.fecha, r.hora);
    const tipoNorm = String(r.tipo_registro || '').trim();
    if (!dt || !esTipoRegistro(tipoNorm)) return;

    const anulado =
      (r.id != null && anuladosIds.has(r.id)) ||
      (r.evento_uuid && anuladosUuids.has(r.evento_uuid));
    if (anulado) {
      infoCorr.add(`${r.num_empleado}|${r.fecha}`);
      return;
    }

    const parsedUtc = parseTimestampUtcMs(r.timestamp_utc);
    const tsMs = Number.isFinite(parsedUtc) ? parsedUtc : dt.getTime();
    eventos.push({
      id: r.id != null ? String(r.id) : `L${r.seq}`,
      evento_uuid: r.evento_uuid,
      orden: [0, r.id ?? r.seq ?? idx],
      dt,
      tsMs,
      tipo: tipoNorm,
      num: r.num_empleado,
      nombre: r.nombre_apellidos,
      dep: r.departamento,
      jornada: r.tipo_jornada,
      horario: r.horario,
      corr: false,
      conforme: true,
      auto: false,
      origen: r.origen || 'FICHAJE',
      equipo_id: r.equipo_id,
      seq: r.seq,
      hash_evento: r.hash_evento,
      subido: r.subido,
    });
  });

  corrFiltradas.forEach((c, idx) => {
    if (c.accion !== 'ALTA' && c.accion !== 'MODIFICAR') return;
    const anulada =
      (c.id != null && corrAnuladasIds.has(c.id)) ||
      (c.evento_uuid != null && corrAnuladasUuids.has(c.evento_uuid));
    if (anulada) return;

    const cKey = c.evento_uuid || `id:${c.id ?? idx}`;
    if (c.accion === 'MODIFICAR') {
      const refKey = (c.ref_uuid || '').trim() || (c.registro_id != null ? `id:${c.registro_id}` : '');
      if (refKey && ultimaModPorRef.get(refKey) !== cKey) return;
    }

    const dt = parseFechaHoraEs(c.fecha, c.hora);
    const tipoNorm = String(c.tipo_registro || '').trim();
    if (!dt || !esTipoRegistro(tipoNorm)) return;

    const meta = ultimos.get(c.num_empleado) ?? {
      nombre: c.nombre_apellidos,
      dep: '',
      jornada: 'Normal',
      horario: '',
    };

    const parsedMom = parseTimestampUtcMs(c.momento_utc);
    const tsMs = Number.isFinite(parsedMom) ? parsedMom : dt.getTime();

    eventos.push({
      id: `C${c.id ?? idx + 1}`,
      evento_uuid: c.evento_uuid,
      orden: [1, c.id ?? idx],
      dt,
      tsMs,
      tipo: tipoNorm,
      num: c.num_empleado,
      nombre: c.nombre_apellidos || meta.nombre,
      dep: meta.dep,
      jornada: meta.jornada,
      horario: meta.horario,
      corr: true,
      conforme: Boolean(c.conforme_trabajador),
      auto: c.autor === AUTOR_AUTO,
      origen: 'CORRECCION',
      equipo_id: c.equipo_id,
      seq: c.seq,
      hash_evento: c.hash_evento,
      subido: true,
    });
  });

  eventos.sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    if (a.orden[0] !== b.orden[0]) return a.orden[0] - b.orden[0];
    return a.orden[1] - b.orden[1];
  });

  return {eventos, infoCorr};
}

interface GrupoJornada {
  dateKey: string;
  fechaDate: Date;
  eventos: EventoEfectivo[];
  anom: Set<string>;
}

export function agruparJornadas(
  eventosEmp: EventoEfectivo[],
  maxHoras = MAX_HORAS_JORNADA_ABIERTA,
): GrupoJornada[] {
  const grupos: GrupoJornada[] = [];
  const porFecha = new Map<string, GrupoJornada>();
  let estado: 'FUERA' | 'DENTRO' | 'PAUSA' = 'FUERA';
  let clave = '';
  let prevTs: number | null = null;

  for (const ev of eventosEmp) {
    if (estado !== 'FUERA' && prevTs !== null && (ev.tsMs - prevTs) / 1000 > maxHoras * 3600) {
      porFecha.get(clave)?.anom.add('Jornada sin cerrar');
      estado = 'FUERA';
    }
    const dKey = dateKeyFromDate(ev.dt);
    if (estado === 'FUERA') {
      clave = dKey;
      if (!porFecha.has(clave)) {
        const g: GrupoJornada = {
          dateKey: clave,
          fechaDate: new Date(ev.dt.getFullYear(), ev.dt.getMonth(), ev.dt.getDate()),
          eventos: [],
          anom: new Set(),
        };
        porFecha.set(clave, g);
        grupos.push(g);
      }
    }
    const g = porFecha.get(clave)!;
    g.eventos.push(ev);
    if (TRANSICIONES[estado].includes(ev.tipo)) {
      estado = ESTADO_TRAS[ev.tipo];
    } else {
      g.anom.add('Secuencia anómala');
    }
    prevTs = ev.tsMs;
  }

  grupos.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  return grupos;
}

export function calcularTrabajo(
  evs: EventoEfectivo[],
  ahoraMs: number,
  pausaComputa: boolean,
  maxHoras = MAX_HORAS_JORNADA_ABIERTA,
): {trabajo_s: number; pausa_s: number; abierta: boolean; en_curso: boolean} {
  let workStart: number | null = null;
  let pauseStart: number | null = null;
  let trabajo = 0;
  let pausa = 0;
  let estado: 'FUERA' | 'DENTRO' | 'PAUSA' = 'FUERA';

  for (const ev of evs) {
    const t = ev.tipo;
    const ts = ev.tsMs;
    if (t === 'ENTRADA' && estado === 'FUERA') {
      workStart = ts;
      estado = 'DENTRO';
    } else if (t === 'INICIO PAUSA' && estado === 'DENTRO') {
      if (workStart !== null) trabajo += (ts - workStart) / 1000;
      workStart = null;
      pauseStart = ts;
      estado = 'PAUSA';
    } else if (t === 'FIN PAUSA' && estado === 'PAUSA') {
      if (pauseStart !== null) pausa += (ts - pauseStart) / 1000;
      pauseStart = null;
      workStart = ts;
      estado = 'DENTRO';
    } else if (t === 'SALIDA') {
      if (estado === 'DENTRO') {
        if (workStart !== null) trabajo += (ts - workStart) / 1000;
        workStart = null;
        estado = 'FUERA';
      } else if (estado === 'PAUSA') {
        if (pauseStart !== null) pausa += (ts - pauseStart) / 1000;
        pauseStart = null;
        estado = 'FUERA';
      }
    }
  }

  const abierta = estado !== 'FUERA';
  let en_curso = false;
  if (abierta && evs.length > 0) {
    const ultimo = evs[evs.length - 1];
    if ((ahoraMs - ultimo.tsMs) / 1000 <= maxHoras * 3600) {
      en_curso = true;
      if (estado === 'DENTRO' && workStart !== null) {
        trabajo += (ahoraMs - workStart) / 1000;
      } else if (estado === 'PAUSA' && pauseStart !== null) {
        pausa += (ahoraMs - pauseStart) / 1000;
      }
    }
  }
  if (pausaComputa) {
    trabajo += pausa;
  }

  return {
    trabajo_s: Math.max(0, trabajo),
    pausa_s: Math.max(0, pausa),
    abierta,
    en_curso,
  };
}

function matchPermisoDePausa(
  iniEv: EventoEfectivo,
  permisosEmp: PermisoNube[],
): PermisoNube | null {
  if (permisosEmp.length === 0) return null;
  if (iniEv.evento_uuid) {
    const porUuid = permisosEmp.find((p) => p.reg_inicio_uuid === iniEv.evento_uuid);
    if (porUuid) return porUuid;
  }
  const fechaEv = fechaEsFromDateKey(dateKeyFromDate(iniEv.dt));
  for (const p of permisosEmp) {
    if (p.fecha !== fechaEv) continue;
    if (p.reg_inicio_uuid && iniEv.evento_uuid && p.reg_inicio_uuid !== iniEv.evento_uuid) continue;
    const dtIni = parseFechaHoraEs(p.fecha, p.hora_inicio);
    if (!dtIni) continue;
    if (Math.abs(dtIni.getTime() - iniEv.dt.getTime()) <= 180_000) {
      return p;
    }
  }
  return null;
}

function esEventoDePermiso(ev: EventoEfectivo, permisosEmp: PermisoNube[]): boolean {
  if (ev.origen === 'PERMISO_SALIDA' || ev.origen === 'PERMISO_REGRESO') return true;
  if (ev.evento_uuid && permisosEmp.some((p) => p.reg_inicio_uuid === ev.evento_uuid || p.reg_fin_uuid === ev.evento_uuid)) {
    return true;
  }
  return Boolean(ev.tipo === 'INICIO PAUSA' && matchPermisoDePausa(ev, permisosEmp));
}

export function estadoEmpleado(
  registros: RegistroV3[],
  correcciones: CorreccionV3[],
  numEmpleado: string,
  ahoraMs = Date.now(),
  permisos: PermisoNube[] = [],
): {
  estado: EstadoEmpleado;
  ultimo: EventoEfectivo | null;
  pausaCompletada: boolean;
  permisoActivo: PermisoNube | null;
} {
  const {eventos} = cargarEventosEfectivos(registros, correcciones, numEmpleado);
  if (eventos.length === 0) {
    return {estado: 'FUERA', ultimo: null, pausaCompletada: false, permisoActivo: null};
  }
  const permisosEmp = permisos.filter((p) => p.num_empleado === numEmpleado);
  const ultimo = eventos[eventos.length - 1];
  const est = ESTADO_TRAS[ultimo.tipo];
  if (est !== 'FUERA' && (ahoraMs - ultimo.tsMs) / 3_600_000 > MAX_HORAS_JORNADA_ABIERTA) {
    return {estado: 'CADUCADA', ultimo, pausaCompletada: false, permisoActivo: null};
  }

  let pausaCompletada = false;
  if (est === 'DENTRO') {
    const grupos = agruparJornadas(eventos);
    const actual = grupos[grupos.length - 1]?.eventos ?? [];
    const tieneIni = actual.some(
      (e) => e.tipo === 'INICIO PAUSA' && !esEventoDePermiso(e, permisosEmp),
    );
    const tieneFin = actual.some(
      (e) => e.tipo === 'FIN PAUSA' && !esEventoDePermiso(e, permisosEmp),
    );
    pausaCompletada = tieneIni && tieneFin;
  }

  let permisoActivo: PermisoNube | null = null;
  if (est === 'PAUSA') {
    permisoActivo =
      matchPermisoDePausa(ultimo, permisosEmp) ||
      (ultimo.origen === 'PERMISO_SALIDA'
        ? permisosEmp.find((p) => !p.hora_fin && p.fecha === fechaEsFromDateKey(dateKeyFromDate(ultimo.dt))) ?? null
        : null);
  }

  return {estado: est, ultimo, pausaCompletada, permisoActivo};
}

function formatHmWithOffset(ev: EventoEfectivo, baseDate: Date): string {
  const hh = String(ev.dt.getHours()).padStart(2, '0');
  const mm = String(ev.dt.getMinutes()).padStart(2, '0');
  const evMidnight = new Date(ev.dt.getFullYear(), ev.dt.getMonth(), ev.dt.getDate()).getTime();
  const baseMidnight = baseDate.getTime();
  const dias = Math.round((evMidnight - baseMidnight) / 86_400_000);
  return dias > 0 ? `${hh}:${mm} (+${dias}d)` : `${hh}:${mm}`;
}

function calcularTrabajoConPermisos(
  evs: EventoEfectivo[],
  ahoraMs: number,
  pausaComputa: boolean,
  permisosEmp: PermisoNube[],
  fechaEs: string,
  maxHoras = MAX_HORAS_JORNADA_ABIERTA,
): {
  trabajo_base_s: number;
  pausa_s: number;
  permiso_efectivo_s: number;
  permiso_retribuido_s: number;
  permiso_descontar_s: number;
  permiso_pendiente_s: number;
  permisosDetalle: PermisoDetalleDia[];
  ordinariosIni: EventoEfectivo[];
  ordinariosFin: EventoEfectivo[];
  abierta: boolean;
  en_curso: boolean;
} {
  let workStart: number | null = null;
  let pauseStart: number | null = null;
  let pauseIniEv: EventoEfectivo | null = null;
  let pausePermiso: PermisoNube | null = null;

  let trabajoBase = 0;
  let pausaOrd = 0;
  let permisoEfectivo = 0;
  let permisoRetribuido = 0;
  let permisoDescontar = 0;
  let permisoPendiente = 0;
  let estado: 'FUERA' | 'DENTRO' | 'PAUSA' = 'FUERA';

  const permisosDetalle: PermisoDetalleDia[] = [];
  const consumidos = new Set<string>();
  const ordinariosIni: EventoEfectivo[] = [];
  const ordinariosFin: EventoEfectivo[] = [];

  const acumularPermisoIntervalo = (
    dur_s: number,
    iniEv: EventoEfectivo,
    finEv: EventoEfectivo | null,
    perm: PermisoNube | null,
  ) => {
    const dur = Math.max(0, dur_s);
    const hIni = iniEv.dt.toTimeString().slice(0, 8);
    const hFin = finEv ? finEv.dt.toTimeString().slice(0, 8) : perm?.hora_fin || '';
    if (perm) {
      consumidos.add(perm.id);
      if (perm.estado === 'RECHAZADO') {
        permisoDescontar += dur;
      } else if (perm.estado === 'PENDIENTE') {
        permisoPendiente += dur;
      } else if (perm.computo === 'TRABAJO_EFECTIVO') {
        permisoEfectivo += dur;
      } else if (perm.computo === 'PERMISO_RETRIBUIDO') {
        permisoRetribuido += dur;
      } else {
        permisoDescontar += dur;
      }
      permisosDetalle.push({
        id: perm.id,
        concepto_nombre: perm.concepto_nombre,
        computo: perm.computo,
        estado: perm.estado,
        hora_inicio: perm.hora_inicio || hIni,
        hora_fin: hFin,
        duracion_s: dur,
        origen: perm.origen,
        motivo: perm.motivo,
      });
    } else {
      permisoPendiente += dur;
      permisosDetalle.push({
        id: iniEv.evento_uuid || iniEv.id,
        concepto_nombre: 'Salida autorizada',
        computo: 'PERMISO_RETRIBUIDO',
        estado: 'PENDIENTE',
        hora_inicio: hIni,
        hora_fin: hFin,
        duracion_s: dur,
        origen: 'EMPLEADO',
      });
    }
  };

  for (const ev of evs) {
    const t = ev.tipo;
    const ts = ev.tsMs;
    if (t === 'ENTRADA' && estado === 'FUERA') {
      workStart = ts;
      estado = 'DENTRO';
    } else if (t === 'INICIO PAUSA' && estado === 'DENTRO') {
      if (workStart !== null) trabajoBase += (ts - workStart) / 1000;
      workStart = null;
      pauseStart = ts;
      pauseIniEv = ev;
      pausePermiso = matchPermisoDePausa(ev, permisosEmp);
      if (!pausePermiso && ev.origen !== 'PERMISO_SALIDA') {
        ordinariosIni.push(ev);
      }
      estado = 'PAUSA';
    } else if (t === 'FIN PAUSA' && estado === 'PAUSA') {
      if (pauseStart !== null && pauseIniEv) {
        const dur = (ts - pauseStart) / 1000;
        if (pausePermiso || pauseIniEv.origen === 'PERMISO_SALIDA' || ev.origen === 'PERMISO_REGRESO') {
          acumularPermisoIntervalo(dur, pauseIniEv, ev, pausePermiso);
        } else {
          pausaOrd += dur;
          ordinariosFin.push(ev);
        }
      }
      pauseStart = null;
      pauseIniEv = null;
      pausePermiso = null;
      workStart = ts;
      estado = 'DENTRO';
    } else if (t === 'SALIDA') {
      if (estado === 'DENTRO') {
        if (workStart !== null) trabajoBase += (ts - workStart) / 1000;
        workStart = null;
        estado = 'FUERA';
      } else if (estado === 'PAUSA') {
        if (pauseStart !== null && pauseIniEv) {
          const dur = (ts - pauseStart) / 1000;
          if (pausePermiso || pauseIniEv.origen === 'PERMISO_SALIDA') {
            acumularPermisoIntervalo(dur, pauseIniEv, ev, pausePermiso);
          } else {
            pausaOrd += dur;
          }
        }
        pauseStart = null;
        pauseIniEv = null;
        pausePermiso = null;
        estado = 'FUERA';
      }
    }
  }

  const abierta = estado !== 'FUERA';
  let en_curso = false;
  if (abierta && evs.length > 0) {
    const ultimo = evs[evs.length - 1];
    if ((ahoraMs - ultimo.tsMs) / 1000 <= maxHoras * 3600) {
      en_curso = true;
      if (estado === 'DENTRO' && workStart !== null) {
        trabajoBase += (ahoraMs - workStart) / 1000;
      } else if (estado === 'PAUSA' && pauseStart !== null && pauseIniEv) {
        const dur = (ahoraMs - pauseStart) / 1000;
        if (pausePermiso || pauseIniEv.origen === 'PERMISO_SALIDA') {
          acumularPermisoIntervalo(dur, pauseIniEv, null, pausePermiso);
        } else {
          pausaOrd += dur;
        }
      }
    }
  }

  // Añadir permisos preautorizados / clasificados manualmente que no generaron INICIO/FIN PAUSA
  for (const p of permisosEmp) {
    if (p.fecha !== fechaEs || consumidos.has(p.id) || p.estado === 'RECHAZADO') continue;
    if (!p.hora_inicio || !p.hora_fin) continue;
    const iniDt = parseFechaHoraEs(p.fecha, p.hora_inicio);
    const finDt = parseFechaHoraEs(p.fecha, p.hora_fin);
    if (!iniDt || !finDt || finDt.getTime() <= iniDt.getTime()) continue;
    const dur = (finDt.getTime() - iniDt.getTime()) / 1000;
    if (p.estado === 'PENDIENTE') {
      permisoPendiente += dur;
    } else if (p.computo === 'TRABAJO_EFECTIVO') {
      permisoEfectivo += dur;
    } else if (p.computo === 'PERMISO_RETRIBUIDO') {
      permisoRetribuido += dur;
    } else {
      permisoDescontar += dur;
    }
    permisosDetalle.push({
      id: p.id,
      concepto_nombre: p.concepto_nombre,
      computo: p.computo,
      estado: p.estado,
      hora_inicio: p.hora_inicio,
      hora_fin: p.hora_fin,
      duracion_s: dur,
      origen: p.origen,
      motivo: p.motivo,
    });
  }

  return {
    trabajo_base_s: Math.max(0, trabajoBase),
    pausa_s: Math.max(0, pausaOrd),
    permiso_efectivo_s: Math.max(0, permisoEfectivo),
    permiso_retribuido_s: Math.max(0, permisoRetribuido),
    permiso_descontar_s: Math.max(0, permisoDescontar),
    permiso_pendiente_s: Math.max(0, permisoPendiente),
    permisosDetalle,
    ordinariosIni,
    ordinariosFin,
    abierta,
    en_curso,
  };
}

function resumirPermisosDetalle(detalles: PermisoDetalleDia[]): string {
  if (detalles.length === 0) return '';
  return detalles
    .map((d) => {
      const est =
        d.estado === 'PENDIENTE'
          ? ' · Pend.'
          : d.estado === 'RECHAZADO'
            ? ' · Rech.'
            : d.computo === 'DESCONTAR'
              ? ' · Desc.'
              : d.computo === 'TRABAJO_EFECTIVO'
                ? ' · Efect.'
                : ' · Retrib.';
      return `${d.concepto_nombre} (${fmtHm(d.duracion_s)}${est})`;
    })
    .join('; ');
}

export function construirFilas(params: {
  registros: RegistroV3[];
  correcciones: CorreccionV3[];
  empleados: Record<string, Empleado>;
  permisos?: PermisoNube[];
  desde?: string; // YYYY-MM-DD
  hasta?: string; // YYYY-MM-DD
  numFiltro?: string;
  pausaComputa?: boolean;
  ahoraMs?: number;
}): FilaJornada[] {
  const ahoraMs = params.ahoraMs ?? Date.now();
  const pausaComputa = Boolean(params.pausaComputa);
  const permisosLista = params.permisos ?? [];
  const {eventos, infoCorr} = cargarEventosEfectivos(
    params.registros,
    params.correcciones,
    params.numFiltro,
  );

  const porEmp = new Map<string, EventoEfectivo[]>();
  for (const ev of eventos) {
    if (!ev.num) continue;
    const arr = porEmp.get(ev.num);
    if (arr) arr.push(ev);
    else porEmp.set(ev.num, [ev]);
  }

  const permisosPorEmp = new Map<string, PermisoNube[]>();
  for (const p of permisosLista) {
    if (params.numFiltro && p.num_empleado !== params.numFiltro) continue;
    const arr = permisosPorEmp.get(p.num_empleado);
    if (arr) arr.push(p);
    else permisosPorEmp.set(p.num_empleado, [p]);
  }

  const filas: FilaJornada[] = [];
  const fechasCubiertas = new Set<string>();

  for (const [num, evs] of porEmp.entries()) {
    const horasRef = params.empleados[num]?.jornada_horas;
    const permisosEmp = permisosPorEmp.get(num) ?? [];
    for (const g of agruparJornadas(evs)) {
      if (params.desde && g.dateKey < params.desde) continue;
      if (params.hasta && g.dateKey > params.hasta) continue;

      fechasCubiertas.add(`${num}|${g.dateKey}`);
      const fechaEs = fechaEsFromDateKey(g.dateKey);
      const calc = calcularTrabajoConPermisos(
        g.eventos,
        ahoraMs,
        pausaComputa,
        permisosEmp,
        fechaEs,
      );
      const ent = g.eventos.filter((e) => e.tipo === 'ENTRADA');
      const sal = g.eventos.filter((e) => e.tipo === 'SALIDA');
      const ipa = calc.ordinariosIni;
      const fpa = calc.ordinariosFin;

      let sal_m = sal[0] ? formatHmWithOffset(sal[0], g.fechaDate) : '--:--';
      let sal_t = sal[1] ? formatHmWithOffset(sal[1], g.fechaDate) : '--:--';
      if (calc.en_curso) {
        if (ent.length === 1 && sal.length === 0) sal_m = 'Trabajando…';
        else if (ent.length >= 2 && sal.length === 1) sal_t = 'Trabajando…';
      }

      const incid = new Set<string>(g.anom);
      if (calc.abierta && !calc.en_curso) incid.add('Jornada sin cerrar');
      if (g.eventos.some((e) => e.corr && !e.auto) || infoCorr.has(`${num}|${fechaEs}`)) {
        incid.add('Corregido');
      }
      if (g.eventos.some((e) => e.auto)) incid.add('Marcaje automático');
      if (g.eventos.some((e) => e.corr && !e.auto && !e.conforme)) {
        incid.add('Sin conformidad trabajador');
      }
      if (calc.permiso_pendiente_s > 0 || calc.permisosDetalle.some((d) => d.estado === 'PENDIENTE')) {
        incid.add('Permiso pendiente');
      }

      const trabajoTotal =
        calc.trabajo_base_s +
        (pausaComputa ? calc.pausa_s : 0) +
        calc.permiso_efectivo_s;
      const computableTotal = trabajoTotal + calc.permiso_retribuido_s;
      const extra =
        typeof horasRef === 'number' && horasRef > 0
          ? Math.max(0, computableTotal - horasRef * 3600)
          : null;

      const primero = g.eventos[0];
      filas.push({
        dateKey: g.dateKey,
        fecha: fechaEs,
        num,
        nombre: primero.nombre,
        dep: primero.dep,
        jornada: primero.jornada,
        ent_m: ent[0] ? formatHmWithOffset(ent[0], g.fechaDate) : '--:--',
        sal_m,
        ini_p: ipa[0] ? formatHmWithOffset(ipa[0], g.fechaDate) : '--:--',
        fin_p: fpa[0] ? formatHmWithOffset(fpa[0], g.fechaDate) : '--:--',
        ent_t: ent[1] ? formatHmWithOffset(ent[1], g.fechaDate) : '--:--',
        sal_t,
        trabajo_s: trabajoTotal,
        pausa_s: calc.pausa_s,
        permiso_efectivo_s: calc.permiso_efectivo_s,
        permiso_retribuido_s: calc.permiso_retribuido_s,
        permiso_descontar_s: calc.permiso_descontar_s,
        permiso_pendiente_s: calc.permiso_pendiente_s,
        computable_s: computableTotal,
        permisosResumen: resumirPermisosDetalle(calc.permisosDetalle),
        permisosDetalle: calc.permisosDetalle,
        extra_s: extra,
        incid: Array.from(incid).sort().join(', '),
        en_curso: calc.en_curso,
      });
    }
  }

  // Incluir días completos con permisos preautorizados / registrados sin marcajes ese día
  const huerfanos = new Map<string, PermisoNube[]>();
  for (const p of permisosLista) {
    if (params.numFiltro && p.num_empleado !== params.numFiltro) continue;
    if (p.estado === 'RECHAZADO') continue;
    const dt = parseFechaHoraEs(p.fecha, p.hora_inicio || '00:00:00');
    if (!dt) continue;
    const dk = dateKeyFromDate(dt);
    if (params.desde && dk < params.desde) continue;
    if (params.hasta && dk > params.hasta) continue;
    const empFechaKey = `${p.num_empleado}|${dk}`;
    if (fechasCubiertas.has(empFechaKey)) continue;
    const arr = huerfanos.get(empFechaKey);
    if (arr) arr.push(p);
    else huerfanos.set(empFechaKey, [p]);
  }

  for (const [empFechaKey, perms] of huerfanos.entries()) {
    const [num, dk] = empFechaKey.split('|');
    const emp = params.empleados[num];
    const calc = calcularTrabajoConPermisos(
      [],
      ahoraMs,
      pausaComputa,
      perms,
      fechaEsFromDateKey(dk),
    );
    if (calc.permisosDetalle.length === 0) continue;
    const trabajoTotal = calc.permiso_efectivo_s;
    const computableTotal = trabajoTotal + calc.permiso_retribuido_s;
    const horasRef = emp?.jornada_horas;
    const extra =
      typeof horasRef === 'number' && horasRef > 0
        ? Math.max(0, computableTotal - horasRef * 3600)
        : null;
    filas.push({
      dateKey: dk,
      fecha: fechaEsFromDateKey(dk),
      num,
      nombre: emp?.nombre || num,
      dep: emp?.departamento || '',
      jornada: emp?.jornada || 'Normal',
      ent_m: '--:--',
      sal_m: '--:--',
      ini_p: '--:--',
      fin_p: '--:--',
      ent_t: '--:--',
      sal_t: '--:--',
      trabajo_s: trabajoTotal,
      pausa_s: 0,
      permiso_efectivo_s: calc.permiso_efectivo_s,
      permiso_retribuido_s: calc.permiso_retribuido_s,
      permiso_descontar_s: calc.permiso_descontar_s,
      permiso_pendiente_s: calc.permiso_pendiente_s,
      computable_s: computableTotal,
      permisosResumen: resumirPermisosDetalle(calc.permisosDetalle),
      permisosDetalle: calc.permisosDetalle,
      extra_s: extra,
      incid: calc.permiso_pendiente_s > 0 ? 'Permiso pendiente' : '',
      en_curso: false,
    });
  }

  filas.sort((a, b) => {
    if (a.dateKey !== b.dateKey) return b.dateKey.localeCompare(a.dateKey);
    return a.num.localeCompare(b.num);
  });
  return filas;
}

export function resumenMensual(filas: FilaJornada[]): ResumenMensual[] {
  const map = new Map<string, ResumenMensual>();
  const conceptosPorMesEmp = new Map<string, Map<string, number>>();
  for (const f of filas) {
    const mes = f.dateKey.slice(0, 7);
    const k = `${f.num}|${mes}`;
    let r = map.get(k);
    if (!r) {
      r = {
        num: f.num,
        nombre: f.nombre,
        mes,
        dias: 0,
        trabajo_s: 0,
        permiso_efectivo_s: 0,
        permiso_retribuido_s: 0,
        permiso_descontar_s: 0,
        computable_s: 0,
        permisosResumen: '',
        extra_s: 0,
        extra_definido: true,
        incidencias: 0,
      };
      map.set(k, r);
      conceptosPorMesEmp.set(k, new Map());
    }
    r.dias += 1;
    r.trabajo_s += f.trabajo_s;
    r.permiso_efectivo_s += f.permiso_efectivo_s;
    r.permiso_retribuido_s += f.permiso_retribuido_s;
    r.permiso_descontar_s += f.permiso_descontar_s;
    r.computable_s += f.computable_s;
    if (f.extra_s === null) r.extra_definido = false;
    else r.extra_s += f.extra_s;
    if (f.incid) r.incidencias += 1;

    const bag = conceptosPorMesEmp.get(k)!;
    for (const d of f.permisosDetalle) {
      if (d.estado === 'RECHAZADO') continue;
      bag.set(d.concepto_nombre, (bag.get(d.concepto_nombre) ?? 0) + d.duracion_s);
    }
  }
  for (const [k, r] of map.entries()) {
    const bag = conceptosPorMesEmp.get(k);
    if (bag && bag.size > 0) {
      r.permisosResumen = Array.from(bag.entries())
        .map(([nom, seg]) => `${nom}: ${fmtHm(seg)}`)
        .join(' · ');
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    if (a.mes !== b.mes) return b.mes.localeCompare(a.mes);
    return a.num.localeCompare(b.num);
  });
}

function csvSeguro(valor: unknown): string {
  const s = valor == null ? '' : String(valor);
  const safe = s && ['=', '+', '-', '@', '\t', '\r'].includes(s[0]) ? `'${s}` : s;
  if (safe.includes(';') || safe.includes('"') || safe.includes('\n')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportarFilasCsv(filas: FilaJornada[]): string {
  const cabecera = [
    'Fecha',
    'Nº Empleado',
    'Nombre y Apellidos',
    'Departamento',
    'Jornada',
    'Entrada Mañana',
    'Salida Mañana',
    'Inicio Pausa',
    'Fin Pausa',
    'Entrada Tarde',
    'Salida Tarde',
    'Trabajadas Efectivas',
    'Permisos',
    'Permisos Retribuidos',
    'Permisos a Descontar',
    'Total Computable',
    'Horas Extra',
    'Incidencias',
  ];
  const lines = [cabecera.map(csvSeguro).join(';')];
  for (const f of filas) {
    lines.push(
      [
        f.fecha,
        f.num,
        f.nombre,
        f.dep,
        f.jornada,
        f.ent_m,
        f.sal_m,
        f.ini_p,
        f.fin_p,
        f.ent_t,
        f.sal_t,
        fmtHm(f.trabajo_s),
        f.permisosResumen || '—',
        fmtHm(f.permiso_retribuido_s),
        fmtHm(f.permiso_descontar_s),
        fmtHm(f.computable_s),
        f.extra_s !== null ? fmtHm(f.extra_s) : '—',
        f.incid,
      ]
        .map(csvSeguro)
        .join(';'),
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}

export function exportarMensualCsv(resumen: ResumenMensual[]): string {
  const cabecera = [
    'Mes',
    'Nº Empleado',
    'Nombre y Apellidos',
    'Días trabajados',
    'Trabajadas Efectivas',
    'Permisos Retribuidos',
    'Permisos a Descontar',
    'Total Computable',
    'Detalle Permisos',
    'Horas Extra',
    'Días con Incidencias',
  ];
  const lines = [cabecera.map(csvSeguro).join(';')];
  for (const r of resumen) {
    lines.push(
      [
        r.mes,
        r.num,
        r.nombre,
        String(r.dias),
        fmtHm(r.trabajo_s),
        fmtHm(r.permiso_retribuido_s),
        fmtHm(r.permiso_descontar_s),
        fmtHm(r.computable_s),
        r.permisosResumen || '—',
        r.extra_definido ? fmtHm(r.extra_s) : '—',
        String(r.incidencias),
      ]
        .map(csvSeguro)
        .join(';'),
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}

export function exportarEventosCsv(eventos: EventoEfectivo[]): string {
  const cabecera = [
    'Fecha',
    'Hora',
    'Tipo',
    'Nº Empleado',
    'Nombre y Apellidos',
    'Origen',
    'Equipo ID',
    'Secuencia',
    'UUID',
    'Hash SHA-256',
  ];
  const lines = [cabecera.map(csvSeguro).join(';')];
  for (const ev of eventos) {
    lines.push(
      [
        dateKeyFromDate(ev.dt).split('-').reverse().join('/'),
        ev.dt.toTimeString().slice(0, 8),
        ev.tipo,
        ev.num,
        ev.nombre,
        ev.origen,
        ev.equipo_id ?? '',
        ev.seq != null ? String(ev.seq) : '',
        ev.evento_uuid ?? '',
        ev.hash_evento ?? '',
      ]
        .map(csvSeguro)
        .join(';'),
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}

