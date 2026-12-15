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
import { clearSession, createRealSession, loadActiveSession } from './session.js';
import { fetchActivationState, isPlatformAdmin, signOutReal } from './auth.js';
import { supabase } from './supabase.js';
import { syncPendingItems } from './sync.js';
import { countPendingItems, loadSyncQueue } from './syncQueue.js';
import { useOnlineStatus } from './useOnline.js';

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
          <button className="btn btn-primary" type="button" onClick={onOpenSuperAdmin}>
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

  // Al volver internet, intentar enviar los pendientes solos, sin borrar
  // nada si falla: quedan pendientes para el próximo intento.
  useEffect(() => {
    if (!online || !session) return undefined;
    let active = true;
    syncPendingItems()
      .then((result) => {
        if (active) setPendingCount(countPendingItems(result.queue));
      })
      .catch(() => {
        if (active) setPendingCount(countPendingItems(loadSyncQueue()));
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  useEffect(() => {
    if (!session || session.kind !== 'real' || !supabase) return undefined;

    let active = true;

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (active && !data?.session) {
          clearSession();
          setSession(null);
          setView('welcome');
        }
      })
      .catch(() => {
        // Si no se puede verificar la sesión por red, se conserva la local.
      });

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
    clearSession();
    signOutReal();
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
    } catch {
      // Si no se puede releer por red, salir y volver a entrar lo confirma.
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
