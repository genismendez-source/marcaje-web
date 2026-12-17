import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Bot,
  Building2,
  CalendarDays,
  Check,
  Copy,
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
import {
  adminEliminarFestivo,
  adminGuardarCorreccion,
  adminGuardarCredencialEmpresa,
  adminGuardarDispositivo,
  adminGuardarEmpleado,
  adminGuardarEmpresa,
  adminGuardarFestivos,
  adminGuardarReglas,
  adminProcesarMarcajesAutomaticos,
  adminRevocarDispositivo,
} from '../ace/cloud';
import {
  crearCorreccionFirmadaV3,
  formatFechaEs,
  formatHoraEs,
  generarHashPinAdmin,
  verificarIntegridadSistema,
} from '../ace/crypto';
import {cargarEventosEfectivos, claveEmpleado, dateKeyFromDate, separarClaveEmpleado} from '../ace/shifts';
import type {
  AdminCredencialResumen,
  AdminSession,
  AuditoriaNube,
  CloudConfig,
  CorreccionV3,
  DispositivoNube,
  Empleado,
  Empresa,
  FestivoNube,
  IdentidadDispositivo,
  IntegridadInforme,
  ReglaEmpresaNube,
  RegistroV3,
} from '../ace/types';
import {TIPOS_VALIDOS} from '../ace/types';

export type GestionSeccion =
  | 'empleados'
  | 'empresas'
  | 'correcciones'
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
  adminsConfigurados: AdminCredencialResumen[];
  auditoria: AuditoriaNube[];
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
  adminsConfigurados,
  auditoria,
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
    if (!existente && !empClaveNueva.trim()) {
      setAvisoGlobal({tipo: 'error', texto: 'Para dar de alta un empleado nuevo debes asignar su contraseña personal.'});
      return;
    }

    const claveFinal = empClaveNueva.trim()
      ? generarHashPinAdmin(empClaveNueva.trim())
      : existente?.clave || '';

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
        clave: claveFinal,
        activo: empActivo,
        marcaje_auto: empAuto,
        empresa: cod,
      });
      await onRefrescarPanel();
      setAvisoGlobal({
        tipo: 'ok',
        texto: `Empleado ${key} (${empNombre.trim()}) guardado en Supabase.`,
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
    if (!target || emprAdminPass.trim().length < 6) {
      setAvisoGlobal({tipo: 'error', texto: 'Indica destino y una contraseña de mínimo 6 caracteres.'});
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
        tipo: esSuper ? 'ADMIN_WEB' : 'MOVIL',
        nombre: dispNombre.trim() || `Web Admin (${navigator.platform || 'Navegador'})`,
      });
      await onRefrescarPanel();
      setAvisoGlobal({tipo: 'ok', texto: `Este dispositivo quedó enrolado y autorizado para ${empTarget}.`});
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

  // ---------------- AUDITORIA / INTEGRIDAD / BACKUP ----------------
  const [informeIntegridad, setInformeIntegridad] = useState<IntegridadInforme | null>(null);
  const [sqlCopiado, setSqlCopiado] = useState(false);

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
      const resp = await fetch('./supabase_admin_v4.sql', {cache: 'no-store'});
      const text = await resp.text();
      await navigator.clipboard.writeText(text);
      setSqlCopiado(true);
      window.setTimeout(() => setSqlCopiado(false), 2500);
    } catch {
      setAvisoGlobal({tipo: 'error', texto: 'No se pudo copiar supabase_admin_v4.sql.'});
    }
  };

  const handleDescargarSql = async () => {
    const resp = await fetch('./supabase_admin_v4.sql', {cache: 'no-store'});
    const text = await resp.text();
    const blob = new Blob([text], {type: 'text/sql;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'supabase_admin_v4.sql';
    a.click();
    URL.revokeObjectURL(url);
  };

  const seccionesNav: Array<{id: GestionSeccion; label: string; icon: typeof Users}> = [
    {id: 'empleados', label: 'Empleados', icon: Users},
    {id: 'empresas', label: esSuper ? 'Empresas' : 'Mi Empresa', icon: Building2},
    {id: 'correcciones', label: 'Correcciones', icon: FileEdit},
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
                    const encontrada = empresasActivas.find((emp) => emp.codigo === val);
                    if (encontrada) cargarEmpresaEnForm(encontrada);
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
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={emprActiva}
                          onChange={(e) => setEmprActiva(e.target.checked)}
                          className="w-4 h-4 accent-[#0F3D6E]"
                        />
                        <span>Empresa activa</span>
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
                  {empresasActivas.map((e) => (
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
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => cargarEmpresaEnForm(e)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer shrink-0"
                      >
                        Editar
                      </button>
                    </div>
                  ))}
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
                      Nueva contraseña (mín. 6 caracteres)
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

          {/* ---------------- 4. FESTIVOS ---------------- */}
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
                  {!dispositivoActual && (
                    <button
                      type="button"
                      disabled={ocupado}
                      onClick={() => void handleEnrolarEste()}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      Enrolar este dispositivo ahora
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
                        <div className="flex items-center gap-3 shrink-0">
                          <span className={d.revocado_en ? 'text-rose-700 font-semibold' : 'text-emerald-700 font-semibold'}>
                            {d.revocado_en ? 'Revocado' : 'Autorizado'}
                          </span>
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
