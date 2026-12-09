import { useEffect, useState } from 'react';
import Login from './Login.jsx';
import Operations from './Operations.jsx';
import Orders from './Orders.jsx';
import Workers from './Workers.jsx';
import Sync from './Sync.jsx';
import Arqueos from './Arqueos.jsx';
import RealSummary from './RealSummary.jsx';
import { loadBalances } from './operations.js';
import {
  clearSession,
  createRealSession,
  loadActiveSession,
} from './session.js';
import { signOutReal } from './auth.js';
import { supabase } from './supabase.js';

function Welcome({
  session,
  onLogout,
  onOpenOperations,
  onOpenOrders,
  onOpenWorkers,
  onOpenSync,
  onOpenArqueos,
}) {
  const isReal = session.kind === 'real';

  return (
    <section className="card welcome" aria-labelledby="welcome-title">
      <p className="brand">FONDO</p>
      <h1 id="welcome-title">
        {isReal ? `Hola, ${session.nombre}` : 'Hola, bienvenido'}
      </h1>

      {isReal ? (
        session.role === 'jefe' ? (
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

      {isReal && <RealSummary session={session} />}

      <div className="welcome-actions">
        <button className="btn" type="button" onClick={onOpenOperations}>
          Operaciones
        </button>
        <button className="btn btn-secondary" type="button" onClick={onOpenOrders}>
          Órdenes
        </button>
        <button className="btn btn-secondary" type="button" onClick={onOpenWorkers}>
          Trabajadores
        </button>
        <button className="btn btn-secondary" type="button" onClick={onOpenArqueos}>
          Arqueos
        </button>
        <button className="btn btn-secondary" type="button" onClick={onOpenSync}>
          Sincronización
        </button>
        <button className="btn btn-secondary" type="button" onClick={onLogout}>
          Salir
        </button>
      </div>
    </section>
  );
}

export default function App() {
  const [session, setSession] = useState(() => {
    const storedSession = loadActiveSession();
    if (storedSession && storedSession.kind !== 'real') loadBalances();
    return storedSession;
  });
  const [view, setView] = useState('welcome');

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
    if (nextSession.kind === 'real') {
      createRealSession(nextSession);
    } else {
      loadBalances();
    }

    setSession(nextSession);
    setView('welcome');
  }

  function handleLogout() {
    clearSession();
    signOutReal();
    setSession(null);
    setView('welcome');
  }

  return (
    <main className="app">
      {!session ? (
        <Login onLogin={handleLogin} />
      ) : view === 'workers' ? (
        <Workers session={session} onBack={() => setView('welcome')} />
      ) : view === 'operations' ? (
        <Operations onBack={() => setView('welcome')} />
      ) : view === 'orders' ? (
        <Orders onBack={() => setView('welcome')} />
      ) : view === 'sync' ? (
        <Sync onBack={() => setView('welcome')} />
      ) : view === 'arqueos' ? (
        <Arqueos session={session} onBack={() => setView('welcome')} />
      ) : (
        <Welcome
          session={session}
          onLogout={handleLogout}
          onOpenOperations={() => setView('operations')}
          onOpenOrders={() => setView('orders')}
          onOpenWorkers={() => setView('workers')}
          onOpenSync={() => setView('sync')}
          onOpenArqueos={() => setView('arqueos')}
        />
      )}
    </main>
  );
}
