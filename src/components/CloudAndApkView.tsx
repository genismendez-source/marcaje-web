import React, {useMemo, useRef, useState} from 'react';
import {
  Check,
  Cloud,
  Copy,
  Download,
  FileJson,
  Lock,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Unlock,
} from 'lucide-react';
import {generarZipProyectoAndroid16} from '../ace/android16Project';
import {descubrirDesdeGithub} from '../ace/cloud';
import {descargarZipEstatico} from '../ace/download';
import {codigoEnrolamiento, generarHashPinAdmin, verificarRegistroV3} from '../ace/crypto';
import type {
  CloudConfig,
  DispositivoNube,
  Empleado,
  IdentidadDispositivo,
  ModoEmpleadoConfig,
  RegistroV3,
  SyncCursors,
} from '../ace/types';
import {PWAInstallButton} from './PWAInstallButton';

interface CloudAndApkViewProps {
  cloudCfg: CloudConfig;
  identidad: IdentidadDispositivo;
  dispositivos: DispositivoNube[];
  dispositivoEnrolado?: boolean;
  empleados: Record<string, Empleado>;
  registros: RegistroV3[];
  totalEmpleados: number;
  totalEmpresas: number;
  cursors: SyncCursors;
  sincronizando: boolean;
  ultimoMensajeNube: string;
  ultimoErrorSubida: string;
  modoEmpleado: ModoEmpleadoConfig;
  onGuardarConfig: (cfg: CloudConfig) => void;
  onSincronizar: (cfgOverride?: CloudConfig) => Promise<void>;
  onGuardarModoEmpleado: (next: ModoEmpleadoConfig, bloquearAhora: boolean) => void;
  onBloquearAhora: () => void;
  onAbrirGestion?: () => void;
}

export const CloudAndApkView: React.FC<CloudAndApkViewProps> = ({
  cloudCfg,
  identidad,
  dispositivos,
  dispositivoEnrolado,
  empleados,
  registros,
  totalEmpleados,
  totalEmpresas,
  cursors,
  sincronizando,
  ultimoMensajeNube,
  ultimoErrorSubida,
  modoEmpleado,
  onGuardarConfig,
  onSincronizar,
  onGuardarModoEmpleado,
  onBloquearAhora,
  onAbrirGestion,
}) => {
  const [url, setUrl] = useState(cloudCfg.supabaseUrl);
  const [anonKey, setAnonKey] = useState(cloudCfg.supabaseAnonKey);
  const [claveId, setClaveId] = useState(cloudCfg.claveId);
  const [secreto, setSecreto] = useState(cloudCfg.secreto);
  const [pausaComputa, setPausaComputa] = useState(cloudCfg.pausaComputaComoTrabajo);
  const [mostrarAvanzado, setMostrarAvanzado] = useState(false);

  const [estadoAccion, setEstadoAccion] = useState('');
  const [descubriendo, setDescubriendo] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const [copiadoSql, setCopiadoSql] = useState(false);
  const [generandoApk, setGenerandoApk] = useState(false);
  const [verificacionCadena, setVerificacionCadena] = useState<string | null>(null);

  // Modo Empleado (Admin PIN lock) form state
  const [pinAdmin, setPinAdmin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [empleadoFijoSel, setEmpleadoFijoSel] = useState(modoEmpleado.empleadoFijo);
  const [mensajeModoEmp, setMensajeModoEmp] = useState('');

  const empleadosOrdenados = useMemo(
    () =>
      Object.values(empleados)
        .filter((e) => e.activo)
        .sort((a, b) => a.num_empleado.localeCompare(b.num_empleado)),
    [empleados],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);

  const enrolamiento = codigoEnrolamiento(identidad);
  const dispositivoRemoto = dispositivos.find((d) => d.equipo_id === identidad.equipo_id) ?? null;

  const propios = registros.filter((r) => r.equipo_id === identidad.equipo_id && r.hash_ver === 3);
  const pendientesSubir = propios.filter((r) => !r.subido).length;

  const handleImportarSecretoJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const cid = String(parsed.clave_id ?? '').trim();
      const sec = String(parsed.secreto ?? '').trim();
      if (!cid || !sec) {
        setEstadoAccion('El archivo JSON no contiene clave_id y secreto válidos.');
        return;
      }
      setClaveId(cid);
      setSecreto(sec);
      setEstadoAccion(`Importado cloud_secreto.json para clave_id=${cid}. Pulsa Guardar y sincronizar.`);
    } catch {
      setEstadoAccion('No se pudo leer el archivo JSON seleccionado.');
    } finally {
      e.target.value = '';
    }
  };

  const handleAutodescubrir = async () => {
    setDescubriendo(true);
    setEstadoAccion('');
    try {
      const res = await descubrirDesdeGithub();
      setUrl(res.supabaseUrl);
      setAnonKey(res.supabaseAnonKey);
      const nextCfg: CloudConfig = {
        ...cloudCfg,
        supabaseUrl: res.supabaseUrl,
        supabaseAnonKey: res.supabaseAnonKey,
        claveId: claveId.trim(),
        secreto: secreto.trim(),
        pausaComputaComoTrabajo: pausaComputa,
      };
      onGuardarConfig(nextCfg);
      setEstadoAccion(`Servidor descubierto desde GitHub (${res.supabaseUrl}).`);
    } catch (err) {
      setEstadoAccion(err instanceof Error ? err.message : 'No se pudo consultar ace_info.json.');
    } finally {
      setDescubriendo(false);
    }
  };

  const handleGuardarYSincronizar = async (e: React.FormEvent) => {
    e.preventDefault();
    setEstadoAccion('');
    let finalUrl = url.trim();
    let finalKey = anonKey.trim();

    if (!finalUrl || finalKey.length <= 20) {
      try {
        setDescubriendo(true);
        const res = await descubrirDesdeGithub();
        finalUrl = res.supabaseUrl;
        finalKey = res.supabaseAnonKey;
        setUrl(finalUrl);
        setAnonKey(finalKey);
      } catch (err) {
        setEstadoAccion(
          err instanceof Error
            ? err.message
            : 'No se pudo descubrir la URL de Supabase. Introdúcela en Opciones avanzadas.',
        );
        setDescubriendo(false);
        return;
      } finally {
        setDescubriendo(false);
      }
    }

    const nextCfg: CloudConfig = {
      ...cloudCfg,
      supabaseUrl: finalUrl,
      supabaseAnonKey: finalKey,
      claveId: claveId.trim(),
      secreto: secreto.trim(),
      empresaActiva:
        claveId.trim() && claveId.trim().toUpperCase() !== '__JEFE__'
          ? claveId.trim().toUpperCase()
          : cloudCfg.empresaActiva,
      pausaComputaComoTrabajo: pausaComputa,
    };
    onGuardarConfig(nextCfg);
    await onSincronizar(nextCfg);
  };

  const empresaEnrol = (claveId.trim() || cloudCfg.empresaActiva || '001').replace(/'/g, "''");
  const sqlEnrolamiento =
    `INSERT INTO _ace_dispositivos (equipo_id, empresa, clave_publica, tipo, nombre)\n` +
    `VALUES ('${identidad.equipo_id}', '${empresaEnrol}', '${identidad.clave_publica_hex}', 'MOVIL', 'Tablet/Móvil ACE')\n` +
    `ON CONFLICT (equipo_id) DO UPDATE SET\n` +
    `  empresa = EXCLUDED.empresa,\n` +
    `  clave_publica = EXCLUDED.clave_publica,\n` +
    `  tipo = EXCLUDED.tipo,\n` +
    `  revocado_en = NULL;`;

  const handleCopiarCodigo = async () => {
    try {
      await navigator.clipboard.writeText(enrolamiento);
      setCopiado(true);
      window.setTimeout(() => setCopiado(false), 2000);
    } catch {
      setEstadoAccion('No se pudo acceder al portapapeles; selecciona el texto manualmente.');
    }
  };

  const handleCopiarSql = async () => {
    try {
      await navigator.clipboard.writeText(sqlEnrolamiento);
      setCopiadoSql(true);
      window.setTimeout(() => setCopiadoSql(false), 2000);
    } catch {
      setEstadoAccion('No se pudo acceder al portapapeles; copia el código manualmente.');
    }
  };

  const handleVerificarCadena = () => {
    if (propios.length === 0) {
      setVerificacionCadena('Aún no hay marcajes firmados por este dispositivo.');
      return;
    }
    const ordenados = [...propios].sort((a, b) => a.seq - b.seq);
    let prevHash = 'GENESIS';
    for (let i = 0; i < ordenados.length; i++) {
      const r = ordenados[i];
      if (r.seq !== i + 1) {
        setVerificacionCadena(`Incidencia: hueco en la secuencia local (esperado #${i + 1}, encontrado #${r.seq}).`);
        return;
      }
      if (r.hash_anterior !== prevHash) {
        setVerificacionCadena(`Incidencia: cadena rota en seq #${r.seq}.`);
        return;
      }
      if (!verificarRegistroV3(r, identidad.clave_publica_hex)) {
        setVerificacionCadena(`Incidencia: firma Ed25519 o hash SHA-256 inválido en seq #${r.seq}.`);
        return;
      }
      prevHash = r.hash_evento;
    }
    setVerificacionCadena(
      `Integridad verificada: ${ordenados.length} marcaje(s) propios con cadena continua y firma Ed25519 válida.`,
    );
  };

  const handleDescargarProyectoAndroid16 = async () => {
    setGenerandoApk(true);
    try {
      const blob = await generarZipProyectoAndroid16({
        ...cloudCfg,
        supabaseUrl: url.trim() || cloudCfg.supabaseUrl,
      });
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = 'ACE-ControlHorario-Android16-APK-Project.zip';
      a.click();
      URL.revokeObjectURL(dlUrl);
    } finally {
      setGenerandoApk(false);
    }
  };

  const handleDescargarWindows = async () => {
    setEstadoAccion('');
    try {
      await descargarZipEstatico('marcaje20_13_1.zip');
    } catch (err) {
      setEstadoAccion(
        err instanceof Error ? err.message : 'No se pudo descargar marcaje20_13_1.zip.',
      );
    }
  };

  const esClaveJefeActual = (claveId.trim() || cloudCfg.claveId.trim()).toUpperCase() === '__JEFE__';

  const handleActivarModoEmpleado = (e: React.FormEvent) => {
    e.preventDefault();
    setMensajeModoEmp('');

    if (esClaveJefeActual) {
      setMensajeModoEmp(
        'No se puede activar el Modo Empleado con clave_id = __JEFE__ (es de solo lectura y no permite fichar ni descargar claves de empleados). Importa primero el cloud_secreto.json de la empresa (por ejemplo 001 o 002).',
      );
      return;
    }

    const pinTrim = pinAdmin.trim();
    const confirmTrim = pinConfirm.trim();
    let pinHashFinal = modoEmpleado.pinHash;

    if (pinTrim || !pinHashFinal) {
      if (pinTrim.length < 4) {
        setMensajeModoEmp('El PIN de administrador debe tener al menos 4 caracteres.');
        return;
      }
      if (pinTrim !== confirmTrim) {
        setMensajeModoEmp('Los dos campos del PIN de administrador no coinciden.');
        return;
      }
      pinHashFinal = generarHashPinAdmin(pinTrim);
    }

    setPinAdmin('');
    setPinConfirm('');
    onGuardarModoEmpleado(
      {
        activo: true,
        pinHash: pinHashFinal,
        empleadoFijo: empleadoFijoSel,
        intentosFallidos: 0,
        bloqueadoHastaMs: 0,
      },
      true,
    );
  };

  const handleDesactivarModoEmpleado = () => {
    onGuardarModoEmpleado(
      {
        ...modoEmpleado,
        activo: false,
        empleadoFijo: '',
        intentosFallidos: 0,
        bloqueadoHastaMs: 0,
      },
      false,
    );
    setEmpleadoFijoSel('');
    setMensajeModoEmp('Modo Empleado desactivado. La pestaña Nube y APK vuelve a ser visible.');
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Cloud Connection & Employee Lock Mode */}
      <div className="lg:col-span-7 space-y-5">
      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0F3D6E] flex items-center justify-center shrink-0">
              <Cloud className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900">Sincronización Nube ACE v3</h1>
              <p className="text-xs text-slate-500">
                Conexión RPC segura con Supabase (mismo servidor que ACE PC)
              </p>
            </div>
          </div>

          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportarSecretoJson}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
            >
              <FileJson className="w-3.5 h-3.5" />
              <span>Importar cloud_secreto.json</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleGuardarYSincronizar} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="cfg-clave-id" className="block text-xs font-semibold text-slate-700 mb-1.5">
                clave_id (Código de empresa o __JEFE__)
              </label>
              <input
                id="cfg-clave-id"
                type="text"
                value={claveId}
                onChange={(e) => setClaveId(e.target.value)}
                placeholder="001"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 font-mono text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="cfg-secreto" className="block text-xs font-semibold text-slate-700 mb-1.5">
                secreto (de cloud_secreto.json)
              </label>
              <input
                id="cfg-secreto"
                type="password"
                value={secreto}
                onChange={(e) => setSecreto(e.target.value)}
                placeholder="Secreto de empresa"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 font-mono text-sm text-slate-900"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={pausaComputa}
              onChange={(e) => setPausaComputa(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 accent-[#0F3D6E]"
            />
            <span>La pausa computa como tiempo efectivo de trabajo (según convenio)</span>
          </label>

          <div>
            <button
              type="button"
              onClick={() => setMostrarAvanzado((v) => !v)}
              className="text-xs font-semibold text-[#0F3D6E] hover:underline cursor-pointer"
            >
              {mostrarAvanzado ? 'Ocultar parámetros de servidor' : 'Mostrar URL y Anon Key de Supabase'}
            </button>

            {mostrarAvanzado && (
              <div className="mt-3 space-y-3 pt-3 border-t border-slate-100">
                <div>
                  <label htmlFor="cfg-url" className="block text-xs font-semibold text-slate-700 mb-1">
                    URL Supabase
                  </label>
                  <input
                    id="cfg-url"
                    type="url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://zjpyafuyuccwnukhcmlk.supabase.co"
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-anon" className="block text-xs font-semibold text-slate-700 mb-1">
                    Anon Key de Supabase
                  </label>
                  <input
                    id="cfg-anon"
                    type="password"
                    value={anonKey}
                    onChange={(e) => setAnonKey(e.target.value)}
                    placeholder="eyJhbGciOi..."
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-xs text-slate-900"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2">
            <button
              type="submit"
              disabled={sincronizando || descubriendo}
              className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F3D6E] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0B2E54] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${sincronizando ? 'animate-spin' : ''}`} />
              <span>{sincronizando ? 'Sincronizando…' : 'Guardar y sincronizar'}</span>
            </button>

            <button
              type="button"
              onClick={handleAutodescubrir}
              disabled={descubriendo}
              className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              {descubriendo ? 'Leyendo GitHub…' : 'Autodescubrir servidor'}
            </button>
          </div>
        </form>

        {(estadoAccion || ultimoMensajeNube) && (
          <p className="mt-4 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 break-words">
            {estadoAccion || ultimoMensajeNube}
          </p>
        )}

        <dl className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs tabular-nums">
          <div>
            <dt className="text-slate-500">Empresas</dt>
            <dd className="font-mono text-base font-bold text-slate-900 mt-0.5">{totalEmpresas}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Empleados</dt>
            <dd className="font-mono text-base font-bold text-slate-900 mt-0.5">{totalEmpleados}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Marcajes totales</dt>
            <dd className="font-mono text-base font-bold text-slate-900 mt-0.5">{registros.length}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Pendientes subir</dt>
            <dd
              className={`font-mono text-base font-bold mt-0.5 ${
                pendientesSubir > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {pendientesSubir}
            </dd>
          </div>
        </dl>

        {cursors.ultimoSyncUtc && (
          <p className="mt-3 text-xs text-slate-500 font-mono">
            Última sincronización: {cursors.ultimoSyncUtc}
          </p>
        )}
      </section>

      {/* Modo Empleado (Admin PIN Lock) */}
      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0F3D6E] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Modo Empleado (bloqueo con PIN)
              </h2>
              <p className="text-xs text-slate-500">
                Oculta esta pestaña y protege tus credenciales para entregar el terminal al trabajador
              </p>
            </div>
          </div>
          {modoEmpleado.activo && (
            <button
              type="button"
              onClick={onBloquearAhora}
              className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#0F3D6E] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0B2E54] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Bloquear ahora</span>
            </button>
          )}
        </div>

        {esClaveJefeActual && (
          <p className="mt-4 text-xs font-medium text-amber-950 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5">
            Estás conectado como <strong className="font-mono">__JEFE__</strong> (solo lectura). Para configurar un móvil o tablet de trabajador y activar el Modo Empleado, carga primero el <code className="font-mono">cloud_secreto.json</code> de la empresa (por ejemplo <code className="font-mono">001</code> o <code className="font-mono">002</code>).
          </p>
        )}

        <form onSubmit={handleActivarModoEmpleado} className="mt-4 space-y-4">
          <div>
            <label htmlFor="modo-emp-asignado" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Alcance del dispositivo
            </label>
            <select
              id="modo-emp-asignado"
              value={empleadoFijoSel}
              onChange={(e) => setEmpleadoFijoSel(e.target.value)}
              className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900"
            >
              <option value="">Tablet o móvil compartido (cualquier empleado con su clave)</option>
              {empleadosOrdenados.map((emp) => (
                <option key={emp.num_empleado} value={emp.num_empleado}>
                  Solo empleado {emp.num_empleado} · {emp.nombre}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pin-admin-nuevo" className="block text-xs font-semibold text-slate-700 mb-1.5">
                {modoEmpleado.pinHash
                  ? 'Nuevo PIN de administrador (opcional)'
                  : 'PIN de administrador (mín. 4 caracteres)'}
              </label>
              <input
                id="pin-admin-nuevo"
                type="password"
                inputMode="numeric"
                value={pinAdmin}
                onChange={(e) => setPinAdmin(e.target.value)}
                placeholder={modoEmpleado.pinHash ? 'Dejar vacío para mantener' : 'Ej. 4829'}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 font-mono text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="pin-admin-confirm" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Confirmar PIN
              </label>
              <input
                id="pin-admin-confirm"
                type="password"
                inputMode="numeric"
                value={pinConfirm}
                onChange={(e) => setPinConfirm(e.target.value)}
                placeholder="Repite el PIN"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 font-mono text-sm text-slate-900"
              />
            </div>
          </div>

          {mensajeModoEmp && (
            <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
              {mensajeModoEmp}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="submit"
              className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-[#0F3D6E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0B2E54] cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>
                {modoEmpleado.activo
                  ? 'Guardar cambios y bloquear'
                  : 'Activar Modo Empleado y bloquear'}
              </span>
            </button>

            {modoEmpleado.activo && (
              <button
                type="button"
                onClick={handleDesactivarModoEmpleado}
                className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Desactivar Modo Empleado</span>
              </button>
            )}
          </div>
        </form>
      </section>
      </div>

      {/* Right: Device Identity (Ed25519) & Android 16 APK Export */}
      <aside className="lg:col-span-5 space-y-5">
        {onAbrirGestion && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5">
            <div className="flex items-center gap-2.5">
              <SlidersHorizontal className="w-5 h-5 text-[#0F3D6E]" />
              <h2 className="text-sm font-bold text-slate-900">
                Gestión Web (iOS, Mac, Android y PC)
              </h2>
            </div>
            <p className="mt-2 text-xs text-slate-600 leading-relaxed">
              Gestiona empresas, empleados, correcciones Ed25519, festivos, enrolamiento y marcaje automático en la nube sin depender de Windows. Accede como <strong>Superusuario</strong> (<code className="font-mono">__SUPER__</code>) o como <strong>Admin de Empresa</strong>.
            </p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onAbrirGestion}
                className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-[#0F3D6E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0B2E54] cursor-pointer whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Abrir panel de Gestión</span>
              </button>
              <a
                href="./supabase_admin_v4.sql"
                download="supabase_admin_v4.sql"
                className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>SQL Supabase v4</span>
              </a>
            </div>
          </section>
        )}

        {/* Android 16 APK & PWA Installation Card */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-[#0F3D6E]" />
            <h2 className="text-sm font-bold text-slate-900">Android 16 (API 36) · App y APK</h2>
          </div>
          <p className="mt-2 text-xs text-slate-600 leading-relaxed">
            Puedes instalar esta app en iOS, Android, macOS o PC como aplicación independiente sin barra de navegador, o descargar el proyecto nativo Kotlin + Jetpack Compose (targetSdk 36) listo para compilar el archivo <code className="font-mono">.apk</code> en Android Studio o GitHub Actions.
          </p>

          <div className="mt-4 space-y-2.5">
            <PWAInstallButton variant="full" />

            <button
              type="button"
              onClick={handleDescargarProyectoAndroid16}
              disabled={generandoApk}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-50 active:scale-[0.99] disabled:opacity-50 transition-all cursor-pointer"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>
                {generandoApk
                  ? 'Empaquetando proyecto Android 16…'
                  : 'Descargar proyecto APK Android 16 (.zip)'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleDescargarWindows()}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-50 active:scale-[0.99] transition-all cursor-pointer"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Descargar actualización Windows (marcaje20_13_1.zip)</span>
            </button>
          </div>
        </section>

        {/* Device Cryptographic Identity (Fase 3) */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#0F3D6E]" />
            <h2 className="text-sm font-bold text-slate-900">Identidad del dispositivo (Fase 3)</h2>
          </div>

          <p className="mt-2 text-xs text-slate-600">
            Estado de enrolamiento:{' '}
            <strong
              className={
                dispositivoRemoto?.revocado_en
                  ? 'text-rose-700'
                  : dispositivoRemoto || dispositivoEnrolado
                    ? 'text-emerald-700'
                    : 'text-amber-700'
              }
            >
              {dispositivoRemoto?.revocado_en
                ? `Revocado (${dispositivoRemoto.revocado_en})`
                : dispositivoRemoto
                  ? `Enrolado (${dispositivoRemoto.tipo})`
                  : dispositivoEnrolado
                    ? 'Enrolado y autorizado'
                    : 'Pendiente de enrolamiento en _ace_dispositivos'}
            </strong>
          </p>

          <div className="mt-3">
            <p className="text-xs font-semibold text-slate-700 mb-1">
              Código de enrolamiento (registrar en Supabase como tipo MOVIL)
            </p>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 font-mono text-[11px] text-slate-800 break-all select-all">
              {enrolamiento}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCopiarCodigo}
                className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {copiado ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiado ? 'Copiado' : 'Copiar código'}</span>
              </button>
              <button
                type="button"
                onClick={handleCopiarSql}
                className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {copiadoSql ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiadoSql ? 'SQL copiado' : 'Copiar SQL Supabase'}</span>
              </button>
              <button
                type="button"
                onClick={handleVerificarCadena}
                className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Verificar cadena propia</span>
              </button>
            </div>
          </div>

          {(ultimoErrorSubida || pendientesSubir > 0) && (
            <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-2">
              <p className="text-xs font-semibold text-amber-950">
                {ultimoErrorSubida
                  ? 'Estado de subida de marcajes'
                  : `${pendientesSubir} marcaje(s) pendiente(s) de subir`}
              </p>
              {ultimoErrorSubida && (
                <p className="text-xs text-amber-900 font-mono break-words">{ultimoErrorSubida}</p>
              )}
              {pendientesSubir > 0 && (
                <button
                  type="button"
                  disabled={sincronizando}
                  onClick={() => void onSincronizar()}
                  className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-950 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${sincronizando ? 'animate-spin' : ''}`} />
                  <span>{sincronizando ? 'Subiendo…' : `Reintentar subida (${pendientesSubir})`}</span>
                </button>
              )}
            </div>
          )}

          {verificacionCadena && (
            <p className="mt-3 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
              {verificacionCadena}
            </p>
          )}
        </section>
      </aside>
    </div>
  );
};
