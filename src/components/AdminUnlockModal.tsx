import React, {useEffect, useState} from 'react';
import {Eye, EyeOff, Lock, X} from 'lucide-react';
import {verificarClaveEmpleado} from '../ace/crypto';
import type {ModoEmpleadoConfig} from '../ace/types';

interface AdminUnlockModalProps {
  open: boolean;
  modoEmpleado: ModoEmpleadoConfig;
  onUpdateModoEmpleado: (next: ModoEmpleadoConfig) => void;
  onUnlocked: () => void;
  onClose: () => void;
}

const MAX_INTENTOS = 5;
const BLOQUEO_MS = 60_000;

export const AdminUnlockModal: React.FC<AdminUnlockModalProps> = ({
  open,
  modoEmpleado,
  onUpdateModoEmpleado,
  onUnlocked,
  onClose,
}) => {
  const [pin, setPin] = useState('');
  const [verPin, setVerPin] = useState(false);
  const [error, setError] = useState('');
  const [ahoraMs, setAhoraMs] = useState(() => Date.now());

  const bloqueadoSeg = Math.max(0, Math.ceil((modoEmpleado.bloqueadoHastaMs - ahoraMs) / 1000));

  useEffect(() => {
    if (!open) {
      setPin('');
      setError('');
      setVerPin(false);
      return;
    }
    setAhoraMs(Date.now());
    const id = window.setInterval(() => setAhoraMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const now = Date.now();
    if (modoEmpleado.bloqueadoHastaMs > now) {
      const seg = Math.ceil((modoEmpleado.bloqueadoHastaMs - now) / 1000);
      setError(`Demasiados intentos fallidos. Espera ${seg} s.`);
      return;
    }
    if (!pin.trim()) {
      setError('Introduce el PIN de administrador.');
      return;
    }
    if (!verificarClaveEmpleado(pin.trim(), modoEmpleado.pinHash)) {
      const intentos = (modoEmpleado.intentosFallidos || 0) + 1;
      const bloqueadoHastaMs = intentos >= MAX_INTENTOS ? now + BLOQUEO_MS : 0;
      onUpdateModoEmpleado({
        ...modoEmpleado,
        intentosFallidos: intentos >= MAX_INTENTOS ? 0 : intentos,
        bloqueadoHastaMs,
      });
      setPin('');
      setError(
        bloqueadoHastaMs > 0
          ? 'PIN incorrecto. Acceso bloqueado temporalmente durante 60 segundos.'
          : `PIN incorrecto (${MAX_INTENTOS - intentos} intento(s) restante(s)).`,
      );
      return;
    }
    onUpdateModoEmpleado({
      ...modoEmpleado,
      intentosFallidos: 0,
      bloqueadoHastaMs: 0,
    });
    setPin('');
    setError('');
    onUnlocked();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-unlock-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-xl p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0F3D6E] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 id="admin-unlock-title" className="text-base font-bold text-slate-900">
                Acceso administrador
              </h2>
              <p className="text-xs text-slate-500">
                Desbloquea temporalmente la configuración de Nube y APK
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

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="admin-pin-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
              PIN de administrador
            </label>
            <div className="relative flex items-center">
              <input
                id="admin-pin-input"
                type={verPin ? 'text' : 'password'}
                inputMode="numeric"
                autoFocus
                disabled={bloqueadoSeg > 0}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="Introduce el PIN"
                className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white pl-3.5 pr-11 font-mono text-base text-slate-900 focus:border-[#0F3D6E] focus:outline-none focus:ring-2 focus:ring-[#0F3D6E]/20 disabled:bg-slate-100"
              />
              <button
                type="button"
                onClick={() => setVerPin((v) => !v)}
                aria-label={verPin ? 'Ocultar PIN' : 'Mostrar PIN'}
                className="absolute right-1 min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-slate-500 cursor-pointer"
              >
                {verPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {bloqueadoSeg > 0 ? (
            <p className="text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5 tabular-nums">
              Acceso bloqueado por intentos fallidos. Reintenta en {bloqueadoSeg} s.
            </p>
          ) : error ? (
            <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={bloqueadoSeg > 0}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0F3D6E] text-white text-xs font-semibold hover:bg-[#0B2E54] disabled:opacity-50 cursor-pointer"
            >
              Desbloquear
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
