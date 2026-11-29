import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Lock, Radio, ShieldCheck, User as UserIcon } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { UserRole } from '../../../shared/types.ts';
import { engineApi, EngineApiError } from '../lib/api.ts';
import { isFirebaseConfigured, signInWithGoogleFirebase, signOutFirebase } from '../lib/firebase.ts';

interface AuthGateProps {
  authMode: 'env' | 'claimed' | 'unclaimed';
  clientEnabled: boolean;
  initialError?: string | null;
  onAuthenticated: (info: { role: UserRole; username?: string }) => void;
  onFirebaseUser?: (user: User) => Promise<boolean>;
}

export function AuthGate({
  authMode,
  clientEnabled,
  initialError,
  onAuthenticated,
  onFirebaseUser,
}: AuthGateProps) {
  const isUnclaimed = authMode === 'unclaimed';
  const [activeTab, setActiveTab] = useState<UserRole>(
    clientEnabled && !isUnclaimed ? 'client' : 'owner'
  );
  const [tabTouched, setTabTouched] = useState(false);

  // Client credentials
  const [clientUsername, setClientUsername] = useState('');
  const [clientPassword, setClientPassword] = useState('');

  // Owner credentials
  const [adminKey, setAdminKey] = useState('');
  const [confirmKey, setConfirmKey] = useState('');
  const [engineUrl, setEngineUrl] = useState(engineApi.getBaseUrl());
  const [showEngineUrl, setShowEngineUrl] = useState(false);

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError || null);

  useEffect(() => {
    if (!tabTouched) {
      setActiveTab(clientEnabled && !isUnclaimed ? 'client' : 'owner');
    }
  }, [clientEnabled, isUnclaimed, tabTouched]);

  const handleSelectTab = (tab: UserRole) => {
    setTabTouched(true);
    setActiveTab(tab);
    setError(null);
  };

  const handleClientSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const userTrim = clientUsername.trim();
    if (!userTrim || !clientPassword) {
      setError('Ingresa tu usuario y contraseña.');
      return;
    }

    setLoading(true);
    try {
      engineApi.setCredential(null);
      await signOutFirebase().catch(() => {});
      const res = await engineApi.loginClient(userTrim, clientPassword);
      await engineApi.getStatus();
      onAuthenticated({ role: res.role || 'client', username: res.username || userTrim });
    } catch (err) {
      if (err instanceof EngineApiError) {
        setError(err.message);
      } else {
        setError('No se pudo iniciar sesión. Verifica tus datos.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleOwnerSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmed = adminKey.trim();
    if (trimmed.length < 8 && isUnclaimed) {
      setError('La clave privada inicial debe tener al menos 8 caracteres.');
      return;
    }
    if (!trimmed) {
      setError('Introduce tu clave maestra de propietario.');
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
      onAuthenticated({ role: 'owner', username: 'propietario' });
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
        onAuthenticated({ role: 'owner', username: user.email || 'propietario' });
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

        {/* Clean 2-Role Selector Tabs */}
        {!isUnclaimed && (
          <div
            role="tablist"
            aria-label="Tipo de acceso"
            className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#0A0D12] border border-[#1E2636] mb-6"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'client'}
              onClick={() => handleSelectTab('client')}
              className={`min-h-[40px] rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                activeTab === 'client'
                  ? 'bg-[#E11D48] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Cliente
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'owner'}
              onClick={() => handleSelectTab('owner')}
              className={`min-h-[40px] rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                activeTab === 'owner'
                  ? 'bg-[#E11D48] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Propietario
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-sm text-[#FDA4AF]"
          >
            {error}
          </div>
        )}

        {activeTab === 'client' && !isUnclaimed ? (
          <form onSubmit={handleClientSubmit} className="space-y-4">
            <div className="mb-2">
              <h2 className="text-base font-bold text-white mb-1">Acceso de cliente</h2>
              <p className="text-sm text-[#94A3B8] leading-relaxed">
                Ingresa con el usuario y contraseña asignados para administrar tu canal.
              </p>
            </div>

            <div>
              <label htmlFor="client-username" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Usuario
              </label>
              <div className="relative">
                <UserIcon className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="client-username"
                  type="text"
                  autoComplete="username"
                  value={clientUsername}
                  onChange={(e) => setClientUsername(e.target.value)}
                  placeholder="Tu nombre de usuario"
                  className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#E11D48] focus:outline-none pl-10 pr-4 text-sm text-white placeholder:text-[#475569]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="client-password" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Contraseña
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="client-password"
                  type="password"
                  autoComplete="current-password"
                  value={clientPassword}
                  onChange={(e) => setClientPassword(e.target.value)}
                  placeholder="Ingresa tu contraseña"
                  className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#E11D48] focus:outline-none pl-10 pr-4 text-sm text-white placeholder:text-[#475569]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[46px] rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              {loading ? 'Ingresando...' : 'Entrar a mi canal'}
            </button>
          </form>
        ) : (
          <>
            <div className="mb-5">
              <h2 className="text-base font-bold text-white mb-1">
                {isUnclaimed ? 'Configura tu clave maestra inicial' : 'Acceso de propietario'}
              </h2>
              <p className="text-sm text-[#94A3B8] leading-relaxed">
                {isUnclaimed
                  ? 'Este canal aún no tiene clave registrada. Crea una clave maestra (mínimo 8 caracteres) para proteger el servidor.'
                  : 'Ingresa con la clave maestra del servidor o con tu cuenta de Google autorizada.'}
              </p>
            </div>

            <form onSubmit={handleOwnerSubmit} className="space-y-4">
              <div>
                <label htmlFor="admin-key" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                  {isUnclaimed ? 'Nueva clave maestra del propietario' : 'Clave maestra de propietario'}
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-key"
                    type="password"
                    autoComplete={isUnclaimed ? 'new-password' : 'current-password'}
                    value={adminKey}
                    onChange={(e) => setAdminKey(e.target.value)}
                    placeholder={isUnclaimed ? 'Mínimo 8 caracteres' : 'Ingresa tu clave maestra'}
                    className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#E11D48] focus:outline-none pl-10 pr-4 text-sm text-white placeholder:text-[#475569]"
                  />
                </div>
              </div>

              {isUnclaimed && (
                <div>
                  <label htmlFor="confirm-key" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                    Confirmar clave maestra
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="confirm-key"
                      type="password"
                      autoComplete="new-password"
                      value={confirmKey}
                      onChange={(e) => setConfirmKey(e.target.value)}
                      placeholder="Repite la clave maestra"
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
                    : 'Entrar como propietario'}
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
              </div>
            )}

            <div className="mt-5 pt-4 border-t border-[#1E2636]">
              <button
                type="button"
                onClick={() => setShowEngineUrl((v) => !v)}
                className="text-xs text-[#64748B] hover:text-[#CBD5E1] transition-colors cursor-pointer"
              >
                {showEngineUrl
                  ? 'Ocultar dirección del motor remoto'
                  : 'Conectar a un servidor remoto (VPS / Docker)'}
              </button>
              {showEngineUrl && (
                <div className="mt-2.5">
                  <label htmlFor="engine-url" className="block text-xs text-[#94A3B8] mb-1">
                    URL base del servidor (vacío = este mismo servidor)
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
          </>
        )}
      </div>
    </div>
  );
}
