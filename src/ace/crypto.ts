import * as ed from '@noble/ed25519';
import {pbkdf2} from '@noble/hashes/pbkdf2.js';
import {sha256, sha512} from '@noble/hashes/sha2.js';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils.js';
import {
  GENESIS,
  HASH_VER,
  type IdentidadDispositivo,
  type RegistroV3,
  type TipoRegistro,
} from './types';

// Wire SHA-512 for synchronous @noble/ed25519 v3 API
ed.hashes.sha512 = sha512;

export function generarUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = bytesToHex(bytes);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function generarIdentidad(): IdentidadDispositivo {
  const {secretKey, publicKey} = ed.keygen();
  return {
    equipo_id: generarUuidV4(),
    clave_privada_hex: bytesToHex(secretKey),
    clave_publica_hex: bytesToHex(publicKey),
    creado_utc: formatIsoUtcSeconds(new Date()),
  };
}

export function codigoEnrolamiento(ident: IdentidadDispositivo): string {
  return `${ident.equipo_id}:${ident.clave_publica_hex}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Formats a Date in UTC with whole seconds and +00:00 offset so Python's
 * datetime.fromisoformat(s).isoformat() returns the exact byte-for-byte identical string.
 */
export function formatIsoUtcSeconds(d: Date): string {
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}+00:00`
  );
}

/**
 * Formats a Date in local time with ±HH:MM offset and whole seconds so Python's
 * datetime.fromisoformat(s).isoformat() returns the exact byte-for-byte identical string.
 */
export function formatIsoLocalSeconds(d: Date): string {
  const tzMin = -d.getTimezoneOffset();
  const sign = tzMin >= 0 ? '+' : '-';
  const abs = Math.abs(tzMin);
  const offH = pad2(Math.floor(abs / 60));
  const offM = pad2(abs % 60);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}${sign}${offH}:${offM}`
  );
}

export function formatFechaEs(d: Date): string {
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function formatHoraEs(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Mirrors ace_dispositivo.extra_registro exactly:
 * json.dumps([fecha, hora, nombre, dep, jornada, horario, desvio], ensure_ascii=False, separators=(",", ":"))
 */
export function extraRegistro(
  fecha: string,
  hora: string,
  nombre: string,
  dep: string,
  jornada: string,
  horario: string,
  desvio: number | null,
): string {
  return JSON.stringify([fecha, hora, nombre, dep, jornada, horario, desvio]);
}

/**
 * Mirrors ace_integridad.payload_canonico exactly:
 * json.dumps(["v3", tabla, equipo_id, seq, evento_uuid, hash_anterior, empleado, tipo, accion, ref_uuid, momento_utc, sellado_utc, extra], ensure_ascii=False, separators=(",", ":"))
 */
export function payloadCanonicoRegistro(params: {
  equipo_id: string;
  seq: number;
  evento_uuid: string;
  hash_anterior: string;
  empleado: string;
  tipo: string;
  momento_utc: string;
  sellado_utc: string;
  extra: string;
}): string {
  return JSON.stringify([
    'v3',
    'registros',
    params.equipo_id,
    params.seq,
    params.evento_uuid,
    params.hash_anterior,
    params.empleado,
    params.tipo,
    'FICHAJE',
    '',
    params.momento_utc,
    params.sellado_utc,
    params.extra,
  ]);
}

export function crearRegistroFirmadoV3(params: {
  identidad: IdentidadDispositivo;
  seqAnterior: number;
  hashAnterior: string;
  numEmpleado: string;
  nombre: string;
  departamento: string;
  jornada: string;
  horario: string;
  tipo: TipoRegistro;
  ahora?: Date;
  origen?: string;
}): RegistroV3 {
  const ahora = params.ahora ?? new Date();
  const fecha = formatFechaEs(ahora);
  const hora = formatHoraEs(ahora);
  const utc = formatIsoUtcSeconds(ahora);
  const ts = formatIsoLocalSeconds(ahora);
  const desvio: number | null = null;
  const seq = params.seqAnterior + 1;
  const hash_anterior = params.seqAnterior > 0 ? params.hashAnterior : GENESIS;
  const evento_uuid = generarUuidV4();

  const extra = extraRegistro(
    fecha,
    hora,
    params.nombre,
    params.departamento,
    params.jornada,
    params.horario,
    desvio,
  );

  const canon = payloadCanonicoRegistro({
    equipo_id: params.identidad.equipo_id,
    seq,
    evento_uuid,
    hash_anterior,
    empleado: params.numEmpleado,
    tipo: params.tipo,
    momento_utc: utc,
    sellado_utc: ts,
    extra,
  });

  const payloadBytes = utf8ToBytes(canon);
  const hash_evento = bytesToHex(sha256(payloadBytes));
  const privBytes = hexToBytes(params.identidad.clave_privada_hex);
  const firma = bytesToHex(ed.sign(payloadBytes, privBytes));

  return {
    evento_uuid,
    equipo_id: params.identidad.equipo_id,
    seq,
    firma,
    fecha,
    hora,
    tipo_registro: params.tipo,
    num_empleado: params.numEmpleado,
    nombre_apellidos: params.nombre,
    departamento: params.departamento,
    tipo_jornada: params.jornada,
    horario: params.horario,
    timestamp_sellado: ts,
    hash_evento,
    hash_anterior,
    timestamp_utc: utc,
    desvio_reloj_s: desvio,
    hash_ver: HASH_VER,
    origen: params.origen ?? 'FICHAJE_MOVIL',
    subido: false,
  };
}

export function verificarRegistroV3(reg: RegistroV3, clavePublicaHex: string): boolean {
  try {
    const extra = extraRegistro(
      reg.fecha,
      reg.hora,
      reg.nombre_apellidos,
      reg.departamento,
      reg.tipo_jornada,
      reg.horario,
      reg.desvio_reloj_s ?? null,
    );
    const canon = payloadCanonicoRegistro({
      equipo_id: reg.equipo_id,
      seq: reg.seq,
      evento_uuid: reg.evento_uuid,
      hash_anterior: reg.hash_anterior,
      empleado: reg.num_empleado,
      tipo: reg.tipo_registro,
      momento_utc: reg.timestamp_utc,
      sellado_utc: reg.timestamp_sellado,
      extra,
    });
    const bytes = utf8ToBytes(canon);
    const hashCalc = bytesToHex(sha256(bytes));
    if (hashCalc !== reg.hash_evento) return false;
    return ed.verify(hexToBytes(reg.firma), bytes, hexToBytes(clavePublicaHex));
  } catch {
    return false;
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function esHashClaveSeguro(almacenado: string | undefined | null): boolean {
  const stored = (almacenado || '').trim();
  if (!stored.startsWith('pbkdf2$')) return false;
  return stored.split('$').length === 4;
}

export function tieneClaveAlmacenada(almacenado: string | undefined | null): boolean {
  return Boolean(almacenado && almacenado.trim().length > 0);
}

function verificarContraAlmacenado(clave: string, stored: string): boolean {
  if (!stored.startsWith('pbkdf2$')) {
    return false;
  }
  const parts = stored.split('$');
  if (parts.length !== 4) return false;
  const iter = Number(parts[1]);
  if (!Number.isFinite(iter) || iter < 1 || iter > 5_000_000) return false;
  try {
    const salt = hexToBytes(parts[2]);
    const expectedHex = parts[3].toLowerCase();
    const dkLen = Math.max(16, expectedHex.length / 2);
    const derived = pbkdf2(sha256, utf8ToBytes(clave), salt, {c: iter, dkLen});
    return constantTimeEqual(bytesToHex(derived), expectedHex);
  } catch {
    return false;
  }
}

/**
 * Verifies an employee password stored exclusively in salted PBKDF2-HMAC-SHA256 format:
 * "pbkdf2$<iter>$<salt_hex>$<hash_hex>". Legacy plaintext passwords are rejected.
 */
export function verificarClaveEmpleado(clave: string, almacenado: string): boolean {
  const stored = (almacenado || '').trim();
  if (!stored || !clave) return false;
  if (verificarContraAlmacenado(clave, stored)) return true;
  const trimmed = clave.trim();
  if (trimmed && trimmed !== clave) {
    return verificarContraAlmacenado(trimmed, stored);
  }
  return false;
}

const ADMIN_PIN_ITER = 120_000;

/**
 * Generates a salted PBKDF2-HMAC-SHA256 hash in ACE format ("pbkdf2$<iter>$<salt>$<hash>")
 * so the administrator PIN is never stored in plaintext.
 */
export function generarHashPinAdmin(pin: string): string {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = pbkdf2(sha256, utf8ToBytes(pin), salt, {c: ADMIN_PIN_ITER, dkLen: 32});
  return `pbkdf2$${ADMIN_PIN_ITER}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

export function extraCorreccion(params: {
  fecha: string;
  hora: string;
  nombre: string;
  motivo: string;
  documento: string;
  conforme: number;
  autor: string;
}): string {
  return JSON.stringify([
    params.fecha,
    params.hora,
    params.nombre,
    params.motivo,
    params.documento,
    params.conforme,
    params.autor,
  ]);
}

export function payloadCanonicoCorreccion(params: {
  equipo_id: string;
  seq: number;
  evento_uuid: string;
  hash_anterior: string;
  empleado: string;
  tipo: string;
  accion: string;
  ref_uuid: string;
  momento_utc: string;
  sellado_utc: string;
  extra: string;
}): string {
  return JSON.stringify([
    'v3',
    'correcciones',
    params.equipo_id,
    params.seq,
    params.evento_uuid,
    params.hash_anterior,
    params.empleado,
    params.tipo,
    params.accion,
    params.ref_uuid,
    params.momento_utc,
    params.sellado_utc,
    params.extra,
  ]);
}

export function crearCorreccionFirmadaV3(params: {
  identidad: IdentidadDispositivo;
  seqAnterior: number;
  hashAnterior: string;
  accion: 'ALTA' | 'ANULAR' | 'MODIFICAR';
  numEmpleado: string;
  nombre: string;
  fecha: string;
  hora: string;
  tipoRegistro: string;
  motivo: string;
  documento: string;
  conforme: boolean;
  autor: string;
  refUuid?: string;
  registroId?: number | null;
  correccionRef?: number | null;
  momentoUtc?: string;
  ahora?: Date;
}): import('./types').CorreccionV3 {
  const ahora = params.ahora ?? new Date();
  const utc = formatIsoUtcSeconds(ahora);
  const ts = formatIsoLocalSeconds(ahora);
  const seq = params.seqAnterior + 1;
  const hash_anterior = params.seqAnterior > 0 ? params.hashAnterior : GENESIS;
  const evento_uuid = generarUuidV4();
  const ref_uuid = (params.refUuid ?? '').trim();
  const momento_utc = (params.momentoUtc ?? '').trim() || utc;
  const conformeNum = params.conforme ? 1 : 0;

  const extra = extraCorreccion({
    fecha: params.fecha,
    hora: params.hora,
    nombre: params.nombre,
    motivo: params.motivo,
    documento: params.documento,
    conforme: conformeNum,
    autor: params.autor,
  });

  const canon = payloadCanonicoCorreccion({
    equipo_id: params.identidad.equipo_id,
    seq,
    evento_uuid,
    hash_anterior,
    empleado: params.numEmpleado,
    tipo: params.tipoRegistro,
    accion: params.accion,
    ref_uuid,
    momento_utc,
    sellado_utc: ts,
    extra,
  });

  const payloadBytes = utf8ToBytes(canon);
  const hash_evento = bytesToHex(sha256(payloadBytes));
  const privBytes = hexToBytes(params.identidad.clave_privada_hex);
  const firma = bytesToHex(ed.sign(payloadBytes, privBytes));

  return {
    evento_uuid,
    equipo_id: params.identidad.equipo_id,
    seq,
    firma,
    hash_ver: HASH_VER,
    ref_uuid,
    momento_utc,
    timestamp_sellado: ts,
    timestamp_utc: utc,
    accion: params.accion,
    registro_id: params.registroId ?? null,
    correccion_ref: params.correccionRef ?? null,
    num_empleado: params.numEmpleado,
    nombre_apellidos: params.nombre,
    fecha: params.fecha,
    hora: params.hora,
    tipo_registro: params.tipoRegistro,
    motivo: params.motivo,
    documento: params.documento,
    conforme_trabajador: conformeNum,
    autor: params.autor,
    hash_evento,
    hash_anterior,
  };
}

export function verificarCorreccionV3(
  corr: import('./types').CorreccionV3,
  clavePublicaHex: string,
): boolean {
  try {
    if (!corr.equipo_id || !corr.seq || !corr.evento_uuid || !corr.firma || !corr.hash_evento) {
      return false;
    }
    const verificarCon = (selladoUtc: string, extra: string): boolean => {
      const canon = payloadCanonicoCorreccion({
        equipo_id: corr.equipo_id!,
        seq: corr.seq!,
        evento_uuid: corr.evento_uuid!,
        hash_anterior: corr.hash_anterior,
        empleado: corr.num_empleado,
        tipo: corr.tipo_registro || '',
        accion: corr.accion,
        ref_uuid: corr.ref_uuid ?? '',
        momento_utc: corr.momento_utc || corr.timestamp_utc,
        sellado_utc: selladoUtc,
        extra,
      });
      const bytes = utf8ToBytes(canon);
      const hashCalc = bytesToHex(sha256(bytes));
      if (hashCalc !== corr.hash_evento) return false;
      return ed.verify(hexToBytes(corr.firma!), bytes, hexToBytes(clavePublicaHex));
    };

    const extraWeb = extraCorreccion({
      fecha: corr.fecha || '',
      hora: corr.hora || '',
      nombre: corr.nombre_apellidos || '',
      motivo: corr.motivo || '',
      documento: corr.documento || '',
      conforme: corr.conforme_trabajador ?? 0,
      autor: corr.autor || '',
    });
    if (verificarCon(corr.timestamp_sellado, extraWeb)) return true;

    const extraPc = JSON.stringify([
      corr.nombre_apellidos || '',
      corr.fecha || '',
      corr.hora || '',
      corr.motivo || '',
      corr.documento || '',
      corr.conforme_trabajador ?? 0,
      corr.autor || '',
    ]);
    return verificarCon(corr.timestamp_utc, extraPc);
  } catch {
    return false;
  }
}

export function verificarIntegridadSistema(params: {
  registros: RegistroV3[];
  correcciones: import('./types').CorreccionV3[];
  dispositivos: import('./types').DispositivoNube[];
  identidadLocal?: IdentidadDispositivo;
}): import('./types').IntegridadInforme {
  const graves: import('./types').IntegridadIncidencia[] = [];
  const avisos: import('./types').IntegridadIncidencia[] = [];

  const pubPorEquipo = new Map<string, string>();
  const tipoPorEquipo = new Map<string, string>();
  for (const d of params.dispositivos) {
    if (d.equipo_id && d.clave_publica) {
      pubPorEquipo.set(d.equipo_id, d.clave_publica);
    }
    if (d.equipo_id && d.tipo) {
      tipoPorEquipo.set(d.equipo_id, d.tipo.trim().toUpperCase());
    }
  }
  if (params.identidadLocal) {
    pubPorEquipo.set(params.identidadLocal.equipo_id, params.identidadLocal.clave_publica_hex);
  }

  const regsV3 = params.registros.filter((r) => r.hash_ver === 3 && r.equipo_id);
  const corrsV3 = params.correcciones.filter((c) => c.hash_ver === 3 && c.equipo_id);
  const totalLegado =
    params.registros.length - regsV3.length + (params.correcciones.length - corrsV3.length);

  const equiposVistos = new Set<string>();

  const verificarCadena = <
    T extends {
      equipo_id?: string;
      seq?: number;
      hash_anterior: string;
      hash_evento: string;
      firma?: string;
      evento_uuid?: string;
    },
  >(
    tabla: 'registros' | 'correcciones',
    items: T[],
    verificarFirma: (item: T, pub: string) => boolean,
  ) => {
    const porEquipo = new Map<string, T[]>();
    for (const item of items) {
      const eq = item.equipo_id || '';
      if (!eq) continue;
      equiposVistos.add(eq);
      const list = porEquipo.get(eq);
      if (list) list.push(item);
      else porEquipo.set(eq, [item]);
    }

    for (const [eq, lista] of porEquipo.entries()) {
      const pub = pubPorEquipo.get(eq);
      const tipoEq = tipoPorEquipo.get(eq);
      if (!pub) {
        avisos.push({
          gravedad: 'AVISO',
          codigo: 'EQUIPO_NO_ENROLADO',
          detalle: `${tabla}: ${lista.length} evento(s) del equipo ${eq.slice(0, 8)}… sin clave pública registrada en _ace_dispositivos.`,
        });
      }
      const ordenados = [...lista].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      let prevHash = GENESIS;
      let expectedSeq = 1;
      for (const ev of ordenados) {
        const seq = ev.seq ?? 0;
        if (seq !== expectedSeq) {
          avisos.push({
            gravedad: 'AVISO',
            codigo: 'HUECO_SECUENCIA',
            detalle: `${tabla} (${eq.slice(0, 8)}…): esperado seq #${expectedSeq}, encontrado #${seq}.`,
          });
          expectedSeq = seq;
        }
        if (ev.hash_anterior !== prevHash && expectedSeq > 1) {
          graves.push({
            gravedad: 'GRAVE',
            codigo: 'CADENA_ROTA',
            detalle: `${tabla} (${eq.slice(0, 8)}… seq #${seq}): hash_anterior no enlaza con el evento previo.`,
          });
        }
        if (tabla === 'correcciones' && tipoEq && tipoEq !== 'PC' && tipoEq !== 'ADMIN_WEB') {
          graves.push({
            gravedad: 'GRAVE',
            codigo: 'CORRECCION_NO_PERMITIDA',
            detalle: `correcciones (${eq.slice(0, 8)}… seq #${seq}): dispositivo de tipo ${tipoEq} (no es PC ni ADMIN_WEB) no puede hacer correcciones.`,
          });
        }
        if (pub && ev.firma) {
          if (!verificarFirma(ev, pub)) {
            graves.push({
              gravedad: 'GRAVE',
              codigo: 'FIRMA_INVALIDA',
              detalle: `${tabla} (${eq.slice(0, 8)}… seq #${seq}): firma Ed25519 o hash SHA-256 inválido.`,
            });
          }
        }
        prevHash = ev.hash_evento;
        expectedSeq += 1;
      }
    }
  };

  verificarCadena('registros', regsV3, (r, pub) => verificarRegistroV3(r, pub));
  verificarCadena('correcciones', corrsV3, (c, pub) => verificarCorreccionV3(c, pub));

  return {
    totalRegistrosV3: regsV3.length,
    totalCorreccionesV3: corrsV3.length,
    totalLegado,
    dispositivosVerificados: equiposVistos.size,
    graves,
    avisos,
    generadoUtc: formatIsoUtcSeconds(new Date()),
  };
}

