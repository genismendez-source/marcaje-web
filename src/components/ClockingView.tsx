import React, {useEffect, useMemo, useState} from 'react';
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Clock,
  Coffee,
  Eye,
  EyeOff,
  LogIn,
  LogOut,
  Play,
  ShieldCheck,
  Unlock,
} from 'lucide-react';
import {
  claveEmpleado,
  construirFilas,
  dateKeyFromDate,
  estadoEmpleado,
  etiquetaComputoPermiso,
  fmtHm,
  separarClaveEmpleado,
} from '../ace/shifts';
import {empleadoIniciarSesion, nubeConfigurada} from '../ace/cloud';
import {formatFechaEs, formatHoraEs} from '../ace/crypto';
import type {
  CloudConfig,
  ConceptoPermisoNube,
  CorreccionV3,
  Empleado,
  Empresa,
  LicenciaEmpresa,
  PermisoNube,
  RegistroV3,
  TipoRegistro,
} from '../ace/types';

interface ClockingViewProps {
  cloudCfg: CloudConfig;
  empresas: Empresa[];
  empleados: Record<string, Empleado>;
  registros: RegistroV3[];
  correcciones: CorreccionV3[];
  conceptosPermiso: ConceptoPermisoNube[];
  permisos: PermisoNube[];
  esModoJefe: boolean;
  esClaveJefe: boolean;
  bloqueadoParaEmpleado: boolean;
  empleadoFijo: string;
  dispositivoEnrolado: boolean;
  tipoDispositivoActual?: string;
  licenciaActual?: LicenciaEmpresa | null;
  pendientesSubir: number;
  ultimoErrorSubida: string;
  sincronizando: boolean;
  onSincronizar: () => Promise<void>;
  onCambiarEmpresa: (cod: string) => void;
  onRegistrarMarcaje: (
    empKey: string,
    tipo: TipoRegistro,
    permisoOpciones?: {
      concepto: ConceptoPermisoNube;
      motivo: string;
      justificante: string;
    },
  ) => {ok: true; registro: RegistroV3} | {ok: false; error: string};
  equipoId?: string;
  onGoToCloud: () => void;
  onEmpleadoAutenticado: (empKey: string, token?: string, permisosPropios?: PermisoNube[]) => void;
}

const SEGUNDOS_VISIBLES_RGPD = 20;

export const ClockingView: React.FC<ClockingViewProps> = ({
  cloudCfg,
  empresas,
  empleados,
  registros,
  correcciones,
  conceptosPermiso,
  permisos,
  esModoJefe,
  esClaveJefe,
  bloqueadoParaEmpleado,
  empleadoFijo,
  dispositivoEnrolado,
  tipoDispositivoActual,
  licenciaActual,
  pendientesSubir,
  ultimoErrorSubida,
  sincronizando,
  onSincronizar,
  onCambiarEmpresa,
  onRegistrarMarcaje,
  equipoId = '',
  onGoToCloud,
  onEmpleadoAutenticado,
}) => {
  const [ahora, setAhora] = useState(() => new Date());
  const [numLocal, setNumLocal] = useState('001');
  const [clave, setClave] = useState('');
  const [verClave, setVerClave] = useState(false);
  const [desbloqueadoKey, setDesbloqueadoKey] = useState<string | null>(null);
  const [segundosRestantes, setSegundosRestantes] = useState(0);
  const [mostrarPermisoPanel, setMostrarPermisoPanel] = useState(false);
  const [conceptoPermisoId, setConceptoPermisoId] = useState('');
  const [motivoPermiso, setMotivoPermiso] = useState('');
  const [justificantePermiso, setJustificantePermiso] = useState('');
  const [autenticando, setAutenticando] = useState(false);
  const [feedback, setFeedback] = useState<{
    tipo: 'ok' | 'error' | 'aviso';
    titulo: string;
    detalle: string;
  } | null>(null);
  const [ultimoReciboUuid, setUltimoReciboUuid] = useState<string | null>(null);

  const ultimoRecibo = useMemo(
    () => (ultimoReciboUuid ? registros.find((r) => r.evento_uuid === ultimoReciboUuid) ?? null : null),
    [ultimoReciboUuid, registros],
  );

  useEffect(() => {
    const id = window.setInterval(() => setAhora(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // RGPD auto-hide employee details after 20s (matches hora20_12_gem4.py)
  useEffect(() => {
    if (!desbloqueadoKey) return;
    const id = window.setInterval(() => {
      setSegundosRestantes((prev) => {
        if (prev <= 1) {
          setDesbloqueadoKey(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [desbloqueadoKey]);

  const empresasActivas = useMemo(
    () => empresas.filter((e) => e.activa && !e.eliminada),
    [empresas],
  );

  const fijoParts = useMemo(
    () => (empleadoFijo ? separarClaveEmpleado(empleadoFijo) : null),
    [empleadoFijo],
  );

  const empresaCodigoActual = useMemo(() => {
    if (fijoParts) return fijoParts[0];
    if (empresasActivas.some((e) => e.codigo === cloudCfg.empresaActiva)) {
      return cloudCfg.empresaActiva;
    }
    if (empresasActivas.length > 0) return empresasActivas[0].codigo;
    return cloudCfg.empresaActiva || (cloudCfg.claveId && !esModoJefe ? cloudCfg.claveId : '001');
  }, [fijoParts, empresasActivas, cloudCfg.empresaActiva, cloudCfg.claveId, esModoJefe]);

  const numLocalEfectivo = fijoParts ? fijoParts[1] : numLocal;

  const empresaActualObj = useMemo(
    () => empresas.find((e) => e.codigo === empresaCodigoActual) ?? null,
    [empresas, empresaCodigoActual],
  );

  const conceptosDisponibles = useMemo(() => {
    const activos = conceptosPermiso.filter(
      (c) => c.activo && (c.empresa === empresaCodigoActual || c.empresa === '__GLOBAL__'),
    );
    const porCodigo = new Map<string, ConceptoPermisoNube>();
    for (const c of activos) {
      const prev = porCodigo.get(c.codigo);
      if (!prev || c.empresa === empresaCodigoActual) {
        porCodigo.set(c.codigo, c);
      }
    }
    return Array.from(porCodigo.values()).sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [conceptosPermiso, empresaCodigoActual]);

  useEffect(() => {
    if (
      conceptosDisponibles.length > 0 &&
      !conceptosDisponibles.some((c) => c.id === conceptoPermisoId)
    ) {
      setConceptoPermisoId(conceptosDisponibles[0].id);
    }
  }, [conceptosDisponibles, conceptoPermisoId]);

  const conceptoSeleccionado = useMemo(
    () => conceptosDisponibles.find((c) => c.id === conceptoPermisoId) ?? null,
    [conceptosDisponibles, conceptoPermisoId],
  );

  const empKeyActual = claveEmpleado(empresaCodigoActual, numLocalEfectivo);
  const empleadoActual = empleados[empKeyActual] ?? null;
  const datosDesbloqueados = Boolean(desbloqueadoKey && desbloqueadoKey === empKeyActual && empleadoActual);

  const estadoActual = useMemo(() => {
    if (!datosDesbloqueados) return null;
    return estadoEmpleado(registros, correcciones, empKeyActual, ahora.getTime(), permisos);
  }, [datosDesbloqueados, registros, correcciones, empKeyActual, ahora, permisos]);

  const permisosHoyEmpleado = useMemo(() => {
    if (!datosDesbloqueados) return [];
    const fechaEs = formatFechaEs(ahora);
    return permisos.filter((p) => p.num_empleado === empKeyActual && p.fecha === fechaEs);
  }, [datosDesbloqueados, ahora, permisos, empKeyActual]);

  const horasHoy = useMemo(() => {
    if (!datosDesbloqueados) return null;
    const hoyKey = dateKeyFromDate(ahora);
    const filas = construirFilas({
      registros,
      correcciones,
      empleados,
      permisos,
      numFiltro: empKeyActual,
      pausaComputa: cloudCfg.pausaComputaComoTrabajo,
      ahoraMs: ahora.getTime(),
    });
    const relevantes = filas.filter((f) => f.dateKey === hoyKey || f.en_curso);
    const total = relevantes.reduce((acc, f) => acc + f.trabajo_s, 0);
    const computable = relevantes.reduce((acc, f) => acc + f.computable_s, 0);
    return {
      total_s: total,
      computable_s: computable,
      enCurso: relevantes.some((f) => f.en_curso),
    };
  }, [
    datosDesbloqueados,
    ahora,
    registros,
    correcciones,
    empleados,
    permisos,
    empKeyActual,
    cloudCfg.pausaComputaComoTrabajo,
  ]);

  const validarAcceso = async (): Promise<{ok: boolean; key: string}> => {
    setFeedback(null);
    if (!numLocalEfectivo.trim()) {
      setFeedback({
        tipo: 'aviso',
        titulo: 'Número de empleado requerido',
        detalle: 'Introduce tu número de empleado antes de continuar.',
      });
      return {ok: false, key: ''};
    }
    if (!empleadoActual) {
      setFeedback({
        tipo: 'error',
        titulo: `Empleado ${empKeyActual} no encontrado`,
        detalle:
          Object.keys(empleados).length === 0
            ? bloqueadoParaEmpleado
              ? 'No hay empleados sincronizados en este dispositivo. Avisa al administrador.'
              : 'Aún no hay empleados descargados. Configura y sincroniza la nube en la pestaña Nube y APK.'
            : `Comprueba la empresa (${empresaCodigoActual}) y tu número de empleado.`,
      });
      return {ok: false, key: ''};
    }
    if (!empleadoActual.activo) {
      setFeedback({
        tipo: 'error',
        titulo: 'Empleado de baja',
        detalle: 'Este código de empleado figura inactivo y no puede registrar fichajes.',
      });
      return {ok: false, key: ''};
    }
    if (!clave.trim()) {
      setFeedback({
        tipo: 'aviso',
        titulo: 'Clave de usuario requerida',
        detalle: 'Introduce tu clave personal para verificar tu identidad.',
      });
      return {ok: false, key: ''};
    }
    if (esClaveJefe || !nubeConfigurada(cloudCfg)) {
      setDesbloqueadoKey(null);
      setFeedback({
        tipo: 'error',
        titulo: esClaveJefe ? 'Sesión en modo __JEFE__ (solo lectura)' : 'Nube no configurada',
        detalle: esClaveJefe
          ? 'La conexión __JEFE__ no permite fichar. Configura el cloud_secreto.json de la empresa en Nube y APK.'
          : 'Configura la conexión con Supabase para verificar tu clave de forma segura en el servidor.',
      });
      return {ok: false, key: ''};
    }

    setAutenticando(true);
    try {
      const res = await empleadoIniciarSesion(cloudCfg, empKeyActual, clave, equipoId);
      if (!res.ok || !res.token) {
        setClave('');
        setDesbloqueadoKey(null);
        setFeedback({
          tipo: 'error',
          titulo:
            res.code === 'SIN_CLAVE_SERVIDOR'
              ? 'Clave pendiente de migrar al servidor'
              : res.code === 'BLOQUEADO'
                ? 'Acceso bloqueado temporalmente'
                : 'Acceso denegado',
          detalle: res.error || 'No se pudo verificar la identidad del empleado.',
        });
        return {ok: false, key: ''};
      }
      setDesbloqueadoKey(empKeyActual);
      setSegundosRestantes(SEGUNDOS_VISIBLES_RGPD);
      onEmpleadoAutenticado(empKeyActual, res.token, res.permisos);
      return {ok: true, key: empKeyActual};
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const faltaV44 = /pgrst202|could not find/i.test(msg);
      setClave('');
      setDesbloqueadoKey(null);
      setFeedback({
        tipo: 'error',
        titulo: faltaV44 ? 'Parche v4.4B pendiente en Supabase' : 'Error verificando en el servidor',
        detalle: faltaV44
          ? 'Aplica el parche v4.4B (Sesiones) desde Gestión → Integridad y Backup en Supabase SQL Editor.'
          : 'Comprueba la conexión a Internet e inténtalo de nuevo.',
      });
      return {ok: false, key: ''};
    } finally {
      setAutenticando(false);
    }
  };

  const handleDesbloquear = async (e: React.FormEvent) => {
    e.preventDefault();
    if (autenticando) return;
    await validarAcceso();
  };

  const handleFichar = async (tipo: TipoRegistro) => {
    if (autenticando) return;
    if (esModoJefe) {
      setFeedback({
        tipo: 'aviso',
        titulo: 'Modo consulta (JEFE)',
        detalle: 'El perfil __JEFE__ es de solo lectura y no permite registrar fichajes.',
      });
      return;
    }
    if (bloqueadoPorLicencia) {
      setFeedback({
        tipo: 'error',
        titulo: 'Fichaje restringido por licencia',
        detalle: motivoBloqueoLicencia,
      });
      return;
    }
    const acceso = datosDesbloqueados ? {ok: true, key: empKeyActual} : await validarAcceso();
    if (!acceso.ok) return;

    const res = onRegistrarMarcaje(acceso.key, tipo);
    if (!res.ok) {
      setFeedback({
        tipo: 'error',
        titulo: 'No se pudo registrar el marcaje',
        detalle: res.error,
      });
      return;
    }
    const etiquetaOp =
      res.registro.origen === 'PERMISO_REGRESO' ? 'Fin permiso / Reincorporación' : tipo;
    setUltimoReciboUuid(res.registro.evento_uuid);
    setMostrarPermisoPanel(false);
    setClave('');
    setDesbloqueadoKey(null);
    setSegundosRestantes(0);
    setFeedback({
      tipo: dispositivoEnrolado ? 'ok' : 'aviso',
      titulo: dispositivoEnrolado
        ? `Marcaje guardado: ${etiquetaOp}`
        : `Marcaje guardado en local: ${etiquetaOp} (pendiente de enrolar dispositivo)`,
      detalle: dispositivoEnrolado
        ? `Sellado a las ${res.registro.hora} · Secuencia #${res.registro.seq} · Sincronizando con Supabase…`
        : bloqueadoParaEmpleado
          ? `Sellado a las ${res.registro.hora} · Secuencia #${res.registro.seq}. Guardado en el dispositivo a la espera de autorización del administrador.`
          : `Sellado a las ${res.registro.hora} · Secuencia #${res.registro.seq}. Registra este dispositivo en _ace_dispositivos (pestaña Nube y APK) para que aparezca en Windows.`,
    });
  };

  const handleFicharPermisoSalida = async (e: React.FormEvent) => {
    e.preventDefault();
    if (autenticando) return;
    if (esModoJefe) {
      setFeedback({
        tipo: 'aviso',
        titulo: 'Modo consulta (JEFE)',
        detalle: 'El perfil __JEFE__ es de solo lectura y no permite registrar fichajes.',
      });
      return;
    }
    if (bloqueadoPorLicencia) {
      setFeedback({
        tipo: 'error',
        titulo: 'Fichaje restringido por licencia',
        detalle: motivoBloqueoLicencia,
      });
      return;
    }
    if (!conceptoSeleccionado) {
      setFeedback({
        tipo: 'aviso',
        titulo: 'Concepto de permiso requerido',
        detalle: 'No hay conceptos de permiso activos disponibles para esta empresa.',
      });
      return;
    }
    if (
      conceptoSeleccionado.requiere_justificante &&
      !motivoPermiso.trim() &&
      !justificantePermiso.trim()
    ) {
      setFeedback({
        tipo: 'aviso',
        titulo: 'Justificante / motivo requerido',
        detalle: `El concepto «${conceptoSeleccionado.nombre}» requiere indicar motivo o referencia de justificante.`,
      });
      return;
    }

    const acceso = datosDesbloqueados ? {ok: true, key: empKeyActual} : await validarAcceso();
    if (!acceso.ok) return;

    const res = onRegistrarMarcaje(acceso.key, 'INICIO PAUSA', {
      concepto: conceptoSeleccionado,
      motivo: motivoPermiso,
      justificante: justificantePermiso,
    });
    if (!res.ok) {
      setFeedback({
        tipo: 'error',
        titulo: 'No se pudo iniciar la salida por permiso',
        detalle: res.error,
      });
      return;
    }

    setUltimoReciboUuid(res.registro.evento_uuid);
    setMostrarPermisoPanel(false);
    setMotivoPermiso('');
    setJustificantePermiso('');
    setClave('');
    setDesbloqueadoKey(null);
    setSegundosRestantes(0);
    setFeedback({
      tipo: dispositivoEnrolado ? 'ok' : 'aviso',
      titulo: `Salida por permiso registrada: ${conceptoSeleccionado.nombre}`,
      detalle: `Sellado a las ${res.registro.hora} · ${
        conceptoSeleccionado.requiere_aprobacion
          ? 'Pendiente de aprobación (o enlace con preautorización)'
          : 'Aprobado automáticamente'
      }. Al regresar pulsa «Fin permiso / Reincorporación».`,
    });
  };

  const enPermisoActualmente = Boolean(
    estadoActual?.estado === 'PAUSA' &&
      (estadoActual.permisoActivo || estadoActual.ultimo?.origen === 'PERMISO_SALIDA'),
  );

  const licAplicable =
    licenciaActual &&
    (licenciaActual.empresa === empresaCodigoActual || licenciaActual.empresa === '__GLOBAL__')
      ? licenciaActual
      : null;
  const tipoDispNorm = (tipoDispositivoActual || 'MOVIL').toUpperCase();
  const bloqueadoPorCanalWeb = Boolean(
    licAplicable && tipoDispNorm === 'ADMIN_WEB' && !licAplicable.permitir_web,
  );
  const bloqueadoPorCanalMovil = Boolean(
    licAplicable &&
      tipoDispNorm !== 'ADMIN_WEB' &&
      tipoDispNorm !== 'PC' &&
      !licAplicable.permitir_movil,
  );
  const bloqueadoPorLicencia = Boolean(
    licAplicable &&
      (licAplicable.estado_efectivo === 'SUSPENDIDA' ||
        !licAplicable.permitir_fichaje_web ||
        bloqueadoPorCanalWeb ||
        bloqueadoPorCanalMovil),
  );
  const motivoBloqueoLicencia = !licAplicable
    ? ''
    : bloqueadoPorCanalWeb
      ? `El fichaje desde navegador web (ADMIN_WEB) está deshabilitado en la licencia de ${empresaCodigoActual}.`
      : bloqueadoPorCanalMovil
        ? `El fichaje desde dispositivo móvil/PWA está deshabilitado en la licencia de ${empresaCodigoActual}.`
        : licAplicable.mensaje ||
          `Licencia ${licAplicable.estado_efectivo}: el fichaje web/móvil está deshabilitado para la empresa ${empresaCodigoActual}.`;

  const mostrarAvisoLicencia = Boolean(
    !bloqueadoPorLicencia &&
      licAplicable &&
      (licAplicable.estado_efectivo === 'GRACIA' ||
        licAplicable.estado_efectivo === 'RESTRINGIDA' ||
        (licAplicable.estado_efectivo === 'PRUEBA' &&
          licAplicable.dias_restantes !== null &&
          licAplicable.dias_restantes <= 7)),
  );

  const puedeEntrada =
    !esModoJefe && !bloqueadoPorLicencia && (!datosDesbloqueados || estadoActual?.estado === 'FUERA');
  const puedeInicioPausa =
    !esModoJefe &&
    !bloqueadoPorLicencia &&
    (!datosDesbloqueados ||
      (estadoActual?.estado === 'DENTRO' && !estadoActual.pausaCompletada));
  const puedeFinPausa =
    !esModoJefe && !bloqueadoPorLicencia && (!datosDesbloqueados || estadoActual?.estado === 'PAUSA');
  const puedeSalida =
    !esModoJefe && !bloqueadoPorLicencia && (!datosDesbloqueados || estadoActual?.estado === 'DENTRO');
  const puedePermisoSalida =
    !esModoJefe &&
    !bloqueadoPorLicencia &&
    conceptosDisponibles.length > 0 &&
    (!datosDesbloqueados || estadoActual?.estado === 'DENTRO');

  const fechaLarga = useMemo(
    () =>
      new Intl.DateTimeFormat('es-ES', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(ahora),
    [ahora],
  );

  const sinEmpleadosCargados = Object.keys(empleados).length === 0;
  const claveCfgNorm = cloudCfg.claveId.trim().toUpperCase();
  const credencialesEmpresaOk = Boolean(
    claveCfgNorm &&
      cloudCfg.secreto.trim() &&
      claveCfgNorm !== '__JEFE__' &&
      claveCfgNorm !== '__SUPER__',
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Primary Clocking Column */}
      <section className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6">
        {/* Live Clock Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-100">
          <div className="flex items-center gap-3.5 min-w-0">
            {empresaActualObj?.icono_png_b64 ? (
              <img
                src={`data:image/png;base64,${empresaActualObj.icono_png_b64}`}
                alt={empresaActualObj.nombre}
                className="w-12 h-12 rounded-xl object-contain bg-slate-50 border border-slate-200 p-1 shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-xl bg-[#0F3D6E] text-white flex items-center justify-center shrink-0">
                <Clock className="w-6 h-6" />
              </div>
            )}
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 truncate">
                {empresaActualObj?.nombre || `Empresa ${empresaCodigoActual}`}
              </h1>
              <p className="text-xs text-slate-500 first-letter:uppercase truncate">
                {fechaLarga}
              </p>
            </div>
          </div>

          <div className="sm:text-right">
            <div className="font-mono text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 tabular-nums">
              {formatHoraEs(ahora)}
            </div>
            <p className="text-xs text-slate-500">Hora local del dispositivo</p>
          </div>
        </div>

        {/* Cloud not yet configured guidance */}
        {sinEmpleadosCargados && (
          <div className="mt-5 rounded-xl bg-amber-50 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-amber-950">
                {bloqueadoParaEmpleado
                  ? 'Dispositivo sin sincronizar'
                  : 'Conecta tu nube ACE para descargar empleados'}
              </p>
              <p className="text-xs text-amber-800">
                {bloqueadoParaEmpleado
                  ? 'Avisa al administrador para completar la conexión inicial de este dispositivo.'
                  : 'Importa tu archivo cloud_secreto.json o introduce clave_id y secreto en la pestaña Nube y APK.'}
              </p>
            </div>
            {!bloqueadoParaEmpleado && (
              <button
                type="button"
                onClick={onGoToCloud}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-900 text-white text-xs font-semibold hover:bg-amber-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Configurar nube
              </button>
            )}
          </div>
        )}

        {/* Device not enrolled or pending upload error guidance */}
        {!sinEmpleadosCargados &&
          !esModoJefe &&
          (!credencialesEmpresaOk || !dispositivoEnrolado || pendientesSubir > 0 || ultimoErrorSubida) && (
            <div className="mt-5 rounded-xl bg-amber-50 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <p className="text-sm font-semibold text-amber-950">
                  {pendientesSubir > 0
                    ? `${pendientesSubir} marcaje(s) pendiente(s) de subir a la nube`
                    : !credencialesEmpresaOk
                      ? 'Falta configurar clave_id y secreto de empresa'
                      : bloqueadoParaEmpleado
                        ? 'Dispositivo pendiente de autorización por el administrador'
                        : 'Dispositivo pendiente de autorizar en Supabase (_ace_dispositivos)'}
                </p>
                <p className="text-xs text-amber-900 break-words">
                  {!credencialesEmpresaOk
                    ? bloqueadoParaEmpleado
                      ? 'Avisa al administrador para configurar clave_id y secreto de la empresa en este terminal.'
                      : 'Los fichajes están guardados en este dispositivo. Introduce el clave_id (p. ej. 001) y secreto de tu empresa en «Nube y APK» para poder subirlos.'
                    : bloqueadoParaEmpleado
                      ? !dispositivoEnrolado
                        ? 'Tus fichajes quedan guardados y firmados en este dispositivo y se enviarán en cuanto el administrador autorice el terminal.'
                        : 'Se reintentará la subida automáticamente al recuperar conexión.'
                      : ultimoErrorSubida
                        ? `Servidor: ${ultimoErrorSubida}`
                        : !dispositivoEnrolado
                          ? `Los fichajes quedan guardados y firmados en este dispositivo, pero no aparecerán en ACE Windows hasta enrolar este equipo como tipo MOVIL en _ace_dispositivos.${equipoId ? ` (ID actual: ${equipoId})` : ''}`
                          : 'Este terminal ya figura autorizado. Pulsa «Reintentar subida» para enviar ahora los marcajes pendientes a Supabase.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {credencialesEmpresaOk && (pendientesSubir > 0 || !dispositivoEnrolado) && (
                  <button
                    type="button"
                    disabled={sincronizando}
                    onClick={() => void onSincronizar()}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl border border-amber-400 bg-white text-amber-950 text-xs font-semibold hover:bg-amber-100 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {sincronizando
                      ? 'Subiendo…'
                      : pendientesSubir > 0
                        ? 'Reintentar subida'
                        : 'Comprobar estado'}
                  </button>
                )}
                {!bloqueadoParaEmpleado && (
                  <button
                    type="button"
                    onClick={onGoToCloud}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-amber-900 text-white text-xs font-semibold hover:bg-amber-950 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {!credencialesEmpresaOk ? 'Configurar nube' : 'Ver código'}
                  </button>
                )}
              </div>
            </div>
          )}

        {esModoJefe && (
          <div className="mt-5 rounded-xl bg-sky-50 border border-sky-200 p-4">
            <p className="text-sm font-semibold text-sky-950">
              Modo consulta (__JEFE__) activo
            </p>
            <p className="text-xs text-sky-800 mt-0.5">
              Este perfil es de solo lectura: los marcajes están deshabilitados, pero puedes consultar todas las jornadas en la pestaña Consultar.
            </p>
          </div>
        )}

        {!esModoJefe && bloqueadoPorLicencia && licAplicable && (
          <div className="mt-5 rounded-xl bg-rose-50 border border-rose-200 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-rose-950">
                Fichaje web/móvil bloqueado ({licAplicable.estado_efectivo})
              </p>
              <p className="text-xs text-rose-900 mt-0.5 break-words">{motivoBloqueoLicencia}</p>
            </div>
          </div>
        )}

        {!esModoJefe && mostrarAvisoLicencia && licAplicable && (
          <div className="mt-5 rounded-xl bg-amber-50 border border-amber-200 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-950">
                Aviso de licencia ({licAplicable.estado_efectivo})
              </p>
              <p className="text-xs text-amber-900 mt-0.5 break-words">
                {licAplicable.mensaje}
              </p>
            </div>
          </div>
        )}

        {/* Identification Form */}
        <form onSubmit={handleDesbloquear} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-5">
              <label htmlFor="select-empresa" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Empresa
              </label>
              <select
                id="select-empresa"
                value={empresaCodigoActual}
                disabled={Boolean(fijoParts)}
                onChange={(e) => {
                  onCambiarEmpresa(e.target.value);
                  setDesbloqueadoKey(null);
                  setClave('');
                }}
                className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-900 focus:border-[#0F3D6E] focus:outline-none focus:ring-2 focus:ring-[#0F3D6E]/20 disabled:bg-slate-100 disabled:text-slate-600"
              >
                {empresasActivas.length > 0 ? (
                  empresasActivas.map((emp) => (
                    <option key={emp.codigo} value={emp.codigo}>
                      {emp.codigo} - {emp.nombre}
                    </option>
                  ))
                ) : (
                  <option value={empresaCodigoActual}>
                    {empresaCodigoActual} - Empresa {empresaCodigoActual}
                  </option>
                )}
              </select>
            </div>

            <div className="sm:col-span-3">
              <label htmlFor="input-num-emp" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nº Empleado
              </label>
              <input
                id="input-num-emp"
                type="text"
                inputMode="text"
                autoComplete="username"
                value={numLocalEfectivo}
                readOnly={Boolean(fijoParts)}
                onChange={(e) => {
                  if (fijoParts) return;
                  setNumLocal(e.target.value);
                  setDesbloqueadoKey(null);
                  setClave('');
                }}
                placeholder="001"
                className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3.5 text-center font-mono text-base font-semibold text-slate-900 focus:border-[#0F3D6E] focus:outline-none focus:ring-2 focus:ring-[#0F3D6E]/20 read-only:bg-slate-100 read-only:text-slate-600"
              />
            </div>

            <div className="sm:col-span-4">
              <label htmlFor="input-clave-emp" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Clave de usuario
              </label>
              <div className="relative flex items-center">
                <input
                  id="input-clave-emp"
                  type={verClave ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={clave}
                  onChange={(e) => setClave(e.target.value)}
                  placeholder="••••••••"
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white pl-3.5 pr-11 text-sm font-medium text-slate-900 focus:border-[#0F3D6E] focus:outline-none focus:ring-2 focus:ring-[#0F3D6E]/20"
                />
                <button
                  type="button"
                  onClick={() => setVerClave((v) => !v)}
                  aria-label={verClave ? 'Ocultar clave' : 'Mostrar clave'}
                  className="absolute right-1 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  {verClave ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-xs text-slate-500">
              {datosDesbloqueados
                ? `Identidad verificada · ocultando datos en ${segundosRestantes}s`
                : 'Introduce tu clave para consultar estado o pulsa directamente el marcaje.'}
            </p>
            <button
              type="submit"
              className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>Ver estado</span>
            </button>
          </div>
        </form>

        {/* Feedback alert */}
        {feedback && (
          <div
            role="status"
            className={`mt-4 rounded-xl border p-3.5 flex items-start gap-3 ${
              feedback.tipo === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : feedback.tipo === 'aviso'
                  ? 'bg-amber-50 border-amber-200 text-amber-950'
                  : 'bg-rose-50 border-rose-200 text-rose-950'
            }`}
          >
            {feedback.tipo === 'ok' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  feedback.tipo === 'aviso' ? 'text-amber-700' : 'text-rose-700'
                }`}
              />
            )}
            <div className="text-sm min-w-0">
              <p className="font-semibold">{feedback.titulo}</p>
              <p className="text-xs opacity-90 mt-0.5 break-words">{feedback.detalle}</p>
            </div>
          </div>
        )}

        {/* Primary Thumb-Zone Clocking Controls */}
        <div className="mt-6 pt-5 border-t border-slate-100">
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={!puedeEntrada || autenticando}
              onClick={() => void handleFichar('ENTRADA')}
              className="min-h-[60px] rounded-xl bg-emerald-700 text-white px-4 py-3.5 text-sm sm:text-base font-bold flex items-center justify-center gap-2 hover:bg-emerald-800 active:scale-[0.98] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              <LogIn className="w-5 h-5 shrink-0" />
              <span className="whitespace-nowrap">Fichar Entrada</span>
            </button>

            <button
              type="button"
              disabled={!puedeSalida || autenticando}
              onClick={() => void handleFichar('SALIDA')}
              className="min-h-[60px] rounded-xl bg-rose-700 text-white px-4 py-3.5 text-sm sm:text-base font-bold flex items-center justify-center gap-2 hover:bg-rose-800 active:scale-[0.98] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              <LogOut className="w-5 h-5 shrink-0" />
              <span className="whitespace-nowrap">Fichar Salida</span>
            </button>

            <button
              type="button"
              disabled={!puedeInicioPausa || autenticando}
              onClick={() => void handleFichar('INICIO PAUSA')}
              className="min-h-[52px] rounded-xl bg-amber-600 text-white px-4 py-3 text-sm font-semibold flex items-center justify-center gap-2 hover:bg-amber-700 active:scale-[0.98] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              <Coffee className="w-4 h-4 shrink-0" />
              <span className="whitespace-nowrap">Inicio Pausa</span>
            </button>

            <button
              type="button"
              disabled={!puedeFinPausa || autenticando}
              onClick={() => void handleFichar('FIN PAUSA')}
              className="min-h-[52px] rounded-xl bg-sky-700 text-white px-4 py-3 text-sm font-semibold flex items-center justify-center gap-2 hover:bg-sky-800 active:scale-[0.98] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              <Play className="w-4 h-4 shrink-0" />
              <span className="whitespace-nowrap">
                {enPermisoActualmente ? 'Fin permiso / Reinc.' : 'Fin Pausa'}
              </span>
            </button>
          </div>

          {!esModoJefe && conceptosDisponibles.length > 0 && (
            <div className="mt-3">
              <button
                type="button"
                disabled={!puedePermisoSalida}
                onClick={() => setMostrarPermisoPanel((v) => !v)}
                className="w-full min-h-[48px] rounded-xl border border-[#0F3D6E]/30 bg-slate-50 px-4 py-2.5 text-sm font-semibold text-[#0F3D6E] flex items-center justify-center gap-2 hover:bg-slate-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Briefcase className="w-4 h-4 shrink-0" />
                <span className="whitespace-nowrap">
                  {mostrarPermisoPanel
                    ? 'Ocultar salida por permiso'
                    : 'Permiso / Salida autorizada'}
                </span>
              </button>

              {mostrarPermisoPanel && puedePermisoSalida && (
                <form
                  onSubmit={handleFicharPermisoSalida}
                  className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-slate-900">
                      Registrar salida por permiso o gestión externa
                    </h3>
                    {conceptoSeleccionado && (
                      <span className="text-[11px] font-semibold text-[#0F3D6E]">
                        {etiquetaComputoPermiso(conceptoSeleccionado.computo)}
                      </span>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="perm-concepto"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Concepto
                    </label>
                    <select
                      id="perm-concepto"
                      value={conceptoPermisoId}
                      onChange={(e) => setConceptoPermisoId(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    >
                      {conceptosDisponibles.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.nombre} ({etiquetaComputoPermiso(c.computo)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="perm-motivo"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        Motivo / Destino {conceptoSeleccionado?.requiere_justificante ? '(obligatorio si sin ref.)' : '(opcional)'}
                      </label>
                      <input
                        id="perm-motivo"
                        type="text"
                        value={motivoPermiso}
                        onChange={(e) => setMotivoPermiso(e.target.value)}
                        placeholder="Ej. Notaría, cita médico, lactancia…"
                        className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="perm-justif"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        Justificante / Ref. {conceptoSeleccionado?.requiere_justificante ? '*' : '(opcional)'}
                      </label>
                      <input
                        id="perm-justif"
                        type="text"
                        value={justificantePermiso}
                        onChange={(e) => setJustificantePermiso(e.target.value)}
                        placeholder="Nº parte, correo o referencia"
                        className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                      />
                    </div>
                  </div>

                  {conceptoSeleccionado && (
                    <p className="text-[11px] text-slate-600">
                      {conceptoSeleccionado.requiere_aprobacion
                        ? 'Requiere validación del responsable (salvo si ya tienes una ventana preautorizada hoy).'
                        : 'Este concepto se aprueba automáticamente al fichar.'}
                    </p>
                  )}

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setMostrarPermisoPanel(false)}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] cursor-pointer whitespace-nowrap"
                    >
                      Confirmar salida por permiso
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Secondary Details & Cryptographic Receipt Column */}
      <aside className="lg:col-span-5 space-y-5">
        {/* Unlocked Worker Summary (RGPD Protected) */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5">
          <h2 className="text-sm font-bold text-slate-900">Datos del trabajador</h2>
          {datosDesbloqueados && empleadoActual ? (
            <div className="mt-3 space-y-3">
              <div>
                <p className="text-base font-bold text-slate-900">{empleadoActual.nombre}</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  {empleadoActual.departamento || 'Sin departamento'} · Jornada {empleadoActual.jornada} · Código{' '}
                  <span className="font-mono">{empKeyActual}</span>
                </p>
              </div>

              <div className="pt-3 border-t border-slate-100 grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-slate-500">Estado actual</p>
                  <p
                    className={`text-sm font-bold mt-0.5 ${
                      estadoActual?.estado === 'DENTRO'
                        ? 'text-emerald-700'
                        : estadoActual?.estado === 'PAUSA'
                          ? 'text-amber-700'
                          : estadoActual?.estado === 'CADUCADA'
                            ? 'text-rose-700'
                            : 'text-slate-700'
                    }`}
                  >
                    {estadoActual?.estado === 'DENTRO'
                      ? estadoActual.pausaCompletada
                        ? 'Trabajando (pausa hecha)'
                        : 'Trabajando'
                      : estadoActual?.estado === 'PAUSA'
                        ? enPermisoActualmente
                          ? `En permiso (${estadoActual?.permisoActivo?.concepto_nombre || 'Salida autorizada'})`
                          : 'En pausa'
                        : estadoActual?.estado === 'CADUCADA'
                          ? 'Jornada sin cerrar'
                          : 'Fuera de jornada'}
                  </p>
                </div>

                <div>
                  <p className="text-xs text-slate-500">Acumulado hoy</p>
                  <p className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                    {horasHoy ? fmtHm(horasHoy.computable_s) : '0h 0m'}
                    {horasHoy?.enCurso ? ' · en curso' : ''}
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  Mañana:{' '}
                  <strong className="font-mono text-slate-800">
                    {empleadoActual.horario_manana || '—'}
                  </strong>
                </span>
                <span>
                  Tarde:{' '}
                  <strong className="font-mono text-slate-800">
                    {empleadoActual.horario_tarde || '—'}
                  </strong>
                </span>
              </div>

              {permisosHoyEmpleado.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-1.5">
                  <p className="text-xs font-semibold text-slate-700">Permisos de hoy</p>
                  <ul className="space-y-1 text-xs">
                    {permisosHoyEmpleado.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 text-slate-600">
                        <span className="truncate font-medium text-slate-800">
                          {p.concepto_nombre} ({p.hora_inicio.slice(0, 5)}
                          {p.hora_fin ? `–${p.hora_fin.slice(0, 5)}` : '–en curso'})
                        </span>
                        <span
                          className={`font-semibold whitespace-nowrap ${
                            p.estado === 'APROBADO'
                              ? 'text-emerald-700'
                              : p.estado === 'RECHAZADO'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {p.estado === 'APROBADO'
                            ? 'Aprobado'
                            : p.estado === 'RECHAZADO'
                              ? 'Rechazado'
                              : 'Pendiente'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500 leading-relaxed">
              Por privacidad (RGPD), el nombre, horario y estado actual permanecen ocultos hasta validar la clave personal del trabajador.
            </p>
          )}
        </section>

        {/* Latest Cryptographic Receipt */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0F3D6E]" />
            <h2 className="text-sm font-bold text-slate-900">Último justificante sellado</h2>
          </div>

          {ultimoRecibo ? (
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between gap-3 py-1.5 border-b border-slate-100">
                <dt className="text-slate-500">Operación</dt>
                <dd className="font-semibold text-slate-900">
                  {ultimoRecibo.tipo_registro} · {ultimoRecibo.fecha} {ultimoRecibo.hora}
                </dd>
              </div>
              <div className="flex justify-between gap-3 py-1.5 border-b border-slate-100">
                <dt className="text-slate-500">Trabajador</dt>
                <dd className="font-medium text-slate-900 truncate">
                  {ultimoRecibo.num_empleado} · {ultimoRecibo.nombre_apellidos}
                </dd>
              </div>
              <div className="flex justify-between gap-3 py-1.5 border-b border-slate-100">
                <dt className="text-slate-500">Cadena local</dt>
                <dd className="font-mono text-slate-800 tabular-nums">
                  seq #{ultimoRecibo.seq} · v3 Ed25519
                </dd>
              </div>
              <div className="flex justify-between gap-3 py-1.5 border-b border-slate-100">
                <dt className="text-slate-500">Hash SHA-256</dt>
                <dd className="font-mono text-slate-800">{ultimoRecibo.hash_evento.slice(0, 20)}…</dd>
              </div>
              <div className="flex justify-between gap-3 py-1">
                <dt className="text-slate-500">Sincronización</dt>
                <dd
                  className={`font-semibold text-right ${
                    ultimoRecibo.subido ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {ultimoRecibo.subido
                    ? 'Subido a Supabase (visible en Windows al sincronizar)'
                    : !dispositivoEnrolado
                      ? 'En cola local · falta enrolar en _ace_dispositivos'
                      : sincronizando
                        ? 'Subiendo a Supabase…'
                        : 'En cola local (pendiente de subir)'}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-xs text-slate-500 leading-relaxed">
              Cada marcaje queda encadenado por dispositivo y firmado con clave privada Ed25519 compatible con el verificador de escritorio ACE v3.
            </p>
          )}
        </section>
      </aside>
    </div>
  );
};
