import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  Bot,
  Building2,
  CalendarDays,
  Check,
  ClipboardCheck,
  Copy,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  FileEdit,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Trash2,
  Users,
} from 'lucide-react';
import {descargarZipEstatico} from '../ace/download';
import {
  adminEliminarConcepto,
  adminEliminarFestivo,
  adminEstablecerClaveEmpleado,
  adminGuardarConcepto,
  adminGuardarCorreccion,
  adminGuardarCredencialEmpresa,
  adminGuardarDispositivo,
  adminGuardarEmpleado,
  adminGuardarEmpresa,
  adminGuardarFestivos,
  adminGuardarLicencia,
  adminGuardarPermiso,
  adminGuardarReglas,
  adminListarHistorialEquipos,
  adminProcesarMarcajesAutomaticos,
  adminResolverPermiso,
  adminRevocarDispositivo,
  type HistorialEquipoNube,
} from '../ace/cloud';
import {
  crearCorreccionFirmadaV3,
  formatFechaEs,
  formatHoraEs,
  verificarIntegridadSistema,
} from '../ace/crypto';
import {
  cargarEventosEfectivos,
  claveEmpleado,
  dateKeyFromDate,
  etiquetaComputoPermiso,
  fmtHm,
  parseFechaHoraEs,
  separarClaveEmpleado,
} from '../ace/shifts';
import type {
  AdminCredencialResumen,
  AdminSession,
  AuditoriaNube,
  CloudConfig,
  ComputoPermiso,
  ConceptoPermisoNube,
  CorreccionV3,
  DispositivoNube,
  Empleado,
  Empresa,
  EstadoLicencia,
  EstadoPermiso,
  FestivoNube,
  IdentidadDispositivo,
  IntegridadInforme,
  LicenciaEmpresa,
  OrigenPermiso,
  PermisoNube,
  ReglaEmpresaNube,
  RegistroV3,
} from '../ace/types';
import {TIPOS_VALIDOS} from '../ace/types';

export type GestionSeccion =
  | 'empleados'
  | 'empresas'
  | 'licencias'
  | 'correcciones'
  | 'permisos'
  | 'festivos'
  | 'dispositivos'
  | 'reglas'
  | 'auditoria';

interface ManagementViewProps {
  session: AdminSession;
  cloudCfgAdmin: CloudConfig;
  identidad: IdentidadDispositivo;
  empresas: Empresa[];
  empleados: Record<string, Empleado>;
  registros: RegistroV3[];
  correcciones: CorreccionV3[];
  dispositivos: DispositivoNube[];
  festivos: FestivoNube[];
  reglas: ReglaEmpresaNube[];
  conceptosPermiso: ConceptoPermisoNube[];
  permisos: PermisoNube[];
  adminsConfigurados: AdminCredencialResumen[];
  auditoria: AuditoriaNube[];
  licencias: LicenciaEmpresa[];
  licenciaActual?: LicenciaEmpresa | null;
  sincronizando: boolean;
  prefillCorreccion?: {numEmpleado: string; refUuid?: string; registroId?: number | null} | null;
  onClearPrefillCorreccion?: () => void;
  onRefrescarPanel: () => Promise<void>;
  onCerrarSesion: () => void;
}

const HORARIO_RE = /^([01]?\d|2[0-3]):[0-5]\d-([01]?\d|2[0-3]):[0-5]\d$/;
const DIAS_SEMANA = [
  {id: 0, label: 'Lun'},
  {id: 1, label: 'Mar'},
  {id: 2, label: 'Mié'},
  {id: 3, label: 'Jue'},
  {id: 4, label: 'Vie'},
  {id: 5, label: 'Sáb'},
  {id: 6, label: 'Dom'},
] as const;

const ZONAS_HORARIAS = [
  'Europe/Madrid',
  'Atlantic/Canary',
  'Europe/London',
  'Europe/Paris',
  'America/Mexico_City',
  'America/Bogota',
  'America/Argentina/Buenos_Aires',
  'America/Santiago',
] as const;

function fechaInputAEs(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  if (!y || !m || !d) return '';
  return `${d}/${m}/${y}`;
}

function expandirRangoFechasEs(desdeYmd: string, hastaYmd: string): string[] {
  if (!desdeYmd) return [];
  const start = new Date(`${desdeYmd}T12:00:00`);
  const end = new Date(`${(hastaYmd || desdeYmd)}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return [];
  }
  const out: string[] = [];
  const cur = new Date(start);
  let guard = 0;
  while (cur <= end && guard < 366) {
    out.push(formatFechaEs(cur));
    cur.setDate(cur.getDate() + 1);
    guard += 1;
  }
  return out;
}

async function redimensionarLogoPngBase64(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const maxDim = 96;
  const scale = Math.min(maxDim / bitmap.width, maxDim / bitmap.height, 1);
  const w = Math.max(16, Math.round(bitmap.width * scale));
  const h = Math.max(16, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.split(',')[1] || '';
}

export const ManagementView: React.FC<ManagementViewProps> = ({
  session,
  cloudCfgAdmin,
  identidad,
  empresas,
  empleados,
  registros,
  correcciones,
  dispositivos,
  festivos,
  reglas,
  conceptosPermiso,
  permisos,
  adminsConfigurados,
  auditoria,
  licencias,
  licenciaActual,
  sincronizando,
  prefillCorreccion,
  onClearPrefillCorreccion,
  onRefrescarPanel,
  onCerrarSesion,
}) => {
  const esSuper = session.rol === '__SUPER__';
  const [seccion, setSeccion] = useState<GestionSeccion>(() =>
    prefillCorreccion ? 'correcciones' : 'empleados',
  );
  const [empresaFiltro, setEmpresaFiltro] = useState<string>(
    session.empresaAlcance || 'TODAS',
  );
  const [avisoGlobal, setAvisoGlobal] = useState<{tipo: 'ok' | 'error'; texto: string} | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const empresaAlcanceEfectiva = esSuper
    ? empresaFiltro === 'TODAS'
      ? ''
      : empresaFiltro
    : session.empresaAlcance || '001';

  const empresasActivas = useMemo(
    () => empresas.filter((e) => !e.eliminada).sort((a, b) => a.codigo.localeCompare(b.codigo)),
    [empresas],
  );

  const licenciaEmpresaActual = useMemo(() => {
    const cod = esSuper
      ? empresaAlcanceEfectiva
      : session.empresaAlcance || empresasActivas[0]?.codigo || '';
    if (!cod) return null;
    return (
      licencias.find((l) => l.empresa === cod) ??
      (licenciaActual && licenciaActual.empresa === cod ? licenciaActual : null)
    );
  }, [esSuper, empresaAlcanceEfectiva, session.empresaAlcance, empresasActivas, licencias, licenciaActual]);

  // ---------------- EMPLEADOS STATE ----------------
  const [busqEmp, setBusqEmp] = useState('');
  const [verInactivosEmp, setVerInactivosEmp] = useState(true);
  const [empEditando, setEmpEditando] = useState(false);
  const [empEmpresa, setEmpEmpresa] = useState(session.empresaAlcance || empresasActivas[0]?.codigo || '001');
  const [empNumLocal, setEmpNumLocal] = useState('');
  const [empNombre, setEmpNombre] = useState('');
  const [empDep, setEmpDep] = useState('');
  const [empJornada, setEmpJornada] = useState('Normal');
  const [empHorMan, setEmpHorMan] = useState('08:00-14:00');
  const [empHorTar, setEmpHorTar] = useState('15:00-18:00');
  const [empHorasDia, setEmpHorasDia] = useState('8');
  const [empClaveNueva, setEmpClaveNueva] = useState('');
  const [verEmpClave, setVerEmpClave] = useState(false);
  const [empActivo, setEmpActivo] = useState(true);
  const [empAuto, setEmpAuto] = useState(true);

  const empleadosFiltrados = useMemo(() => {
    const q = busqEmp.trim().toLowerCase();
    return Object.values(empleados)
      .filter((e) => {
        const [cod] = separarClaveEmpleado(e.num_empleado);
        if (empresaAlcanceEfectiva && cod !== empresaAlcanceEfectiva) return false;
        if (!verInactivosEmp && !e.activo) return false;
        if (q) {
          const hay = `${e.num_empleado} ${e.nombre} ${e.departamento}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.num_empleado.localeCompare(b.num_empleado));
  }, [empleados, empresaAlcanceEfectiva, verInactivosEmp, busqEmp]);

  const limpiarFormEmpleado = () => {
    setEmpEditando(false);
    setEmpEmpresa(empresaAlcanceEfectiva || session.empresaAlcance || empresasActivas[0]?.codigo || '001');
    setEmpNumLocal('');
    setEmpNombre('');
    setEmpDep('');
    setEmpJornada('Normal');
    setEmpHorMan('08:00-14:00');
    setEmpHorTar('15:00-18:00');
    setEmpHorasDia('8');
    setEmpClaveNueva('');
    setEmpActivo(true);
    setEmpAuto(true);
  };

  const cargarEmpleadoEnForm = (e: Empleado) => {
    const [cod, local] = separarClaveEmpleado(e.num_empleado);
    setEmpEditando(true);
    setEmpEmpresa(cod);
    setEmpNumLocal(local);
    setEmpNombre(e.nombre);
    setEmpDep(e.departamento);
    setEmpJornada(e.jornada || 'Normal');
    setEmpHorMan(e.horario_manana || '');
    setEmpHorTar(e.horario_tarde || '');
    setEmpHorasDia(String(e.jornada_horas ?? 8));
    setEmpClaveNueva('');
    setEmpActivo(e.activo);
    setEmpAuto(e.marcaje_auto !== false);
  };

  const handleGuardarEmpleado = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const cod = (esSuper ? empEmpresa : session.empresaAlcance || empEmpresa).trim().toUpperCase();
    const local = empNumLocal.trim();
    if (!cod || !local || local.includes('.')) {
      setAvisoGlobal({tipo: 'error', texto: 'Indica la empresa y un nº de empleado válido (sin puntos).'});
      return;
    }
    if (!empNombre.trim()) {
      setAvisoGlobal({tipo: 'error', texto: 'El nombre y apellidos son obligatorios.'});
      return;
    }
    if (empHorMan.trim() && !HORARIO_RE.test(empHorMan.trim())) {
      setAvisoGlobal({tipo: 'error', texto: 'Horario de mañana no válido. Usa formato HH:MM-HH:MM (ej. 08:00-14:00).'});
      return;
    }
    if (empHorTar.trim() && !HORARIO_RE.test(empHorTar.trim())) {
      setAvisoGlobal({tipo: 'error', texto: 'Horario de tarde no válido. Usa formato HH:MM-HH:MM (ej. 15:00-18:00).'});
      return;
    }
    const key = claveEmpleado(cod, local);
    const existente = empleados[key];

    if (!esSuper && licenciaEmpresaActual && licenciaEmpresaActual.empresa === cod) {
      if (!licenciaEmpresaActual.permitir_gestion) {
        setAvisoGlobal({
          tipo: 'error',
          texto:
            licenciaEmpresaActual.mensaje ||
            `Licencia ${licenciaEmpresaActual.estado_efectivo}: la gestión de empleados está bloqueada para la empresa ${cod}.`,
        });
        return;
      }
      if (licenciaEmpresaActual.max_empleados > 0 && empActivo) {
        const otrosActivos = Object.values(empleados).filter(
          (e) =>
            separarClaveEmpleado(e.num_empleado)[0] === cod &&
            e.activo &&
            e.num_empleado !== key,
        ).length;
        if (otrosActivos + 1 > licenciaEmpresaActual.max_empleados) {
          setAvisoGlobal({
            tipo: 'error',
            texto: `Límite de empleados activos (${licenciaEmpresaActual.max_empleados}) alcanzado en la licencia de la empresa ${cod}. Contacta con soporte para ampliarla.`,
          });
          return;
        }
      }
    }

    if (!existente && !empClaveNueva.trim()) {
      setAvisoGlobal({tipo: 'error', texto: 'Para dar de alta un empleado nuevo debes asignar su contraseña personal.'});
      return;
    }

    const nuevaClave = empClaveNueva.trim();
    if (nuevaClave && nuevaClave.length < 4) {
      setAvisoGlobal({tipo: 'error', texto: 'La contraseña del empleado debe tener al menos 4 caracteres.'});
      return;
    }

    setOcupado(true);
    try {
      await adminGuardarEmpleado(cloudCfgAdmin, session, {
        num_empleado: key,
        nombre: empNombre.trim(),
        departamento: empDep.trim(),
        jornada: empJornada.trim() || 'Normal',
        horario_manana: empHorMan.trim(),
        horario_tarde: empHorTar.trim(),
        jornada_horas: Number(empHorasDia) > 0 ? Number(empHorasDia) : 8,
        clave: nuevaClave ? '__SERVER_AUTH__' : existente?.clave || '',
        activo: empActivo,
        marcaje_auto: empAuto,
        empresa: cod,
      });
      if (nuevaClave) {
        await adminEstablecerClaveEmpleado(cloudCfgAdmin, session, key, nuevaClave);
      }
      await onRefrescarPanel();
      setAvisoGlobal({
        tipo: 'ok',
        texto: nuevaClave
          ? `Empleado ${key} (${empNombre.trim()}) guardado con clave protegida en el servidor.`
          : `Empleado ${key} (${empNombre.trim()}) guardado en Supabase.`,
      });
      limpiarFormEmpleado();
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo guardar el empleado.'});
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- EMPRESAS STATE ----------------
  const [emprCodigo, setEmprCodigo] = useState(session.empresaAlcance || '');
  const [emprNombre, setEmprNombre] = useState('');
  const [emprActiva, setEmprActiva] = useState(true);
  const [emprAuto, setEmprAuto] = useState(true);
  const [emprTol, setEmprTol] = useState('');
  const [emprIcono, setEmprIcono] = useState('');
  const [emprAdminTarget, setEmprAdminTarget] = useState(session.empresaAlcance || empresasActivas[0]?.codigo || '001');
  const [emprAdminPass, setEmprAdminPass] = useState('');
  const [emprAdminEtq, setEmprAdminEtq] = useState('');
  const logoInputRef = useRef<HTMLInputElement>(null);

  const cargarEmpresaEnForm = (e: Empresa) => {
    setEmprCodigo(e.codigo);
    setEmprNombre(e.nombre);
    setEmprActiva(e.activa);
    setEmprAuto(e.marcaje_auto !== false);
    setEmprTol(e.tolerancia_min != null ? String(e.tolerancia_min) : '');
    setEmprIcono(e.icono_png_b64 || '');
  };

  const handleSubirLogo = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const b64 = await redimensionarLogoPngBase64(file);
      setEmprIcono(b64);
    } catch {
      setAvisoGlobal({tipo: 'error', texto: 'No se pudo procesar la imagen del logotipo.'});
    } finally {
      ev.target.value = '';
    }
  };

  const handleGuardarEmpresa = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const cod = emprCodigo.trim().toUpperCase();
    if (!cod || cod.includes('.') || cod.startsWith('__')) {
      setAvisoGlobal({tipo: 'error', texto: 'Código de empresa no válido (ej. 001, 002, B2C).'});
      return;
    }
    if (!emprNombre.trim()) {
      setAvisoGlobal({tipo: 'error', texto: 'El nombre de la empresa es obligatorio.'});
      return;
    }
    const tolNum = emprTol.trim() ? Number(emprTol.trim()) : null;
    if (tolNum !== null && (!Number.isFinite(tolNum) || tolNum < 1 || tolNum > 240)) {
      setAvisoGlobal({tipo: 'error', texto: 'La tolerancia debe estar entre 1 y 240 minutos (o vacío).'});
      return;
    }

    setOcupado(true);
    try {
      await adminGuardarEmpresa(cloudCfgAdmin, session, {
        codigo: cod,
        nombre: emprNombre.trim(),
        activa: emprActiva,
        marcaje_auto: emprAuto,
        tolerancia_min: tolNum,
        icono_png_b64: emprIcono,
        eliminada: false,
      });
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Empresa ${cod} - ${emprNombre.trim()} guardada correctamente.`});
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo guardar la empresa.'});
    } finally {
      setOcupado(false);
    }
  };

  const handleGuardarCredencialAdmin = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const target = esSuper ? emprAdminTarget.trim().toUpperCase() : session.empresaAlcance || '';
    if (!target || emprAdminPass.trim().length < 12) {
      setAvisoGlobal({tipo: 'error', texto: 'Indica destino y una contraseña de mínimo 12 caracteres.'});
      return;
    }
    setOcupado(true);
    try {
      await adminGuardarCredencialEmpresa(
        cloudCfgAdmin,
        session,
        target,
        emprAdminPass.trim(),
        emprAdminEtq.trim(),
      );
      setEmprAdminPass('');
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Contraseña de administración actualizada para ${target}.`});
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo actualizar la contraseña.'});
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- LICENCIAS STATE (__SUPER__) ----------------
  const hoyYmd = useMemo(() => dateKeyFromDate(new Date()), []);
  const sumarDiasYmd = (dias: number) => {
    const d = new Date();
    d.setDate(d.getDate() + dias);
    return dateKeyFromDate(d);
  };

  const [licEmpresa, setLicEmpresa] = useState(
    session.empresaAlcance || empresasActivas[0]?.codigo || '001',
  );
  const [licEstado, setLicEstado] = useState<EstadoLicencia>('PRUEBA');
  const [licFechaInicio, setLicFechaInicio] = useState(hoyYmd);
  const [licFechaExpira, setLicFechaExpira] = useState(() => sumarDiasYmd(30));
  const [licPerpetua, setLicPerpetua] = useState(false);
  const [licDiasGracia, setLicDiasGracia] = useState('15');
  const [licMaxEmpleados, setLicMaxEmpleados] = useState('0');
  const [licPermitirWeb, setLicPermitirWeb] = useState(true);
  const [licPermitirMovil, setLicPermitirMovil] = useState(true);
  const [licPermitirAuto, setLicPermitirAuto] = useState(true);
  const [licTitular, setLicTitular] = useState('');
  const [licNif, setLicNif] = useState('');
  const [licNotas, setLicNotas] = useState('');
  const [historialEquipos, setHistorialEquipos] = useState<HistorialEquipoNube[]>([]);
  const [historialConsultado, setHistorialConsultado] = useState(false);
  const [cargandoHistorial, setCargandoHistorial] = useState(false);

  const cargarLicenciaEnForm = (lic: LicenciaEmpresa) => {
    setLicEmpresa(lic.empresa);
    setLicEstado(lic.estado_configurado);
    setLicFechaInicio(lic.fecha_inicio || hoyYmd);
    const esPerp = !lic.fecha_expira;
    setLicPerpetua(esPerp);
    setLicFechaExpira(esPerp ? '' : lic.fecha_expira || '');
    setLicDiasGracia(String(lic.dias_gracia ?? 15));
    setLicMaxEmpleados(String(lic.max_empleados ?? 0));
    setLicPermitirWeb(lic.permitir_web !== false);
    setLicPermitirMovil(lic.permitir_movil !== false);
    setLicPermitirAuto(lic.permitir_auto_marcaje !== false);
    setLicTitular(lic.titular || '');
    setLicNif(lic.nif || '');
    setLicNotas(lic.notas || '');
  };

  const cargarLicenciaPorCodigo = (cod: string) => {
    const norm = cod.trim().toUpperCase();
    setLicEmpresa(norm);
    const match = licencias.find((l) => l.empresa === norm);
    if (match) {
      cargarLicenciaEnForm(match);
    } else {
      setLicEstado('PRUEBA');
      setLicFechaInicio(hoyYmd);
      setLicPerpetua(false);
      setLicFechaExpira(sumarDiasYmd(15));
      setLicDiasGracia('15');
      setLicMaxEmpleados('0');
      setLicPermitirWeb(true);
      setLicPermitirMovil(true);
      setLicPermitirAuto(true);
      setLicTitular('');
      setLicNif('');
      setLicNotas('');
    }
  };

  const parseCaducidadWindows = (
    raw: string,
  ): {perpetua: boolean; fechaYmd: string; esValida: boolean} => {
    const t = raw.trim().toUpperCase();
    if (!t) return {perpetua: false, fechaYmd: '', esValida: false};
    if (t.includes('PERPET') || t.includes('PERMANEN') || t.includes('ILIMIT')) {
      return {perpetua: true, fechaYmd: '', esValida: true};
    }
    const iso = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (iso) {
      return {perpetua: false, fechaYmd: `${iso[1]}-${iso[2]}-${iso[3]}`, esValida: true};
    }
    const es = t.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
    if (es) {
      return {perpetua: false, fechaYmd: `${es[3]}-${es[2]}-${es[1]}`, esValida: true};
    }
    return {perpetua: false, fechaYmd: '', esValida: false};
  };

  const handleConsultarHistorialWindows = async () => {
    if (!esSuper) return;
    setAvisoGlobal(null);
    setCargandoHistorial(true);
    try {
      const res = await adminListarHistorialEquipos(cloudCfgAdmin, session, 150);
      setHistorialConsultado(true);
      if (!res.existeTabla) {
        setHistorialEquipos([]);
        setAvisoGlobal({
          tipo: 'error',
          texto: 'La tabla historial_equipos no existe en Supabase.',
        });
        return;
      }
      // Agrupar por equipo_uuid conservando la fila más reciente (orden DESC desde SQL).
      const vistos = new Map<string, HistorialEquipoNube>();
      for (const item of res.equipos) {
        const key = item.equipo_uuid || item.id;
        if (!key || vistos.has(key)) continue;
        vistos.set(key, item);
      }
      const unicos = Array.from(vistos.values());
      setHistorialEquipos(unicos);
      setAvisoGlobal({
        tipo: 'ok',
        texto:
          unicos.length > 0
            ? `Se encontraron ${unicos.length} equipo(s) Windows en historial_equipos.`
            : 'No hay registros en historial_equipos todavía.',
      });
    } catch (err) {
      setAvisoGlobal({
        tipo: 'error',
        texto:
          err instanceof Error
            ? err.message
            : 'No se pudo consultar historial_equipos en Supabase.',
      });
    } finally {
      setCargandoHistorial(false);
    }
  };

  const aplicarVencimientoDesdeHistorial = (item: HistorialEquipoNube) => {
    const parsed = parseCaducidadWindows(item.caducidad_licencia);
    if (!parsed.esValida) {
      setAvisoGlobal({
        tipo: 'error',
        texto: `El valor «${item.caducidad_licencia || 'vacío'}» del equipo ${item.equipo_uuid} no contiene una fecha ni licencia perpetua reconocible.`,
      });
      return;
    }
    if (item.empresa && empresasActivas.some((e) => e.codigo === item.empresa)) {
      setLicEmpresa(item.empresa);
    }
    setLicEstado('ACTIVA');
    setLicFechaInicio(hoyYmd);
    setLicPerpetua(parsed.perpetua);
    setLicFechaExpira(parsed.perpetua ? '' : parsed.fechaYmd);
    if (item.max_empleados > 0) setLicMaxEmpleados(String(item.max_empleados));
    if (item.titular) setLicTitular(item.titular);
    setLicPermitirWeb(true);
    setLicPermitirMovil(true);
    setLicPermitirAuto(true);
    setLicNotas((prev) =>
      prev.trim()
        ? prev
        : `Importada de Windows (${item.equipo_uuid}): ${item.caducidad_licencia}`,
    );
    setAvisoGlobal({
      tipo: 'ok',
      texto: parsed.perpetua
        ? `Copiada licencia PERPETUA desde ${item.equipo_uuid}. Pulsa «Guardar licencia» para aplicarla.`
        : `Copiado vencimiento ${parsed.fechaYmd} desde ${item.equipo_uuid}. Pulsa «Guardar licencia» para aplicarlo.`,
    });
  };

  useEffect(() => {
    if (!esSuper || licencias.length === 0) return;
    const match = licencias.find((l) => l.empresa === licEmpresa) ?? licencias[0];
    if (match && !licTitular && !licNotas) {
      cargarLicenciaEnForm(match);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [esSuper, licencias.length]);

  const handleGuardarLicencia = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!esSuper) return;
    setAvisoGlobal(null);
    const cod = licEmpresa.trim().toUpperCase();
    if (!cod || cod.startsWith('__')) {
      setAvisoGlobal({tipo: 'error', texto: 'Selecciona una empresa válida para guardar su licencia.'});
      return;
    }
    const graciaNum = Math.min(180, Math.max(0, Number(licDiasGracia) || 0));
    const maxEmpNum = Math.max(0, Number(licMaxEmpleados) || 0);
    setOcupado(true);
    try {
      await adminGuardarLicencia(cloudCfgAdmin, session, {
        empresa: cod,
        estado: licEstado,
        fecha_inicio: licFechaInicio || hoyYmd,
        fecha_expira: licPerpetua || !licFechaExpira.trim() ? null : licFechaExpira.trim(),
        dias_gracia: graciaNum,
        max_empleados: maxEmpNum,
        permitir_web: licPermitirWeb,
        permitir_movil: licPermitirMovil,
        permitir_auto_marcaje: licPermitirAuto,
        titular: licTitular.trim(),
        nif: licNif.trim().toUpperCase(),
        notas: licNotas.trim(),
      });
      await onRefrescarPanel();
      setAvisoGlobal({
        tipo: 'ok',
        texto: `Licencia de empresa ${cod} actualizada (${licEstado}${licPerpetua ? ' · Perpetua' : ''}).`,
      });
    } catch (err) {
      setAvisoGlobal({
        tipo: 'error',
        texto: err instanceof Error ? err.message : 'No se pudo guardar la licencia.',
      });
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- CORRECCIONES STATE ----------------
  const [corrAccion, setCorrAccion] = useState<'ALTA' | 'MODIFICAR' | 'ANULAR'>('ALTA');
  const [corrEmp, setCorrEmp] = useState(
    prefillCorreccion?.numEmpleado || empleadosFiltrados[0]?.num_empleado || '',
  );
  const [corrRefUuid, setCorrRefUuid] = useState(prefillCorreccion?.refUuid || '');
  const [corrRegId, setCorrRegId] = useState<number | null>(prefillCorreccion?.registroId ?? null);
  const [corrFecha, setCorrFecha] = useState(() => dateKeyFromDate(new Date()));
  const [corrHora, setCorrHora] = useState('09:00:00');
  const [corrTipo, setCorrTipo] = useState<string>('ENTRADA');
  const [corrMotivo, setCorrMotivo] = useState('');
  const [corrDoc, setCorrDoc] = useState('');
  const [corrConforme, setCorrConforme] = useState(true);

  const eventosParaCorregir = useMemo(() => {
    if (!corrEmp) return [];
    const {eventos} = cargarEventosEfectivos(registros, correcciones, corrEmp);
    return eventos.slice(-40).reverse();
  }, [registros, correcciones, corrEmp]);

  const seleccionarEventoParaCorregir = (evId: string) => {
    const ev = eventosParaCorregir.find(
      (x) => (x.evento_uuid || x.id) === evId,
    );
    if (!ev) return;
    const dk = dateKeyFromDate(ev.dt);
    const hhmmss = `${String(ev.dt.getHours()).padStart(2, '0')}:${String(ev.dt.getMinutes()).padStart(2, '0')}:${String(ev.dt.getSeconds()).padStart(2, '0')}`;
    setCorrRefUuid(ev.evento_uuid || '');
    const numericId = Number(ev.id);
    setCorrRegId(Number.isFinite(numericId) ? numericId : null);
    setCorrFecha(dk);
    setCorrHora(hhmmss);
    setCorrTipo(ev.tipo);
    if (corrAccion === 'ALTA') setCorrAccion('MODIFICAR');
  };

  useEffect(() => {
    if (!prefillCorreccion) return;
    setSeccion('correcciones');
    setCorrEmp(prefillCorreccion.numEmpleado);
    const {eventos} = cargarEventosEfectivos(registros, correcciones, prefillCorreccion.numEmpleado);
    const encontrado = eventos.find(
      (x) =>
        (prefillCorreccion.refUuid && x.evento_uuid === prefillCorreccion.refUuid) ||
        (prefillCorreccion.registroId != null && Number(x.id) === prefillCorreccion.registroId),
    );
    if (encontrado) {
      const dk = dateKeyFromDate(encontrado.dt);
      const hhmmss = `${String(encontrado.dt.getHours()).padStart(2, '0')}:${String(encontrado.dt.getMinutes()).padStart(2, '0')}:${String(encontrado.dt.getSeconds()).padStart(2, '0')}`;
      setCorrRefUuid(encontrado.evento_uuid || '');
      const numericId = Number(encontrado.id);
      setCorrRegId(Number.isFinite(numericId) ? numericId : null);
      setCorrFecha(dk);
      setCorrHora(hhmmss);
      setCorrTipo(encontrado.tipo);
      setCorrAccion('MODIFICAR');
    } else {
      setCorrRefUuid(prefillCorreccion.refUuid || '');
      setCorrRegId(prefillCorreccion.registroId ?? null);
    }
  }, [prefillCorreccion, registros, correcciones]);

  const handleGuardarCorreccion = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const tipoDispActual = (dispositivoActual?.tipo || '').trim().toUpperCase();
    if (dispositivoActual && tipoDispActual !== 'PC' && tipoDispActual !== 'ADMIN_WEB') {
      setAvisoGlobal({
        tipo: 'error',
        texto: `Este navegador está registrado como ${tipoDispActual} y no puede crear correcciones. Ve a Gestión → Dispositivos y pulsa «Pasar a ADMIN_WEB» antes de corregir.`,
      });
      return;
    }
    const empObj = empleados[corrEmp];
    if (!empObj) {
      setAvisoGlobal({tipo: 'error', texto: 'Selecciona un empleado válido.'});
      return;
    }
    if (corrMotivo.trim().length < 10) {
      setAvisoGlobal({tipo: 'error', texto: 'El motivo legal es obligatorio (mínimo 10 caracteres).'});
      return;
    }
    if (corrAccion !== 'ALTA' && !corrRefUuid && corrRegId == null) {
      setAvisoGlobal({tipo: 'error', texto: 'Para modificar o anular, selecciona primero el evento afectado en el desplegable.'});
      return;
    }
    const fechaEs = corrAccion === 'ANULAR' ? '' : fechaInputAEs(corrFecha);
    const horaNorm =
      corrAccion === 'ANULAR'
        ? ''
        : corrHora.trim().length === 5
          ? `${corrHora.trim()}:00`
          : corrHora.trim();
    if (corrAccion !== 'ANULAR') {
      if (!fechaEs || !/^\d{2}:\d{2}:\d{2}$/.test(horaNorm)) {
        setAvisoGlobal({tipo: 'error', texto: 'Fecha o hora no válidas (HH:MM o HH:MM:SS).'});
        return;
      }
      const momDt = new Date(`${corrFecha}T${horaNorm}`);
      if (momDt.getTime() > Date.now() + 60_000) {
        setAvisoGlobal({tipo: 'error', texto: 'No se pueden registrar correcciones con fecha/hora futura.'});
        return;
      }
    }

    const propiasCorrs = correcciones
      .filter((c) => c.equipo_id === identidad.equipo_id && c.hash_ver === 3 && (c.seq ?? 0) > 0)
      .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
    const ultimaCorr = propiasCorrs[0] ?? null;

    const momUtcIso =
      corrAccion === 'ANULAR'
        ? undefined
        : new Date(`${corrFecha}T${horaNorm}`).toISOString().replace(/\.\d{3}Z$/, '+00:00');

    const firmada = crearCorreccionFirmadaV3({
      identidad,
      seqAnterior: ultimaCorr?.seq ?? 0,
      hashAnterior: ultimaCorr?.hash_evento ?? 'GENESIS',
      accion: corrAccion,
      numEmpleado: corrEmp,
      nombre: empObj.nombre,
      fecha: fechaEs,
      hora: horaNorm,
      tipoRegistro: corrAccion === 'ANULAR' ? '' : corrTipo,
      motivo: corrMotivo.trim(),
      documento: corrDoc.trim(),
      conforme: corrConforme,
      autor: esSuper ? 'Superusuario Web' : `Admin ${session.empresaAlcance}`,
      refUuid: corrAccion === 'ALTA' ? '' : corrRefUuid,
      registroId: corrAccion === 'ALTA' ? null : corrRegId,
      momentoUtc: momUtcIso,
    });

    setOcupado(true);
    try {
      await adminGuardarCorreccion(cloudCfgAdmin, session, firmada);
      setCorrMotivo('');
      setCorrDoc('');
      setCorrRefUuid('');
      setCorrRegId(null);
      onClearPrefillCorreccion?.();
      await onRefrescarPanel();
      setAvisoGlobal({
        tipo: 'ok',
        texto: `Corrección ${corrAccion} firmada con Ed25519 (seq #${firmada.seq}) y guardada en Supabase.`,
      });
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo guardar la corrección.'});
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- FESTIVOS STATE ----------------
  const [festDestino, setFestDestino] = useState(
    `__EMPRESA__:${session.empresaAlcance || empresasActivas[0]?.codigo || '001'}`,
  );
  const [festDesde, setFestDesde] = useState(() => dateKeyFromDate(new Date()));
  const [festHasta, setFestHasta] = useState(() => dateKeyFromDate(new Date()));
  const [festDesc, setFestDesc] = useState('');

  const festivosFiltrados = useMemo(
    () =>
      festivos.filter((f) => !empresaAlcanceEfectiva || f.empresa === empresaAlcanceEfectiva),
    [festivos, empresaAlcanceEfectiva],
  );

  const handleGuardarFestivos = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const fechas = expandirRangoFechasEs(festDesde, festHasta || festDesde);
    if (fechas.length === 0) {
      setAvisoGlobal({tipo: 'error', texto: 'Indica un rango de fechas válido (Desde <= Hasta).'});
      return;
    }
    setOcupado(true);
    try {
      const n = await adminGuardarFestivos(cloudCfgAdmin, session, festDestino, fechas, festDesc.trim());
      setFestDesc('');
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Guardados ${n} día(s) festivo(s) en Supabase.`});
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudieron guardar los festivos.'});
    } finally {
      setOcupado(false);
    }
  };

  const handleEliminarFestivo = async (numEmp: string, fechaEs: string) => {
    setOcupado(true);
    setAvisoGlobal(null);
    try {
      await adminEliminarFestivo(cloudCfgAdmin, session, numEmp, fechaEs);
      await onRefrescarPanel();
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo eliminar el festivo.'});
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- DISPOSITIVOS STATE ----------------
  const [dispEmpresa, setDispEmpresa] = useState(session.empresaAlcance || empresasActivas[0]?.codigo || '001');
  const [dispCodigo, setDispCodigo] = useState('');
  const [dispTipo, setDispTipo] = useState('MOVIL');
  const [dispNombre, setDispNombre] = useState('');

  const dispositivosFiltrados = useMemo(
    () =>
      dispositivos.filter(
        (d) => !empresaAlcanceEfectiva || (d.empresa || '').toUpperCase() === empresaAlcanceEfectiva,
      ),
    [dispositivos, empresaAlcanceEfectiva],
  );

  const dispositivoActual = useMemo(
    () => dispositivos.find((d) => d.equipo_id === identidad.equipo_id) ?? null,
    [dispositivos, identidad.equipo_id],
  );

  const handleEnrolarEste = async () => {
    setAvisoGlobal(null);
    const empTarget = esSuper
      ? dispEmpresa || empresasActivas[0]?.codigo || '001'
      : session.empresaAlcance || '001';
    setOcupado(true);
    try {
      await adminGuardarDispositivo(cloudCfgAdmin, session, {
        equipo_id: identidad.equipo_id,
        empresa: empTarget,
        clave_publica: identidad.clave_publica_hex,
        tipo: 'ADMIN_WEB',
        nombre:
          dispNombre.trim() ||
          dispositivoActual?.nombre ||
          `Web Admin (${navigator.platform || 'Navegador'})`,
      });
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Este navegador quedó autorizado como ADMIN_WEB para ${empTarget}.`});
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo enrolar el dispositivo.'});
    } finally {
      setOcupado(false);
    }
  };

  const handleEnrolarManual = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const [eqId, pub] = dispCodigo.trim().split(':');
    if (!eqId || !pub || pub.length !== 64) {
      setAvisoGlobal({tipo: 'error', texto: 'El código debe tener formato equipo_id:clave_publica_hex (64 caracteres).'});
      return;
    }
    const empTarget = esSuper ? dispEmpresa : session.empresaAlcance || '001';
    setOcupado(true);
    try {
      await adminGuardarDispositivo(cloudCfgAdmin, session, {
        equipo_id: eqId.trim(),
        empresa: empTarget,
        clave_publica: pub.trim().toLowerCase(),
        tipo: dispTipo,
        nombre: dispNombre.trim() || 'Móvil / Tablet ACE',
      });
      setDispCodigo('');
      setDispNombre('');
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Dispositivo ${eqId.slice(0, 8)}… enrolado en ${empTarget}.`});
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo enrolar el dispositivo.'});
    } finally {
      setOcupado(false);
    }
  };

  const handleToggleRevocarDisp = async (d: DispositivoNube) => {
    setOcupado(true);
    setAvisoGlobal(null);
    try {
      await adminRevocarDispositivo(cloudCfgAdmin, session, d.equipo_id, !d.revocado_en);
      await onRefrescarPanel();
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo cambiar el estado del dispositivo.'});
    } finally {
      setOcupado(false);
    }
  };

  const handleCambiarTipoDisp = async (d: DispositivoNube, nuevoTipo: 'ADMIN_WEB' | 'MOVIL') => {
    setOcupado(true);
    setAvisoGlobal(null);
    try {
      await adminGuardarDispositivo(cloudCfgAdmin, session, {
        equipo_id: d.equipo_id,
        empresa: d.empresa || session.empresaAlcance || empresasActivas[0]?.codigo || '001',
        clave_publica: d.clave_publica,
        tipo: nuevoTipo,
        nombre: d.nombre || (nuevoTipo === 'ADMIN_WEB' ? 'Web Admin' : 'Móvil / Tablet ACE'),
      });
      await onRefrescarPanel();
      setAvisoGlobal({
        tipo: 'ok',
        texto: `Dispositivo ${d.equipo_id.slice(0, 8)}… actualizado a ${nuevoTipo}.`,
      });
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudo actualizar el tipo de dispositivo.'});
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- REGLAS & AUTO-MARCAJE STATE ----------------
  const reglaTargetEmp = empresaAlcanceEfectiva || (esSuper ? '__GLOBAL__' : session.empresaAlcance || '001');
  const reglaActual = useMemo(() => {
    const exacta = reglas.find((r) => r.empresa === reglaTargetEmp);
    const global = reglas.find((r) => r.empresa === '__GLOBAL__');
    return (
      exacta ??
      global ?? {
        empresa: reglaTargetEmp,
        auto_marcaje_activo: true,
        auto_marcaje_tolerancia_min: 15,
        auto_marcaje_dias: [0, 1, 2, 3, 4],
        pausa_computa: false,
        fuera_horario_margen_min: 15,
        zona_horaria: 'Europe/Madrid',
      }
    );
  }, [reglas, reglaTargetEmp]);

  const [rAutoActivo, setRAutoActivo] = useState(reglaActual.auto_marcaje_activo);
  const [rTolMin, setRTolMin] = useState(String(reglaActual.auto_marcaje_tolerancia_min));
  const [rDias, setRDias] = useState<number[]>(reglaActual.auto_marcaje_dias);
  const [rPausaComputa, setRPausaComputa] = useState(reglaActual.pausa_computa);
  const [rMargenFh, setRMargenFh] = useState(String(reglaActual.fuera_horario_margen_min));
  const [rZona, setRZona] = useState(reglaActual.zona_horaria || 'Europe/Madrid');
  const [resultadoAuto, setResultadoAuto] = useState<string>('');

  const sincronizarFormReglasConTarget = (empTarget: string) => {
    const found =
      reglas.find((r) => r.empresa === empTarget) ??
      reglas.find((r) => r.empresa === '__GLOBAL__');
    if (found) {
      setRAutoActivo(found.auto_marcaje_activo);
      setRTolMin(String(found.auto_marcaje_tolerancia_min));
      setRDias(found.auto_marcaje_dias);
      setRPausaComputa(found.pausa_computa);
      setRMargenFh(String(found.fuera_horario_margen_min));
      setRZona(found.zona_horaria || 'Europe/Madrid');
    }
  };

  useEffect(() => {
    setRAutoActivo(reglaActual.auto_marcaje_activo);
    setRTolMin(String(reglaActual.auto_marcaje_tolerancia_min));
    setRDias(reglaActual.auto_marcaje_dias);
    setRPausaComputa(reglaActual.pausa_computa);
    setRMargenFh(String(reglaActual.fuera_horario_margen_min));
    setRZona(reglaActual.zona_horaria || 'Europe/Madrid');
  }, [reglaActual]);

  const handleToggleDia = (dia: number) => {
    setRDias((prev) =>
      prev.includes(dia) ? prev.filter((x) => x !== dia) : [...prev, dia].sort((a, b) => a - b),
    );
  };

  const handleGuardarReglas = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setOcupado(true);
    setAvisoGlobal(null);
    try {
      await adminGuardarReglas(cloudCfgAdmin, session, {
        empresa: reglaTargetEmp,
        auto_marcaje_activo: rAutoActivo,
        auto_marcaje_tolerancia_min: Number(rTolMin) || 15,
        auto_marcaje_dias: rDias,
        pausa_computa: rPausaComputa,
        fuera_horario_margen_min: Number(rMargenFh) || 15,
        zona_horaria: rZona,
      });
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Reglas guardadas en Supabase para ${reglaTargetEmp}.`});
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'No se pudieron guardar las reglas.'});
    } finally {
      setOcupado(false);
    }
  };

  const handleEjecutarAutoNube = async () => {
    setOcupado(true);
    setAvisoGlobal(null);
    setResultadoAuto('');
    try {
      const res = await adminProcesarMarcajesAutomaticos(
        cloudCfgAdmin,
        session,
        empresaAlcanceEfectiva || undefined,
      );
      await onRefrescarPanel();
      if (res.total === 0) {
        setResultadoAuto('Revisión completada: no había marcajes automáticos pendientes en esta franja.');
      } else {
        const resumen = res.generados
          .map((g) => `${g.num_empleado} (${g.tipo} ${g.fecha} ${g.hora})`)
          .join(', ');
        setResultadoAuto(`Generados ${res.total} marcaje(s) automático(s): ${resumen}`);
      }
    } catch (err) {
      setAvisoGlobal({tipo: 'error', texto: err instanceof Error ? err.message : 'Error al ejecutar marcaje automático en Supabase.'});
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- PERMISOS Y CONCEPTOS STATE ----------------
  const [permFiltroEstado, setPermFiltroEstado] = useState<'TODOS' | EstadoPermiso>('PENDIENTE');
  const [permReclasificarId, setPermReclasificarId] = useState<string>('');
  const [permReclasificarConceptoId, setPermReclasificarConceptoId] = useState<string>('');
  const [permReclasificarJust, setPermReclasificarJust] = useState<string>('');

  const conceptosVisibles = useMemo(() => {
    const scope = empresaAlcanceEfectiva;
    return conceptosPermiso
      .filter((c) => !scope || c.empresa === '__GLOBAL__' || c.empresa === scope)
      .sort((a, b) => {
        if (a.empresa !== b.empresa) {
          if (a.empresa === '__GLOBAL__') return 1;
          if (b.empresa === '__GLOBAL__') return -1;
          return a.empresa.localeCompare(b.empresa);
        }
        return a.nombre.localeCompare(b.nombre);
      });
  }, [conceptosPermiso, empresaAlcanceEfectiva]);

  const conceptosActivosParaPerm = useMemo(
    () => conceptosVisibles.filter((c) => c.activo),
    [conceptosVisibles],
  );

  const [permEmp, setPermEmp] = useState<string>('');
  const [permConceptoId, setPermConceptoId] = useState<string>('');
  const [permFecha, setPermFecha] = useState<string>(() => dateKeyFromDate(new Date()));
  const [permHoraIni, setPermHoraIni] = useState<string>('09:00');
  const [permHoraFin, setPermHoraFin] = useState<string>('10:00');
  const [permOrigen, setPermOrigen] = useState<OrigenPermiso>('ADMIN_PREAUTORIZADO');
  const [permEstadoForm, setPermEstadoForm] = useState<EstadoPermiso>('APROBADO');
  const [permMotivo, setPermMotivo] = useState<string>('');
  const [permJustificante, setPermJustificante] = useState<string>('');

  const [concEditId, setConcEditId] = useState<string>('');
  const [concEmpresa, setConcEmpresa] = useState<string>(
    session.empresaAlcance || empresasActivas[0]?.codigo || '__GLOBAL__',
  );
  const [concCodigo, setConcCodigo] = useState<string>('');
  const [concNombre, setConcNombre] = useState<string>('');
  const [concComputo, setConcComputo] = useState<ComputoPermiso>('PERMISO_RETRIBUIDO');
  const [concReqAprob, setConcReqAprob] = useState<boolean>(true);
  const [concReqJust, setConcReqJust] = useState<boolean>(false);
  const [concActivo, setConcActivo] = useState<boolean>(true);

  useEffect(() => {
    if (!permEmp && empleadosFiltrados.length > 0) {
      setPermEmp(empleadosFiltrados[0].num_empleado);
    }
  }, [permEmp, empleadosFiltrados]);

  useEffect(() => {
    if (
      (!permConceptoId || !conceptosActivosParaPerm.some((c) => c.id === permConceptoId)) &&
      conceptosActivosParaPerm.length > 0
    ) {
      setPermConceptoId(conceptosActivosParaPerm[0].id);
    }
  }, [permConceptoId, conceptosActivosParaPerm]);

  const permisosFiltrados = useMemo(() => {
    return permisos
      .filter((p) => !empresaAlcanceEfectiva || p.empresa === empresaAlcanceEfectiva)
      .filter((p) => permFiltroEstado === 'TODOS' || p.estado === permFiltroEstado)
      .slice()
      .sort((a, b) => {
        const da = parseFechaHoraEs(a.fecha, a.hora_inicio || '00:00:00')?.getTime() ?? 0;
        const db = parseFechaHoraEs(b.fecha, b.hora_inicio || '00:00:00')?.getTime() ?? 0;
        return db - da;
      });
  }, [permisos, empresaAlcanceEfectiva, permFiltroEstado]);

  const pendientesPermCount = useMemo(
    () =>
      permisos.filter(
        (p) =>
          p.estado === 'PENDIENTE' &&
          (!empresaAlcanceEfectiva || p.empresa === empresaAlcanceEfectiva),
      ).length,
    [permisos, empresaAlcanceEfectiva],
  );

  const limpiarFormConcepto = () => {
    setConcEditId('');
    setConcEmpresa(
      esSuper
        ? empresaAlcanceEfectiva || '__GLOBAL__'
        : session.empresaAlcance || empresasActivas[0]?.codigo || '001',
    );
    setConcCodigo('');
    setConcNombre('');
    setConcComputo('PERMISO_RETRIBUIDO');
    setConcReqAprob(true);
    setConcReqJust(false);
    setConcActivo(true);
  };

  const cargarConceptoEnForm = (c: ConceptoPermisoNube) => {
    setConcEditId(c.id);
    setConcEmpresa(c.empresa);
    setConcCodigo(c.codigo);
    setConcNombre(c.nombre);
    setConcComputo(c.computo);
    setConcReqAprob(c.requiere_aprobacion);
    setConcReqJust(c.requiere_justificante);
    setConcActivo(c.activo);
  };

  const handleResolverPermiso = async (
    p: PermisoNube,
    nuevoEstado: EstadoPermiso,
    conceptoOverride?: string,
    justOverride?: string,
  ) => {
    setOcupado(true);
    setAvisoGlobal(null);
    try {
      await adminResolverPermiso(cloudCfgAdmin, session, {
        id: p.id,
        estado: nuevoEstado,
        concepto_id: conceptoOverride || null,
        justificante: justOverride !== undefined ? justOverride : null,
      });
      setPermReclasificarId('');
      await onRefrescarPanel();
      setAvisoGlobal({
        tipo: 'ok',
        texto: `Permiso de ${p.num_empleado} (${p.fecha}) marcado como ${nuevoEstado}.`,
      });
    } catch (err) {
      setAvisoGlobal({
        tipo: 'error',
        texto: err instanceof Error ? err.message : 'No se pudo actualizar el permiso.',
      });
    } finally {
      setOcupado(false);
    }
  };

  const handleGuardarPermisoAdmin = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const fechaEs = fechaInputAEs(permFecha);
    if (!permEmp || !permConceptoId || !fechaEs) {
      setAvisoGlobal({tipo: 'error', texto: 'Selecciona empleado, concepto y fecha válidos.'});
      return;
    }
    const hIni = permHoraIni.length === 5 ? `${permHoraIni}:00` : permHoraIni;
    const hFin = permHoraFin ? (permHoraFin.length === 5 ? `${permHoraFin}:00` : permHoraFin) : '';
    const tIni = parseFechaHoraEs(fechaEs, hIni);
    const tFin = hFin ? parseFechaHoraEs(fechaEs, hFin) : null;
    if (!tIni || (hFin && (!tFin || tFin <= tIni))) {
      setAvisoGlobal({
        tipo: 'error',
        texto: 'La hora de fin debe ser posterior a la hora de inicio.',
      });
      return;
    }
    setOcupado(true);
    try {
      await adminGuardarPermiso(cloudCfgAdmin, session, {
        num_empleado: permEmp,
        concepto_id: permConceptoId,
        fecha: fechaEs,
        hora_inicio: hIni,
        hora_fin: hFin,
        motivo: permMotivo.trim(),
        justificante: permJustificante.trim(),
        origen: permOrigen,
        estado: permEstadoForm,
      });
      setPermMotivo('');
      setPermJustificante('');
      await onRefrescarPanel();
      setAvisoGlobal({
        tipo: 'ok',
        texto: `Permiso guardado para ${permEmp} (${fechaEs} ${hIni.slice(0, 5)}${hFin ? `–${hFin.slice(0, 5)}` : ''}).`,
      });
    } catch (err) {
      setAvisoGlobal({
        tipo: 'error',
        texto: err instanceof Error ? err.message : 'No se pudo guardar el permiso.',
      });
    } finally {
      setOcupado(false);
    }
  };

  const handleGuardarConcepto = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setAvisoGlobal(null);
    const cod = concCodigo.trim().toUpperCase().replace(/\s+/g, '_');
    if (!cod || !concNombre.trim()) {
      setAvisoGlobal({tipo: 'error', texto: 'Indica código interno y nombre visible del concepto.'});
      return;
    }
    const empTarget = esSuper
      ? concEmpresa.trim().toUpperCase() || '__GLOBAL__'
      : session.empresaAlcance || '001';
    setOcupado(true);
    try {
      await adminGuardarConcepto(cloudCfgAdmin, session, {
        id: concEditId || undefined,
        empresa: empTarget,
        codigo: cod,
        nombre: concNombre.trim(),
        computo: concComputo,
        requiere_aprobacion: concReqAprob,
        requiere_justificante: concReqJust,
        activo: concActivo,
      });
      limpiarFormConcepto();
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Concepto "${concNombre.trim()}" guardado en Supabase.`});
    } catch (err) {
      setAvisoGlobal({
        tipo: 'error',
        texto: err instanceof Error ? err.message : 'No se pudo guardar el concepto.',
      });
    } finally {
      setOcupado(false);
    }
  };

  const handleEliminarConcepto = async (c: ConceptoPermisoNube) => {
    setOcupado(true);
    setAvisoGlobal(null);
    try {
      await adminEliminarConcepto(cloudCfgAdmin, session, c.id);
      if (concEditId === c.id) limpiarFormConcepto();
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Concepto "${c.nombre}" eliminado.`});
    } catch (err) {
      setAvisoGlobal({
        tipo: 'error',
        texto: err instanceof Error ? err.message : 'No se pudo eliminar el concepto.',
      });
    } finally {
      setOcupado(false);
    }
  };

  // ---------------- AUDITORIA / INTEGRIDAD / BACKUP ----------------
  const [informeIntegridad, setInformeIntegridad] = useState<IntegridadInforme | null>(null);
  const [sqlCopiado, setSqlCopiado] = useState(false);
  const [sqlPartes, setSqlPartes] = useState<string[]>([]);
  const [sqlPartesCargando, setSqlPartesCargando] = useState(false);
  const [sqlPartesError, setSqlPartesError] = useState('');
  const [sqlParteCopiada, setSqlParteCopiada] = useState<number | null>(null);

  const compactarBloqueSql = (bloque: string): string =>
    bloque
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('--'))
      .join('\n');

  const dividirSqlEnPartes = (sql: string, maxChars = 11_500): string[] => {
    const lineas = sql.split('\n');
    const sentencias: string[] = [];
    let buf: string[] = [];
    let enBloqueDolar = false;
    for (let i = 0; i < lineas.length; i += 1) {
      const linea = lineas[i];
      buf.push(linea);
      const soloCodigo = linea.split('--')[0];
      const marcasDolar = soloCodigo.match(/\$\$/g);
      if (marcasDolar && marcasDolar.length % 2 === 1) {
        enBloqueDolar = !enBloqueDolar;
      }
      if (!enBloqueDolar && soloCodigo.trim().endsWith(';')) {
        const compacta = compactarBloqueSql(buf.join('\n'));
        if (compacta) sentencias.push(compacta);
        buf = [];
      }
    }
    if (buf.length > 0) {
      const compacta = compactarBloqueSql(buf.join('\n'));
      if (compacta) sentencias.push(compacta);
    }
    const partes: string[] = [];
    let actual = '';
    for (const st of sentencias) {
      const sep = actual ? '\n\n' : '';
      if (actual && actual.length + sep.length + st.length > maxChars) {
        partes.push(actual);
        actual = st;
      } else {
        actual += sep + st;
      }
    }
    if (actual.trim()) {
      partes.push(actual);
    }
    return partes;
  };

  const fetchSqlTexto = async (): Promise<string> => {
    const candidatos = [
      `${import.meta.env.BASE_URL}supabase_admin_v4.sql`,
      './supabase_admin_v4.sql',
      '/supabase_admin_v4.sql',
    ];
    for (const url of candidatos) {
      try {
        const resp = await fetch(url, {cache: 'no-store'});
        if (!resp.ok) continue;
        const txt = await resp.text();
        if (txt && txt.includes('CREATE TABLE') && !txt.trimStart().startsWith('<!')) {
          return txt;
        }
      } catch {
        // probar siguiente ruta
      }
    }
    throw new Error('No se pudo cargar supabase_admin_v4.sql.');
  };

  const cargarSqlPartes = async (): Promise<string[]> => {
    setSqlPartesCargando(true);
    setSqlPartesError('');
    try {
      const text = await fetchSqlTexto();
      const partes = dividirSqlEnPartes(text);
      setSqlPartes(partes);
      return partes;
    } catch (err) {
      setSqlPartesError(
        err instanceof Error ? err.message : 'No se pudo cargar supabase_admin_v4.sql.',
      );
      return [];
    } finally {
      setSqlPartesCargando(false);
    }
  };

  useEffect(() => {
    if (seccion !== 'auditoria' || sqlPartes.length > 0) return;
    void cargarSqlPartes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seccion]);

  const handleEjecutarIntegridad = () => {
    const inf = verificarIntegridadSistema({
      registros: empresaAlcanceEfectiva
        ? registros.filter((r) => separarClaveEmpleado(r.num_empleado)[0] === empresaAlcanceEfectiva)
        : registros,
      correcciones: empresaAlcanceEfectiva
        ? correcciones.filter((c) => separarClaveEmpleado(c.num_empleado)[0] === empresaAlcanceEfectiva)
        : correcciones,
      dispositivos: dispositivosFiltrados,
      identidadLocal: identidad,
    });
    setInformeIntegridad(inf);
  };

  const handleDescargarBackupJson = () => {
    const payload = {
      generado_utc: new Date().toISOString(),
      rol: session.rol,
      empresa_alcance: empresaAlcanceEfectiva || 'TODAS',
      empresas: empresasActivas,
      empleados: Object.fromEntries(empleadosFiltrados.map((e) => [e.num_empleado, e])),
      registros: empresaAlcanceEfectiva
        ? registros.filter((r) => separarClaveEmpleado(r.num_empleado)[0] === empresaAlcanceEfectiva)
        : registros,
      correcciones: empresaAlcanceEfectiva
        ? correcciones.filter((c) => separarClaveEmpleado(c.num_empleado)[0] === empresaAlcanceEfectiva)
        : correcciones,
      conceptos_permiso: conceptosVisibles,
      permisos: empresaAlcanceEfectiva
        ? permisos.filter((p) => p.empresa === empresaAlcanceEfectiva)
        : permisos,
      festivos: festivosFiltrados,
      reglas,
      dispositivos: dispositivosFiltrados,
      auditoria,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {type: 'application/json;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ACE_Backup_${empresaAlcanceEfectiva || 'GLOBAL'}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopiarSql = async () => {
    try {
      const text = await fetchSqlTexto();
      await navigator.clipboard.writeText(text);
      setSqlCopiado(true);
      window.setTimeout(() => setSqlCopiado(false), 2500);
    } catch {
      setAvisoGlobal({tipo: 'error', texto: 'No se pudo copiar supabase_admin_v4.sql.'});
    }
  };

  const copiarTextoSeguro = async (texto: string): Promise<void> => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(texto);
        return;
      } catch {
        // continuar con fallback textarea
      }
    }
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!ok) {
      throw new Error('No se pudo copiar al portapapeles.');
    }
  };

  const handleCopiarParteSql = async (indice: number) => {
    try {
      const partes = sqlPartes.length > 0 ? sqlPartes : await cargarSqlPartes();
      const bloque = partes[indice];
      if (!bloque) return;
      await copiarTextoSeguro(bloque);
      setSqlParteCopiada(indice);
      setAvisoGlobal({
        tipo: 'ok',
        texto: `Parte ${indice + 1} de ${partes.length} copiada (${Math.round(bloque.length / 1000)} KB). Borra el editor de Supabase, pega y pulsa Run.`,
      });
      window.setTimeout(() => {
        setSqlParteCopiada((prev) => (prev === indice ? null : prev));
      }, 3000);
    } catch {
      setAvisoGlobal({tipo: 'error', texto: 'No se pudo copiar esa parte del SQL.'});
    }
  };

  const handleDescargarSql = async () => {
    try {
      const text = await fetchSqlTexto();
      const blob = new Blob([text], {type: 'text/sql;charset=utf-8;'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'supabase_admin_v4.sql';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setAvisoGlobal({tipo: 'error', texto: 'No se pudo descargar supabase_admin_v4.sql.'});
    }
  };

  const handleDescargarWindows = async () => {
    try {
      await descargarZipEstatico('marcaje20_13_1.zip');
    } catch (err) {
      setAvisoGlobal({
        tipo: 'error',
        texto: err instanceof Error ? err.message : 'No se pudo descargar marcaje20_13_1.zip.',
      });
    }
  };

  const seccionesNav: Array<{id: GestionSeccion; label: string; icon: typeof Users}> = [
    {id: 'empleados', label: 'Empleados', icon: Users},
    {id: 'empresas', label: esSuper ? 'Empresas' : 'Mi Empresa', icon: Building2},
    ...(esSuper ? [{id: 'licencias' as const, label: 'Licencias', icon: CreditCard}] : []),
    {id: 'correcciones', label: 'Correcciones', icon: FileEdit},
    {
      id: 'permisos',
      label: pendientesPermCount > 0 ? `Permisos (${pendientesPermCount})` : 'Permisos',
      icon: ClipboardCheck,
    },
    {id: 'festivos', label: 'Festivos', icon: CalendarDays},
    {id: 'dispositivos', label: 'Dispositivos', icon: Smartphone},
    {id: 'reglas', label: 'Marcaje Auto', icon: Bot},
    {id: 'auditoria', label: 'Integridad y Backup', icon: ShieldCheck},
  ];

  const corrLista = useMemo(
    () =>
      correcciones
        .filter((c) => !empresaAlcanceEfectiva || separarClaveEmpleado(c.num_empleado)[0] === empresaAlcanceEfectiva)
        .slice(-30)
        .reverse(),
    [correcciones, empresaAlcanceEfectiva],
  );

  return (
    <div className="space-y-5">
      {/* Admin Workspace Header */}
      <section className="bg-white rounded-2xl border border-slate-200 p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              {esSuper ? 'Panel Superusuario ACE' : `Gestión de Empresa ${session.empresaAlcance}`}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {session.etiqueta} · {empleadosFiltrados.length} empleado(s) · {dispositivosFiltrados.length} dispositivo(s) · {festivosFiltrados.length} festivo(s)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {esSuper && (
              <select
                aria-label="Filtrar por empresa"
                value={empresaFiltro}
                onChange={(e) => {
                  const val = e.target.value;
                  setEmpresaFiltro(val);
                  sincronizarFormReglasConTarget(val === 'TODAS' ? '__GLOBAL__' : val);
                  if (val !== 'TODAS') {
                    setEmpEmpresa(val);
                    setDispEmpresa(val);
                    setFestDestino(`__EMPRESA__:${val}`);
                    setEmprAdminTarget(val);
                    cargarLicenciaPorCodigo(val);
                    if (!concEditId) setConcEmpresa(val);
                    const encontrada = empresasActivas.find((emp) => emp.codigo === val);
                    if (encontrada) cargarEmpresaEnForm(encontrada);
                  } else if (!concEditId) {
                    setConcEmpresa('__GLOBAL__');
                  }
                }}
                className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800"
              >
                <option value="TODAS">Todas las empresas</option>
                {empresasActivas.map((e) => (
                  <option key={e.codigo} value={e.codigo}>
                    {e.codigo} - {e.nombre}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              disabled={sincronizando || ocupado}
              onClick={() => void onRefrescarPanel()}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${sincronizando ? 'animate-spin' : ''}`} />
              <span>Recargar nube</span>
            </button>

            <button
              type="button"
              onClick={onCerrarSesion}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Cerrar sesión</span>
            </button>
          </div>
        </div>

        {avisoGlobal && (
          <div
            role="status"
            className={`mt-4 rounded-xl border px-4 py-2.5 text-xs font-medium ${
              avisoGlobal.tipo === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-rose-50 border-rose-200 text-rose-950'
            }`}
          >
            {avisoGlobal.texto}
          </div>
        )}

        {!esSuper && licenciaEmpresaActual && (
          <div
            className={`mt-4 rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
              licenciaEmpresaActual.estado_efectivo === 'SUSPENDIDA'
                ? 'bg-rose-50 border-rose-200 text-rose-950'
                : licenciaEmpresaActual.estado_efectivo === 'GRACIA' ||
                    licenciaEmpresaActual.estado_efectivo === 'RESTRINGIDA' ||
                    (licenciaEmpresaActual.estado_efectivo === 'PRUEBA' &&
                      licenciaEmpresaActual.dias_restantes !== null &&
                      licenciaEmpresaActual.dias_restantes <= 7)
                  ? 'bg-amber-50 border-amber-200 text-amber-950'
                  : 'bg-slate-50 border-slate-200 text-slate-800'
            }`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 opacity-80" />
              <div className="min-w-0">
                <p className="font-bold">
                  Licencia {licenciaEmpresaActual.estado_efectivo} · Empresa {licenciaEmpresaActual.empresa}
                </p>
                <p className="opacity-90 mt-0.5 break-words">{licenciaEmpresaActual.mensaje}</p>
              </div>
            </div>
            <div className="text-[11px] font-medium tabular-nums sm:text-right shrink-0">
              <p>
                Empleados activos: {licenciaEmpresaActual.empleados_activos}
                {licenciaEmpresaActual.max_empleados > 0
                  ? ` / ${licenciaEmpresaActual.max_empleados}`
                  : ' (ilimitado)'}
              </p>
              <p className="opacity-80">
                Web: {licenciaEmpresaActual.permitir_web ? 'Sí' : 'No'} · Móvil:{' '}
                {licenciaEmpresaActual.permitir_movil ? 'Sí' : 'No'} · Auto:{' '}
                {licenciaEmpresaActual.permitir_auto_marcaje ? 'Sí' : 'No'}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Workspace Split: Sidebar + Active Module */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Section Navigation */}
        <aside className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 p-2">
          <nav aria-label="Módulos de gestión" className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0">
            {seccionesNav.map((item) => {
              const Icon = item.icon;
              const active = seccion === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSeccion(item.id)}
                  className={`min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#0F3D6E] text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Active Module Content */}
        <div className="lg:col-span-9 space-y-5">
          {/* ---------------- 1. EMPLEADOS ---------------- */}
          {seccion === 'empleados' && (
            <>
              <section className="bg-white rounded-2xl border border-slate-200 p-5">
                <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100">
                  <h2 className="text-base font-bold text-slate-900">
                    {empEditando ? `Editar empleado ${empEmpresa}.${empNumLocal}` : 'Nuevo empleado'}
                  </h2>
                  {empEditando && (
                    <button
                      type="button"
                      onClick={limpiarFormEmpleado}
                      className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Nuevo</span>
                    </button>
                  )}
                </div>

                <form onSubmit={handleGuardarEmpleado} className="mt-4 grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-3">
                    <label htmlFor="g-emp-cod" className="block text-xs font-semibold text-slate-700 mb-1">
                      Empresa
                    </label>
                    <select
                      id="g-emp-cod"
                      value={esSuper ? empEmpresa : session.empresaAlcance || empEmpresa}
                      disabled={!esSuper || empEditando}
                      onChange={(e) => setEmpEmpresa(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm disabled:bg-slate-100"
                    >
                      {empresasActivas.map((e) => (
                        <option key={e.codigo} value={e.codigo}>
                          {e.codigo} - {e.nombre}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="g-emp-num" className="block text-xs font-semibold text-slate-700 mb-1">
                      Nº Local
                    </label>
                    <input
                      id="g-emp-num"
                      type="text"
                      value={empNumLocal}
                      readOnly={empEditando}
                      onChange={(e) => setEmpNumLocal(e.target.value)}
                      placeholder="001"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm read-only:bg-slate-100"
                    />
                  </div>

                  <div className="sm:col-span-6">
                    <label htmlFor="g-emp-nom" className="block text-xs font-semibold text-slate-700 mb-1">
                      Nombre y Apellidos
                    </label>
                    <input
                      id="g-emp-nom"
                      type="text"
                      value={empNombre}
                      onChange={(e) => setEmpNombre(e.target.value)}
                      placeholder="Ana García López"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="g-emp-dep" className="block text-xs font-semibold text-slate-700 mb-1">
                      Departamento
                    </label>
                    <input
                      id="g-emp-dep"
                      type="text"
                      value={empDep}
                      onChange={(e) => setEmpDep(e.target.value)}
                      placeholder="Administración"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="g-emp-jor" className="block text-xs font-semibold text-slate-700 mb-1">
                      Tipo de jornada
                    </label>
                    <select
                      id="g-emp-jor"
                      value={empJornada}
                      onChange={(e) => setEmpJornada(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      <option value="Normal">Normal</option>
                      <option value="Intensiva">Intensiva</option>
                      <option value="Partida">Partida</option>
                      <option value="Turno">Turno</option>
                      <option value="Reducida">Reducida</option>
                    </select>
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="g-emp-horas" className="block text-xs font-semibold text-slate-700 mb-1">
                      Horas teóricas / día
                    </label>
                    <input
                      id="g-emp-horas"
                      type="number"
                      step="0.5"
                      min="1"
                      max="16"
                      value={empHorasDia}
                      onChange={(e) => setEmpHorasDia(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="g-emp-hm" className="block text-xs font-semibold text-slate-700 mb-1">
                      Horario Mañana (HH:MM-HH:MM)
                    </label>
                    <input
                      id="g-emp-hm"
                      type="text"
                      value={empHorMan}
                      onChange={(e) => setEmpHorMan(e.target.value)}
                      placeholder="08:00-14:00"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="g-emp-ht" className="block text-xs font-semibold text-slate-700 mb-1">
                      Horario Tarde (opcional)
                    </label>
                    <input
                      id="g-emp-ht"
                      type="text"
                      value={empHorTar}
                      onChange={(e) => setEmpHorTar(e.target.value)}
                      placeholder="15:00-18:00"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="g-emp-clave" className="block text-xs font-semibold text-slate-700 mb-1">
                      {empEditando ? 'Nueva clave (vacío = mantener)' : 'Clave personal de fichaje'}
                    </label>
                    <div className="relative flex items-center">
                      <input
                        id="g-emp-clave"
                        type={verEmpClave ? 'text' : 'password'}
                        value={empClaveNueva}
                        onChange={(e) => setEmpClaveNueva(e.target.value)}
                        placeholder={empEditando ? 'Sin cambios' : 'Ej. 1234'}
                        className="w-full min-h-[42px] rounded-xl border border-slate-300 pl-3 pr-10 font-mono text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setVerEmpClave((v) => !v)}
                        aria-label={verEmpClave ? 'Ocultar clave' : 'Mostrar clave'}
                        className="absolute right-1 min-h-[36px] min-w-[36px] inline-flex items-center justify-center text-slate-500 cursor-pointer"
                      >
                        {verEmpClave ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="sm:col-span-12 flex flex-wrap items-center justify-between gap-4 pt-2">
                    <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={empActivo}
                          onChange={(e) => setEmpActivo(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E]"
                        />
                        <span>Empleado activo (puede fichar)</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={empAuto}
                          onChange={(e) => setEmpAuto(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E]"
                        />
                        <span>Incluir en marcaje automático</span>
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={ocupado}
                      className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {ocupado ? 'Guardando…' : empEditando ? 'Guardar cambios' : 'Dar de alta empleado'}
                    </button>
                  </div>
                </form>
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={busqEmp}
                      onChange={(e) => setBusqEmp(e.target.value)}
                      placeholder="Buscar por código, nombre o departamento…"
                      className="w-full min-h-[40px] rounded-xl border border-slate-300 pl-9 pr-3 text-xs"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={verInactivosEmp}
                      onChange={(e) => setVerInactivosEmp(e.target.checked)}
                      className="w-4 h-4 accent-[#0F3D6E]"
                    />
                    <span>Mostrar bajas</span>
                  </label>
                </div>

                {empleadosFiltrados.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No hay empleados en Supabase que coincidan con el filtro. Si existen en ACE Windows, sincroniza desde el PC Windows para subirlos, o dalos de alta en el formulario superior.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                          <th className="py-3 px-4">Código</th>
                          <th className="py-3 px-4">Nombre</th>
                          <th className="py-3 px-3">Departamento</th>
                          <th className="py-3 px-3">Horario</th>
                          <th className="py-3 px-3">Estado</th>
                          <th className="py-3 px-4 text-right">Acciones</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 tabular-nums">
                        {empleadosFiltrados.map((e) => (
                          <tr key={e.num_empleado} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {e.num_empleado}
                            </td>
                            <td className="py-3 px-4 font-semibold text-slate-900">{e.nombre}</td>
                            <td className="py-3 px-3 text-slate-600">{e.departamento || '—'}</td>
                            <td className="py-3 px-3 font-mono text-slate-700 whitespace-nowrap">
                              {e.horario_manana || '—'}
                              {e.horario_tarde ? ` · ${e.horario_tarde}` : ''}
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <span className={e.activo ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                                {e.activo ? 'Activo' : 'Baja'}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => cargarEmpleadoEnForm(e)}
                                className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                Editar
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {/* ---------------- 2. EMPRESAS ---------------- */}
          {seccion === 'empresas' && (
            <>
              <section className="bg-white rounded-2xl border border-slate-200 p-5">
                <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100">
                  <h2 className="text-base font-bold text-slate-900">
                    {esSuper ? 'Crear o editar empresa' : `Datos de la empresa ${session.empresaAlcance}`}
                  </h2>
                  {esSuper && emprCodigo && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmprCodigo('');
                        setEmprNombre('');
                        setEmprActiva(true);
                        setEmprAuto(true);
                        setEmprTol('');
                        setEmprIcono('');
                      }}
                      className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Nueva empresa</span>
                    </button>
                  )}
                </div>

                <form onSubmit={handleGuardarEmpresa} className="mt-4 grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-3">
                    <label htmlFor="g-empr-cod" className="block text-xs font-semibold text-slate-700 mb-1">
                      Código (ej. 001)
                    </label>
                    <input
                      id="g-empr-cod"
                      type="text"
                      value={emprCodigo}
                      readOnly={!esSuper}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setEmprCodigo(raw);
                        const norm = raw.trim().toUpperCase();
                        const match = empresasActivas.find((emp) => emp.codigo === norm);
                        if (match) {
                          cargarEmpresaEnForm(match);
                        }
                      }}
                      placeholder="001"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm font-semibold read-only:bg-slate-100"
                    />
                  </div>
                  <div className="sm:col-span-6">
                    <label htmlFor="g-empr-nom" className="block text-xs font-semibold text-slate-700 mb-1">
                      Nombre comercial / razón social
                    </label>
                    <input
                      id="g-empr-nom"
                      type="text"
                      value={emprNombre}
                      onChange={(e) => setEmprNombre(e.target.value)}
                      placeholder="ACE Servicios S.L."
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label htmlFor="g-empr-tol" className="block text-xs font-semibold text-slate-700 mb-1">
                      Tolerancia auto (min)
                    </label>
                    <input
                      id="g-empr-tol"
                      type="number"
                      min="1"
                      max="240"
                      value={emprTol}
                      onChange={(e) => setEmprTol(e.target.value)}
                      placeholder="Global"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>

                  <div className="sm:col-span-12 flex flex-wrap items-center justify-between gap-4 pt-2">
                    <div className="flex flex-wrap items-center gap-4">
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleSubirLogo}
                        className="hidden"
                      />
                      {emprIcono && (
                        <img
                          src={`data:image/png;base64,${emprIcono}`}
                          alt="Logotipo de empresa"
                          className="w-10 h-10 rounded-lg border border-slate-200 object-contain bg-slate-50 p-1"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => logoInputRef.current?.click()}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Elegir logotipo…
                      </button>
                      {emprIcono && (
                        <button
                          type="button"
                          onClick={() => setEmprIcono('')}
                          className="text-xs font-semibold text-rose-700 hover:underline cursor-pointer"
                        >
                          Quitar logo
                        </button>
                      )}
                      <label
                        className={`flex items-center gap-2 text-xs ${
                          esSuper ? 'text-slate-700 cursor-pointer' : 'text-slate-400 cursor-not-allowed'
                        }`}
                        title={
                          esSuper
                            ? undefined
                            : 'Solo el Superusuario puede activar o suspender una empresa'
                        }
                      >
                        <input
                          type="checkbox"
                          checked={emprActiva}
                          disabled={!esSuper}
                          onChange={(e) => setEmprActiva(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E] disabled:opacity-50"
                        />
                        <span>
                          Empresa activa {!esSuper ? '(controlado por Superusuario)' : ''}
                        </span>
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={emprAuto}
                          onChange={(e) => setEmprAuto(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E]"
                        />
                        <span>Marcaje automático</span>
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={ocupado}
                      className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {ocupado ? 'Guardando…' : 'Guardar empresa'}
                    </button>
                  </div>
                </form>
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900">Empresas registradas</h3>
                </div>
                <div className="divide-y divide-slate-100">
                  {empresasActivas.map((e) => {
                    const lic = licencias.find((l) => l.empresa === e.codigo);
                    return (
                      <div key={e.codigo} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {e.icono_png_b64 ? (
                            <img
                              src={`data:image/png;base64,${e.icono_png_b64}`}
                              alt={e.nombre}
                              className="w-10 h-10 rounded-lg border border-slate-200 object-contain p-1 shrink-0"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-lg bg-slate-100 text-[#0F3D6E] font-mono text-xs font-bold flex items-center justify-center shrink-0">
                              {e.codigo}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900 truncate">
                              {e.codigo} · {e.nombre}
                            </p>
                            <p className="text-xs text-slate-500">
                              {e.activa ? 'Activa' : 'Inactiva'} · Marcaje auto:{' '}
                              {e.marcaje_auto !== false ? 'Sí' : 'No'}
                              {e.tolerancia_min ? ` · Tolerancia ${e.tolerancia_min} min` : ''}
                              {lic ? ` · Licencia ${lic.estado_efectivo}` : ''}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {esSuper && (
                            <button
                              type="button"
                              onClick={() => {
                                cargarLicenciaPorCodigo(e.codigo);
                                setSeccion('licencias');
                              }}
                              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-[#0F3D6E] hover:bg-slate-50 cursor-pointer"
                            >
                              Licencia
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => cargarEmpresaEnForm(e)}
                            className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Editar
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 p-5">
                <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
                  <KeyRound className="w-4 h-4 text-[#0F3D6E]" />
                  <h3 className="text-sm font-bold text-slate-900">
                    {esSuper
                      ? 'Asignar / restablecer contraseña de Administrador independiente'
                      : 'Cambiar contraseña de administrador de esta empresa'}
                  </h3>
                </div>
                <form onSubmit={handleGuardarCredencialAdmin} className="mt-4 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  {esSuper && (
                    <div className="sm:col-span-3">
                      <label htmlFor="adm-target" className="block text-xs font-semibold text-slate-700 mb-1">
                        Empresa o __SUPER__
                      </label>
                      <input
                        id="adm-target"
                        type="text"
                        value={emprAdminTarget}
                        onChange={(e) => setEmprAdminTarget(e.target.value)}
                        placeholder="001 o __SUPER__"
                        className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                      />
                    </div>
                  )}
                  <div className={esSuper ? 'sm:col-span-4' : 'sm:col-span-5'}>
                    <label htmlFor="adm-pass-new" className="block text-xs font-semibold text-slate-700 mb-1">
                      Nueva contraseña (mín. 12 caracteres)
                    </label>
                    <input
                      id="adm-pass-new"
                      type="password"
                      value={emprAdminPass}
                      onChange={(e) => setEmprAdminPass(e.target.value)}
                      placeholder="••••••••"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>
                  <div className={esSuper ? 'sm:col-span-3' : 'sm:col-span-4'}>
                    <label htmlFor="adm-etq" className="block text-xs font-semibold text-slate-700 mb-1">
                      Nombre / etiqueta (opcional)
                    </label>
                    <input
                      id="adm-etq"
                      type="text"
                      value={emprAdminEtq}
                      onChange={(e) => setEmprAdminEtq(e.target.value)}
                      placeholder="Responsable RRHH"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <div className={esSuper ? 'sm:col-span-2' : 'sm:col-span-3'}>
                    <button
                      type="submit"
                      disabled={ocupado}
                      className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      Guardar clave
                    </button>
                  </div>
                </form>
                {adminsConfigurados.length > 0 && (
                  <p className="mt-3 text-xs text-slate-500">
                    Administradores activos:{' '}
                    {adminsConfigurados.map((a) => `${a.rol} (${a.nombre_etiqueta || 'Admin'})`).join(' · ')}
                  </p>
                )}
              </section>
            </>
          )}

          {/* ---------------- 2B. LICENCIAS (__SUPER__) ---------------- */}
          {seccion === 'licencias' && esSuper && (
            <>
              <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Control de licencias y suscripciones Web / Móvil
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Control exclusivo de Superusuario sobre acceso web, móvil/PWA, auto-marcaje y límite de empleados activos (los PC Windows mantienen su licencia local).
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleConsultarHistorialWindows()}
                      disabled={cargandoHistorial}
                      className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-indigo-300 bg-indigo-50 text-[11px] font-semibold text-indigo-900 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${cargandoHistorial ? 'animate-spin' : ''}`} />
                      <span>{cargandoHistorial ? 'Consultando…' : 'Consultar historial Windows'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLicEstado('PRUEBA');
                        setLicFechaInicio(hoyYmd);
                        setLicPerpetua(false);
                        setLicFechaExpira(sumarDiasYmd(15));
                        setLicPermitirWeb(true);
                        setLicPermitirMovil(true);
                        setLicPermitirAuto(true);
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Prueba 15 días
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLicEstado('ACTIVA');
                        setLicFechaInicio(hoyYmd);
                        setLicPerpetua(false);
                        setLicFechaExpira(sumarDiasYmd(365));
                        setLicPermitirWeb(true);
                        setLicPermitirMovil(true);
                        setLicPermitirAuto(true);
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-emerald-300 bg-emerald-50 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 cursor-pointer"
                    >
                      Activar 1 año
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLicEstado('ACTIVA');
                        setLicFechaInicio(hoyYmd);
                        setLicPerpetua(true);
                        setLicFechaExpira('');
                        setLicPermitirWeb(true);
                        setLicPermitirMovil(true);
                        setLicPermitirAuto(true);
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-sky-300 bg-sky-50 text-[11px] font-semibold text-sky-900 hover:bg-sky-100 cursor-pointer"
                    >
                      Activar perpetua
                    </button>
                    <button
                      type="button"
                      onClick={() => setLicEstado('SUSPENDIDA')}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-rose-300 bg-rose-50 text-[11px] font-semibold text-rose-900 hover:bg-rose-100 cursor-pointer"
                    >
                      Suspender
                    </button>
                  </div>
                </div>

                {historialConsultado && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                    <p className="text-xs font-semibold text-slate-800">
                      Equipos Windows detectados en <code className="font-mono">historial_equipos</code> (pulsa «Copiar vencimiento» para la empresa {licEmpresa}):
                    </p>
                    {historialEquipos.length === 0 ? (
                      <p className="text-xs text-slate-500">No se encontraron equipos con licencia en la tabla.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead>
                            <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                              <th className="py-1.5 pr-3">Equipo UUID</th>
                              <th className="py-1.5 pr-3">Empresa</th>
                              <th className="py-1.5 pr-3">Versión</th>
                              <th className="py-1.5 pr-3">Caducidad Windows</th>
                              <th className="py-1.5 text-right">Acción</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/70">
                            {historialEquipos.map((item) => {
                              const parsed = parseCaducidadWindows(item.caducidad_licencia);
                              return (
                                <tr key={`${item.equipo_uuid}-${item.id}`}>
                                  <td className="py-2 pr-3 font-mono text-slate-800 whitespace-nowrap">
                                    {item.equipo_uuid || '—'}
                                  </td>
                                  <td className="py-2 pr-3 font-mono text-slate-700 whitespace-nowrap">
                                    {item.empresa || 'Sin asignar'}
                                  </td>
                                  <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">
                                    {item.version_ace || '—'}
                                  </td>
                                  <td className="py-2 pr-3 font-mono text-slate-800 whitespace-nowrap">
                                    {item.caducidad_licencia || 'Sin dato'}
                                  </td>
                                  <td className="py-2 text-right whitespace-nowrap">
                                    <button
                                      type="button"
                                      disabled={!parsed.esValida}
                                      onClick={() => aplicarVencimientoDesdeHistorial(item)}
                                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-indigo-300 bg-white text-[11px] font-semibold text-indigo-800 hover:bg-indigo-50 disabled:opacity-40 cursor-pointer"
                                    >
                                      Copiar vencimiento
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                <form onSubmit={handleGuardarLicencia} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-4">
                    <label htmlFor="lic-emp" className="block text-xs font-semibold text-slate-700 mb-1">
                      Empresa
                    </label>
                    <select
                      id="lic-emp"
                      value={licEmpresa}
                      onChange={(e) => cargarLicenciaPorCodigo(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      {empresasActivas.map((e) => (
                        <option key={e.codigo} value={e.codigo}>
                          {e.codigo} - {e.nombre}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="lic-est" className="block text-xs font-semibold text-slate-700 mb-1">
                      Estado de suscripción
                    </label>
                    <select
                      id="lic-est"
                      value={licEstado}
                      onChange={(e) => setLicEstado(e.target.value as EstadoLicencia)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                    >
                      <option value="PRUEBA">PRUEBA (temporal)</option>
                      <option value="ACTIVA">ACTIVA (pagada)</option>
                      <option value="GRACIA">GRACIA (aviso cobro)</option>
                      <option value="RESTRINGIDA">RESTRINGIDA (sin nuevas altas)</option>
                      <option value="SUSPENDIDA">SUSPENDIDA (bloqueada)</option>
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label htmlFor="lic-exp" className="block text-xs font-semibold text-slate-700">
                        Caducidad
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-sky-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={licPerpetua}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setLicPerpetua(checked);
                            if (checked) {
                              setLicFechaExpira('');
                            } else if (!licFechaExpira) {
                              setLicFechaExpira(sumarDiasYmd(365));
                            }
                          }}
                          className="w-3.5 h-3.5 accent-[#0F3D6E]"
                        />
                        <span>Perpetua</span>
                      </label>
                    </div>
                    {licPerpetua ? (
                      <div className="w-full min-h-[42px] rounded-xl border border-sky-200 bg-sky-50 px-3 flex items-center text-xs font-semibold text-sky-900">
                        Sin caducidad (Perpetua)
                      </div>
                    ) : (
                      <input
                        id="lic-exp"
                        type="date"
                        value={licFechaExpira}
                        onChange={(e) => setLicFechaExpira(e.target.value)}
                        className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                      />
                    )}
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="lic-gracia" className="block text-xs font-semibold text-slate-700 mb-1">
                      Días gracia
                    </label>
                    <input
                      id="lic-gracia"
                      type="number"
                      min="0"
                      max="180"
                      value={licDiasGracia}
                      onChange={(e) => setLicDiasGracia(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="lic-max" className="block text-xs font-semibold text-slate-700 mb-1">
                      Máx. empleados (0 = ilimitado)
                    </label>
                    <input
                      id="lic-max"
                      type="number"
                      min="0"
                      value={licMaxEmpleados}
                      onChange={(e) => setLicMaxEmpleados(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>

                  <div className="sm:col-span-5">
                    <label htmlFor="lic-titular" className="block text-xs font-semibold text-slate-700 mb-1">
                      Titular / Razón social facturación
                    </label>
                    <input
                      id="lic-titular"
                      type="text"
                      value={licTitular}
                      onChange={(e) => setLicTitular(e.target.value)}
                      placeholder="Empresa cliente S.L."
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="lic-nif" className="block text-xs font-semibold text-slate-700 mb-1">
                      CIF / NIF
                    </label>
                    <input
                      id="lic-nif"
                      type="text"
                      value={licNif}
                      onChange={(e) => setLicNif(e.target.value)}
                      placeholder="B12345678"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>

                  <div className="sm:col-span-12">
                    <label htmlFor="lic-notas" className="block text-xs font-semibold text-slate-700 mb-1">
                      Notas internas / referencia de pago
                    </label>
                    <input
                      id="lic-notas"
                      type="text"
                      value={licNotas}
                      onChange={(e) => setLicNotas(e.target.value)}
                      placeholder="Ej. Transferencia anual recibida, factura 2026-014"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-12 flex flex-wrap items-center justify-between gap-4 pt-2">
                    <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={licPermitirWeb}
                          onChange={(e) => setLicPermitirWeb(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E]"
                        />
                        <span>Permitir acceso/fichaje Web</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={licPermitirMovil}
                          onChange={(e) => setLicPermitirMovil(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E]"
                        />
                        <span>Permitir App Móvil / PWA</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={licPermitirAuto}
                          onChange={(e) => setLicPermitirAuto(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E]"
                        />
                        <span>Permitir marcaje automático nube</span>
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={ocupado}
                      className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {ocupado ? 'Guardando…' : 'Guardar licencia'}
                    </button>
                  </div>
                </form>
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900">Estado de licencias por empresa</h3>
                </div>
                {licencias.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No hay licencias cargadas. Ejecuta <code className="font-mono">supabase_admin_v4.sql</code> actualizado y pulsa «Recargar nube».
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                          <th className="py-3 px-4">Empresa</th>
                          <th className="py-3 px-3">Estado</th>
                          <th className="py-3 px-3">Caducidad</th>
                          <th className="py-3 px-3">Empleados</th>
                          <th className="py-3 px-3">Canales</th>
                          <th className="py-3 px-4 text-right">Acción</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 tabular-nums">
                        {licencias.map((l) => (
                          <tr key={l.empresa} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4">
                              <span className="font-mono font-bold text-slate-900">{l.empresa}</span>
                              {l.titular && (
                                <p className="text-[11px] text-slate-500 truncate max-w-[180px]">
                                  {l.titular} {l.nif ? `(${l.nif})` : ''}
                                </p>
                              )}
                            </td>
                            <td className="py-3 px-3">
                              <span
                                className={`font-bold ${
                                  l.estado_efectivo === 'ACTIVA'
                                    ? 'text-emerald-700'
                                    : l.estado_efectivo === 'SUSPENDIDA'
                                      ? 'text-rose-700'
                                      : 'text-amber-700'
                                }`}
                              >
                                {l.estado_efectivo}
                              </span>
                            </td>
                            <td className="py-3 px-3 font-mono text-slate-700 whitespace-nowrap">
                              {l.fecha_expira || 'Perpetua'}
                              {l.dias_restantes !== null && (
                                <span className="text-slate-500"> ({l.dias_restantes} d)</span>
                              )}
                            </td>
                            <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                              {l.empleados_activos} / {l.max_empleados > 0 ? l.max_empleados : '∞'}
                            </td>
                            <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                              Web:{l.permitir_web ? 'Sí' : 'No'} · Móv:{l.permitir_movil ? 'Sí' : 'No'} · Auto:{l.permitir_auto_marcaje ? 'Sí' : 'No'}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => cargarLicenciaEnForm(l)}
                                className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                Editar
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {/* ---------------- 3. CORRECCIONES ---------------- */}
          {seccion === 'correcciones' && (
            <>
              <section className="bg-white rounded-2xl border border-slate-200 p-5">
                <h2 className="text-base font-bold text-slate-900 pb-4 border-b border-slate-100">
                  Nueva corrección trazable firmada (Ed25519 · art. 34.9 ET)
                </h2>

                <form onSubmit={handleGuardarCorreccion} className="mt-4 grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-3">
                    <label htmlFor="c-accion" className="block text-xs font-semibold text-slate-700 mb-1">
                      Acción
                    </label>
                    <select
                      id="c-accion"
                      value={corrAccion}
                      onChange={(e) => setCorrAccion(e.target.value as 'ALTA' | 'MODIFICAR' | 'ANULAR')}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                    >
                      <option value="ALTA">ALTA (añadir olvido)</option>
                      <option value="MODIFICAR">MODIFICAR registro</option>
                      <option value="ANULAR">ANULAR registro</option>
                    </select>
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="c-emp" className="block text-xs font-semibold text-slate-700 mb-1">
                      Empleado
                    </label>
                    <select
                      id="c-emp"
                      value={corrEmp}
                      onChange={(e) => {
                        setCorrEmp(e.target.value);
                        setCorrRefUuid('');
                        setCorrRegId(null);
                      }}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      <option value="">Selecciona empleado…</option>
                      {empleadosFiltrados.map((e) => (
                        <option key={e.num_empleado} value={e.num_empleado}>
                          {e.num_empleado} - {e.nombre}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-5">
                    <label htmlFor="c-evento-ref" className="block text-xs font-semibold text-slate-700 mb-1">
                      {corrAccion === 'ALTA'
                        ? 'Evento de referencia (opcional)'
                        : 'Registro / evento a corregir'}
                    </label>
                    <select
                      id="c-evento-ref"
                      value={corrRefUuid || (corrRegId != null ? String(corrRegId) : '')}
                      onChange={(e) => seleccionarEventoParaCorregir(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-mono"
                    >
                      <option value="">Selecciona un marcaje del historial…</option>
                      {eventosParaCorregir.map((ev) => (
                        <option key={`${ev.id}-${ev.evento_uuid}`} value={ev.evento_uuid || ev.id}>
                          {formatFechaEs(ev.dt)} {formatHoraEs(ev.dt)} · {ev.tipo} ({ev.origen})
                        </option>
                      ))}
                    </select>
                  </div>

                  {corrAccion !== 'ANULAR' && (
                    <>
                      <div className="sm:col-span-4">
                        <label htmlFor="c-tipo" className="block text-xs font-semibold text-slate-700 mb-1">
                          Tipo de marcaje
                        </label>
                        <select
                          id="c-tipo"
                          value={corrTipo}
                          onChange={(e) => setCorrTipo(e.target.value)}
                          className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                        >
                          {TIPOS_VALIDOS.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-4">
                        <label htmlFor="c-fecha" className="block text-xs font-semibold text-slate-700 mb-1">
                          Fecha
                        </label>
                        <input
                          id="c-fecha"
                          type="date"
                          value={corrFecha}
                          onChange={(e) => setCorrFecha(e.target.value)}
                          className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                        />
                      </div>

                      <div className="sm:col-span-4">
                        <label htmlFor="c-hora" className="block text-xs font-semibold text-slate-700 mb-1">
                          Hora (HH:MM:SS)
                        </label>
                        <input
                          id="c-hora"
                          type="time"
                          step="1"
                          value={corrHora}
                          onChange={(e) => setCorrHora(e.target.value)}
                          className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                        />
                      </div>
                    </>
                  )}

                  <div className="sm:col-span-8">
                    <label htmlFor="c-motivo" className="block text-xs font-semibold text-slate-700 mb-1">
                      Motivo descriptivo (mín. 10 caracteres)
                    </label>
                    <input
                      id="c-motivo"
                      type="text"
                      value={corrMotivo}
                      onChange={(e) => setCorrMotivo(e.target.value)}
                      placeholder="Ej. Olvido de fichaje de salida por reunión externa confirmada"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="c-doc" className="block text-xs font-semibold text-slate-700 mb-1">
                      Justificante / ref (opcional)
                    </label>
                    <input
                      id="c-doc"
                      type="text"
                      value={corrDoc}
                      onChange={(e) => setCorrDoc(e.target.value)}
                      placeholder="Parte médico / email"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-12 flex flex-wrap items-center justify-between gap-3 pt-2">
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={corrConforme}
                        onChange={(e) => setCorrConforme(e.target.checked)}
                        className="w-4 h-4 accent-[#0F3D6E]"
                      />
                      <span>Conforme del trabajador</span>
                    </label>

                    <button
                      type="submit"
                      disabled={ocupado}
                      className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {ocupado ? 'Firmando y guardando…' : 'Firmar y guardar corrección'}
                    </button>
                  </div>
                </form>
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900">Últimas correcciones registradas</h3>
                </div>
                {corrLista.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No hay correcciones en el ámbito actual.
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {corrLista.map((c) => (
                      <li key={`${c.evento_uuid ?? c.id}-${c.timestamp_utc}`} className="p-4 text-xs space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-slate-900">
                            <span className="font-mono text-[#0F3D6E]">{c.accion}</span> · {c.num_empleado}{' '}
                            {c.nombre_apellidos}
                            {c.fecha ? ` · ${c.fecha} ${c.hora} (${c.tipo_registro})` : ''}
                          </p>
                          <span className="font-mono text-slate-500 tabular-nums">
                            {c.autor} · {c.conforme_trabajador ? 'Conforme' : 'Pendiente conformidad'}
                          </span>
                        </div>
                        <p className="text-slate-600">{c.motivo}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {/* ---------------- 4. PERMISOS Y CONCEPTOS ---------------- */}
          {seccion === 'permisos' && (
            <>
              {/* 4A. Bandeja de solicitudes y permisos */}
              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Solicitudes y permisos autorizados
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Aprueba, rechaza o reclasifica salidas autorizadas. Los permisos aprobados excluyen el marcaje automático en su franja.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 border border-slate-200 rounded-xl p-1 bg-slate-50 shrink-0">
                    {(['PENDIENTE', 'TODOS', 'APROBADO', 'RECHAZADO'] as const).map((st) => {
                      const active = permFiltroEstado === st;
                      const label =
                        st === 'PENDIENTE'
                          ? `Pendientes (${pendientesPermCount})`
                          : st === 'TODOS'
                            ? 'Todos'
                            : st === 'APROBADO'
                              ? 'Aprobados'
                              : 'Rechazados';
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setPermFiltroEstado(st)}
                          className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                            active ? 'bg-[#0F3D6E] text-white' : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {permisosFiltrados.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No hay permisos registrados en este filtro.
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {permisosFiltrados.map((p) => {
                      const tIni = parseFechaHoraEs(p.fecha, p.hora_inicio || '');
                      const tFin = p.hora_fin ? parseFechaHoraEs(p.fecha, p.hora_fin) : null;
                      const durS =
                        tIni && tFin && tFin > tIni
                          ? Math.floor((tFin.getTime() - tIni.getTime()) / 1000)
                          : 0;
                      const empNombre = empleados[p.num_empleado]?.nombre || '';
                      const editandoReclasif = permReclasificarId === p.id;
                      return (
                        <li key={p.id} className="p-4 text-xs space-y-2.5">
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                            <div className="space-y-1 min-w-0">
                              <p className="font-bold text-slate-900">
                                <span className="font-mono">{p.num_empleado}</span>
                                {empNombre ? ` · ${empNombre}` : ''}
                                <span className="text-slate-400 mx-1.5">·</span>
                                <span className="font-mono">{p.fecha}</span>{' '}
                                <span className="font-mono text-slate-700">
                                  {p.hora_inicio.slice(0, 5)}
                                  {p.hora_fin ? `–${p.hora_fin.slice(0, 5)}` : ' (en curso)'}
                                </span>
                                {durS > 0 && (
                                  <span className="font-mono text-slate-500 ml-1.5">
                                    ({fmtHm(durS)})
                                  </span>
                                )}
                              </p>
                              <p className="text-slate-700">
                                <span className="font-semibold text-[#0F3D6E]">{p.concepto_nombre}</span>
                                <span className="text-slate-400 mx-1.5">·</span>
                                <span
                                  className={
                                    p.computo === 'TRABAJO_EFECTIVO'
                                      ? 'font-semibold text-emerald-700'
                                      : p.computo === 'DESCONTAR'
                                        ? 'font-semibold text-rose-700'
                                        : 'font-semibold text-sky-700'
                                  }
                                >
                                  {etiquetaComputoPermiso(p.computo)}
                                </span>
                                <span className="text-slate-400 mx-1.5">·</span>
                                <span
                                  className={
                                    p.estado === 'APROBADO'
                                      ? 'font-bold text-emerald-700'
                                      : p.estado === 'RECHAZADO'
                                        ? 'font-bold text-rose-700'
                                        : 'font-bold text-amber-700'
                                  }
                                >
                                  {p.estado}
                                </span>
                                <span className="text-slate-400 mx-1.5">·</span>
                                <span className="font-mono text-slate-500">{p.origen}</span>
                              </p>
                              {(p.motivo || p.justificante) && (
                                <p className="text-slate-600">
                                  {p.motivo}
                                  {p.justificante ? ` · Ref: ${p.justificante}` : ''}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              {p.estado !== 'APROBADO' && (
                                <button
                                  type="button"
                                  disabled={ocupado}
                                  onClick={() => void handleResolverPermiso(p, 'APROBADO')}
                                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-emerald-700 text-white font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                >
                                  Aprobar
                                </button>
                              )}
                              {p.estado !== 'RECHAZADO' && (
                                <button
                                  type="button"
                                  disabled={ocupado}
                                  onClick={() => void handleResolverPermiso(p, 'RECHAZADO')}
                                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-rose-300 text-rose-700 font-semibold hover:bg-rose-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                >
                                  Rechazar
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  if (editandoReclasif) {
                                    setPermReclasificarId('');
                                  } else {
                                    setPermReclasificarId(p.id);
                                    setPermReclasificarConceptoId(
                                      p.concepto_id ?? conceptosActivosParaPerm[0]?.id ?? '',
                                    );
                                    setPermReclasificarJust(p.justificante || '');
                                  }
                                }}
                                className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                              >
                                {editandoReclasif ? 'Cerrar' : 'Reclasificar'}
                              </button>
                            </div>
                          </div>

                          {editandoReclasif && (
                            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                              <div className="sm:col-span-5">
                                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                                  Cambiar concepto
                                </label>
                                <select
                                  value={permReclasificarConceptoId}
                                  onChange={(e) => setPermReclasificarConceptoId(e.target.value)}
                                  className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                                >
                                  {conceptosVisibles.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.nombre} ({etiquetaComputoPermiso(c.computo)})
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div className="sm:col-span-4">
                                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                                  Justificante / nota admin
                                </label>
                                <input
                                  type="text"
                                  value={permReclasificarJust}
                                  onChange={(e) => setPermReclasificarJust(e.target.value)}
                                  placeholder="Ref. o motivo"
                                  className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                                />
                              </div>
                              <div className="sm:col-span-3 flex gap-1.5">
                                <button
                                  type="button"
                                  disabled={ocupado}
                                  onClick={() =>
                                    void handleResolverPermiso(
                                      p,
                                      'APROBADO',
                                      permReclasificarConceptoId,
                                      permReclasificarJust.trim(),
                                    )
                                  }
                                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0F3D6E] text-white font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                >
                                  Guardar y aprobar
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* 4B. Preautorizar permiso o clasificar intervalo */}
              <section className="bg-white rounded-2xl border border-slate-200 p-5">
                <h2 className="text-base font-bold text-slate-900 pb-4 border-b border-slate-100">
                  Preautorizar salida o registrar permiso directamente
                </h2>
                <form onSubmit={handleGuardarPermisoAdmin} className="mt-4 grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-5">
                    <label htmlFor="p-emp" className="block text-xs font-semibold text-slate-700 mb-1">
                      Empleado
                    </label>
                    <select
                      id="p-emp"
                      value={permEmp}
                      onChange={(e) => setPermEmp(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      {empleadosFiltrados.map((e) => (
                        <option key={e.num_empleado} value={e.num_empleado}>
                          {e.num_empleado} - {e.nombre}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="p-conc" className="block text-xs font-semibold text-slate-700 mb-1">
                      Concepto
                    </label>
                    <select
                      id="p-conc"
                      value={permConceptoId}
                      onChange={(e) => setPermConceptoId(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      {conceptosActivosParaPerm.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.nombre} · {etiquetaComputoPermiso(c.computo)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="p-fecha" className="block text-xs font-semibold text-slate-700 mb-1">
                      Fecha
                    </label>
                    <input
                      id="p-fecha"
                      type="date"
                      value={permFecha}
                      onChange={(e) => setPermFecha(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="p-hini" className="block text-xs font-semibold text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      id="p-hini"
                      type="time"
                      value={permHoraIni}
                      onChange={(e) => setPermHoraIni(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="p-hfin" className="block text-xs font-semibold text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      id="p-hfin"
                      type="time"
                      value={permHoraFin}
                      onChange={(e) => setPermHoraFin(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="p-orig" className="block text-xs font-semibold text-slate-700 mb-1">
                      Tipo de registro
                    </label>
                    <select
                      id="p-orig"
                      value={permOrigen}
                      onChange={(e) => setPermOrigen(e.target.value as OrigenPermiso)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      <option value="ADMIN_PREAUTORIZADO">Preautorizado (franja futura)</option>
                      <option value="ADMIN_CLASIFICADO">Clasificación de intervalo</option>
                    </select>
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="p-est" className="block text-xs font-semibold text-slate-700 mb-1">
                      Estado inicial
                    </label>
                    <select
                      id="p-est"
                      value={permEstadoForm}
                      onChange={(e) => setPermEstadoForm(e.target.value as EstadoPermiso)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      <option value="APROBADO">APROBADO</option>
                      <option value="PENDIENTE">PENDIENTE</option>
                    </select>
                  </div>

                  <div className="sm:col-span-5">
                    <label htmlFor="p-mot" className="block text-xs font-semibold text-slate-700 mb-1">
                      Motivo (opcional)
                    </label>
                    <input
                      id="p-mot"
                      type="text"
                      value={permMotivo}
                      onChange={(e) => setPermMotivo(e.target.value)}
                      placeholder="Ej. Reducción lactancia / gestión banco"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label htmlFor="p-just" className="block text-xs font-semibold text-slate-700 mb-1">
                      Justificante / ref (opcional)
                    </label>
                    <input
                      id="p-just"
                      type="text"
                      value={permJustificante}
                      onChange={(e) => setPermJustificante(e.target.value)}
                      placeholder="Email / parte / autorización"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className="sm:col-span-3 flex items-end">
                    <button
                      type="submit"
                      disabled={ocupado || conceptosActivosParaPerm.length === 0 || empleadosFiltrados.length === 0}
                      className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      Guardar permiso
                    </button>
                  </div>
                </form>
              </section>

              {/* 4C. Catálogo de conceptos de permiso */}
              <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-5">
                <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      {concEditId ? `Editar concepto (${concCodigo})` : 'Catálogo de conceptos de permiso'}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Define qué conceptos pueden elegir los trabajadores y si computan como trabajo efectivo, permiso retribuido o a descontar.
                    </p>
                  </div>
                  {concEditId && (
                    <button
                      type="button"
                      onClick={limpiarFormConcepto}
                      className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Nuevo</span>
                    </button>
                  )}
                </div>

                <form onSubmit={handleGuardarConcepto} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  {esSuper && (
                    <div className="sm:col-span-3">
                      <label htmlFor="cc-emp" className="block text-xs font-semibold text-slate-700 mb-1">
                        Ámbito
                      </label>
                      <select
                        id="cc-emp"
                        value={concEmpresa}
                        disabled={Boolean(concEditId)}
                        onChange={(e) => setConcEmpresa(e.target.value)}
                        className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm disabled:bg-slate-100"
                      >
                        <option value="__GLOBAL__">__GLOBAL__ (Todas)</option>
                        {empresasActivas.map((e) => (
                          <option key={e.codigo} value={e.codigo}>
                            {e.codigo} - {e.nombre}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className={esSuper ? 'sm:col-span-3' : 'sm:col-span-3'}>
                    <label htmlFor="cc-cod" className="block text-xs font-semibold text-slate-700 mb-1">
                      Código interno
                    </label>
                    <input
                      id="cc-cod"
                      type="text"
                      value={concCodigo}
                      onChange={(e) => setConcCodigo(e.target.value)}
                      placeholder="GESTION_BANCO"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm uppercase"
                    />
                  </div>

                  <div className={esSuper ? 'sm:col-span-3' : 'sm:col-span-5'}>
                    <label htmlFor="cc-nom" className="block text-xs font-semibold text-slate-700 mb-1">
                      Nombre visible
                    </label>
                    <input
                      id="cc-nom"
                      type="text"
                      value={concNombre}
                      onChange={(e) => setConcNombre(e.target.value)}
                      placeholder="Ej. Visita médico especialista"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>

                  <div className={esSuper ? 'sm:col-span-3' : 'sm:col-span-4'}>
                    <label htmlFor="cc-comp" className="block text-xs font-semibold text-slate-700 mb-1">
                      Cómputo en jornada
                    </label>
                    <select
                      id="cc-comp"
                      value={concComputo}
                      onChange={(e) => setConcComputo(e.target.value as ComputoPermiso)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      <option value="TRABAJO_EFECTIVO">Trabajo efectivo (100% trabajado)</option>
                      <option value="PERMISO_RETRIBUIDO">Permiso retribuido (computa)</option>
                      <option value="DESCONTAR">A descontar (no retribuido)</option>
                    </select>
                  </div>

                  <div className="sm:col-span-9 flex flex-wrap gap-5 text-xs text-slate-700 pt-1">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={concReqAprob}
                        onChange={(e) => setConcReqAprob(e.target.checked)}
                        className="w-4 h-4 accent-[#0F3D6E]"
                      />
                      <span>Requiere aprobación previa/posterior</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={concReqJust}
                        onChange={(e) => setConcReqJust(e.target.checked)}
                        className="w-4 h-4 accent-[#0F3D6E]"
                      />
                      <span>Exigir motivo/justificante al fichar</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={concActivo}
                        onChange={(e) => setConcActivo(e.target.checked)}
                        className="w-4 h-4 accent-[#0F3D6E]"
                      />
                      <span>Concepto activo</span>
                    </label>
                  </div>

                  <div className="sm:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={ocupado}
                      className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {concEditId ? 'Actualizar concepto' : 'Añadir concepto'}
                    </button>
                  </div>
                </form>

                {conceptosVisibles.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    No hay conceptos configurados todavía.
                  </p>
                ) : (
                  <div className="overflow-x-auto border-t border-slate-100 pt-3">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                          <th className="py-2.5 px-3">Ámbito</th>
                          <th className="py-2.5 px-3">Código</th>
                          <th className="py-2.5 px-3">Concepto</th>
                          <th className="py-2.5 px-3">Cómputo</th>
                          <th className="py-2.5 px-3">Reglas</th>
                          <th className="py-2.5 px-3 text-right">Acciones</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {conceptosVisibles.map((c) => {
                          const esGlobal = c.empresa === '__GLOBAL__';
                          const puedeModificar = esSuper || !esGlobal;
                          return (
                            <tr key={c.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                                {esGlobal ? 'Global' : `Emp. ${c.empresa}`}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-semibold text-slate-800 whitespace-nowrap">
                                {c.codigo}
                              </td>
                              <td className="py-2.5 px-3 font-semibold text-slate-900">
                                {c.nombre}
                                {!c.activo && (
                                  <span className="ml-1.5 text-slate-400 font-normal">(Inactivo)</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className={
                                    c.computo === 'TRABAJO_EFECTIVO'
                                      ? 'font-semibold text-emerald-700'
                                      : c.computo === 'DESCONTAR'
                                        ? 'font-semibold text-rose-700'
                                        : 'font-semibold text-sky-700'
                                  }
                                >
                                  {etiquetaComputoPermiso(c.computo)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-slate-600">
                                {c.requiere_aprobacion ? 'Con aprobación' : 'Autoaprobado'}
                                {c.requiere_justificante ? ' · Justif. obligatorio' : ''}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                {puedeModificar ? (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => cargarConceptoEnForm(c)}
                                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
                                    >
                                      Editar
                                    </button>
                                    <button
                                      type="button"
                                      disabled={ocupado}
                                      onClick={() => void handleEliminarConcepto(c)}
                                      aria-label={`Eliminar concepto ${c.nombre}`}
                                      className="min-h-[32px] px-2 py-1 rounded-lg border border-slate-200 text-rose-700 hover:bg-rose-50 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-slate-400">Solo lectura</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {/* ---------------- 5. FESTIVOS ---------------- */}
          {seccion === 'festivos' && (
            <>
              <section className="bg-white rounded-2xl border border-slate-200 p-5">
                <h2 className="text-base font-bold text-slate-900 pb-4 border-b border-slate-100">
                  Añadir festivos o vacaciones (sin marcaje automático)
                </h2>
                <form onSubmit={handleGuardarFestivos} className="mt-4 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-4">
                    <label htmlFor="f-dest" className="block text-xs font-semibold text-slate-700 mb-1">
                      Aplicar a
                    </label>
                    <select
                      id="f-dest"
                      value={festDestino}
                      onChange={(e) => setFestDestino(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      {(esSuper ? empresasActivas : empresasActivas.filter((e) => e.codigo === session.empresaAlcance)).map(
                        (e) => (
                          <option key={e.codigo} value={`__EMPRESA__:${e.codigo}`}>
                            Toda la empresa {e.codigo} - {e.nombre}
                          </option>
                        ),
                      )}
                      {empleadosFiltrados.map((e) => (
                        <option key={e.num_empleado} value={e.num_empleado}>
                          Solo {e.num_empleado} - {e.nombre}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <label htmlFor="f-desde" className="block text-xs font-semibold text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      id="f-desde"
                      type="date"
                      value={festDesde}
                      onChange={(e) => setFestDesde(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label htmlFor="f-hasta" className="block text-xs font-semibold text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      id="f-hasta"
                      type="date"
                      value={festHasta}
                      onChange={(e) => setFestHasta(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={ocupado}
                      className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      Añadir
                    </button>
                  </div>
                  <div className="sm:col-span-12">
                    <label htmlFor="f-desc" className="block text-xs font-semibold text-slate-700 mb-1">
                      Descripción (ej. Navidad, Vacaciones de verano)
                    </label>
                    <input
                      id="f-desc"
                      type="text"
                      value={festDesc}
                      onChange={(e) => setFestDesc(e.target.value)}
                      placeholder="Festivo nacional / Vacaciones"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                </form>
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900">Festivos y vacaciones configurados</h3>
                </div>
                {festivosFiltrados.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No hay días festivos registrados en Supabase todavía.
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {festivosFiltrados.map((f) => (
                      <li
                        key={`${f.num_empleado}-${f.fecha}`}
                        className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <span className="font-mono font-bold text-slate-900">{f.fecha}</span>
                          <span className="text-slate-400 mx-1.5">·</span>
                          <span className="font-semibold text-slate-800">
                            {f.num_empleado.startsWith('__EMPRESA__:')
                              ? `Empresa ${f.empresa}`
                              : `${f.num_empleado} (${empleados[f.num_empleado]?.nombre || 'Empleado'})`}
                          </span>
                          {f.descripcion && (
                            <>
                              <span className="text-slate-400 mx-1.5">·</span>
                              <span className="text-slate-600">{f.descripcion}</span>
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleEliminarFestivo(f.num_empleado, f.fecha)}
                          aria-label={`Quitar festivo ${f.fecha}`}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Quitar</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {/* ---------------- 5. DISPOSITIVOS ---------------- */}
          {seccion === 'dispositivos' && (
            <>
              <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">Enrolamiento de dispositivos (iOS / Android / Mac / PC)</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Aprueba o revoca terminales en <code className="font-mono">_ace_dispositivos</code> directamente desde la web.
                    </p>
                  </div>
                  {(!dispositivoActual || dispositivoActual.tipo !== 'ADMIN_WEB') && (
                    <button
                      type="button"
                      disabled={ocupado}
                      onClick={() => void handleEnrolarEste()}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {dispositivoActual ? 'Cambiar este navegador a ADMIN_WEB' : 'Enrolar este dispositivo ahora'}
                    </button>
                  )}
                </div>

                <form onSubmit={handleEnrolarManual} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  {esSuper && (
                    <div className="sm:col-span-3">
                      <label htmlFor="d-emp" className="block text-xs font-semibold text-slate-700 mb-1">
                        Empresa
                      </label>
                      <select
                        id="d-emp"
                        value={dispEmpresa}
                        onChange={(e) => setDispEmpresa(e.target.value)}
                        className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      >
                        {empresasActivas.map((e) => (
                          <option key={e.codigo} value={e.codigo}>
                            {e.codigo} - {e.nombre}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className={esSuper ? 'sm:col-span-5' : 'sm:col-span-7'}>
                    <label htmlFor="d-cod" className="block text-xs font-semibold text-slate-700 mb-1">
                      Código de enrolamiento (equipo_id:clave_publica)
                    </label>
                    <input
                      id="d-cod"
                      type="text"
                      value={dispCodigo}
                      onChange={(e) => setDispCodigo(e.target.value)}
                      placeholder="uuid:hex64..."
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="d-tipo" className="block text-xs font-semibold text-slate-700 mb-1">
                      Tipo
                    </label>
                    <select
                      id="d-tipo"
                      value={dispTipo}
                      onChange={(e) => setDispTipo(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs"
                    >
                      <option value="MOVIL">MOVIL</option>
                      <option value="PC">PC</option>
                      <option value="ADMIN_WEB">ADMIN_WEB</option>
                    </select>
                  </div>
                  <div className={esSuper ? 'sm:col-span-8' : 'sm:col-span-9'}>
                    <label htmlFor="d-nom" className="block text-xs font-semibold text-slate-700 mb-1">
                      Nombre descriptivo (ej. iPhone Recepción, Tablet Taller)
                    </label>
                    <input
                      id="d-nom"
                      type="text"
                      value={dispNombre}
                      onChange={(e) => setDispNombre(e.target.value)}
                      placeholder="iPhone 16 Recepción"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <div className={esSuper ? 'sm:col-span-4' : 'sm:col-span-3'}>
                    <button
                      type="submit"
                      disabled={ocupado}
                      className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      Enrolar dispositivo
                    </button>
                  </div>
                </form>
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900">Dispositivos autorizados</h3>
                </div>
                {dispositivosFiltrados.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No hay dispositivos registrados en este ámbito.
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {dispositivosFiltrados.map((d) => (
                      <li
                        key={d.equipo_id}
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900">
                            {d.nombre || 'Terminal ACE'} · <span className="font-mono">{d.tipo}</span> · Empresa{' '}
                            <span className="font-mono">{d.empresa || '—'}</span>
                            {d.equipo_id === identidad.equipo_id ? ' · (Este navegador)' : ''}
                          </p>
                          <p className="font-mono text-slate-500 truncate mt-0.5">{d.equipo_id}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <span className={d.revocado_en ? 'text-rose-700 font-semibold' : 'text-emerald-700 font-semibold'}>
                            {d.revocado_en ? 'Revocado' : 'Autorizado'}
                          </span>
                          {!d.revocado_en && d.tipo.toUpperCase() === 'MOVIL' && (
                            <button
                              type="button"
                              disabled={ocupado}
                              onClick={() => void handleCambiarTipoDisp(d, 'ADMIN_WEB')}
                              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 font-semibold text-emerald-900 hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
                            >
                              Pasar a ADMIN_WEB
                            </button>
                          )}
                          {!d.revocado_en && d.tipo.toUpperCase() === 'ADMIN_WEB' && (
                            <button
                              type="button"
                              disabled={ocupado}
                              onClick={() => void handleCambiarTipoDisp(d, 'MOVIL')}
                              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                            >
                              Pasar a MOVIL
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={ocupado}
                            onClick={() => void handleToggleRevocarDisp(d)}
                            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            {d.revocado_en ? 'Reactivar' : 'Revocar'}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {/* ---------------- 6. MARCAJE AUTO & REGLAS ---------------- */}
          {seccion === 'reglas' && (
            <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Marcaje automático en la nube y reglas ({reglaTargetEmp})
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Permite ejecutar el marcaje automático desde Supabase aunque la empresa no tenga ningún PC Windows encendido.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={ocupado}
                  onClick={() => void handleEjecutarAutoNube()}
                  className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Bot className="w-4 h-4" />
                  <span>Ejecutar revisión automática ahora</span>
                </button>
              </div>

              {resultadoAuto && (
                <div className="rounded-xl bg-sky-50 border border-sky-200 p-3.5 text-xs font-medium text-sky-950">
                  {resultadoAuto}
                </div>
              )}

              <form onSubmit={handleGuardarReglas} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="r-tol" className="block text-xs font-semibold text-slate-700 mb-1">
                      Tolerancia marcaje auto (min)
                    </label>
                    <input
                      id="r-tol"
                      type="number"
                      min="1"
                      max="240"
                      value={rTolMin}
                      onChange={(e) => setRTolMin(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="r-margen" className="block text-xs font-semibold text-slate-700 mb-1">
                      Margen fuera de horario (min)
                    </label>
                    <input
                      id="r-margen"
                      type="number"
                      min="0"
                      max="240"
                      value={rMargenFh}
                      onChange={(e) => setRMargenFh(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="r-tz" className="block text-xs font-semibold text-slate-700 mb-1">
                      Zona horaria
                    </label>
                    <select
                      id="r-tz"
                      value={rZona}
                      onChange={(e) => setRZona(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    >
                      {ZONAS_HORARIAS.map((z) => (
                        <option key={z} value={z}>
                          {z}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-semibold text-slate-700 mb-2">
                    Días laborables para marcaje automático
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {DIAS_SEMANA.map((d) => {
                      const active = rDias.includes(d.id);
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => handleToggleDia(d.id)}
                          className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#0F3D6E] border-[#0F3D6E] text-white'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap gap-5 text-xs text-slate-700 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rAutoActivo}
                      onChange={(e) => setRAutoActivo(e.target.checked)}
                      className="w-4 h-4 accent-[#0F3D6E]"
                    />
                    <span>Marcaje automático activado</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rPausaComputa}
                      onChange={(e) => setRPausaComputa(e.target.checked)}
                      className="w-4 h-4 accent-[#0F3D6E]"
                    />
                    <span>La pausa computa como tiempo trabajado</span>
                  </label>
                </div>

                <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-500">
                    Para ejecución automática 24/7 sin abrir la web, activa <code className="font-mono">pg_cron</code> (paso 9 de <code className="font-mono">supabase_admin_v4.sql</code>).
                  </p>
                  <button
                    type="submit"
                    disabled={ocupado}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    Guardar reglas
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* ---------------- 7. INTEGRIDAD, BACKUP Y AUDITORIA ---------------- */}
          {seccion === 'auditoria' && (
            <>
              <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <h2 className="text-base font-bold text-slate-900 pb-3 border-b border-slate-100">
                  Verificación de integridad, copia de seguridad y SQL Supabase
                </h2>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={handleEjecutarIntegridad}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] cursor-pointer whitespace-nowrap"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Verificar integridad Ed25519 / SHA-256</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDescargarBackupJson}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>Descargar copia completa (.json)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopiarSql()}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    {sqlCopiado ? <Check className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4" />}
                    <span>{sqlCopiado ? 'SQL copiado' : 'Copiar supabase_admin_v4.sql'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDescargarSql()}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>Descargar .sql</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDescargarWindows()}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>Descargar Windows (marcaje20_13_1.zip)</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const resp = await fetch(`${import.meta.env.BASE_URL}supabase_seguridad_v4_2.sql`, {
                          cache: 'no-store',
                        });
                        if (!resp.ok) throw new Error('No se pudo cargar el parche SQL.');
                        const txt = await resp.text();
                        await copiarTextoSeguro(txt);
                        setAvisoGlobal({
                          tipo: 'ok',
                          texto: 'Parche seguridad v4.2 copiado. Pégalo en Supabase → SQL Editor y pulsa Run.',
                        });
                      } catch (err) {
                        setAvisoGlobal({
                          tipo: 'error',
                          texto: err instanceof Error ? err.message : 'No se pudo copiar el parche SQL.',
                        });
                      }
                    }}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Copiar parche seguridad v4.2</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const resp = await fetch(`${import.meta.env.BASE_URL}supabase_seguridad_v4_3.sql`, {
                          cache: 'no-store',
                        });
                        if (!resp.ok) throw new Error('No se pudo cargar el parche SQL v4.3.');
                        const txt = await resp.text();
                        await copiarTextoSeguro(txt);
                        setAvisoGlobal({
                          tipo: 'ok',
                          texto: 'Parche seguridad v4.3 (RGPD y permisos) copiado. Pégalo en Supabase → SQL Editor y pulsa Run.',
                        });
                      } catch (err) {
                        setAvisoGlobal({
                          tipo: 'error',
                          texto: err instanceof Error ? err.message : 'No se pudo copiar el parche SQL v4.3.',
                        });
                      }
                    }}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Copiar parche seguridad v4.3 (RGPD)</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const resp = await fetch(`${import.meta.env.BASE_URL}supabase_seguridad_v4_4_a.sql`, {
                          cache: 'no-store',
                        });
                        if (!resp.ok) throw new Error('No se pudo cargar el parche v4.4A.');
                        const txt = await resp.text();
                        await copiarTextoSeguro(txt);
                        setAvisoGlobal({
                          tipo: 'ok',
                          texto: 'Parche v4.4 Parte A (bloqueo real por intentos) copiado. Pégalo en Supabase → SQL Editor y pulsa Run.',
                        });
                      } catch (err) {
                        setAvisoGlobal({
                          tipo: 'error',
                          texto: err instanceof Error ? err.message : 'No se pudo copiar el parche v4.4A.',
                        });
                      }
                    }}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-[#0F3D6E]/30 bg-[#0F3D6E]/5 text-xs font-semibold text-[#0F3D6E] hover:bg-[#0F3D6E]/10 cursor-pointer whitespace-nowrap"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Copiar parche v4.4A (Bloqueo)</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const resp = await fetch(`${import.meta.env.BASE_URL}supabase_seguridad_v4_4_b.sql`, {
                          cache: 'no-store',
                        });
                        if (!resp.ok) throw new Error('No se pudo cargar el parche v4.4B.');
                        const txt = await resp.text();
                        await copiarTextoSeguro(txt);
                        setAvisoGlobal({
                          tipo: 'ok',
                          texto: 'Parche v4.4 Parte B (sesiones y permisos en servidor) copiado. Pégalo en Supabase → SQL Editor después de la Parte A y pulsa Run.',
                        });
                      } catch (err) {
                        setAvisoGlobal({
                          tipo: 'error',
                          texto: err instanceof Error ? err.message : 'No se pudo copiar el parche v4.4B.',
                        });
                      }
                    }}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-[#0F3D6E]/30 bg-[#0F3D6E]/5 text-xs font-semibold text-[#0F3D6E] hover:bg-[#0F3D6E]/10 cursor-pointer whitespace-nowrap"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Copiar parche v4.4B (Sesiones)</span>
                  </button>
                </div>

                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-slate-800">
                    Copiar SQL por partes pequeñas (≤ 11 KB, para tableta / móvil — ejecutar en orden y limpiar el editor antes de pegar la siguiente):
                  </p>
                  {sqlPartesCargando && (
                    <p className="text-xs text-slate-500">Preparando partes del archivo SQL…</p>
                  )}
                  {sqlPartesError && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-rose-700">
                      <span>{sqlPartesError}</span>
                      <button
                        type="button"
                        onClick={() => void cargarSqlPartes()}
                        className="underline font-semibold cursor-pointer"
                      >
                        Reintentar
                      </button>
                    </div>
                  )}
                  {sqlPartes.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {sqlPartes.map((bloque, idx) => (
                        <button
                          key={`sql-parte-${idx}`}
                          type="button"
                          onClick={() => void handleCopiarParteSql(idx)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                        >
                          {sqlParteCopiada === idx ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5 text-slate-500" />
                          )}
                          <span>
                            {sqlParteCopiada === idx
                              ? `Parte ${idx + 1} copiada`
                              : `Parte ${idx + 1}/${sqlPartes.length} (${Math.round(bloque.length / 1000)} KB)`}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {informeIntegridad && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold text-slate-900">
                        Informe de integridad · {informeIntegridad.generadoUtc}
                      </p>
                      <span
                        className={`font-bold ${
                          informeIntegridad.graves.length > 0
                            ? 'text-rose-700'
                            : informeIntegridad.avisos.length > 0
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {informeIntegridad.graves.length === 0
                          ? 'Sin manipulaciones detectadas'
                          : `${informeIntegridad.graves.length} incidencia(s) grave(s)`}
                      </span>
                    </div>
                    <p className="text-slate-600 tabular-nums">
                      Registros v3: {informeIntegridad.totalRegistrosV3} · Correcciones v3:{' '}
                      {informeIntegridad.totalCorreccionesV3} · Legado v2:{' '}
                      {informeIntegridad.totalLegado} · Dispositivos auditados:{' '}
                      {informeIntegridad.dispositivosVerificados}
                    </p>
                    {informeIntegridad.graves.map((g, idx) => (
                      <p key={`g-${idx}`} className="text-rose-700 font-medium">
                        [GRAVE · {g.codigo}] {g.detalle}
                      </p>
                    ))}
                    {informeIntegridad.avisos.map((a, idx) => (
                      <p key={`a-${idx}`} className="text-amber-800">
                        [AVISO · {a.codigo}] {a.detalle}
                      </p>
                    ))}
                  </div>
                )}
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900">Registro de auditoría reciente</h3>
                </div>
                {auditoria.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Aún no hay entradas en el registro de auditoría.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                          <th className="py-2.5 px-4">Fecha UTC</th>
                          <th className="py-2.5 px-3">Empresa</th>
                          <th className="py-2.5 px-3">Actor</th>
                          <th className="py-2.5 px-3">Acción</th>
                          <th className="py-2.5 px-4">Detalle</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 tabular-nums">
                        {auditoria.map((a) => (
                          <tr key={a.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                              {a.momento_utc.slice(0, 19).replace('T', ' ')}
                            </td>
                            <td className="py-2.5 px-3 font-mono font-semibold text-slate-800">{a.empresa}</td>
                            <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{a.actor}</td>
                            <td className="py-2.5 px-3 font-mono text-[#0F3D6E] whitespace-nowrap">{a.accion}</td>
                            <td className="py-2.5 px-4 text-slate-700">{a.detalle}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
