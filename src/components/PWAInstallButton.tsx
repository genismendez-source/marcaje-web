import React, {useState} from 'react';
import {Download, Smartphone, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'full';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({variant = 'compact'}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={
          variant === 'full'
            ? 'w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F3D6E] px-5 py-3 text-sm font-semibold text-white hover:bg-[#0B2E54] active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap'
            : 'min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#0F3D6E] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0B2E54] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap shrink-0'
        }
      >
        {variant === 'full' ? <Smartphone className="w-4 h-4 shrink-0" /> : <Download className="w-3.5 h-3.5 shrink-0" />}
        <span>{isInstallable ? 'Instalar en móvil' : 'Instalar App'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-guide-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl border border-slate-200">
            <div className="flex items-start justify-between gap-4">
              <h3 id="pwa-guide-title" className="text-base font-bold text-slate-900">
                {isIOS ? 'Instalar en iPhone / iPad' : 'Instalar en Android 16'}
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Cerrar guía"
                className="min-h-[40px] min-w-[40px] -mt-2 -mr-2 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {isIOS ? (
              <ol className="mt-3 space-y-2 text-sm text-slate-600 list-decimal pl-5">
                <li>Pulsa el botón <strong>Compartir</strong> en la barra inferior de Safari.</li>
                <li>Desliza hacia abajo y selecciona <strong>Añadir a pantalla de inicio</strong>.</li>
                <li>Confirma con <strong>Añadir</strong> para usarla sin barra de navegador.</li>
              </ol>
            ) : (
              <ol className="mt-3 space-y-2 text-sm text-slate-600 list-decimal pl-5">
                <li>Abre esta aplicación en <strong>Google Chrome</strong> desde tu teléfono Android 16.</li>
                <li>Pulsa el menú <strong>⋮</strong> (arriba a la derecha) y toca <strong>Añadir a pantalla de inicio</strong> o <strong>Instalar aplicación</strong>.</li>
                <li>Si necesitas un archivo <code>.apk</code> nativo instalable, descárgalo desde la pestaña <strong>Nube y APK</strong>.</li>
              </ol>
            )}
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full min-h-[44px] rounded-xl bg-slate-100 px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-200 transition-colors cursor-pointer"
            >
              Entendido
            </button>
          </div>
        </div>
      )}
    </>
  );
};
