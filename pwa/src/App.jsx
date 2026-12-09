import { useState } from 'react';
import Login from './Login.jsx';
import { clearSession, loadSession } from './session.js';

function Welcome({ session, onLogout }) {
  return (
    <section className="card welcome" aria-labelledby="welcome-title">
      <p className="brand">FONDO</p>
      <h1 id="welcome-title">Hola, bienvenido</h1>
      <p className="welcome-phone">
        Teléfono: <strong>{session.phone}</strong>
      </p>
      <button className="btn btn-secondary" type="button" onClick={onLogout}>
        Salir
      </button>
    </section>
  );
}

export default function App() {
  const [session, setSession] = useState(() => loadSession());

  function handleLogout() {
    clearSession();
    setSession(null);
  }

  return (
    <main className="app">
      {session ? (
        <Welcome session={session} onLogout={handleLogout} />
      ) : (
        <Login onLogin={setSession} />
      )}
    </main>
  );
}
