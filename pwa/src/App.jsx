import { useState } from 'react';
import Login from './Login.jsx';
import Operations from './Operations.jsx';
import Orders from './Orders.jsx';
import Workers from './Workers.jsx';
import Sync from './Sync.jsx';
import Arqueos from './Arqueos.jsx';
import { loadBalances } from './operations.js';
import { clearSession, loadSession } from './session.js';

function Welcome({
  session,
  onLogout,
  onOpenOperations,
  onOpenOrders,
  onOpenWorkers,
  onOpenSync,
  onOpenArqueos,
}) {
  return (
    <section className="card welcome" aria-labelledby="welcome-title">
      <p className="brand">FONDO</p>
      <h1 id="welcome-title">Hola, bienvenido</h1>
      <p className="welcome-phone">
        Teléfono: <strong>{session.phone}</strong>
      </p>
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
    const storedSession = loadSession();
    if (storedSession) loadBalances();
    return storedSession;
  });
  const [view, setView] = useState('welcome');

  function handleLogin(nextSession) {
    loadBalances();
    setSession(nextSession);
    setView('welcome');
  }

  function handleLogout() {
    clearSession();
    setSession(null);
    setView('welcome');
  }

  return (
    <main className="app">
      {!session ? (
        <Login onLogin={handleLogin} />
      ) : view === 'workers' ? (
        <Workers onBack={() => setView('welcome')} />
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
