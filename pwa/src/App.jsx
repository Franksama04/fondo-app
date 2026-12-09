import { useState } from 'react';
import Login from './Login.jsx';
import Workers from './Workers.jsx';
import { clearSession, loadSession } from './session.js';

function Welcome({ session, onLogout, onOpenWorkers }) {
  return (
    <section className="card welcome" aria-labelledby="welcome-title">
      <p className="brand">FONDO</p>
      <h1 id="welcome-title">Hola, bienvenido</h1>
      <p className="welcome-phone">
        Teléfono: <strong>{session.phone}</strong>
      </p>
      <div className="welcome-actions">
        <button className="btn" type="button" onClick={onOpenWorkers}>
          Trabajadores
        </button>
        <button className="btn btn-secondary" type="button" onClick={onLogout}>
          Salir
        </button>
      </div>
    </section>
  );
}

export default function App() {
  const [session, setSession] = useState(() => loadSession());
  const [view, setView] = useState('welcome');

  function handleLogin(nextSession) {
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
      ) : (
        <Welcome session={session} onLogout={handleLogout} onOpenWorkers={() => setView('workers')} />
      )}
    </main>
  );
}
