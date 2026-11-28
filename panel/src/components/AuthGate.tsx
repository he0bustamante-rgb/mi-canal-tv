import { useState, type FormEvent } from 'react';
import { KeyRound, Lock, Radio, ShieldCheck } from 'lucide-react';
import type { User } from 'firebase/auth';
import { engineApi, EngineApiError } from '../lib/api.ts';
import { isFirebaseConfigured, signInWithGoogleFirebase } from '../lib/firebase.ts';

interface AuthGateProps {
  authMode: 'env' | 'claimed' | 'unclaimed';
  initialError?: string | null;
  onAuthenticated: () => void;
  onFirebaseUser?: (user: User) => Promise<boolean>;
}

export function AuthGate({
  authMode,
  initialError,
  onAuthenticated,
  onFirebaseUser,
}: AuthGateProps) {
  const [adminKey, setAdminKey] = useState('');
  const [confirmKey, setConfirmKey] = useState('');
  const [engineUrl, setEngineUrl] = useState(engineApi.getBaseUrl());
  const [showEngineUrl, setShowEngineUrl] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError || null);

  const isUnclaimed = authMode === 'unclaimed';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmed = adminKey.trim();
    if (trimmed.length < 8 && isUnclaimed) {
      setError('La clave privada inicial debe tener al menos 8 caracteres.');
      return;
    }
    if (!trimmed) {
      setError('Introduce tu clave privada de administrador.');
      return;
    }
    if (isUnclaimed && trimmed !== confirmKey.trim()) {
      setError('Las claves no coinciden. Verifica ambos campos.');
      return;
    }

    setLoading(true);
    try {
      engineApi.setBaseUrl(engineUrl);
      if (isUnclaimed) {
        await engineApi.bootstrapAdminKey(trimmed);
      }
      engineApi.setCredential({ kind: 'key', value: trimmed });
      await engineApi.loginSession();
      await engineApi.getStatus();
      onAuthenticated();
    } catch (err) {
      engineApi.setCredential(null);
      if (err instanceof EngineApiError) {
        setError(err.message);
      } else {
        setError('No se pudo validar el acceso con el motor de transmisión.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      engineApi.setBaseUrl(engineUrl);
      const user = await signInWithGoogleFirebase();
      if (onFirebaseUser) {
        const ok = await onFirebaseUser(user);
        if (!ok) {
          setError('Tu cuenta de Google no está autorizada para administrar este canal.');
        }
      } else {
        await user.getIdToken(false);
        engineApi.setCredential({
          kind: 'firebase',
          getToken: (forceRefresh) => user.getIdToken(Boolean(forceRefresh)),
        });
        await engineApi.loginSession().catch(() => {});
        await engineApi.getStatus();
        onAuthenticated();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo iniciar sesión con tu cuenta de Google.'
      );
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0D12] text-[#F1F5F9] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-[#111620] border border-[#222B3B] rounded-2xl p-6 sm:p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/30 flex items-center justify-center text-[#E11D48]">
            <Radio className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-white">MI CANAL TV</h1>
            <p className="text-xs text-[#94A3B8]">Consola privada de emisión</p>
          </div>
        </div>

        <div className="mb-6">
          <h2 className="text-base font-bold text-white mb-1">
            {isUnclaimed ? 'Configura tu clave privada inicial' : 'Acceso de administrador'}
          </h2>
          <p className="text-sm text-[#94A3B8] leading-relaxed">
            {isUnclaimed
              ? 'Este canal aún no tiene clave registrada. Crea una clave privada (mínimo 8 caracteres) para proteger el motor de transmisión.'
              : 'Ingresa tu clave privada de administrador o accede con tu cuenta de Google autorizada.'}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-sm text-[#FDA4AF]"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="admin-key" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              {isUnclaimed ? 'Nueva clave privada del canal' : 'Clave privada de administrador'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="admin-key"
                type="password"
                autoComplete={isUnclaimed ? 'new-password' : 'current-password'}
                value={adminKey}
                onChange={(e) => setAdminKey(e.target.value)}
                placeholder={isUnclaimed ? 'Mínimo 8 caracteres' : 'Ingresa tu clave privada'}
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#E11D48] focus:outline-none pl-10 pr-4 text-sm text-white placeholder:text-[#475569]"
              />
            </div>
          </div>

          {isUnclaimed && (
            <div>
              <label htmlFor="confirm-key" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Confirmar clave privada
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="confirm-key"
                  type="password"
                  autoComplete="new-password"
                  value={confirmKey}
                  onChange={(e) => setConfirmKey(e.target.value)}
                  placeholder="Repite la clave privada"
                  className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#E11D48] focus:outline-none pl-10 pr-4 text-sm text-white placeholder:text-[#475569]"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[46px] rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-white font-semibold text-sm transition-colors cursor-pointer"
          >
            {loading
              ? 'Verificando...'
              : isUnclaimed
                ? 'Registrar clave y entrar'
                : 'Entrar al panel'}
          </button>
        </form>

        {isFirebaseConfigured() && (
          <div className="mt-5 pt-5 border-t border-[#1E2636]">
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={googleLoading}
              className="w-full min-h-[46px] rounded-lg bg-[#192130] hover:bg-[#222C3F] border border-[#2A3548] disabled:opacity-50 text-white font-medium text-sm inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4 text-[#10B981]" />
              {googleLoading ? 'Conectando con Google...' : 'Entrar con cuenta Google'}
            </button>
            <p className="mt-2 text-xs text-[#64748B] text-center">
              Activa además el respaldo privado de configuración en Cloud Firestore.
            </p>
          </div>
        )}

        <div className="mt-5 pt-4 border-t border-[#1E2636]">
          <button
            type="button"
            onClick={() => setShowEngineUrl((v) => !v)}
            className="text-xs text-[#64748B] hover:text-[#CBD5E1] transition-colors cursor-pointer"
          >
            {showEngineUrl ? 'Ocultar dirección del motor remoto' : 'Conectar a un motor remoto (Docker / servidor propio)'}
          </button>
          {showEngineUrl && (
            <div className="mt-2.5">
              <label htmlFor="engine-url" className="block text-xs text-[#94A3B8] mb-1">
                URL base del motor (dejar vacío para usar este mismo servidor)
              </label>
              <input
                id="engine-url"
                type="url"
                value={engineUrl}
                onChange={(e) => setEngineUrl(e.target.value)}
                placeholder="https://tv.midominio.com"
                className="w-full min-h-[42px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3 text-xs font-mono-tabular text-white placeholder:text-[#475569]"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
