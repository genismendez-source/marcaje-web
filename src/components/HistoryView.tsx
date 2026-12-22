import React, {useEffect, useMemo, useState} from 'react';
import {Download, Eye, EyeOff, FileEdit, Lock, Printer, RefreshCw} from 'lucide-react';
import {
  cargarEventosEfectivos,
  claveEmpleado,
  construirFilas,
  dateKeyFromDate,
  etiquetaComputoPermiso,
  exportarEventosCsv,
  exportarFilasCsv,
  exportarMensualCsv,
  fmtHm,
  resumenMensual,
  separarClaveEmpleado,
} from '../ace/shifts';
import {empleadoIniciarSesion, nubeConfigurada} from '../ace/cloud';
import type {
  CloudConfig,
  CorreccionV3,
  Empleado,
  Empresa,
  PermisoNube,
  RegistroV3,
} from '../ace/types';

interface HistoryViewProps {
  cloudCfg: CloudConfig;
  empresas: Empresa[];
  empleados: Record<string, Empleado>;
  registros: RegistroV3[];
  correcciones: CorreccionV3[];
  permisos: PermisoNube[];
  esModoJefe: boolean;
  esClaveJefe: boolean;
  empleadoFijo: string;
  empleadoAutorizado: string | null;
  puedeVerTodoAdmin?: boolean;
  empresaScopeAdmin?: string | null;
  puedeCorregir?: boolean;
  onSolicitarCorreccion?: (info: {
    numEmpleado: string;
    refUuid?: string;
    registroId?: number | null;
  }) => void;
  equipoId?: string;
  onAutorizarEmpleado: (empKey: string | null, token?: string, permisosPropios?: PermisoNube[]) => void;
  onSincronizar: () => Promise<void>;
  sincronizando: boolean;
}

type VistaHistorial = 'jornadas' | 'eventos' | 'mensual';

export const HistoryView: React.FC<HistoryViewProps> = ({
  cloudCfg,
  empresas,
  empleados,
  registros,
  correcciones,
  permisos,
  esModoJefe,
  esClaveJefe,
  empleadoFijo,
  empleadoAutorizado,
  puedeVerTodoAdmin = false,
  empresaScopeAdmin = null,
  puedeCorregir = false,
  onSolicitarCorreccion,
  equipoId = '',
  onAutorizarEmpleado,
  onSincronizar,
  sincronizando,
}) => {
  const [vista, setVista] = useState<VistaHistorial>('jornadas');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [filtroEmpJefe, setFiltroEmpJefe] = useState('TODOS');

  const fijoParts = useMemo(
    () => (empleadoFijo ? separarClaveEmpleado(empleadoFijo) : null),
    [empleadoFijo],
  );

  const [empCod, setEmpCod] = useState(
    cloudCfg.empresaActiva || (cloudCfg.claveId && !esClaveJefe ? cloudCfg.claveId : '001'),
  );
  const [numLocal, setNumLocal] = useState('001');
  const [claveInput, setClaveInput] = useState('');
  const [verClave, setVerClave] = useState(false);
  const [errorAuth, setErrorAuth] = useState('');

  useEffect(() => {
    if (fijoParts) return;
    const activas = empresas.filter((e) => !e.eliminada);
    if (activas.length > 0 && !activas.some((e) => e.codigo === empCod)) {
      setEmpCod(
        activas.some((e) => e.codigo === cloudCfg.empresaActiva)
          ? cloudCfg.empresaActiva
          : activas[0].codigo,
      );
    }
  }, [empresas, cloudCfg.empresaActiva, empCod, fijoParts]);

  const empCodEfectivo = fijoParts ? fijoParts[0] : empCod;
  const numLocalEfectivo = fijoParts ? fijoParts[1] : numLocal;
  const empleadoAutorizadoValido =
    empleadoAutorizado && (!empleadoFijo || empleadoAutorizado === empleadoFijo)
      ? empleadoAutorizado
      : null;

  const esModoConsulta = esModoJefe || puedeVerTodoAdmin;
  const puedeVerDatos = esModoConsulta || Boolean(empleadoAutorizadoValido);

  const scopeEmpresa = useMemo(() => {
    if (puedeVerTodoAdmin) return empresaScopeAdmin || null;
    return null;
  }, [puedeVerTodoAdmin, empresaScopeAdmin]);

  const registrosScope = useMemo(() => {
    if (!scopeEmpresa) return registros;
    return registros.filter((r) => separarClaveEmpleado(r.num_empleado)[0] === scopeEmpresa);
  }, [registros, scopeEmpresa]);

  const correccionesScope = useMemo(() => {
    if (!scopeEmpresa) return correcciones;
    return correcciones.filter((c) => separarClaveEmpleado(c.num_empleado)[0] === scopeEmpresa);
  }, [correcciones, scopeEmpresa]);

  const permisosScope = useMemo(() => {
    if (!scopeEmpresa) return permisos;
    return permisos.filter((p) => separarClaveEmpleado(p.num_empleado)[0] === scopeEmpresa);
  }, [permisos, scopeEmpresa]);

  const numFiltroEfectivo = esModoConsulta
    ? filtroEmpJefe === 'TODOS'
      ? undefined
      : filtroEmpJefe
    : empleadoAutorizadoValido ?? undefined;

  const aplicarRangoRapido = (rango: 'hoy' | 'semana' | 'mes' | 'todo') => {
    const hoy = new Date();
    const hoyKey = dateKeyFromDate(hoy);
    if (rango === 'todo') {
      setDesde('');
      setHasta('');
      return;
    }
    if (rango === 'hoy') {
      setDesde(hoyKey);
      setHasta(hoyKey);
      return;
    }
    if (rango === 'semana') {
      const inicio = new Date(hoy);
      inicio.setDate(hoy.getDate() - 6);
      setDesde(dateKeyFromDate(inicio));
      setHasta(hoyKey);
      return;
    }
    const inicioMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    setDesde(dateKeyFromDate(inicioMes));
    setHasta(hoyKey);
  };

  const filas = useMemo(() => {
    if (!puedeVerDatos) return [];
    return construirFilas({
      registros: registrosScope,
      correcciones: correccionesScope,
      empleados,
      permisos: permisosScope,
      desde: desde || undefined,
      hasta: hasta || undefined,
      numFiltro: numFiltroEfectivo,
      pausaComputa: cloudCfg.pausaComputaComoTrabajo,
    });
  }, [
    puedeVerDatos,
    registrosScope,
    correccionesScope,
    empleados,
    permisosScope,
    desde,
    hasta,
    numFiltroEfectivo,
    cloudCfg.pausaComputaComoTrabajo,
  ]);

  const resumenMes = useMemo(() => resumenMensual(filas), [filas]);

  const eventosFiltrados = useMemo(() => {
    if (!puedeVerDatos) return [];
    const {eventos} = cargarEventosEfectivos(registrosScope, correccionesScope, numFiltroEfectivo);
    return eventos
      .filter((e) => {
        const dk = dateKeyFromDate(e.dt);
        if (desde && dk < desde) return false;
        if (hasta && dk > hasta) return false;
        return true;
      })
      .reverse();
  }, [puedeVerDatos, registrosScope, correccionesScope, numFiltroEfectivo, desde, hasta]);

  const totalesPeriodo = useMemo(
    () =>
      filas.reduce(
        (acc, f) => ({
          trabajadas: acc.trabajadas + f.trabajo_s,
          retribuidos: acc.retribuidos + f.permiso_retribuido_s,
          descontar: acc.descontar + f.permiso_descontar_s,
          computables: acc.computables + f.computable_s,
        }),
        {trabajadas: 0, retribuidos: 0, descontar: 0, computables: 0},
      ),
    [filas],
  );

  const handleAutenticar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorAuth('');
    const key = claveEmpleado(empCodEfectivo, numLocalEfectivo);
    const emp = empleados[key];
    if (!emp) {
      setErrorAuth(`No existe el empleado ${key}.`);
      return;
    }
    if (esClaveJefe || !nubeConfigurada(cloudCfg)) {
      setErrorAuth(
        esClaveJefe
          ? 'La sesión __JEFE__ (solo lectura) no permite acceso personal de empleado. Configura el cloud_secreto.json de su empresa en Nube y APK.'
          : 'Configura la conexión con Supabase para verificar tu clave de forma segura en el servidor.',
      );
      return;
    }
    if (!claveInput.trim()) {
      setErrorAuth('Introduce tu clave personal.');
      return;
    }
    try {
      const res = await empleadoIniciarSesion(cloudCfg, key, claveInput, equipoId);
      if (!res.ok || !res.token) {
        setErrorAuth(res.error || 'Clave incorrecta.');
        setClaveInput('');
        return;
      }
      setClaveInput('');
      onAutorizarEmpleado(key, res.token, res.permisos);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setErrorAuth(
        /pgrst202|could not find/i.test(msg)
          ? 'Aplica el parche v4.4B (Sesiones) en Supabase desde Gestión → Integridad y Backup.'
          : 'Error de conexión verificando tu clave en el servidor.',
      );
      setClaveInput('');
    }
  };

  const handleExportarCsv = () => {
    let csv = '';
    let prefix = 'Marcajes_ACE';
    if (vista === 'mensual') {
      csv = exportarMensualCsv(resumenMes);
      prefix = 'Resumen_Mensual_ACE';
    } else if (vista === 'eventos') {
      csv = exportarEventosCsv(eventosFiltrados);
      prefix = 'Eventos_Sellados_ACE';
    } else {
      csv = exportarFilasCsv(filas);
    }
    const blob = new Blob([csv], {type: 'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `${prefix}_${stamp}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImprimirPdf = () => {
    window.print();
  };

  if (!puedeVerDatos) {
    return (
      <section className="max-w-lg mx-auto bg-white rounded-2xl border border-slate-200 p-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0F3D6E] flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Consultar mis marcajes</h2>
            <p className="text-xs text-slate-500">
              Identifícate con tu número de empleado y clave personal.
            </p>
          </div>
        </div>

        <form onSubmit={handleAutenticar} className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="hist-emp-cod" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Empresa
              </label>
              <select
                id="hist-emp-cod"
                value={empCodEfectivo}
                disabled={Boolean(fijoParts)}
                onChange={(e) => setEmpCod(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600"
              >
                {empresas.filter((e) => !e.eliminada).length > 0 ? (
                  empresas
                    .filter((e) => !e.eliminada)
                    .map((emp) => (
                      <option key={emp.codigo} value={emp.codigo}>
                        {emp.codigo} - {emp.nombre}
                      </option>
                    ))
                ) : (
                  <option value={empCodEfectivo}>Empresa {empCodEfectivo}</option>
                )}
              </select>
            </div>
            <div>
              <label htmlFor="hist-num" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nº Empleado
              </label>
              <input
                id="hist-num"
                type="text"
                value={numLocalEfectivo}
                readOnly={Boolean(fijoParts)}
                onChange={(e) => {
                  if (!fijoParts) setNumLocal(e.target.value);
                }}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 font-mono text-sm font-semibold text-slate-900 read-only:bg-slate-100 read-only:text-slate-600"
              />
            </div>
          </div>

          <div>
            <label htmlFor="hist-clave" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Clave de usuario
            </label>
            <div className="relative flex items-center">
              <input
                id="hist-clave"
                type={verClave ? 'text' : 'password'}
                value={claveInput}
                onChange={(e) => setClaveInput(e.target.value)}
                placeholder="Introduce tu clave"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 pl-3.5 pr-11 text-sm text-slate-900"
              />
              <button
                type="button"
                onClick={() => setVerClave((v) => !v)}
                aria-label={verClave ? 'Ocultar clave' : 'Mostrar clave'}
                className="absolute right-1 min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-slate-500 cursor-pointer"
              >
                {verClave ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {errorAuth && (
            <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
              {errorAuth}
            </p>
          )}

          <button
            type="submit"
            className="w-full min-h-[48px] rounded-xl bg-[#0F3D6E] text-white text-sm font-semibold hover:bg-[#0B2E54] transition-colors cursor-pointer"
          >
            Acceder a mis marcajes
          </button>
        </form>
      </section>
    );
  }

  const empleadosOrdenados = Object.values(empleados)
    .filter((e) => !scopeEmpresa || separarClaveEmpleado(e.num_empleado)[0] === scopeEmpresa)
    .sort((a, b) => a.num_empleado.localeCompare(b.num_empleado));

  const puedeExportar =
    (vista === 'jornadas' && filas.length > 0) ||
    (vista === 'mensual' && resumenMes.length > 0) ||
    (vista === 'eventos' && eventosFiltrados.length > 0);

  const empresaImpresion =
    (scopeEmpresa && empresas.find((e) => e.codigo === scopeEmpresa)) ||
    empresas.find((e) => e.codigo === cloudCfg.empresaActiva) ||
    null;

  return (
    <div className="space-y-5">
      {/* Legal Print / PDF Header (visible only when printing) */}
      <div className="print-only border-b-2 border-slate-800 pb-3 mb-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              Registro Legal de Jornada Laboral (Art. 34.9 ET)
            </h1>
            <p className="text-xs text-slate-700 mt-0.5">
              {empresaImpresion
                ? `${empresaImpresion.codigo} - ${empresaImpresion.nombre}`
                : scopeEmpresa
                  ? `Empresa ${scopeEmpresa}`
                  : 'Informe Consolidado Multi-Empresa ACE'}
            </p>
          </div>
          <div className="text-right text-xs text-slate-700 tabular-nums">
            <p>Periodo: {desde || 'Inicio'} a {hasta || 'Hoy'}</p>
            <p>
              Trabajadas: {fmtHm(totalesPeriodo.trabajadas)} · Perm. retrib.: {fmtHm(totalesPeriodo.retribuidos)} · Total computable: {fmtHm(totalesPeriodo.computables)}
              {totalesPeriodo.descontar > 0 ? ` · A descontar: ${fmtHm(totalesPeriodo.descontar)}` : ''}
            </p>
          </div>
        </div>
        <p className="text-[11px] text-slate-500 mt-2">
          Emitido el {new Date().toLocaleString('es-ES')} · Eventos trazables e inmutables firmados con Ed25519 / SHA-256.
        </p>
      </div>

      {/* Header & Summary Strip */}
      <section className="no-print bg-white rounded-2xl border border-slate-200 p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              {esModoConsulta
                ? scopeEmpresa
                  ? `Consulta de marcajes · Empresa ${scopeEmpresa}`
                  : 'Consulta general de marcajes'
                : `Mis marcajes · ${empleados[empleadoAutorizadoValido!]?.nombre || empleadoAutorizadoValido}`}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {filas.length} jornadas · {fmtHm(totalesPeriodo.trabajadas)} trab. efectivas ·{' '}
              {fmtHm(totalesPeriodo.retribuidos)} perm. retribuidos ·{' '}
              {totalesPeriodo.descontar > 0 ? `${fmtHm(totalesPeriodo.descontar)} a descontar · ` : ''}
              <strong className="text-slate-700">{fmtHm(totalesPeriodo.computables)} total computable</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!esModoConsulta && (
              <button
                type="button"
                onClick={() => onAutorizarEmpleado(null)}
                className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                {empleadoFijo ? 'Cerrar sesión' : 'Cambiar usuario'}
              </button>
            )}
            <button
              type="button"
              onClick={onSincronizar}
              disabled={sincronizando}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${sincronizando ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
            <button
              type="button"
              onClick={handleImprimirPdf}
              disabled={!puedeExportar}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir / PDF</span>
            </button>
            <button
              type="button"
              onClick={handleExportarCsv}
              disabled={!puedeExportar}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:bg-slate-200 disabled:text-slate-400 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar CSV</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <label htmlFor="filtro-desde" className="block text-xs font-semibold text-slate-600 mb-1">
              Desde
            </label>
            <input
              id="filtro-desde"
              type="date"
              value={desde}
              onChange={(e) => setDesde(e.target.value)}
              className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm font-mono text-slate-900"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="filtro-hasta" className="block text-xs font-semibold text-slate-600 mb-1">
              Hasta
            </label>
            <input
              id="filtro-hasta"
              type="date"
              value={hasta}
              onChange={(e) => setHasta(e.target.value)}
              className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm font-mono text-slate-900"
            />
          </div>

          {esModoConsulta && (
            <div className="md:col-span-3">
              <label htmlFor="filtro-emp-jefe" className="block text-xs font-semibold text-slate-600 mb-1">
                Empleado
              </label>
              <select
                id="filtro-emp-jefe"
                value={filtroEmpJefe}
                onChange={(e) => setFiltroEmpJefe(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                <option value="TODOS">Todos los empleados</option>
                {empleadosOrdenados.map((e) => (
                  <option key={e.num_empleado} value={e.num_empleado}>
                    {separarClaveEmpleado(e.num_empleado).join('.')} - {e.nombre}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={`${esModoConsulta ? 'md:col-span-3' : 'md:col-span-6'} flex flex-wrap gap-1.5`}>
            {(
              [
                ['hoy', 'Hoy'],
                ['semana', '7 días'],
                ['mes', 'Este mes'],
                ['todo', 'Todo'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => aplicarRangoRapido(id)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700 hover:bg-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Segmented View Control */}
        <div className="mt-4 inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
          {(
            [
              ['jornadas', 'Jornadas'],
              ['eventos', 'Eventos sellados'],
              ['mensual', 'Resumen mensual'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setVista(id)}
              className={`min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                vista === id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* Content View */}
      <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden print:border-slate-300 print:rounded-none">
        {vista === 'jornadas' && (
          <>
            {filas.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No hay jornadas registradas para el intervalo seleccionado.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4 whitespace-nowrap">Fecha</th>
                      {esModoConsulta && <th className="py-3 px-4 whitespace-nowrap">Empleado</th>}
                      <th className="py-3 px-3 whitespace-nowrap">Entrada M</th>
                      <th className="py-3 px-3 whitespace-nowrap">Salida M</th>
                      <th className="py-3 px-3 whitespace-nowrap">Pausa</th>
                      <th className="py-3 px-3 whitespace-nowrap">Entrada T</th>
                      <th className="py-3 px-3 whitespace-nowrap">Salida T</th>
                      <th className="py-3 px-3 whitespace-nowrap">Permisos</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Trabajadas</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Computable</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Extra</th>
                      <th className="py-3 px-4 whitespace-nowrap">Incidencias</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {filas.map((f) => (
                      <tr key={`${f.dateKey}-${f.num}`} className="hover:bg-slate-50/70 align-top">
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                          {f.fecha}
                        </td>
                        {esModoConsulta && (
                          <td className="py-3 px-4 text-xs text-slate-800 whitespace-nowrap">
                            <span className="font-mono text-slate-500">{f.num}</span> · {f.nombre}
                          </td>
                        )}
                        <td className="py-3 px-3 font-mono text-xs text-slate-800 whitespace-nowrap">{f.ent_m}</td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-800 whitespace-nowrap">{f.sal_m}</td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {f.ini_p !== '--:--' ? `${f.ini_p}–${f.fin_p}` : '—'}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-800 whitespace-nowrap">{f.ent_t}</td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-800 whitespace-nowrap">{f.sal_t}</td>
                        <td className="py-3 px-3 text-xs min-w-[180px]">
                          {f.permisosDetalle.length === 0 ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <ul className="space-y-1">
                              {f.permisosDetalle.map((d) => (
                                <li key={`${d.id}-${d.hora_inicio}`} className="leading-snug">
                                  <span className="font-semibold text-slate-800">{d.concepto_nombre}</span>{' '}
                                  <span className="font-mono text-slate-500">
                                    {d.hora_inicio.slice(0, 5)}
                                    {d.hora_fin ? `–${d.hora_fin.slice(0, 5)}` : ''} ({fmtHm(d.duracion_s)})
                                  </span>{' '}
                                  <span
                                    className={`font-semibold ${
                                      d.estado === 'RECHAZADO' || d.computo === 'DESCONTAR'
                                        ? 'text-rose-700'
                                        : d.estado === 'PENDIENTE'
                                          ? 'text-amber-700'
                                          : d.computo === 'TRABAJO_EFECTIVO'
                                            ? 'text-emerald-700'
                                            : 'text-sky-700'
                                    }`}
                                  >
                                    ·{' '}
                                    {d.estado === 'PENDIENTE'
                                      ? 'Pendiente'
                                      : d.estado === 'RECHAZADO'
                                        ? 'Rechazado'
                                        : etiquetaComputoPermiso(d.computo)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-700 text-right whitespace-nowrap">
                          <div>{fmtHm(f.trabajo_s)}</div>
                          {f.permiso_descontar_s > 0 && (
                            <div className="text-[11px] text-rose-700">
                              -{fmtHm(f.permiso_descontar_s)} desc.
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs font-bold text-slate-900 text-right whitespace-nowrap">
                          <div>{fmtHm(f.computable_s)}</div>
                          {f.permiso_retribuido_s > 0 && (
                            <div className="text-[11px] font-normal text-sky-700">
                              +{fmtHm(f.permiso_retribuido_s)} retrib.
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-600 text-right whitespace-nowrap">
                          {f.extra_s !== null ? fmtHm(f.extra_s) : '—'}
                        </td>
                        <td className="py-3 px-4 text-xs text-amber-800">
                          {f.incid || <span className="text-slate-400">Sin incidencias</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {vista === 'eventos' && (
          <>
            {eventosFiltrados.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No hay eventos sellados en este periodo.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {eventosFiltrados.map((ev) => {
                  const numericId = Number(ev.id);
                  return (
                    <li
                      key={`${ev.id}-${ev.evento_uuid ?? ev.tsMs}`}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900">
                          <span
                            className={
                              ev.tipo === 'ENTRADA'
                                ? 'text-emerald-700'
                                : ev.tipo === 'SALIDA'
                                  ? 'text-rose-700'
                                  : 'text-amber-700'
                            }
                          >
                            {ev.tipo}
                          </span>
                          <span className="text-slate-400 mx-1.5">·</span>
                          <span>{ev.nombre}</span>
                          <span className="text-slate-400 mx-1.5">·</span>
                          <span className="font-mono text-xs text-slate-500">{ev.num}</span>
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5 font-mono truncate">
                          {ev.origen}
                          {ev.seq ? ` · seq #${ev.seq}` : ''}
                          {ev.hash_evento ? ` · ${ev.hash_evento.slice(0, 16)}…` : ''}
                          {ev.subido === false ? ' · Pendiente de subir' : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                          {dateKeyFromDate(ev.dt).split('-').reverse().join('/')} ·{' '}
                          {ev.dt.toTimeString().slice(0, 8)}
                        </span>
                        {puedeCorregir && onSolicitarCorreccion && (
                          <button
                            type="button"
                            onClick={() =>
                              onSolicitarCorreccion({
                                numEmpleado: ev.num,
                                refUuid: ev.evento_uuid || undefined,
                                registroId: Number.isFinite(numericId) ? numericId : null,
                              })
                            }
                            className="no-print min-h-[34px] inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                          >
                            <FileEdit className="w-3.5 h-3.5" />
                            <span>Corregir</span>
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}

        {vista === 'mensual' && (
          <>
            {resumenMes.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Sin datos suficientes para el resumen mensual.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4 whitespace-nowrap">Mes</th>
                      <th className="py-3 px-4 whitespace-nowrap">Empleado</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Días</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Trabajadas</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Perm. retrib.</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">A descontar</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Computable</th>
                      <th className="py-3 px-4 whitespace-nowrap">Permisos (desglose)</th>
                      <th className="py-3 px-3 whitespace-nowrap text-right">Extra</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Incid.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {resumenMes.map((r) => (
                      <tr key={`${r.mes}-${r.num}`} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                          {r.mes}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-800 whitespace-nowrap">
                          <span className="font-mono text-slate-500">{r.num}</span> · {r.nombre}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-right text-slate-800">{r.dias}</td>
                        <td className="py-3 px-3 font-mono text-xs text-right text-slate-700 whitespace-nowrap">
                          {fmtHm(r.trabajo_s)}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-right text-sky-700 whitespace-nowrap">
                          {r.permiso_retribuido_s > 0 ? fmtHm(r.permiso_retribuido_s) : '—'}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-right text-rose-700 whitespace-nowrap">
                          {r.permiso_descontar_s > 0 ? fmtHm(r.permiso_descontar_s) : '—'}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs font-bold text-right text-slate-900 whitespace-nowrap">
                          {fmtHm(r.computable_s)}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700 min-w-[180px]">
                          {r.permisosResumen || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-right text-slate-700 whitespace-nowrap">
                          {r.extra_definido ? fmtHm(r.extra_s) : '—'}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-right text-slate-700">
                          {r.incidencias}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};

