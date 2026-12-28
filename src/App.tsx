import {Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Clock, Cloud, History, Lock, RefreshCw, SlidersHorizontal, WifiOff} from 'lucide-react';
import {
  adminListarEventos,
  adminObtenerPanel,
  descargarEventosLegados,
  descargarEventosV3,
  descubrirDesdeGithub,
  empleadoCerrarSesion,
  empleadoRegistrarPermisoNube,
  listarConceptosYPermisosNube,
  listarDispositivosV3,
  listarEmpleadosNube,
  listarEmpresasNube,
  listarReglasYFestivosNube,
  normalizarCorreccionRemota,
  normalizarRegistroRemoto,
  nubeConfigurada,
  obtenerLicenciaEmpresaNube,
  registrarPermisoEmpleadoNube,
  subirEventosRegistrosV3,
} from './ace/cloud';
import {crearRegistroFirmadoV3, formatIsoUtcSeconds} from './ace/crypto';
import {estadoEmpleado, separarClaveEmpleado} from './ace/shifts';
import {
  cargarAprobados,
  cargarCloudConfig,
  cargarConceptosPermiso,
  cargarCorrecciones,
  cargarDispositivos,
  cargarEmpleados,
  cargarEmpresas,
  cargarFestivos,
  cargarLicenciaActual,
  cargarModoEmpleado,
  cargarOCrearIdentidad,
  cargarPermisos,
  cargarRegistros,
  cargarReglasEmpresa,
  cargarSyncCursors,
  guardarAprobados,
  guardarCloudConfig,
  guardarConceptosPermiso,
  guardarCorrecciones,
  guardarDispositivos,
  guardarEmpleados,
  guardarEmpresas,
  guardarFestivos,
  guardarLicenciaActual,
  guardarModoEmpleado,
  guardarPermisos,
  guardarRegistros,
  guardarReglasEmpresa,
  guardarSyncCursors,
  mergeCorrecciones,
  mergePermisos,
  mergeRegistros,
} from './ace/storage';
import {
  GENESIS,
  TRANSICIONES,
  type AdminCredencialResumen,
  type AdminSession,
  type AuditoriaNube,
  type CloudConfig,
  type ConceptoPermisoNube,
  type CorreccionV3,
  type DispositivoNube,
  type Empleado,
  type Empresa,
  type FestivoNube,
  type LicenciaEmpresa,
  type ModoEmpleadoConfig,
  type PermisoNube,
  type RegistroV3,
  type ReglaEmpresaNube,
  type SyncCursors,
  type TipoRegistro,
} from './ace/types';
import {AdminSessionModal} from './components/AdminSessionModal';
import {AdminUnlockModal} from './components/AdminUnlockModal';
import {ClockingView} from './components/ClockingView';
import {PWAInstallButton} from './components/PWAInstallButton';

const CloudAndApkView = lazy(() =>
  import('./components/CloudAndApkView').then((m) => ({default: m.CloudAndApkView})),
);
const HistoryView = lazy(() =>
  import('./components/HistoryView').then((m) => ({default: m.HistoryView})),
);
const ManagementView = lazy(() =>
  import('./components/ManagementView').then((m) => ({default: m.ManagementView})),
);
import {useOnlineStatus} from './hooks/useOnlineStatus';

type TabId = 'fichar' | 'consultar' | 'gestion' | 'nube';

export default function App() {
  const isOnline = useOnlineStatus();
  const [tab, setTab] = useState<TabId>('fichar');

  const [identidad] = useState(() => cargarOCrearIdentidad());
  const [cloudCfg, setCloudCfg] = useState<CloudConfig>(() => cargarCloudConfig());
  const [modoEmpleado, setModoEmpleado] = useState<ModoEmpleadoConfig>(() => cargarModoEmpleado());
  const [adminDesbloqueado, setAdminDesbloqueado] = useState(false);
  const [mostrarModalAdmin, setMostrarModalAdmin] = useState(false);

  // Admin Management Session (strictly in React memory, never persisted)
  const [adminSession, setAdminSession] = useState<AdminSession | null>(null);
  const [mostrarModalGestion, setMostrarModalGestion] = useState(false);
  const [prefillCorreccion, setPrefillCorreccion] = useState<{
    numEmpleado: string;
    refUuid?: string;
    registroId?: number | null;
  } | null>(null);

  const [empresas, setEmpresas] = useState<Empresa[]>(() => cargarEmpresas());
  const [empleados, setEmpleados] = useState<Record<string, Empleado>>(() => cargarEmpleados());
  const [registros, setRegistros] = useState<RegistroV3[]>(() => cargarRegistros());
  const [correcciones, setCorrecciones] = useState<CorreccionV3[]>(() => cargarCorrecciones());
  const [dispositivos, setDispositivos] = useState<DispositivoNube[]>(() => cargarDispositivos());
  const [aprobados, setAprobados] = useState<string[]>(() => cargarAprobados());
  const [festivos, setFestivos] = useState<FestivoNube[]>(() => cargarFestivos());
  const [reglasEmpresa, setReglasEmpresa] = useState<ReglaEmpresaNube[]>(() => cargarReglasEmpresa());
  const [conceptosPermiso, setConceptosPermiso] = useState<ConceptoPermisoNube[]>(() =>
    cargarConceptosPermiso(),
  );
  const [permisos, setPermisos] = useState<PermisoNube[]>(() => cargarPermisos());
  const [adminsConfigurados, setAdminsConfigurados] = useState<AdminCredencialResumen[]>([]);
  const [auditoria, setAuditoria] = useState<AuditoriaNube[]>([]);
  const [licenciaActual, setLicenciaActual] = useState<LicenciaEmpresa | null>(() =>
    cargarLicenciaActual(),
  );
  const [licenciasPanel, setLicenciasPanel] = useState<LicenciaEmpresa[]>([]);
  const [cursors, setCursors] = useState<SyncCursors>(() => cargarSyncCursors());

  const [empleadoAutorizado, setEmpleadoAutorizado] = useState<string | null>(null);
  const [sincronizando, setSincronizando] = useState(false);
  const [ultimoMensajeNube, setUltimoMensajeNube] = useState('');
  const [ultimoErrorSubida, setUltimoErrorSubida] = useState('');

  const syncLockRef = useRef(false);
  const syncRerunRef = useRef(false);
  const empleadoTokenRef = useRef<string>('');
  const cloudCfgRef = useRef(cloudCfg);
  const registrosRef = useRef(registros);
  const correccionesRef = useRef(correcciones);
  const permisosRef = useRef(permisos);
  const cursorsRef = useRef(cursors);

  cloudCfgRef.current = cloudCfg;
  registrosRef.current = registros;
  correccionesRef.current = correcciones;
  permisosRef.current = permisos;
  cursorsRef.current = cursors;

  const esClaveJefe = cloudCfg.claveId.trim().toUpperCase() === '__JEFE__';
  const bloqueadoParaEmpleado = modoEmpleado.activo && !adminDesbloqueado;
  const esModoJefe = esClaveJefe && !bloqueadoParaEmpleado;
  const empleadoFijoActivo = bloqueadoParaEmpleado ? modoEmpleado.empleadoFijo : '';

  const resolverCfgParaAdmin = useCallback((sess: AdminSession): CloudConfig => {
    const base = cloudCfgRef.current;
    if (sess.rol === '__SUPER__') {
      return {
        ...base,
        claveId: '__SUPER__',
        secreto: sess.adminClave,
      };
    }
    return {
      ...base,
      claveId: sess.nubeClaveId || sess.empresaAlcance || base.claveId,
      secreto: sess.nubeSecreto || base.secreto,
    };
  }, []);

  const cloudCfgAdmin = useMemo(
    () => (adminSession ? resolverCfgParaAdmin(adminSession) : cloudCfg),
    [adminSession, resolverCfgParaAdmin, cloudCfg],
  );

  const handleActualizarModoEmpleado = useCallback(
    (next: ModoEmpleadoConfig, bloquearAhora = false) => {
      setModoEmpleado(next);
      guardarModoEmpleado(next);
      if (bloquearAhora) {
        setAdminDesbloqueado(false);
        setAdminSession(null);
        setMostrarModalGestion(false);
        setPrefillCorreccion(null);
        setEmpleadoAutorizado(null);
        setTab('fichar');
      }
    },
    [],
  );

  const handleBloquearAhora = useCallback(() => {
    setAdminDesbloqueado(false);
    setAdminSession(null);
    setMostrarModalGestion(false);
    setPrefillCorreccion(null);
    setEmpleadoAutorizado(null);
    setTab('fichar');
  }, []);

  const dispositivoRemoto = useMemo(() => {
    const idNorm = identidad.equipo_id.trim().toUpperCase();
    const pubNorm = identidad.clave_publica_hex.trim().toLowerCase();
    return (
      dispositivos.find((d) => d.equipo_id.trim().toUpperCase() === idNorm) ??
      (pubNorm
        ? dispositivos.find((d) => d.clave_publica.trim().toLowerCase() === pubNorm)
        : undefined) ??
      null
    );
  }, [dispositivos, identidad.equipo_id, identidad.clave_publica_hex]);

  const dispositivoEnrolado = useMemo(() => {
    if (dispositivoRemoto?.revocado_en) return false;
    if (dispositivoRemoto) return true;
    const idNorm = identidad.equipo_id.trim().toUpperCase();
    return aprobados.some((id) => id.trim().toUpperCase() === idNorm);
  }, [dispositivoRemoto, aprobados, identidad.equipo_id]);

  const pendientesSubir = useMemo(
    () =>
      registros.filter(
        (r) => r.equipo_id === identidad.equipo_id && r.hash_ver === 3 && !r.subido,
      ).length,
    [registros, identidad.equipo_id],
  );

  const handleGuardarConfig = useCallback(
    (nextCfg: CloudConfig) => {
      const prevKey = cloudCfgRef.current.claveId.trim().toUpperCase();
      const nextKey = nextCfg.claveId.trim().toUpperCase();
      cloudCfgRef.current = nextCfg;
      setCloudCfg(nextCfg);
      guardarCloudConfig(nextCfg);

      if (prevKey !== nextKey) {
        const soloPendientesLocales = registrosRef.current.filter(
          (r) => r.equipo_id === identidad.equipo_id && !r.subido,
        );
        const resetCursors: SyncCursors = {
          ...cursorsRef.current,
          desdeIdRegistros: 0,
          desdeIdCorrecciones: 0,
        };
        const soloPermisosPendientes = permisosRef.current.filter((p) => !p.subido);
        registrosRef.current = soloPendientesLocales;
        correccionesRef.current = [];
        permisosRef.current = soloPermisosPendientes;
        cursorsRef.current = resetCursors;
        setRegistros(soloPendientesLocales);
        guardarRegistros(soloPendientesLocales);
        setCorrecciones([]);
        guardarCorrecciones([]);
        setConceptosPermiso([]);
        guardarConceptosPermiso([]);
        setPermisos(soloPermisosPendientes);
        guardarPermisos(soloPermisosPendientes);
        setEmpleados({});
        guardarEmpleados({});
        setEmpresas([]);
        guardarEmpresas([]);
        setLicenciaActual(null);
        guardarLicenciaActual(null);
        setLicenciasPanel([]);
        setCursors(resetCursors);
        guardarSyncCursors(resetCursors);
        setEmpleadoAutorizado(null);
      }
    },
    [identidad.equipo_id],
  );

  const handleCambiarEmpresa = useCallback(
    (cod: string) => {
      const next = {...cloudCfgRef.current, empresaActiva: cod};
      handleGuardarConfig(next);
    },
    [handleGuardarConfig],
  );

  const refrescarPanelAdmin = useCallback(
    async (sessionOverride?: AdminSession) => {
      const sess = sessionOverride ?? adminSession;
      if (!sess) return;
      const cfgAdmin = resolverCfgParaAdmin(sess);
      setSincronizando(true);
      try {
        const [panel, rawRegs, rawCors] = await Promise.all([
          adminObtenerPanel(cfgAdmin, sess),
          adminListarEventos(cfgAdmin, sess, 'registros').catch(() => []),
          adminListarEventos(cfgAdmin, sess, 'correcciones').catch(() => []),
        ]);

        if (panel.empresas.length > 0) {
          setEmpresas(panel.empresas);
          guardarEmpresas(panel.empresas);
        }
        setEmpleados(panel.empleados);
        guardarEmpleados(panel.empleados);
        setDispositivos(panel.dispositivos);
        guardarDispositivos(panel.dispositivos);
        const aprobPanel = panel.dispositivos
          .filter((d) => !d.revocado_en)
          .map((d) => d.equipo_id.trim());
        setAprobados(aprobPanel);
        guardarAprobados(aprobPanel);
        setFestivos(panel.festivos);
        guardarFestivos(panel.festivos);
        setReglasEmpresa(panel.reglas);
        guardarReglasEmpresa(panel.reglas);
        setConceptosPermiso(panel.conceptos_permiso);
        guardarConceptosPermiso(panel.conceptos_permiso);
        const mergedPermsPanel = mergePermisos(permisosRef.current, panel.permisos);
        permisosRef.current = mergedPermsPanel;
        setPermisos(mergedPermsPanel);
        guardarPermisos(mergedPermsPanel);
        setAdminsConfigurados(panel.admins_configurados);
        setAuditoria(panel.auditoria);
        setLicenciasPanel(panel.licencias);
        const curClave = cloudCfgRef.current.claveId.trim().toUpperCase();
        const licMatch =
          panel.licencias.find(
            (l) =>
              (sess.empresaAlcance && l.empresa === sess.empresaAlcance) ||
              (curClave && l.empresa === curClave),
          ) ?? null;
        if (licMatch) {
          setLicenciaActual(licMatch);
          guardarLicenciaActual(licMatch);
        }

        const regsNube = rawRegs
          .map(normalizarRegistroRemoto)
          .filter((x): x is RegistroV3 => x !== null);
        const corsNube = rawCors.map(normalizarCorreccionRemota);

        if (regsNube.length > 0 || rawRegs.length === 0) {
          let propiosPendientes = registrosRef.current.filter(
            (r) => r.equipo_id === identidad.equipo_id && !r.subido,
          );
          const curCfg = cloudCfgRef.current;
          const curKey = curCfg.claveId.trim().toUpperCase();
          if (propiosPendientes.length > 0) {
            if (
              curKey &&
              curKey !== '__JEFE__' &&
              curKey !== '__SUPER__' &&
              curCfg.secreto.trim()
            ) {
              try {
                await subirEventosRegistrosV3(curCfg, propiosPendientes);
                propiosPendientes = propiosPendientes.map((r) => ({...r, subido: true}));
                setUltimoErrorSubida('');
              } catch (uploadErr) {
                setUltimoErrorSubida(
                  uploadErr instanceof Error ? uploadErr.message : 'No se pudo subir a Supabase.',
                );
              }
            } else {
              setUltimoErrorSubida(
                'Falta configurar el clave_id y secreto de la empresa (cloud_secreto.json) en «Nube y APK» para subir marcajes.',
              );
            }
          }
          const mergedRegs = mergeRegistros(propiosPendientes, regsNube);
          registrosRef.current = mergedRegs;
          setRegistros(mergedRegs);
          guardarRegistros(mergedRegs);
        }
        if (corsNube.length > 0 || rawCors.length === 0) {
          const mergedCors = mergeCorrecciones([], corsNube);
          correccionesRef.current = mergedCors;
          setCorrecciones(mergedCors);
          guardarCorrecciones(mergedCors);
        }
      } finally {
        setSincronizando(false);
      }
    },
    [adminSession, identidad.equipo_id, resolverCfgParaAdmin],
  );

  const sincronizarNube = useCallback(
    async (cfgOverride?: CloudConfig, forzarCompleto = false) => {
      if (syncLockRef.current) {
        syncRerunRef.current = true;
        return;
      }
      let activeCfg = cfgOverride ?? cloudCfgRef.current;

      if (!activeCfg.claveId.trim() || !activeCfg.secreto.trim()) {
        const msg =
          'Falta configurar clave_id y secreto de la empresa (cloud_secreto.json) en «Nube y APK».';
        setUltimoMensajeNube(msg);
        setUltimoErrorSubida(msg);
        return;
      }

      const claveNorm = activeCfg.claveId.trim().toUpperCase();
      const esJefeCfg = claveNorm === '__JEFE__';
      const esSuperCfg = claveNorm === '__SUPER__';
      const soloLecturaSubida = esJefeCfg || esSuperCfg;
      syncLockRef.current = true;
      setSincronizando(true);
      try {
        if (!activeCfg.supabaseUrl || activeCfg.supabaseAnonKey.length <= 20) {
          const disc = await descubrirDesdeGithub();
          activeCfg = {
            ...activeCfg,
            supabaseUrl: disc.supabaseUrl,
            supabaseAnonKey: disc.supabaseAnonKey,
          };
          cloudCfgRef.current = activeCfg;
          setCloudCfg(activeCfg);
          guardarCloudConfig(activeCfg);
        }

        if (!nubeConfigurada(activeCfg)) {
          const msg = 'Credenciales de nube incompletas.';
          setUltimoMensajeNube(msg);
          setUltimoErrorSubida(msg);
          return;
        }

        // 1. Download companies and employees
        const [emprRemotas, empRemotos] = await Promise.all([
          listarEmpresasNube(activeCfg).catch(() => []),
          listarEmpleadosNube(activeCfg),
        ]);

        if (emprRemotas.length > 0) {
          setEmpresas(emprRemotas);
          guardarEmpresas(emprRemotas);
        }
        setEmpleados(empRemotos);
        guardarEmpleados(empRemotos);

        // 2. Upload pending own v3 registros
        let workingRegs = [...registrosRef.current];
        let nextCursors = {...cursorsRef.current};
        const propiosPendientesAll = workingRegs
          .filter((r) => r.equipo_id === identidad.equipo_id && r.hash_ver === 3 && !r.subido)
          .sort((a, b) => a.seq - b.seq);
        const propiosPendientes = soloLecturaSubida ? [] : propiosPendientesAll;

        let subidosCount = 0;
        let avisoSubida = '';
        if (soloLecturaSubida && propiosPendientesAll.length > 0) {
          const msg = `El perfil ${claveNorm} no puede subir marcajes; configura el clave_id y secreto de tu empresa (ej. 001) en «Nube y APK».`;
          setUltimoErrorSubida(msg);
          avisoSubida = msg;
        } else if (propiosPendientes.length > 0) {
          try {
            const resSubida = await subirEventosRegistrosV3(activeCfg, propiosPendientes);
            const subidosSet = new Set(propiosPendientes.map((r) => r.evento_uuid));
            workingRegs = workingRegs.map((r) =>
              subidosSet.has(r.evento_uuid) ? {...r, subido: true} : r,
            );
            registrosRef.current = workingRegs;
            setRegistros(workingRegs);
            guardarRegistros(workingRegs);
            if (!resSubida.rechazados) {
              const prevAp = cargarAprobados();
              if (!prevAp.includes(identidad.equipo_id)) {
                const nextAp = [...prevAp, identidad.equipo_id];
                setAprobados(nextAp);
                guardarAprobados(nextAp);
              }
            }
            subidosCount = propiosPendientes.length;
            nextCursors.subidoSeqRegistros = Math.max(
              nextCursors.subidoSeqRegistros,
              propiosPendientes[propiosPendientes.length - 1].seq,
            );
            setUltimoErrorSubida(
              resSubida.conflictos > 0
                ? `${resSubida.conflictos} evento(s) con conflicto de secuencia en la nube.`
                : '',
            );
          } catch (uploadErr) {
            const rawMsg =
              uploadErr instanceof Error
                ? uploadErr.message
                : 'No se pudo subir a Supabase.';
            setUltimoErrorSubida(rawMsg);
            avisoSubida = `Subida pendiente (${rawMsg})`;
          }
        } else {
          setUltimoErrorSubida('');
        }

        // 3. Download remote v3 (and legacy v2) eventos, dispositivos & optional v4 reglas/festivos
        const usarDescargaCompleta =
          forzarCompleto || esJefeCfg || nextCursors.desdeIdRegistros === 0;
        const desdeReg = usarDescargaCompleta ? 0 : nextCursors.desdeIdRegistros;
        const desdeCor = usarDescargaCompleta ? 0 : nextCursors.desdeIdCorrecciones;
        const emprCodigos = (emprRemotas.length > 0 ? emprRemotas : cargarEmpresas())
          .filter((e) => !e.eliminada)
          .map((e) => e.codigo);

        const [descReg, descCor, legReg, legCor, dispInfo, v4Info, permInfo, licInfo] =
          await Promise.all([
            descargarEventosV3(activeCfg, 'registros', desdeReg).catch(() => ({
              filas: [] as Array<Record<string, unknown>>,
              nuevoDesdeId: desdeReg,
            })),
            descargarEventosV3(activeCfg, 'correcciones', desdeCor).catch(() => ({
              filas: [] as Array<Record<string, unknown>>,
              nuevoDesdeId: desdeCor,
            })),
            usarDescargaCompleta
              ? descargarEventosLegados(activeCfg, 'registros', 0, emprCodigos).catch(() => [])
              : Promise.resolve([]),
            usarDescargaCompleta
              ? descargarEventosLegados(activeCfg, 'correcciones', 0, emprCodigos).catch(() => [])
              : Promise.resolve([]),
            listarDispositivosV3(activeCfg).catch(() => ({
              dispositivos: cargarDispositivos(),
              aprobados: cargarAprobados(),
            })),
            listarReglasYFestivosNube(activeCfg).catch(() => null),
            listarConceptosYPermisosNube(activeCfg).catch(() => null),
            obtenerLicenciaEmpresaNube(
              activeCfg,
              esJefeCfg || esSuperCfg ? activeCfg.empresaActiva || undefined : undefined,
            ).catch(() => null),
          ]);

        if (licInfo) {
          setLicenciaActual(licInfo);
          guardarLicenciaActual(licInfo);
        }

        if (v4Info) {
          setFestivos(v4Info.festivos);
          guardarFestivos(v4Info.festivos);
          setReglasEmpresa(v4Info.reglas);
          guardarReglasEmpresa(v4Info.reglas);
          const empCodAct = activeCfg.empresaActiva || activeCfg.claveId.trim().toUpperCase();
          const reglaEmp =
            v4Info.reglas.find((r) => r.empresa === empCodAct) ??
            v4Info.reglas.find((r) => r.empresa === '__GLOBAL__');
          if (reglaEmp && reglaEmp.pausa_computa !== activeCfg.pausaComputaComoTrabajo) {
            const cfgConRegla = {...activeCfg, pausaComputaComoTrabajo: reglaEmp.pausa_computa};
            cloudCfgRef.current = cfgConRegla;
            setCloudCfg(cfgConRegla);
            guardarCloudConfig(cfgConRegla);
          }
        }

        // Subir permisos pendientes iniciados/finalizados offline antes de mezclar con nube
        let workingPerms = [...permisosRef.current];
        if (!soloLecturaSubida && permInfo) {
          const pendientesPerm = workingPerms.filter((p) => p.pendienteAccion || p.subido === false);
          for (const pp of pendientesPerm) {
            try {
              const tok = empleadoTokenRef.current;
              const canonico = tok
                ? await empleadoRegistrarPermisoNube(activeCfg, tok, pp)
                : await registrarPermisoEmpleadoNube(activeCfg, pp);
              if (canonico) {
                workingPerms = workingPerms.map((item) =>
                  item.id === pp.id || (pp.reg_inicio_uuid && item.reg_inicio_uuid === pp.reg_inicio_uuid)
                    ? canonico
                    : item,
                );
              }
            } catch {
              // Se mantiene en cola local para próximo reintento
            }
          }
        }
        if (permInfo) {
          setConceptosPermiso(permInfo.conceptos_permiso);
          guardarConceptosPermiso(permInfo.conceptos_permiso);
          const mergedPerms = mergePermisos(workingPerms, permInfo.permisos);
          permisosRef.current = mergedPerms;
          setPermisos(mergedPerms);
          guardarPermisos(mergedPerms);
        }

        const regRemotosV3 = descReg.filas
          .map(normalizarRegistroRemoto)
          .filter((x): x is RegistroV3 => x !== null);
        const regRemotosLeg = legReg
          .map(normalizarRegistroRemoto)
          .filter((x): x is RegistroV3 => x !== null);
        const corRemotasV3 = descCor.filas.map(normalizarCorreccionRemota);
        const corRemotasLeg = legCor.map(normalizarCorreccionRemota);

        const baseRegs = usarDescargaCompleta
          ? workingRegs.filter((r) => r.equipo_id === identidad.equipo_id && !r.subido)
          : workingRegs;
        const baseCors = usarDescargaCompleta ? [] : correccionesRef.current;

        const mergedRegs = mergeRegistros(
          mergeRegistros(baseRegs, regRemotosV3),
          regRemotosLeg,
        );
        const mergedCors = mergeCorrecciones(
          mergeCorrecciones(baseCors, corRemotasV3),
          corRemotasLeg,
        );

        nextCursors = {
          ...nextCursors,
          desdeIdRegistros: descReg.nuevoDesdeId,
          desdeIdCorrecciones: descCor.nuevoDesdeId,
          ultimoSyncUtc: formatIsoUtcSeconds(new Date()),
        };

        registrosRef.current = mergedRegs;
        correccionesRef.current = mergedCors;
        cursorsRef.current = nextCursors;

        setRegistros(mergedRegs);
        guardarRegistros(mergedRegs);
        setCorrecciones(mergedCors);
        guardarCorrecciones(mergedCors);
        const dispPrevios = cargarDispositivos();
        const aprobPrevios = cargarAprobados();
        const dispRemotosOk = dispInfo.dispositivos.length > 0;
        const dispFinales = dispRemotosOk ? dispInfo.dispositivos : dispPrevios;
        setDispositivos(dispFinales);
        guardarDispositivos(dispFinales);

        const idNormProp = identidad.equipo_id.trim().toUpperCase();
        const pubNormProp = identidad.clave_publica_hex.trim().toLowerCase();
        const revocadoEnNube = dispInfo.dispositivos.some(
          (d) =>
            Boolean(d.revocado_en) &&
            (d.equipo_id.trim().toUpperCase() === idNormProp ||
              (pubNormProp && d.clave_publica.trim().toLowerCase() === pubNormProp)),
        );
        const aprobMerged = Array.from(
          new Set([
            ...aprobPrevios.map((x) => x.trim()),
            ...dispInfo.aprobados.map((x) => x.trim()),
            ...dispFinales.filter((d) => !d.revocado_en).map((d) => d.equipo_id.trim()),
          ]),
        ).filter((x) => x.length > 0 && !(revocadoEnNube && x.toUpperCase() === idNormProp));
        setAprobados(aprobMerged);
        guardarAprobados(aprobMerged);
        setCursors(nextCursors);
        guardarSyncCursors(nextCursors);

        const empCount = Object.keys(empRemotos).length;
        setUltimoMensajeNube(
          avisoSubida
            ? `Descargados ${empCount} empleados · ${avisoSubida}`
            : `Sincronizado correctamente · ${empCount} empleados · +${subidosCount} subidos · ${mergedRegs.length} marcajes`,
        );
      } catch (err) {
        setUltimoMensajeNube(
          err instanceof Error ? `Error de conexión: ${err.message}` : 'Sin conexión con la nube ACE.',
        );
      } finally {
        syncLockRef.current = false;
        setSincronizando(false);
        if (syncRerunRef.current) {
          syncRerunRef.current = false;
          void sincronizarNube(undefined, false);
        }
      }
    },
    [identidad.equipo_id, identidad.clave_publica_hex],
  );

  useEffect(() => {
    if (isOnline && cloudCfg.claveId.trim() && cloudCfg.secreto.trim()) {
      void sincronizarNube(undefined, true);
    }
  }, [isOnline]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      void navigator.storage.persist().catch(() => false);
    }
    const onStorage = (e: StorageEvent) => {
      if (!e.key || !e.key.startsWith('ace_movil_')) return;
      if (e.key === 'ace_movil_cloud_cfg_v1') {
        const next = cargarCloudConfig();
        cloudCfgRef.current = next;
        setCloudCfg(next);
      } else if (e.key === 'ace_movil_dispositivos_v3') {
        setDispositivos(cargarDispositivos());
      } else if (e.key === 'ace_movil_aprobados_v3') {
        setAprobados(cargarAprobados());
      } else if (e.key === 'ace_movil_empresas_v1') {
        setEmpresas(cargarEmpresas());
      } else if (e.key === 'ace_movil_empleados_v1') {
        setEmpleados(cargarEmpleados());
      } else if (e.key === 'ace_movil_registros_v3') {
        const next = cargarRegistros();
        registrosRef.current = next;
        setRegistros(next);
      } else if (e.key === 'ace_movil_correcciones_v3') {
        const next = cargarCorrecciones();
        correccionesRef.current = next;
        setCorrecciones(next);
      } else if (e.key === 'ace_movil_festivos_v4') {
        setFestivos(cargarFestivos());
      } else if (e.key === 'ace_movil_reglas_v4') {
        setReglasEmpresa(cargarReglasEmpresa());
      } else if (e.key === 'ace_movil_conceptos_permiso_v4') {
        setConceptosPermiso(cargarConceptosPermiso());
      } else if (e.key === 'ace_movil_permisos_v4') {
        const next = cargarPermisos();
        permisosRef.current = next;
        setPermisos(next);
      } else if (e.key === 'ace_movil_modo_empleado_v1') {
        setModoEmpleado(cargarModoEmpleado());
      } else if (e.key === 'ace_movil_licencia_v4') {
        setLicenciaActual(cargarLicenciaActual());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (!isOnline || pendientesSubir === 0 || !cloudCfg.claveId.trim() || !cloudCfg.secreto.trim()) {
      return;
    }
    const id = window.setInterval(() => {
      void sincronizarNube();
    }, 30_000);
    return () => window.clearInterval(id);
  }, [isOnline, pendientesSubir, cloudCfg.claveId, cloudCfg.secreto, sincronizarNube]);

  const handleRegistrarMarcaje = useCallback(
    (
      empKey: string,
      tipo: TipoRegistro,
      permisoOpciones?: {
        concepto: ConceptoPermisoNube;
        motivo: string;
        justificante: string;
      },
    ): {ok: true; registro: RegistroV3} | {ok: false; error: string} => {
      if (esModoJefe) {
        return {ok: false, error: 'El modo __JEFE__ es de solo lectura.'};
      }
      if (empleadoFijoActivo && empKey !== empleadoFijoActivo) {
        return {ok: false, error: 'Este dispositivo solo está autorizado para el empleado asignado.'};
      }
      const emp = empleados[empKey];
      if (!emp) {
        return {ok: false, error: 'El número de empleado no existe.'};
      }
      if (!emp.activo) {
        return {ok: false, error: 'El empleado figura dado de baja.'};
      }

      const [empCodLic] = separarClaveEmpleado(empKey);
      const licAplicable =
        licenciaActual && (licenciaActual.empresa === empCodLic || licenciaActual.empresa === '__GLOBAL__')
          ? licenciaActual
          : licenciasPanel.find((l) => l.empresa === empCodLic) ?? null;

      if (licAplicable) {
        if (licAplicable.estado_efectivo === 'SUSPENDIDA' || !licAplicable.permitir_fichaje_web) {
          return {
            ok: false,
            error:
              licAplicable.mensaje ||
              `Licencia ${licAplicable.estado_efectivo} para la empresa ${empCodLic}: el fichaje web/móvil está deshabilitado.`,
          };
        }
        const tipoDisp = (dispositivoRemoto?.tipo || 'MOVIL').toUpperCase();
        if (tipoDisp === 'ADMIN_WEB' && !licAplicable.permitir_web) {
          return {
            ok: false,
            error: `El fichaje desde navegador web (ADMIN_WEB) no está habilitado en la licencia de la empresa ${empCodLic}.`,
          };
        }
        if (tipoDisp !== 'ADMIN_WEB' && tipoDisp !== 'PC' && !licAplicable.permitir_movil) {
          return {
            ok: false,
            error: `El fichaje desde móvil/PWA no está habilitado en la licencia de la empresa ${empCodLic}.`,
          };
        }
      }

      if (permisoOpciones) {
        if (
          permisoOpciones.concepto.requiere_justificante &&
          !permisoOpciones.justificante.trim() &&
          !permisoOpciones.motivo.trim()
        ) {
          return {
            ok: false,
            error: `El concepto «${permisoOpciones.concepto.nombre}» requiere indicar motivo o referencia de justificante.`,
          };
        }
      }

      const ahora = new Date();
      const {estado, ultimo, pausaCompletada, permisoActivo} = estadoEmpleado(
        registrosRef.current,
        correccionesRef.current,
        empKey,
        ahora.getTime(),
        permisosRef.current,
      );

      if (estado === 'CADUCADA') {
        return {
          ok: false,
          error:
            'Tu última jornada quedó sin cerrar (superó las 16 h). Un administrador debe regularizarla desde Gestión o ACE PC antes de volver a fichar.',
        };
      }
      if (!TRANSICIONES[estado].includes(tipo)) {
        return {
          ok: false,
          error: `Operación no permitida: estás en estado ${estado} y no puedes registrar ${tipo}.`,
        };
      }
      if (tipo === 'INICIO PAUSA' && pausaCompletada && !permisoOpciones) {
        return {
          ok: false,
          error: 'Ya has completado la pausa permitida en esta jornada.',
        };
      }

      const propios = registrosRef.current
        .filter((r) => r.equipo_id === identidad.equipo_id && r.hash_ver === 3)
        .sort((a, b) => b.seq - a.seq);
      const ultimoPropio = propios[0] ?? null;

      if (ultimoPropio) {
        const lastMs = Date.parse(ultimoPropio.timestamp_utc);
        if (Number.isFinite(lastMs) && ahora.getTime() < lastMs - 1000) {
          return {
            ok: false,
            error:
              'El reloj del dispositivo está atrasado respecto al último marcaje guardado. Ajusta la fecha y hora automática.',
          };
        }
      }

      const partesHorario: string[] = [];
      if (emp.horario_manana) partesHorario.push(`M: ${emp.horario_manana}`);
      if (emp.horario_tarde) partesHorario.push(`T: ${emp.horario_tarde}`);
      const horarioCompleto = partesHorario.length > 0 ? partesHorario.join(' | ') : 'Sin horario';

      const cerrandoPermiso =
        tipo === 'FIN PAUSA' && (Boolean(permisoActivo) || ultimo?.origen === 'PERMISO_SALIDA');

      const origenRegistro = permisoOpciones
        ? 'PERMISO_SALIDA'
        : cerrandoPermiso
          ? 'PERMISO_REGRESO'
          : 'FICHAJE_MOVIL';

      const nuevo = crearRegistroFirmadoV3({
        identidad,
        seqAnterior: ultimoPropio?.seq ?? 0,
        hashAnterior: ultimoPropio?.hash_evento ?? GENESIS,
        numEmpleado: empKey,
        nombre: emp.nombre,
        departamento: emp.departamento,
        jornada: emp.jornada || 'Normal',
        horario: horarioCompleto,
        tipo,
        ahora,
        origen: origenRegistro,
      });

      const actualizados = [...registrosRef.current, nuevo];
      registrosRef.current = actualizados;
      setRegistros(actualizados);
      guardarRegistros(actualizados);

      if (permisoOpciones && tipo === 'INICIO PAUSA') {
        const [empCod] = separarClaveEmpleado(empKey);
        const nuevoPermiso: PermisoNube = {
          id: crypto.randomUUID(),
          empresa: empCod,
          num_empleado: empKey,
          concepto_id: permisoOpciones.concepto.id,
          concepto_codigo: permisoOpciones.concepto.codigo,
          concepto_nombre: permisoOpciones.concepto.nombre,
          computo: permisoOpciones.concepto.computo,
          fecha: nuevo.fecha,
          hora_inicio: nuevo.hora,
          hora_fin: '',
          reg_inicio_uuid: nuevo.evento_uuid,
          reg_fin_uuid: '',
          motivo: permisoOpciones.motivo.trim(),
          justificante: permisoOpciones.justificante.trim(),
          estado: permisoOpciones.concepto.requiere_aprobacion ? 'PENDIENTE' : 'APROBADO',
          origen: 'EMPLEADO',
          aprobado_por: permisoOpciones.concepto.requiere_aprobacion ? '' : 'AUTO (concepto)',
          subido: false,
          pendienteAccion: 'INICIAR',
        };
        const permsAct = [nuevoPermiso, ...permisosRef.current];
        permisosRef.current = permsAct;
        setPermisos(permsAct);
        guardarPermisos(permsAct);
      } else if (cerrandoPermiso && permisoActivo) {
        const permsAct = permisosRef.current.map((p) =>
          p.id === permisoActivo.id
            ? {
                ...p,
                hora_fin: nuevo.hora,
                reg_fin_uuid: nuevo.evento_uuid,
                subido: false,
                pendienteAccion: (p.pendienteAccion === 'INICIAR' ? 'INICIAR' : 'FINALIZAR') as
                  | 'INICIAR'
                  | 'FINALIZAR',
              }
            : p,
        );
        permisosRef.current = permsAct;
        setPermisos(permsAct);
        guardarPermisos(permsAct);
      }

      if (isOnline && cloudCfg.claveId.trim() && cloudCfg.secreto.trim()) {
        void sincronizarNube();
      }

      return {ok: true, registro: nuevo};
    },
    [
      esModoJefe,
      empleadoFijoActivo,
      empleados,
      identidad,
      isOnline,
      cloudCfg.claveId,
      cloudCfg.secreto,
      sincronizarNube,
      licenciaActual,
      licenciasPanel,
      dispositivoRemoto?.tipo,
    ],
  );

  const abrirPestanaGestion = useCallback(() => {
    if (bloqueadoParaEmpleado) return;
    if (!adminSession) {
      setMostrarModalGestion(true);
      return;
    }
    setTab('gestion');
  }, [bloqueadoParaEmpleado, adminSession]);

  const handleAdminAutenticado = useCallback(
    (sess: AdminSession) => {
      setAdminSession(sess);
      setMostrarModalGestion(false);
      setTab('gestion');
      void refrescarPanelAdmin(sess);
    },
    [refrescarPanelAdmin],
  );

  const navItems: Array<{id: TabId; label: string; icon: typeof Clock}> = bloqueadoParaEmpleado
    ? [
        {id: 'fichar', label: 'Fichar', icon: Clock},
        {id: 'consultar', label: 'Consultar', icon: History},
      ]
    : [
        {id: 'fichar', label: 'Fichar', icon: Clock},
        {id: 'consultar', label: 'Consultar', icon: History},
        {id: 'gestion', label: 'Gestión', icon: SlidersHorizontal},
        {id: 'nube', label: 'Nube y APK', icon: Cloud},
      ];

  const activeTab: TabId =
    bloqueadoParaEmpleado && (tab === 'nube' || tab === 'gestion') ? 'fichar' : tab;

  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as {standalone?: boolean}).standalone === true);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar: strict 3-zone contract */}
      <header className="print:hidden sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setTab('fichar')}
            className="text-base sm:text-lg font-extrabold tracking-tight text-[#0F3D6E] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Control Horario
          </button>

          <nav aria-label="Navegación principal" className="hidden md:flex items-center gap-7">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'gestion') abrirPestanaGestion();
                    else setTab(item.id);
                  }}
                  className={`py-1 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                    active
                      ? 'text-[#0F3D6E] border-[#0F3D6E]'
                      : 'text-slate-600 border-transparent hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            {isStandalone ? (
              <button
                type="button"
                onClick={() =>
                  adminSession ? void refrescarPanelAdmin() : void sincronizarNube(undefined, true)
                }
                disabled={sincronizando}
                aria-label="Sincronizar con la nube"
                className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#0F3D6E] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0B2E54] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${sincronizando ? 'animate-spin' : ''}`} />
                <span>{pendientesSubir > 0 ? `Subir (${pendientesSubir})` : 'Sincronizar'}</span>
              </button>
            ) : (
              <PWAInstallButton variant="compact" />
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-24 md:pb-10">
        {!isOnline && (
          <div className="no-print mb-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 flex items-center gap-2.5 text-xs font-medium text-amber-950">
            <WifiOff className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              Sin conexión a Internet. Los marcajes se firman y guardan en el dispositivo y se subirán automáticamente al recuperar red.
            </span>
          </div>
        )}

        {modoEmpleado.activo && adminDesbloqueado && (
          <div className="no-print mb-4 rounded-xl bg-sky-50 border border-sky-200 px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-medium text-sky-950">
            <span>Sesión de administrador desbloqueada temporalmente.</span>
            <button
              type="button"
              onClick={handleBloquearAhora}
              className="min-h-[34px] inline-flex items-center gap-1.5 rounded-lg bg-[#0F3D6E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0B2E54] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Volver a bloquear</span>
            </button>
          </div>
        )}

        {activeTab === 'fichar' && (
          <ClockingView
            cloudCfg={cloudCfg}
            empresas={empresas}
            empleados={empleados}
            registros={registros}
            correcciones={correcciones}
            conceptosPermiso={conceptosPermiso}
            permisos={permisos}
            esModoJefe={esModoJefe}
            esClaveJefe={esClaveJefe}
            bloqueadoParaEmpleado={bloqueadoParaEmpleado}
            empleadoFijo={empleadoFijoActivo}
            dispositivoEnrolado={dispositivoEnrolado}
            tipoDispositivoActual={dispositivoRemoto?.tipo}
            licenciaActual={licenciaActual}
            pendientesSubir={pendientesSubir}
            ultimoErrorSubida={ultimoErrorSubida}
            sincronizando={sincronizando}
            onSincronizar={() => sincronizarNube(undefined, true)}
            onCambiarEmpresa={handleCambiarEmpresa}
            onRegistrarMarcaje={handleRegistrarMarcaje}
            equipoId={identidad.equipo_id}
            onGoToCloud={() => setTab('nube')}
            onEmpleadoAutenticado={(key, token, permisosPropios) => {
              if (token) empleadoTokenRef.current = token;
              setEmpleadoAutorizado(key);
              if (permisosPropios && permisosPropios.length > 0) {
                const merged = mergePermisos(permisosRef.current, permisosPropios);
                permisosRef.current = merged;
                setPermisos(merged);
                guardarPermisos(merged);
              }
            }}
          />
        )}

        {activeTab === 'consultar' && (
          <Suspense fallback={<div className="py-12 text-center text-sm text-slate-500">Cargando consultas…</div>}>
            <HistoryView
            cloudCfg={cloudCfg}
            empresas={empresas}
            empleados={empleados}
            registros={registros}
            correcciones={correcciones}
            permisos={permisos}
            esModoJefe={esModoJefe}
            esClaveJefe={esClaveJefe}
            empleadoFijo={empleadoFijoActivo}
            empleadoAutorizado={empleadoAutorizado}
            puedeVerTodoAdmin={Boolean(adminSession)}
            empresaScopeAdmin={adminSession?.rol === 'EMPRESA' ? adminSession.empresaAlcance : null}
            puedeCorregir={Boolean(adminSession)}
            equipoId={identidad.equipo_id}
            onSolicitarCorreccion={(info) => {
              setPrefillCorreccion(info);
              if (adminSession) setTab('gestion');
              else setMostrarModalGestion(true);
            }}
            onAutorizarEmpleado={(key, token, permisosPropios) => {
              if (!key) {
                const oldTok = empleadoTokenRef.current;
                empleadoTokenRef.current = '';
                if (oldTok) void empleadoCerrarSesion(cloudCfgRef.current, oldTok);
                setEmpleadoAutorizado(null);
                return;
              }
              if (token) empleadoTokenRef.current = token;
              setEmpleadoAutorizado(key);
              if (permisosPropios && permisosPropios.length > 0) {
                const merged = mergePermisos(permisosRef.current, permisosPropios);
                permisosRef.current = merged;
                setPermisos(merged);
                guardarPermisos(merged);
              }
            }}
            onSincronizar={() =>
              adminSession ? refrescarPanelAdmin() : sincronizarNube(undefined, true)
            }
            sincronizando={sincronizando}
            />
          </Suspense>
        )}

        {activeTab === 'gestion' && !bloqueadoParaEmpleado && adminSession && (
          <Suspense fallback={<div className="py-12 text-center text-sm text-slate-500">Cargando gestión…</div>}>
            <ManagementView
            session={adminSession}
            cloudCfgAdmin={cloudCfgAdmin}
            identidad={identidad}
            empresas={empresas}
            empleados={empleados}
            registros={registros}
            correcciones={correcciones}
            dispositivos={dispositivos}
            festivos={festivos}
            reglas={reglasEmpresa}
            conceptosPermiso={conceptosPermiso}
            permisos={permisos}
            adminsConfigurados={adminsConfigurados}
            auditoria={auditoria}
            licencias={licenciasPanel}
            licenciaActual={licenciaActual}
            sincronizando={sincronizando}
            prefillCorreccion={prefillCorreccion}
            onClearPrefillCorreccion={() => setPrefillCorreccion(null)}
            onRefrescarPanel={() => refrescarPanelAdmin()}
            onCerrarSesion={() => {
              setAdminSession(null);
              setAdminsConfigurados([]);
              setAuditoria([]);
              setLicenciasPanel([]);
              setPrefillCorreccion(null);
              setTab('fichar');
            }}
            />
          </Suspense>
        )}

        {activeTab === 'nube' && !bloqueadoParaEmpleado && (
          <Suspense fallback={<div className="py-12 text-center text-sm text-slate-500">Cargando configuración…</div>}>
            <CloudAndApkView
            cloudCfg={cloudCfg}
            identidad={identidad}
            dispositivos={dispositivos}
            dispositivoEnrolado={dispositivoEnrolado}
            empleados={empleados}
            registros={registros}
            totalEmpleados={Object.keys(empleados).length}
            totalEmpresas={empresas.length}
            cursors={cursors}
            sincronizando={sincronizando}
            ultimoMensajeNube={ultimoMensajeNube}
            ultimoErrorSubida={ultimoErrorSubida}
            modoEmpleado={modoEmpleado}
            onGuardarConfig={handleGuardarConfig}
            onSincronizar={(cfgOvr) => sincronizarNube(cfgOvr, true)}
            onGuardarModoEmpleado={handleActualizarModoEmpleado}
            onBloquearAhora={handleBloquearAhora}
            onAbrirGestion={abrirPestanaGestion}
            />
          </Suspense>
        )}

        {bloqueadoParaEmpleado && (
          <div className="no-print mt-8 pt-4 border-t border-slate-200/80 flex items-center justify-between gap-4 text-xs text-slate-500">
            <span>Modo empleado activo · configuración protegida</span>
            <button
              type="button"
              onClick={() => setMostrarModalAdmin(true)}
              className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Acceso administrador</span>
            </button>
          </div>
        )}
      </main>

      <AdminUnlockModal
        open={mostrarModalAdmin}
        modoEmpleado={modoEmpleado}
        onUpdateModoEmpleado={(next) => handleActualizarModoEmpleado(next, false)}
        onUnlocked={() => {
          setMostrarModalAdmin(false);
          setAdminDesbloqueado(true);
          setTab('nube');
        }}
        onClose={() => setMostrarModalAdmin(false)}
      />

      <AdminSessionModal
        open={mostrarModalGestion}
        cloudCfg={cloudCfg}
        onUpdateCloudCfg={handleGuardarConfig}
        onAuthenticated={handleAdminAutenticado}
        onClose={() => setMostrarModalGestion(false)}
      />

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav
        aria-label="Navegación móvil"
        className="print:hidden md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
      >
        <div className={`grid ${bloqueadoParaEmpleado ? 'grid-cols-2' : 'grid-cols-4'} h-16`}>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'gestion') abrirPestanaGestion();
                  else setTab(item.id);
                }}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                  active ? 'text-[#0F3D6E]' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={active ? 2.4 : 1.9} />
                <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

