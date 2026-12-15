import { useEffect, useState } from 'react';
import Login from './Login.jsx';
import Operations from './Operations.jsx';
import Orders from './Orders.jsx';
import Workers from './Workers.jsx';
import Sync from './Sync.jsx';
import Arqueos from './Arqueos.jsx';
import Prueba from './Prueba.jsx';
import RealSummary from './RealSummary.jsx';
import CajaYTasas from './CajaYTasas.jsx';
import ActivationGate from './ActivationGate.jsx';
import SuperAdminPanel from './SuperAdminPanel.jsx';
import OfflineBanner from './OfflineBanner.jsx';
import { clearSession, createRealSession, loadActiveSession, getSessionScope } from './session.js';
import { fetchActivationState, isPlatformAdmin, signOutReal } from './auth.js';
import { supabase } from './supabase.js';
import { syncPendingItems } from './sync.js';
import { countPendingItems, loadSyncQueue } from './syncQueue.js';
import { useOnlineStatus } from './useOnline.js';
import { clearCacheForScope, reportOfflineStatus, isNetworkError } from './offlineCache.js';
import { fetchBalances, fetchMonedas, fetchActiveRates } from './realData.js';
import { fetchRealOrders, fetchSolicitudes, fetchRealWorkers } from './realOrders.js';
import { fetchRealArqueos, fetchRealPeriodData } from './realArqueos.js';

function Welcome({
  session,
  online,
  pendingCount,
  onLogout,
  onOpenOperations,
  onOpenOrders,
  onOpenWorkers,
  onOpenSync,
  onOpenArqueos,
  onOpenCaja,
  onOpenPrueba,
  onOpenSuperAdmin,
}) {
  const isReal = session.kind === 'real';
  const isBoss = session.role === 'jefe';
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);

  // El acceso al panel solo existe si isPlatformAdmin() es verdadero.
  useEffect(() => {
    if (!isReal || !isBoss) return undefined;
    let active = true;
    isPlatformAdmin()
      .then((value) => {
        if (active) setIsSuperAdmin(value === true);
      })
      .catch(() => {
        if (active) setIsSuperAdmin(false);
      });
    return () => {
      active = false;
    };
  }, [isReal, isBoss]);

  return (
    <section className="card welcome" aria-labelledby="welcome-title">
      <p className="brand">FONDO</p>
      <h1 id="welcome-title">
        {isReal ? `Hola, ${session.nombre}` : 'Hola, bienvenido'}
      </h1>

      {isReal ? (
        isBoss ? (
          <p className="welcome-phone">
            Correo: <strong>{session.email}</strong>
          </p>
        ) : (
          <p className="welcome-phone">
            Teléfono: <strong>{session.phone}</strong>
          </p>
        )
      ) : (
        <p className="welcome-phone">
          Teléfono: <strong>{session.phone}</strong>
        </p>
      )}

      {!online && (
        <p className="connection-note" role="status">
          Sin conexión ahora mismo. Puedes seguir trabajando: lo que registres
          quedará pendiente y se enviará solo cuando vuelva internet.
        </p>
      )}
      {online && pendingCount > 0 && (
        <p className="hint" role="status">
          Tienes {pendingCount} pendiente(s) de sincronizar.
        </p>
      )}

      {isReal && <RealSummary session={session} />}

      <div className="welcome-actions">
        <button className="btn" type="button" onClick={onOpenOperations}>
          Operaciones
        </button>
        <button className="btn btn-secondary" type="button" onClick={onOpenOrders}>
          Órdenes
        </button>
        {isBoss && (
          <>
            <button className="btn btn-secondary" type="button" onClick={onOpenCaja}>
              Caja y tasas
            </button>
            <button className="btn btn-secondary" type="button" onClick={onOpenWorkers}>
              Trabajadores
            </button>
          </>
        )}
        <button className="btn btn-secondary" type="button" onClick={onOpenArqueos}>
          Arqueos
        </button>
        <button className="btn btn-secondary" type="button" onClick={onOpenSync}>
          Sincronización
        </button>
        {isReal && isBoss && isSuperAdmin && (
          <button className="btn" type="button" onClick={onOpenSuperAdmin}>
            Panel de super admin: códigos pendientes
          </button>
        )}
        <button className="btn btn-secondary" type="button" onClick={onOpenPrueba}>
          Modo de prueba
        </button>
        <button className="btn btn-secondary" type="button" onClick={onLogout}>
          Salir
        </button>
      </div>
      <p className="hint">
        Modo de prueba: practica todo con datos de mentira, sin tocar el dinero real.
      </p>
    </section>
  );
}

export default function App() {
  const [session, setSession] = useState(() => loadActiveSession());
  const [view, setView] = useState('welcome');
  const [pendingCount, setPendingCount] = useState(() => countPendingItems(loadSyncQueue()));
  const online = useOnlineStatus();

  // Mantener contador de pendientes visible globalmente.
  useEffect(() => {
    reportOfflineStatus({ pendingCount, offline: !online });
  }, [pendingCount, online]);

  // Precarga de datos principales (calienta cache) para uso offline.
  useEffect(() => {
    if (!online || !session || session.kind !== 'real') return undefined;
    let active = true;
    const scope = getSessionScope(session);
    const tasks = [
      () => fetchMonedas(scope),
      () => fetchActiveRates(scope),
      () => fetchBalances(scope),
      () => fetchRealOrders(session, scope),
      () => fetchSolicitudes(session, scope),
      () => fetchRealArqueos(scope),
      () => fetchRealPeriodData(session, scope),
    ];
    if (session.role === 'jefe') {
      tasks.push(() => fetchRealWorkers(session, scope));
    }
    (async () => {
      for (const task of tasks) {
        if (!active) return;
        try {
          await task();
        } catch {
          // Precarga silenciosa: no bloquear la app.
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [online, session?.userId, session?.role, session?.orgId]);

  // Al volver internet, intentar enviar los pendientes solos, sin borrar
  // nada si falla: quedan pendientes para el próximo intento. Luego refrescar.
  useEffect(() => {
    if (!online || !session) return undefined;
    let active = true;
    (async () => {
      try {
        const result = await syncPendingItems();
        if (active) {
          setPendingCount(countPendingItems(result.queue));
          reportOfflineStatus({ pendingCount: countPendingItems(result.queue), offline: false, usingCache: false });
        }
      } catch {
        if (active) setPendingCount(countPendingItems(loadSyncQueue()));
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  useEffect(() => {
    if (!session || session.kind !== 'real' || !supabase) return undefined;

    let active = true;

    (async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!active) return;
        if (error) {
          // Si falla por red, conservar sesión local.
          if (isNetworkError(error) || !navigator.onLine) return;
          return;
        }
        if (data?.session) return;
        // Sin sesión devuelta: si estamos sin conexión, conservar sesión local.
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        // Con conexión y sin sesión real: cerrar.
        clearSession();
        setSession(null);
        setView('welcome');
      } catch (err) {
        // Falla de red al restaurar: conservar sesión local.
        if (isNetworkError(err) || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
      }
    })();

    return () => {
      active = false;
    };
  }, [session]);

  function handleLogin(nextSession) {
    createRealSession(nextSession);
    setSession(nextSession);
    setView('welcome');
    setPendingCount(countPendingItems(loadSyncQueue()));
  }

  function handleLogout() {
    const scope = getSessionScope(session);
    clearSession();
    if (scope) clearCacheForScope({ scope });
    reportOfflineStatus({ usingCache: false, savedAt: null, pendingCount: 0 });
    signOutReal().catch(() => {});
    setSession(null);
    setView('welcome');
  }

  async function handleActivated() {
    // El jefe pegó su código: releer el estado y pasar a modo completo.
    try {
      const state = await fetchActivationState();
      if (state?.activado) {
        const nextSession = { ...session, activado: true };
        createRealSession(nextSession);
        setSession(nextSession);
        setView('welcome');
      }
    } catch (err) {
      // Si no se puede releer por red, no cerrar sesión: conservar local.
      if (isNetworkError(err) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        return;
      }
      handleLogout();
    }
  }

  // Jefe sin activar: solo modo lectura + formulario del código.
  if (session && session.role === 'jefe' && session.activado === false) {
    return (
      <main className="app">
        <ActivationGate
          session={session}
          onActivated={handleActivated}
          onLogout={handleLogout}
        />
      </main>
    );
  }

  return (
    <main className="app">
      {session && <OfflineBanner />}
      {!session ? (
        <Login onLogin={handleLogin} />
      ) : view === 'workers' ? (
        <Workers session={session} onBack={() => setView('welcome')} />
      ) : view === 'operations' ? (
        <Operations session={session} onBack={() => setView('welcome')} />
      ) : view === 'caja' ? (
        <CajaYTasas onBack={() => setView('welcome')} />
      ) : view === 'orders' ? (
        <Orders session={session} onBack={() => setView('welcome')} />
      ) : view === 'prueba' ? (
        <Prueba onBack={() => setView('welcome')} />
      ) : view === 'sync' ? (
        <Sync onBack={() => setView('welcome')} />
      ) : view === 'arqueos' ? (
        <Arqueos session={session} onBack={() => setView('welcome')} />
      ) : view === 'superadmin' ? (
        <SuperAdminPanel onBack={() => setView('welcome')} />
      ) : (
        <Welcome
          session={session}
          online={online}
          pendingCount={pendingCount}
          onLogout={handleLogout}
          onOpenOperations={() => setView('operations')}
          onOpenOrders={() => setView('orders')}
          onOpenWorkers={() => setView('workers')}
          onOpenSync={() => setView('sync')}
          onOpenArqueos={() => setView('arqueos')}
          onOpenCaja={() => setView('caja')}
          onOpenPrueba={() => setView('prueba')}
          onOpenSuperAdmin={() => setView('superadmin')}
        />
      )}
    </main>
  );
}
