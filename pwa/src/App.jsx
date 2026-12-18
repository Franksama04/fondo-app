import { Suspense, lazy, useEffect, useState } from 'react';
import Login from './Login.jsx';
import RealSummary from './RealSummary.jsx';

// Pantallas bajo demanda: el arranque solo trae login y panel. Cada
// pantalla pesada (Órdenes, Historial, super admin…) viaja en su
// propio archivo y el service worker la guarda tras la primera vez,
// así con mala señal la app abre ligera y luego trabaja de la copia.
const Orders = lazy(() => import('./Orders.jsx'));
const CompraTrabajador = lazy(() => import('./CompraTrabajador.jsx'));
const Workers = lazy(() => import('./Workers.jsx'));
const Historial = lazy(() => import('./Historial.jsx'));
const Sync = lazy(() => import('./Sync.jsx'));
const Caja = lazy(() => import('./Caja.jsx'));
const SuperAdminPanel = lazy(() => import('./SuperAdminPanel.jsx'));
import ActivationGate from './ActivationGate.jsx';
import OfflineBanner from './OfflineBanner.jsx';
import { clearSession, createRealSession, loadActiveSession, getSessionScope } from './session.js';
import { fetchActivationState, isPlatformAdmin, signOutReal } from './auth.js';
import { supabase } from './supabase.js';
import { syncPendingItems } from './sync.js';
import { countPendingItems, loadSyncQueue, SYNC_QUEUE_EVENT } from './syncQueue.js';
import { useOnlineStatus } from './useOnline.js';
import { clearCacheForScope, invalidateCachedResources, reportOfflineStatus, isNetworkError } from './offlineCache.js';
import { fetchBalances, fetchMonedas } from './realData.js';

function QuickAction({ title, detail, onClick, primary }) {
  return (
    <button
      className={primary ? 'quick-action quick-action-primary' : 'quick-action'}
      type="button"
      onClick={onClick}
    >
      <span className="quick-action-title">{title}</span>
      <span className="quick-action-detail">{detail}</span>
    </button>
  );
}

function Welcome({
  session,
  online,
  pendingCount,
  onLogout,
  onOpenOrders,
  onOpenCompra,
  onOpenWorkers,
  onOpenHistorial,
  onOpenSync,
  onOpenCaja,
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
    <section className="card welcome dashboard" aria-labelledby="welcome-title">
      <header className="dashboard-head">
        <div className="dashboard-brand-row">
          <p className="brand">FONDO</p>
          <span className="role-chip">{isBoss ? 'Jefe' : 'Trabajador'}</span>
          <span className={online ? 'net-chip net-chip-on' : 'net-chip net-chip-off'}>
            {online ? 'Con conexión' : 'Sin conexión'}
          </span>
        </div>
        <h1 id="welcome-title">
          {isReal ? `Hola, ${session.nombre}` : 'Hola, bienvenido'}
        </h1>
        <p className="dashboard-sub">
          {isBoss
            ? 'Tu equipo y su dinero, anotado y al día: asigna, manda órdenes y recoge al cerrar.'
            : 'Tu caja y tus órdenes, claras y al día.'}
        </p>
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
      </header>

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

      <nav className="quick-actions" aria-label="Acciones rápidas">
        {isBoss ? (
          <>
            <QuickAction
              primary
              title="Nueva orden"
              detail="Compra, venta o entrega, con su tasa en la orden"
              onClick={onOpenOrders}
            />
            <QuickAction
              title="Asignar dinero"
              detail="Poner dinero en la caja de un trabajador"
              onClick={() => onOpenCaja('asignar')}
            />
            <QuickAction
              title="Desasignar"
              detail="Recoger dinero: el cierre con el trabajador"
              onClick={() => onOpenCaja('desasignar')}
            />
            <QuickAction
              title="Trabajadores"
              detail="Invitar y ver tu equipo"
              onClick={onOpenWorkers}
            />
            <QuickAction
              title="Órdenes"
              detail="Pendientes y completadas"
              onClick={onOpenOrders}
            />
          <QuickAction title="Historial" detail="Todas las operaciones de tu fondo" onClick={onOpenHistorial} />
          </>
        ) : (
          <>
            <QuickAction
              primary
              title="Comprar moneda"
              detail="Compra divisa por tu cuenta, con tu tasa"
              onClick={onOpenCompra}
            />
            <QuickAction
              title="Mis órdenes"
              detail="Confirmar compra, venta o entrega, o «No se pudo»"
              onClick={onOpenOrders}
            />
            <QuickAction
              title="Sincronización"
              detail={pendingCount > 0 ? `${pendingCount} pendiente(s) de enviar` : 'Todo enviado'}
              onClick={onOpenSync}
            />
          </>
        )}
      </nav>

      {isReal && <RealSummary session={session} />}

      <div className="welcome-actions">
        {isBoss && (
          <button className="btn btn-secondary" type="button" onClick={onOpenSync}>
            Sincronización{pendingCount > 0 ? ` (${pendingCount} pendiente(s))` : ''}
          </button>
        )}
        {isReal && isBoss && isSuperAdmin && (
          <button className="btn" type="button" onClick={onOpenSuperAdmin}>
            Panel de super admin: registros y códigos
          </button>
        )}
        <button className="btn btn-secondary" type="button" onClick={onLogout}>
          Salir
        </button>
      </div>
      <p className="hint">
        La sincronización es automática: lo pendiente se envía solo al
        abrir la app y cuando vuelve la conexión.
      </p>
    </section>
  );
}

export default function App() {
  const [session, setSession] = useState(() => loadActiveSession());
  const [view, setView] = useState('welcome');
  const [cajaFocus, setCajaFocus] = useState('');
  const [pendingCount, setPendingCount] = useState(() => countPendingItems(loadSyncQueue()));
  const online = useOnlineStatus();

  // Mantener contador de pendientes visible globalmente.
  useEffect(() => {
    reportOfflineStatus({ pendingCount, offline: !online });
  }, [pendingCount, online]);

  // Precarga mínima en paralelo: solo monedas y saldos, que es lo que
  // el panel muestra. Órdenes, solicitudes y trabajadores se piden al
  // abrir su pantalla y quedan en copia local; precargarlos todos al
  // entrar gastaba datos y tiempo con mala señal sin que se vieran.
  useEffect(() => {
    if (!online || !session || session.kind !== 'real') return undefined;
    const scope = getSessionScope(session);
    Promise.allSettled([fetchMonedas(scope), fetchBalances(scope)]);
    // Con buena conexión y en reposo, dejar listas las pantallas más
    // usadas para que abrirlas no espere red. Con datos móviles lentos
    // o ahorro de datos no se precarga nada.
    const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
    const buenaRed = !conn || (!conn.saveData && !/2g|3g/.test(conn.effectiveType || ''));
    let idleId;
    if (buenaRed && typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      idleId = window.requestIdleCallback(() => {
        import('./Orders.jsx').catch(() => {});
        if (session.role === 'trabajador') import('./CompraTrabajador.jsx').catch(() => {});
      }, { timeout: 4000 });
    }
    return () => {
      if (idleId && 'cancelIdleCallback' in window) window.cancelIdleCallback(idleId);
    };
  }, [online, session?.userId, session?.role, session?.orgId]);

  // Sincronización AUTOMÁTICA, sin botón: al abrir la app con conexión,
  // al iniciar sesión, al recuperar conexión (online pasa a true), tras
  // cada acción encolada (SYNC_QUEUE_EVENT) y al volver a la app
  // (focus/visibilitychange), la cola se envía sola. Las RPC son
  // idempotentes por id, así que reintentar nunca duplica. Si falla,
  // los pendientes quedan guardados para el próximo intento automático.
  useEffect(() => {
    if (!session) return undefined;
    let active = true;

    async function autoSync() {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (active) setPendingCount(countPendingItems(loadSyncQueue()));
        return;
      }
      try {
        const result = await syncPendingItems();
        if (result.synced > 0 && session?.userId) {
          // Lo sincronizado ya movió dinero en el servidor: las copias
          // de saldos/órdenes/historial se invalidan para traer lo
          // nuevo en la próxima lectura, sin recargar todo ahora.
          invalidateCachedResources({
            scope: getSessionScope(session),
            resources: ['balances', 'orders', 'solicitudes', 'workerOrders', 'historial-jefe'],
          });
        }
        if (active) {
          setPendingCount(countPendingItems(result.queue));
          reportOfflineStatus({
            pendingCount: countPendingItems(result.queue),
            offline: false,
            usingCache: false,
          });
        }
      } catch {
        if (active) setPendingCount(countPendingItems(loadSyncQueue()));
      }
    }

    if (online) autoSync();

    function handleQueue() {
      setPendingCount(countPendingItems(loadSyncQueue()));
      autoSync();
    }
    function handleVisible() {
      if (document.visibilityState === 'visible') autoSync();
    }
    window.addEventListener(SYNC_QUEUE_EVENT, handleQueue);
    window.addEventListener('focus', autoSync);
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      active = false;
      window.removeEventListener(SYNC_QUEUE_EVENT, handleQueue);
      window.removeEventListener('focus', autoSync);
      document.removeEventListener('visibilitychange', handleVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, session?.userId]);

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
      ) : (
        <Suspense fallback={<p className="hint">Abriendo…</p>}>
          {view === 'workers' ? (
        <Workers session={session} onBack={() => setView('welcome')} />
      ) : view === 'caja' ? (
        <Caja focus={cajaFocus} onBack={() => setView('welcome')} />
      ) : view === 'orders' ? (
        <Orders session={session} onBack={() => setView('welcome')} />
      ) : view === 'compra' ? (
        <CompraTrabajador session={session} onBack={() => setView('welcome')} />
      ) : view === 'historial' ? (<Historial session={session} online={online} onBack={() => setView('welcome')} />) : view === 'sync' ? (
        <Sync onBack={() => setView('welcome')} />
      ) : view === 'superadmin' ? (
        <SuperAdminPanel onBack={() => setView('welcome')} />
      ) : (
        <Welcome
          session={session}
          online={online}
          pendingCount={pendingCount}
          onLogout={handleLogout}
          onOpenOrders={() => setView('orders')}
          onOpenCompra={() => setView('compra')}
          onOpenWorkers={() => setView('workers')} onOpenHistorial={() => setView('historial')}
          onOpenSync={() => setView('sync')}
          onOpenCaja={(focus) => { setCajaFocus(focus || ''); setView('caja'); }}
          onOpenSuperAdmin={() => setView('superadmin')}
        />
          )}
        </Suspense>
      )}
    </main>
  );
}
