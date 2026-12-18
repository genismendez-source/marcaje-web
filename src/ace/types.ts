export type TipoRegistro = 'ENTRADA' | 'INICIO PAUSA' | 'FIN PAUSA' | 'SALIDA';

export type EstadoEmpleado = 'FUERA' | 'DENTRO' | 'PAUSA' | 'CADUCADA';

export const TIPOS_VALIDOS: readonly TipoRegistro[] = [
  'ENTRADA',
  'INICIO PAUSA',
  'FIN PAUSA',
  'SALIDA',
] as const;

export const TRANSICIONES: Record<'FUERA' | 'DENTRO' | 'PAUSA', readonly TipoRegistro[]> = {
  FUERA: ['ENTRADA'],
  DENTRO: ['INICIO PAUSA', 'SALIDA'],
  PAUSA: ['FIN PAUSA'],
};

export const ESTADO_TRAS: Record<TipoRegistro, 'DENTRO' | 'PAUSA' | 'FUERA'> = {
  ENTRADA: 'DENTRO',
  'FIN PAUSA': 'DENTRO',
  'INICIO PAUSA': 'PAUSA',
  SALIDA: 'FUERA',
};

export const GENESIS = 'GENESIS';
export const HASH_VER = 3;
export const SEP_EMPRESA = '.';
export const MAX_HORAS_JORNADA_ABIERTA = 16;
export const AUTOR_AUTO = 'SISTEMA (marcaje automático)';

export interface Empresa {
  codigo: string;
  nombre: string;
  activa: boolean;
  icono_png_b64?: string;
  actualizado?: string;
  eliminada?: boolean;
  marcaje_auto?: boolean;
  tolerancia_min?: number | null;
}

export interface Empleado {
  num_empleado: string; // Formato "EMPRESA.NUM" (ej. "001.001")
  nombre: string;
  departamento: string;
  jornada: string;
  horario_manana: string;
  horario_tarde: string;
  jornada_horas?: number | null;
  clave: string; // pbkdf2$... o texto plano legado
  activo: boolean;
  marcaje_auto?: boolean;
  empresa?: string;
  actualizado?: string;
}

export interface RegistroV3 {
  id?: number;
  evento_uuid: string;
  equipo_id: string;
  seq: number;
  firma: string;
  fecha: string; // DD/MM/AAAA
  hora: string; // HH:MM:SS
  tipo_registro: TipoRegistro;
  num_empleado: string;
  nombre_apellidos: string;
  departamento: string;
  tipo_jornada: string;
  horario: string;
  timestamp_sellado: string; // ISO local
  hash_evento: string;
  hash_anterior: string;
  timestamp_utc: string; // ISO UTC
  desvio_reloj_s: number | null;
  hash_ver: number;
  origen: string;
  recibido_utc?: string;
  subido?: boolean;
}

export interface CorreccionV3 {
  id?: number;
  evento_uuid?: string;
  equipo_id?: string;
  seq?: number;
  firma?: string;
  hash_ver?: number;
  ref_uuid?: string;
  momento_utc?: string;
  timestamp_sellado: string;
  timestamp_utc: string;
  accion: 'ALTA' | 'ANULAR' | 'MODIFICAR';
  registro_id?: number | null;
  correccion_ref?: number | null;
  num_empleado: string;
  nombre_apellidos: string;
  fecha: string;
  hora: string;
  tipo_registro: string;
  motivo: string;
  documento: string;
  conforme_trabajador: number;
  autor: string;
  hash_evento: string;
  hash_anterior: string;
  recibido_utc?: string;
}

export interface DispositivoNube {
  equipo_id: string;
  empresa?: string;
  clave_publica: string;
  tipo: string; // 'PC' | 'MOVIL' | 'ADMIN_WEB'
  nombre?: string;
  revocado_en?: string | null;
}

export interface IdentidadDispositivo {
  equipo_id: string;
  clave_privada_hex: string; // 32-byte raw Ed25519 seed in hex
  clave_publica_hex: string; // 32-byte raw Ed25519 public key in hex
  creado_utc: string;
}

export interface CloudConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  claveId: string;
  secreto: string;
  empresaActiva: string;
  pausaComputaComoTrabajo: boolean;
  fueraHorarioMargenMin: number;
}

export interface ModoEmpleadoConfig {
  activo: boolean;
  pinHash: string; // pbkdf2$...
  empleadoFijo: string; // '' for shared tablet, or 'EMPRESA.NUM' for a single employee
  intentosFallidos: number;
  bloqueadoHastaMs: number;
}

export interface SyncCursors {
  subidoSeqRegistros: number;
  desdeIdRegistros: number;
  desdeIdCorrecciones: number;
  ultimoSyncUtc: string;
}

export interface EventoEfectivo {
  id: string;
  evento_uuid?: string;
  orden: [number, number];
  dt: Date;
  tsMs: number;
  tipo: TipoRegistro;
  num: string;
  nombre: string;
  dep: string;
  jornada: string;
  horario: string;
  corr: boolean;
  conforme: boolean;
  auto: boolean;
  origen: string;
  equipo_id?: string;
  seq?: number;
  hash_evento?: string;
  subido?: boolean;
}

export type ComputoPermiso = 'TRABAJO_EFECTIVO' | 'PERMISO_RETRIBUIDO' | 'DESCONTAR';

export type EstadoPermiso = 'PENDIENTE' | 'APROBADO' | 'RECHAZADO';

export type OrigenPermiso = 'EMPLEADO' | 'ADMIN_PREAUTORIZADO' | 'ADMIN_CLASIFICADO';

export interface ConceptoPermisoNube {
  id: string;
  empresa: string; // '__GLOBAL__' o '001', etc.
  codigo: string;
  nombre: string;
  computo: ComputoPermiso;
  requiere_aprobacion: boolean;
  requiere_justificante: boolean;
  activo: boolean;
  actualizado?: string;
}

export interface PermisoNube {
  id: string;
  empresa: string;
  num_empleado: string;
  concepto_id?: string | null;
  concepto_codigo: string;
  concepto_nombre: string;
  computo: ComputoPermiso;
  fecha: string; // DD/MM/AAAA
  hora_inicio: string; // HH:MM:SS
  hora_fin: string; // HH:MM:SS o ''
  reg_inicio_uuid: string;
  reg_fin_uuid: string;
  motivo: string;
  justificante: string;
  estado: EstadoPermiso;
  origen: OrigenPermiso;
  aprobado_por: string;
  creado_utc?: string;
  actualizado?: string;
  subido?: boolean;
  pendienteAccion?: 'INICIAR' | 'FINALIZAR';
}

export interface PermisoDetalleDia {
  id: string;
  concepto_nombre: string;
  computo: ComputoPermiso;
  estado: EstadoPermiso;
  hora_inicio: string;
  hora_fin: string;
  duracion_s: number;
  origen: OrigenPermiso;
  motivo?: string;
}

export interface FilaJornada {
  dateKey: string; // YYYY-MM-DD
  fecha: string; // DD/MM/AAAA
  num: string;
  nombre: string;
  dep: string;
  jornada: string;
  ent_m: string;
  sal_m: string;
  ini_p: string;
  fin_p: string;
  ent_t: string;
  sal_t: string;
  trabajo_s: number;
  pausa_s: number;
  permiso_efectivo_s: number;
  permiso_retribuido_s: number;
  permiso_descontar_s: number;
  permiso_pendiente_s: number;
  computable_s: number;
  permisosResumen: string;
  permisosDetalle: PermisoDetalleDia[];
  extra_s: number | null;
  incid: string;
  en_curso: boolean;
}

export interface ResumenMensual {
  num: string;
  nombre: string;
  mes: string; // YYYY-MM
  dias: number;
  trabajo_s: number;
  permiso_efectivo_s: number;
  permiso_retribuido_s: number;
  permiso_descontar_s: number;
  computable_s: number;
  permisosResumen: string;
  extra_s: number;
  extra_definido: boolean;
  incidencias: number;
}

export type AdminRole = '__SUPER__' | 'EMPRESA';

export interface AdminSession {
  rol: AdminRole;
  empresaAlcance: string | null;
  adminClave: string;
  etiqueta: string;
  nubeClaveId: string;
  nubeSecreto: string;
}

export interface AdminEstadoAcceso {
  v4_disponible: boolean;
  super_configurado: boolean;
  empresa_admin_configurado: boolean;
}

export interface FestivoNube {
  num_empleado: string; // '001.001' o '__EMPRESA__:001'
  fecha: string;        // 'DD/MM/AAAA'
  empresa: string;
  descripcion: string;
  actualizado?: string;
}

export interface ReglaEmpresaNube {
  empresa: string; // '__GLOBAL__' o '001', etc.
  auto_marcaje_activo: boolean;
  auto_marcaje_tolerancia_min: number;
  auto_marcaje_dias: number[]; // 0=Lun .. 6=Dom
  pausa_computa: boolean;
  fuera_horario_margen_min: number;
  zona_horaria: string;
  actualizado?: string;
}

export interface AuditoriaNube {
  id: number;
  momento_utc: string;
  empresa: string;
  actor: string;
  accion: string;
  detalle: string;
}

export interface AdminCredencialResumen {
  rol: string;
  nombre_etiqueta: string;
  actualizado?: string;
}

export interface IntegridadIncidencia {
  gravedad: 'GRAVE' | 'AVISO';
  codigo: string;
  detalle: string;
}

export interface IntegridadInforme {
  totalRegistrosV3: number;
  totalCorreccionesV3: number;
  totalLegado: number;
  dispositivosVerificados: number;
  graves: IntegridadIncidencia[];
  avisos: IntegridadIncidencia[];
  generadoUtc: string;
}

export type EstadoLicencia = 'PRUEBA' | 'ACTIVA' | 'GRACIA' | 'RESTRINGIDA' | 'SUSPENDIDA';

export interface LicenciaEmpresa {
  empresa: string;
  estado_configurado: EstadoLicencia;
  estado_efectivo: EstadoLicencia;
  fecha_inicio: string; // YYYY-MM-DD
  fecha_expira: string | null; // YYYY-MM-DD | null
  dias_gracia: number;
  dias_restantes: number | null;
  max_empleados: number; // 0 = ilimitado
  empleados_activos: number;
  permitir_web: boolean;
  permitir_movil: boolean;
  permitir_auto_marcaje: boolean;
  permitir_gestion: boolean;
  permitir_fichaje_web: boolean;
  titular: string;
  nif: string;
  notas: string;
  mensaje: string;
}
