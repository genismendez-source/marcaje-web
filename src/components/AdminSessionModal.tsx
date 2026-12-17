import React, {useEffect, useState} from 'react';
import {Check, Copy, Download, Eye, EyeOff, KeyRound, ShieldCheck, X} from 'lucide-react';
import {
  adminBootstrapEmpresa,
  adminEstadoAcceso,
  adminVerificarAcceso,
  descubrirDesdeGithub,
  esUrlSupabaseValida,
} from '../ace/cloud';
import type {AdminEstadoAcceso, AdminSession, CloudConfig} from '../ace/types';

interface AdminSessionModalProps {
  open: boolean;
  cloudCfg: CloudConfig;
  onUpdateCloudCfg: (next: CloudConfig) => void;
  onAuthenticated: (session: AdminSession) => void;
  onClose: () => void;
}

export const AdminSessionModal: React.FC<AdminSessionModalProps> = ({
  open,
  cloudCfg,
  onUpdateCloudCfg,
  onAuthenticated,
  onClose,
}) => {
  const [modoAcceso, setModoAcceso] = useState<'empresa' | 'super'>(() =>
    cloudCfg.claveId.trim().toUpperCase() === '__SUPER__' ? 'super' : 'empresa',
  );
  const [empresaCod, setEmpresaCod] = useState(() => {
    const cid = cloudCfg.claveId.trim().toUpperCase();
    return cid && cid !== '__JEFE__' && cid !== '__SUPER__' ? cid : cloudCfg.empresaActiva || '001';
  });
  const [secretoEmpresa, setSecretoEmpresa] = useState(() => {
    const cid = cloudCfg.claveId.trim().toUpperCase();
    return cid && cid !== '__JEFE__' && cid !== '__SUPER__' ? cloudCfg.secreto : '';
  });
  const [claveAdmin, setClaveAdmin] = useState('');
  const [claveConfirm, setClaveConfirm] = useState('');
  const [verClave, setVerClave] = useState(false);

  const [estadoSql, setEstadoSql] = useState<AdminEstadoAcceso | null>(null);
  const [comprobando, setComprobando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [sqlCopiado, setSqlCopiado] = useState(false);

  useEffect(() => {
    if (!open) {
      setClaveAdmin('');
      setClaveConfirm('');
      setError('');
      setVerClave(false);
      return;
    }
    const cid = cloudCfg.claveId.trim().toUpperCase();
    if (cid === '__SUPER__') {
      setModoAcceso('super');
    } else if (cid && cid !== '__JEFE__') {
      setModoAcceso('empresa');
      setEmpresaCod(cid);
      setSecretoEmpresa(cloudCfg.secreto);
    }
  }, [open, cloudCfg.claveId, cloudCfg.secreto]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const resolverConfigBase = async (overrideClaveId: string, overrideSecreto: string): Promise<CloudConfig> => {
    let url = cloudCfg.supabaseUrl.trim();
    let key = cloudCfg.supabaseAnonKey.trim();
    if (!esUrlSupabaseValida(url) || key.length <= 20) {
      const disc = await descubrirDesdeGithub();
      url = disc.supabaseUrl;
      key = disc.supabaseAnonKey;
    }
    return {
      ...cloudCfg,
      supabaseUrl: url,
      supabaseAnonKey: key,
      claveId: overrideClaveId.trim(),
      secreto: overrideSecreto.trim(),
    };
  };

  useEffect(() => {
    if (!open) return;
    let cancelado = false;
    const check = async () => {
      setComprobando(true);
      setError('');
      try {
        const probeId =
          modoAcceso === 'super'
            ? '__SUPER__'
            : empresaCod.trim() || cloudCfg.claveId.trim();
        const probeSec =
          modoAcceso === 'super'
            ? 'check'
            : secretoEmpresa.trim() || cloudCfg.secreto.trim();

        if (!probeId || !probeSec) {
          setEstadoSql(null);
          return;
        }
        const cfgProbe = await resolverConfigBase(probeId, probeSec);
        const st = await adminEstadoAcceso(cfgProbe);
        if (!cancelado) setEstadoSql(st);
      } catch (err) {
        if (!cancelado) {
          setEstadoSql(null);
          if (modoAcceso === 'empresa' && secretoEmpresa.trim()) {
            setError(err instanceof Error ? err.message : 'No se pudo verificar el estado en Supabase.');
          }
        }
      } finally {
        if (!cancelado) setComprobando(false);
      }
    };
    void check();
    return () => {
      cancelado = true;
    };
  }, [open, modoAcceso, empresaCod, secretoEmpresa]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const esBootstrapEmpresa =
    modoAcceso === 'empresa' &&
    estadoSql?.v4_disponible === true &&
    estadoSql.empresa_admin_configurado === false;

  const handleCopiarSqlV4 = async () => {
    try {
      const resp = await fetch('./supabase_admin_v4.sql', {cache: 'no-store'});
      const text = await resp.text();
      await navigator.clipboard.writeText(text);
      setSqlCopiado(true);
      window.setTimeout(() => setSqlCopiado(false), 2500);
    } catch {
      setError('No se pudo copiar el script SQL; usa el botón Descargar SQL.');
    }
  };

  const handleDescargarSqlV4 = async () => {
    try {
      const resp = await fetch('./supabase_admin_v4.sql', {cache: 'no-store'});
      const text = await resp.text();
      const blob = new Blob([text], {type: 'text/sql;charset=utf-8;'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'supabase_admin_v4.sql';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('No se pudo descargar supabase_admin_v4.sql.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      if (modoAcceso === 'super') {
        const secSuper = claveAdmin.trim();
        if (!secSuper) {
          setError('Introduce el secreto de Superusuario (__SUPER__).');
          return;
        }
        const cfgSuper = await resolverConfigBase('__SUPER__', secSuper);
        const st = await adminEstadoAcceso(cfgSuper);
        if (!st.v4_disponible) {
          setEstadoSql(st);
          setError('Falta ejecutar supabase_admin_v4.sql en el SQL Editor de Supabase.');
          return;
        }
        const session = await adminVerificarAcceso(cfgSuper, secSuper);
        if (
          cfgSuper.supabaseUrl !== cloudCfg.supabaseUrl ||
          cfgSuper.supabaseAnonKey !== cloudCfg.supabaseAnonKey
        ) {
          onUpdateCloudCfg({
            ...cloudCfg,
            supabaseUrl: cfgSuper.supabaseUrl,
            supabaseAnonKey: cfgSuper.supabaseAnonKey,
          });
        }
        setClaveAdmin('');
        onAuthenticated(session);
        return;
      }

      // Independent Company Admin
      const cod = empresaCod.trim().toUpperCase();
      const sec = secretoEmpresa.trim();
      if (!cod || !sec) {
        setError('Introduce el código de empresa y el secreto de nube (cloud_secreto.json).');
        return;
      }
      const cfgEmp = await resolverConfigBase(cod, sec);
      const st = await adminEstadoAcceso(cfgEmp);
      setEstadoSql(st);
      if (!st.v4_disponible) {
        setError('Falta ejecutar supabase_admin_v4.sql en el SQL Editor de Supabase.');
        return;
      }

      if (!st.empresa_admin_configurado) {
        if (claveAdmin.trim().length < 6) {
          setError('La nueva contraseña de administrador debe tener al menos 6 caracteres.');
          return;
        }
        if (claveAdmin.trim() !== claveConfirm.trim()) {
          setError('Las dos contraseñas de administrador no coinciden.');
          return;
        }
        const session = await adminBootstrapEmpresa(cfgEmp, claveAdmin.trim());
        if (
          !cloudCfg.claveId.trim() ||
          !cloudCfg.secreto.trim() ||
          ['__JEFE__', '__SUPER__'].includes(cloudCfg.claveId.trim().toUpperCase())
        ) {
          onUpdateCloudCfg(cfgEmp);
        }
        setClaveAdmin('');
        setClaveConfirm('');
        onAuthenticated(session);
        return;
      }

      if (!claveAdmin.trim()) {
        setError('Introduce la contraseña de administrador de la empresa.');
        return;
      }
      const session = await adminVerificarAcceso(cfgEmp, claveAdmin.trim());
      if (
        !cloudCfg.claveId.trim() ||
        !cloudCfg.secreto.trim() ||
        ['__JEFE__', '__SUPER__'].includes(cloudCfg.claveId.trim().toUpperCase())
      ) {
        onUpdateCloudCfg(cfgEmp);
      }
      setClaveAdmin('');
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo iniciar sesión en Gestión.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="gestion-login-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0F3D6E] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 id="gestion-login-title" className="text-base font-bold text-slate-900">
                Acceso a Gestión ACE
              </h2>
              <p className="text-xs text-slate-500">
                Superusuario global o Administrador independiente de empresa
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Role Selector */}
        <div className="mt-5 grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            onClick={() => {
              setModoAcceso('empresa');
              setError('');
            }}
            className={`min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              modoAcceso === 'empresa'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Admin de Empresa
          </button>
          <button
            type="button"
            onClick={() => {
              setModoAcceso('super');
              setError('');
            }}
            className={`min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              modoAcceso === 'super'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Superusuario (__SUPER__)
          </button>
        </div>

        {estadoSql && !estadoSql.v4_disponible && (
          <div className="mt-4 rounded-xl bg-amber-50 border border-amber-200 p-4 space-y-2.5">
            <p className="text-xs font-bold text-amber-950">
              Falta instalar el módulo SQL v4 en Supabase
            </p>
            <p className="text-xs text-amber-900 leading-relaxed">
              Copia o descarga <code className="font-mono">supabase_admin_v4.sql</code>, cambia{' '}
              <code className="font-mono">PON_AQUI_TU_SECRETO_SUPER_SEGURO</code> por tu secreto de
              Superusuario y ejecútalo una vez en el <strong>SQL Editor</strong> de Supabase.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleCopiarSqlV4()}
                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg bg-amber-900 text-white px-3 py-1.5 text-xs font-semibold hover:bg-amber-950 cursor-pointer whitespace-nowrap"
              >
                {sqlCopiado ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{sqlCopiado ? 'SQL copiado' : 'Copiar SQL v4'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDescargarSqlV4()}
                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white text-amber-950 px-3 py-1.5 text-xs font-semibold hover:bg-amber-100 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar .sql</span>
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          {modoAcceso === 'empresa' && (
            <>
              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-1">
                  <label htmlFor="adm-emp-cod" className="block text-xs font-semibold text-slate-700 mb-1">
                    Empresa
                  </label>
                  <input
                    id="adm-emp-cod"
                    type="text"
                    value={empresaCod}
                    onChange={(e) => setEmpresaCod(e.target.value)}
                    placeholder="001"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 font-mono text-sm font-semibold text-slate-900"
                  />
                </div>
                <div className="col-span-2">
                  <label htmlFor="adm-emp-sec" className="block text-xs font-semibold text-slate-700 mb-1">
                    Secreto de empresa (nube)
                  </label>
                  <input
                    id="adm-emp-sec"
                    type="password"
                    value={secretoEmpresa}
                    onChange={(e) => setSecretoEmpresa(e.target.value)}
                    placeholder="De cloud_secreto.json"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 font-mono text-sm text-slate-900"
                  />
                </div>
              </div>

              {esBootstrapEmpresa && (
                <div className="rounded-xl bg-sky-50 border border-sky-200 p-3 text-xs text-sky-950">
                  Esta empresa aún no tiene contraseña de administrador web. Crea ahora la primera
                  contraseña de administración (mínimo 6 caracteres).
                </div>
              )}
            </>
          )}

          <div>
            <label htmlFor="adm-clave-input" className="block text-xs font-semibold text-slate-700 mb-1">
              {modoAcceso === 'super'
                ? 'Secreto de Superusuario (__SUPER__)'
                : esBootstrapEmpresa
                  ? 'Nueva contraseña de administrador'
                  : 'Contraseña de administrador de empresa'}
            </label>
            <div className="relative flex items-center">
              <input
                id="adm-clave-input"
                type={verClave ? 'text' : 'password'}
                autoFocus
                value={claveAdmin}
                onChange={(e) => setClaveAdmin(e.target.value)}
                placeholder="••••••••"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 pl-3.5 pr-11 font-mono text-sm text-slate-900"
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

          {esBootstrapEmpresa && (
            <div>
              <label htmlFor="adm-clave-confirm" className="block text-xs font-semibold text-slate-700 mb-1">
                Repetir contraseña de administrador
              </label>
              <input
                id="adm-clave-confirm"
                type={verClave ? 'text' : 'password'}
                value={claveConfirm}
                onChange={(e) => setClaveConfirm(e.target.value)}
                placeholder="••••••••"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 font-mono text-sm text-slate-900"
              />
            </div>
          )}

          {error && (
            <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5 break-words">
              {error}
            </p>
          )}

          <div className="flex items-center justify-between gap-2 pt-2">
            <span className="text-xs text-slate-500">
              {comprobando ? 'Comprobando Supabase…' : 'Sesión en memoria (no se guarda)'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={enviando}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>
                  {enviando
                    ? 'Verificando…'
                    : esBootstrapEmpresa
                      ? 'Crear y entrar'
                      : 'Entrar'}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
