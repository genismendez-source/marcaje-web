import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Clock, Cloud, History, Lock, RefreshCw, WifiOff} from 'lucide-react';
import {
  descargarEventosV3,
  descubrirDesdeGithub,
  listarDispositivosV3,
  listarEmpleadosNube,
  listarEmpresasNube,
  normalizarCorreccionRemota,
  normalizarRegistroRemoto,
  nubeConfigurada,
  subirEventosRegistrosV3,
} from './ace/cloud';
import {crearRegistroFirmadoV3, formatIsoUtcSeconds} from './ace/crypto';
import {estadoEmpleado} from './ace/shifts';
import {
  cargarAprobados,
  cargarCloudConfig,
  cargarCorrecciones,
  cargarDispositivos,
  cargarEmpleados,
  cargarEmpresas,
  cargarModoEmpleado,
  cargarOCrearIdentidad,
  cargarRegistros,
  cargarSyncCursors,
  guardarAprobados,
  guardarCloudConfig,
  guardarCorrecciones,
  guardarDispositivos,
  guardarEmpleados,
  guardarEmpresas,
  guardarModoEmpleado,
  guardarRegistros,
  guardarSyncCursors,
  mergeCorrecciones,
  mergeRegistros,
} from './ace/storage';
import {
  GENESIS,
  TRANSICIONES,
  type CloudConfig,
  type CorreccionV3,
  type DispositivoNube,
  type Empleado,
  type Empresa,
  type ModoEmpleadoConfig,
  type RegistroV3,
  type SyncCursors,
  type TipoRegistro,
} from './ace/types';
import {AdminUnlockModal} from './components/AdminUnlockModal';
import {ClockingView} from './components/ClockingView';
import {CloudAndApkView} from './components/CloudAndApkView';
import {HistoryView} from './components/HistoryView';
import {PWAInstallButton} from './components/PWAInstallButton';
import {useOnlineStatus} from './hooks/useOnlineStatus';

type TabId = 'fichar' | 'consultar' | 'nube';

export default function App() {
  const isOnline = useOnlineStatus();
  const [tab, setTab] = useState<TabId>('fichar');

  const [identidad] = useState(() => cargarOCrearIdentidad());
  const [cloudCfg, setCloudCfg] = useState<CloudConfig>(() => cargarCloudConfig());
  const [modoEmpleado, setModoEmpleado] = useState<ModoEmpleadoConfig>(() => cargarModoEmpleado());
  const [adminDesbloqueado, setAdminDesbloqueado] = useState(false);
  const [mostrarModalAdmin, setMostrarModalAdmin] = useState(false);
  const [empresas, setEmpresas] = useState<Empresa[]>(() => cargarEmpresas());
  const [empleados, setEmpleados] = useState<Record<string, Empleado>>(() => cargarEmpleados());
  const [registros, setRegistros] = useState<RegistroV3[]>(() => cargarRegistros());
  const [correcciones, setCorrecciones] = useState<CorreccionV3[]>(() => cargarCorrecciones());
  const [dispositivos, setDispositivos] = useState<DispositivoNube[]>(() => cargarDispositivos());
  const [cursors, setCursors] = useState<SyncCursors>(() => cargarSyncCursors());

  const [empleadoAutorizado, setEmpleadoAutorizado] = useState<string | null>(null);
  const [sincronizando, setSincronizando] = useState(false);
  const [ultimoMensajeNube, setUltimoMensajeNube] = useState('');
  const [ultimoErrorSubida, setUltimoErrorSubida] = useState('');

  const syncLockRef = useRef(false);
  const syncRerunRef = useRef(false);
  const registrosRef = useRef(registros);
  const correccionesRef = useRef(correcciones);
  const cursorsRef = useRef(cursors);

  registrosRef.current = registros;
  correccionesRef.current = correcciones;
  cursorsRef.current = cursors;

  const bloqueadoParaEmpleado = modoEmpleado.activo && !adminDesbloqueado;
  const esModoJefe = cloudCfg.claveId.trim().toUpperCase() === '__JEFE__' && !bloqueadoParaEmpleado;
  const empleadoFijoActivo = bloqueadoParaEmpleado ? modoEmpleado.empleadoFijo : '';

  const handleActualizarModoEmpleado = useCallback(
    (next: ModoEmpleadoConfig, bloquearAhora = false) => {
      setModoEmpleado(next);
      guardarModoEmpleado(next);
      if (bloquearAhora) {
        setAdminDesbloqueado(false);
        setEmpleadoAutorizado(null);
        setTab('fichar');
      }
    },
    [],
  );

  const handleBloquearAhora = useCallback(() => {
    setAdminDesbloqueado(false);
    setEmpleadoAutorizado(null);
    setTab('fichar');
  }, []);

  const dispositivoRemoto = useMemo(
    () => dispositivos.find((d) => d.equipo_id === identidad.equipo_id) ?? null,
    [dispositivos, identidad.equipo_id],
  );

  const pendientesSubir = useMemo(
    () =>
      registros.filter(
        (r) => r.equipo_id === identidad.equipo_id && r.hash_ver === 3 && !r.subido,
      ).length,
    [registros, identidad.equipo_id],
  );

  const handleGuardarConfig = useCallback((nextCfg: CloudConfig) => {
    setCloudCfg(nextCfg);
    guardarCloudConfig(nextCfg);
  }, []);

  const handleCambiarEmpresa = useCallback(
    (cod: string) => {
      const next = {...cloudCfg, empresaActiva: cod};
      handleGuardarConfig(next);
    },
    [cloudCfg, handleGuardarConfig],
  );

  const sincronizarNube = useCallback(
    async (cfgOverride?: CloudConfig) => {
      if (syncLockRef.current) {
        syncRerunRef.current = true;
        return;
      }
      let activeCfg = cfgOverride ?? cloudCfg;

      if (!activeCfg.claveId.trim() || !activeCfg.secreto.trim()) {
        setUltimoMensajeNube('Configura clave_id y secreto para sincronizar con Supabase.');
        return;
      }

      syncLockRef.current = true;
      setSincronizando(true);
      try {
        // Auto-discover URL & anon key from GitHub if missing
        if (!activeCfg.supabaseUrl || activeCfg.supabaseAnonKey.length <= 20) {
          const disc = await descubrirDesdeGithub();
          activeCfg = {
            ...activeCfg,
            supabaseUrl: disc.supabaseUrl,
            supabaseAnonKey: disc.supabaseAnonKey,
          };
          setCloudCfg(activeCfg);
          guardarCloudConfig(activeCfg);
        }

        if (!nubeConfigurada(activeCfg)) {
          setUltimoMensajeNube('Credenciales de nube incompletas.');
          return;
        }

        // 1. Download companies and employees
        const [emprRemotas, empRemotos] = await Promise.all([
          listarEmpresasNube(activeCfg).catch(() => empresas),
          listarEmpleadosNube(activeCfg),
        ]);

        if (emprRemotas.length > 0) {
          setEmpresas(emprRemotas);
          guardarEmpresas(emprRemotas);
        }
        setEmpleados(empRemotos);
        guardarEmpleados(empRemotos);

        // 2. Upload pending own v3 registros (mobile devices never upload correcciones)
        let workingRegs = [...registrosRef.current];
        let nextCursors = {...cursorsRef.current};
        const propiosPendientes = workingRegs
          .filter((r) => r.equipo_id === identidad.equipo_id && r.hash_ver === 3 && !r.subido)
          .sort((a, b) => a.seq - b.seq);

        let subidosCount = 0;
        let avisoSubida = '';
        if (propiosPendientes.length > 0) {
          try {
            const resSubida = await subirEventosRegistrosV3(activeCfg, propiosPendientes);
            const subidosSet = new Set(propiosPendientes.map((r) => r.evento_uuid));
            workingRegs = workingRegs.map((r) =>
              subidosSet.has(r.evento_uuid) ? {...r, subido: true} : r,
            );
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

        // 3. Download remote v3 registros and correcciones
        const [descReg, descCor, dispInfo] = await Promise.all([
          descargarEventosV3(activeCfg, 'registros', nextCursors.desdeIdRegistros),
          descargarEventosV3(activeCfg, 'correcciones', nextCursors.desdeIdCorrecciones),
          listarDispositivosV3(activeCfg).catch(() => ({
            dispositivos: cargarDispositivos(),
            aprobados: cargarAprobados(),
          })),
        ]);

        const regRemotos = descReg.filas
          .map(normalizarRegistroRemoto)
          .filter((x): x is RegistroV3 => x !== null);
        const corRemotas = descCor.filas.map(normalizarCorreccionRemota);

        const mergedRegs = mergeRegistros(workingRegs, regRemotos);
        const mergedCors = mergeCorrecciones(correccionesRef.current, corRemotas);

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
        setDispositivos(dispInfo.dispositivos);
        guardarDispositivos(dispInfo.dispositivos);
        guardarAprobados(dispInfo.aprobados);
        setCursors(nextCursors);
        guardarSyncCursors(nextCursors);

        const empCount = Object.keys(empRemotos).length;
        setUltimoMensajeNube(
          avisoSubida
            ? `Descargados ${empCount} empleados · ${avisoSubida}`
            : `Sincronizado correctamente · ${empCount} empleados · +${subidosCount} subidos · +${regRemotos.length} recibidos`,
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
          void sincronizarNube();
        }
      }
    },
    [cloudCfg, empresas, identidad.equipo_id],
  );

  // Automatic sync on mount and when connectivity returns
  useEffect(() => {
    if (isOnline && cloudCfg.claveId.trim() && cloudCfg.secreto.trim()) {
      void sincronizarNube();
    }
  }, [isOnline]); // eslint-disable-line react-hooks/exhaustive-deps

  // Automatic retry every 30s while there are pending uploads (mirrors NUBE_REINTENTO_S in Windows ACE)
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

      const ahora = new Date();
      const {estado, pausaCompletada} = estadoEmpleado(
        registrosRef.current,
        correccionesRef.current,
        empKey,
        ahora.getTime(),
      );

      if (estado === 'CADUCADA') {
        return {
          ok: false,
          error:
            'Tu última jornada quedó sin cerrar (superó las 16 h). El administrador debe regularizarla desde el PC antes de volver a fichar.',
        };
      }
      if (!TRANSICIONES[estado].includes(tipo)) {
        return {
          ok: false,
          error: `Operación no permitida: estás en estado ${estado} y no puedes registrar ${tipo}.`,
        };
      }
      if (tipo === 'INICIO PAUSA' && pausaCompletada) {
        return {
          ok: false,
          error: 'Ya has completado la pausa permitida en esta jornada.',
        };
      }

      // Own device chain continuity & backward-clock protection (ace_dispositivo.py)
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
              'El reloj del teléfono está atrasado respecto al último marcaje guardado en este dispositivo. Ajusta la fecha y hora automática.',
          };
        }
      }

      const partesHorario: string[] = [];
      if (emp.horario_manana) partesHorario.push(`M: ${emp.horario_manana}`);
      if (emp.horario_tarde) partesHorario.push(`T: ${emp.horario_tarde}`);
      const horarioCompleto = partesHorario.length > 0 ? partesHorario.join(' | ') : 'Sin horario';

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
        origen: 'FICHAJE_MOVIL',
      });

      const actualizados = [...registrosRef.current, nuevo];
      registrosRef.current = actualizados;
      setRegistros(actualizados);
      guardarRegistros(actualizados);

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
    ],
  );

  const navItems: Array<{id: TabId; label: string; icon: typeof Clock}> = bloqueadoParaEmpleado
    ? [
        {id: 'fichar', label: 'Fichar', icon: Clock},
        {id: 'consultar', label: 'Consultar', icon: History},
      ]
    : [
        {id: 'fichar', label: 'Fichar', icon: Clock},
        {id: 'consultar', label: 'Consultar', icon: History},
        {id: 'nube', label: 'Nube y APK', icon: Cloud},
      ];

  const activeTab: TabId = bloqueadoParaEmpleado && tab === 'nube' ? 'fichar' : tab;

  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as {standalone?: boolean}).standalone === true);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar: strict 3-zone contract */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setTab('fichar')}
            className="text-base sm:text-lg font-extrabold tracking-tight text-[#0F3D6E] whitespace-nowrap shrink-0 cursor-pointer"
          >
            ACE Control Horario
          </button>

          <nav aria-label="Navegación principal" className="hidden md:flex items-center gap-7">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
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
                onClick={() => void sincronizarNube()}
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
          <div className="mb-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 flex items-center gap-2.5 text-xs font-medium text-amber-950">
            <WifiOff className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              Sin conexión a Internet. Los marcajes se firman y guardan en el teléfono y se subirán automáticamente al recuperar red.
            </span>
          </div>
        )}

        {modoEmpleado.activo && adminDesbloqueado && (
          <div className="mb-4 rounded-xl bg-sky-50 border border-sky-200 px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-medium text-sky-950">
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
            esModoJefe={esModoJefe}
            bloqueadoParaEmpleado={bloqueadoParaEmpleado}
            empleadoFijo={empleadoFijoActivo}
            dispositivoEnrolado={Boolean(dispositivoRemoto && !dispositivoRemoto.revocado_en)}
            pendientesSubir={pendientesSubir}
            ultimoErrorSubida={ultimoErrorSubida}
            sincronizando={sincronizando}
            onSincronizar={() => sincronizarNube()}
            onCambiarEmpresa={handleCambiarEmpresa}
            onRegistrarMarcaje={handleRegistrarMarcaje}
            onGoToCloud={() => setTab('nube')}
            onEmpleadoAutenticado={(key) => setEmpleadoAutorizado(key)}
          />
        )}

        {activeTab === 'consultar' && (
          <HistoryView
            cloudCfg={cloudCfg}
            empresas={empresas}
            empleados={empleados}
            registros={registros}
            correcciones={correcciones}
            esModoJefe={esModoJefe}
            empleadoFijo={empleadoFijoActivo}
            empleadoAutorizado={empleadoAutorizado}
            onAutorizarEmpleado={setEmpleadoAutorizado}
            onSincronizar={() => sincronizarNube()}
            sincronizando={sincronizando}
          />
        )}

        {activeTab === 'nube' && !bloqueadoParaEmpleado && (
          <CloudAndApkView
            cloudCfg={cloudCfg}
            identidad={identidad}
            dispositivos={dispositivos}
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
            onSincronizar={sincronizarNube}
            onGuardarModoEmpleado={handleActualizarModoEmpleado}
            onBloquearAhora={handleBloquearAhora}
          />
        )}

        {bloqueadoParaEmpleado && (
          <div className="mt-8 pt-4 border-t border-slate-200/80 flex items-center justify-between gap-4 text-xs text-slate-500">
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

      {/* Mobile Fixed Bottom Navigation Bar (Android 16 Thumb-Zone Ergonomics) */}
      <nav
        aria-label="Navegación móvil"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
      >
        <div className={`grid ${bloqueadoParaEmpleado ? 'grid-cols-2' : 'grid-cols-3'} h-16`}>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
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
