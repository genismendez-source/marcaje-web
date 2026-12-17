import {
  AUTOR_AUTO,
  ESTADO_TRAS,
  MAX_HORAS_JORNADA_ABIERTA,
  SEP_EMPRESA,
  TIPOS_VALIDOS,
  TRANSICIONES,
  type CorreccionV3,
  type Empleado,
  type EstadoEmpleado,
  type EventoEfectivo,
  type FilaJornada,
  type RegistroV3,
  type ResumenMensual,
  type TipoRegistro,
} from './types';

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

export function estadoEmpleado(
  registros: RegistroV3[],
  correcciones: CorreccionV3[],
  numEmpleado: string,
  ahoraMs = Date.now(),
): {estado: EstadoEmpleado; ultimo: EventoEfectivo | null; pausaCompletada: boolean} {
  const {eventos} = cargarEventosEfectivos(registros, correcciones, numEmpleado);
  if (eventos.length === 0) {
    return {estado: 'FUERA', ultimo: null, pausaCompletada: false};
  }
  const ultimo = eventos[eventos.length - 1];
  const est = ESTADO_TRAS[ultimo.tipo];
  if (est !== 'FUERA' && (ahoraMs - ultimo.tsMs) / 3_600_000 > MAX_HORAS_JORNADA_ABIERTA) {
    return {estado: 'CADUCADA', ultimo, pausaCompletada: false};
  }

  let pausaCompletada = false;
  if (est === 'DENTRO') {
    const grupos = agruparJornadas(eventos);
    const actual = grupos[grupos.length - 1]?.eventos ?? [];
    const tieneIni = actual.some((e) => e.tipo === 'INICIO PAUSA');
    const tieneFin = actual.some((e) => e.tipo === 'FIN PAUSA');
    pausaCompletada = tieneIni && tieneFin;
  }

  return {estado: est, ultimo, pausaCompletada};
}

function formatHmWithOffset(ev: EventoEfectivo, baseDate: Date): string {
  const hh = String(ev.dt.getHours()).padStart(2, '0');
  const mm = String(ev.dt.getMinutes()).padStart(2, '0');
  const evMidnight = new Date(ev.dt.getFullYear(), ev.dt.getMonth(), ev.dt.getDate()).getTime();
  const baseMidnight = baseDate.getTime();
  const dias = Math.round((evMidnight - baseMidnight) / 86_400_000);
  return dias > 0 ? `${hh}:${mm} (+${dias}d)` : `${hh}:${mm}`;
}

export function construirFilas(params: {
  registros: RegistroV3[];
  correcciones: CorreccionV3[];
  empleados: Record<string, Empleado>;
  desde?: string; // YYYY-MM-DD
  hasta?: string; // YYYY-MM-DD
  numFiltro?: string;
  pausaComputa?: boolean;
  ahoraMs?: number;
}): FilaJornada[] {
  const ahoraMs = params.ahoraMs ?? Date.now();
  const pausaComputa = Boolean(params.pausaComputa);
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

  const filas: FilaJornada[] = [];
  for (const [num, evs] of porEmp.entries()) {
    const horasRef = params.empleados[num]?.jornada_horas;
    for (const g of agruparJornadas(evs)) {
      if (params.desde && g.dateKey < params.desde) continue;
      if (params.hasta && g.dateKey > params.hasta) continue;

      const calc = calcularTrabajo(g.eventos, ahoraMs, pausaComputa);
      const ent = g.eventos.filter((e) => e.tipo === 'ENTRADA');
      const sal = g.eventos.filter((e) => e.tipo === 'SALIDA');
      const ipa = g.eventos.filter((e) => e.tipo === 'INICIO PAUSA');
      const fpa = g.eventos.filter((e) => e.tipo === 'FIN PAUSA');

      let sal_m = sal[0] ? formatHmWithOffset(sal[0], g.fechaDate) : '--:--';
      let sal_t = sal[1] ? formatHmWithOffset(sal[1], g.fechaDate) : '--:--';
      if (calc.en_curso) {
        if (ent.length === 1 && sal.length === 0) sal_m = 'Trabajando…';
        else if (ent.length >= 2 && sal.length === 1) sal_t = 'Trabajando…';
      }

      const fechaEs = fechaEsFromDateKey(g.dateKey);
      const incid = new Set<string>(g.anom);
      if (calc.abierta && !calc.en_curso) incid.add('Jornada sin cerrar');
      if (g.eventos.some((e) => e.corr && !e.auto) || infoCorr.has(`${num}|${fechaEs}`)) {
        incid.add('Corregido');
      }
      if (g.eventos.some((e) => e.auto)) incid.add('Marcaje automático');
      if (g.eventos.some((e) => e.corr && !e.auto && !e.conforme)) {
        incid.add('Sin conformidad trabajador');
      }

      const extra =
        typeof horasRef === 'number' && horasRef > 0
          ? Math.max(0, calc.trabajo_s - horasRef * 3600)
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
        trabajo_s: calc.trabajo_s,
        pausa_s: calc.pausa_s,
        extra_s: extra,
        incid: Array.from(incid).sort().join(', '),
        en_curso: calc.en_curso,
      });
    }
  }

  filas.sort((a, b) => {
    if (a.dateKey !== b.dateKey) return b.dateKey.localeCompare(a.dateKey);
    return a.num.localeCompare(b.num);
  });
  return filas;
}

export function resumenMensual(filas: FilaJornada[]): ResumenMensual[] {
  const map = new Map<string, ResumenMensual>();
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
        extra_s: 0,
        extra_definido: true,
        incidencias: 0,
      };
      map.set(k, r);
    }
    r.dias += 1;
    r.trabajo_s += f.trabajo_s;
    if (f.extra_s === null) r.extra_definido = false;
    else r.extra_s += f.extra_s;
    if (f.incid) r.incidencias += 1;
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
    'Total Horas',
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
    'Total Horas',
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

