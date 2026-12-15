import { useEffect, useState } from 'react';
import RealSummary from './RealSummary.jsx';
import {
  fetchActivationState,
  isPlatformAdmin,
  listActivationCodes,
  redeemActivationCode,
} from './auth.js';

function onlyCode(value, maxLength) {
  return value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, maxLength);
}

// Vista de jefe sin activar: modo lectura. Ve saldos y tasas, pero no puede
// hacer nada. Aquí pega el código que le entregó el administrador del sistema después de pagar y la
// app pasa sola a modo completo. El administrador del sistema, además, ve aquí los códigos
// pendientes de los jefes que se registraron.
export default function ActivationGate({ session, onActivated, onLogout }) {
  const [state, setState] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [admin, setAdmin] = useState(false);
  const [codes, setCodes] = useState([]);
  const [codesError, setCodesError] = useState('');

  useEffect(() => {
    let active = true;
    fetchActivationState()
      .then((result) => {
        if (active) setState(result);
      })
      .catch(() => {
        if (active) setState(null);
      });
    isPlatformAdmin().then((result) => {
      if (active) setAdmin(result);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!admin) return undefined;
    let active = true;
    listActivationCodes()
      .then((rows) => {
        if (active) setCodes(rows);
      })
      .catch((listError) => {
        if (active) setCodesError(listError.message || 'No se pudieron leer los códigos.');
      });
    return () => {
      active = false;
    };
  }, [admin]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (code.trim().length < 6) {
      setError('Ingresa el código completo que te entregó el administrador del sistema.');
      return;
    }
    setError('');
    setWorking(true);
    try {
      await redeemActivationCode(code);
      onActivated();
    } catch (activationError) {
      setError(activationError.message || 'No se pudo activar tu fondo.');
    } finally {
      setWorking(false);
    }
  }

  const daysLeft =
    state && typeof state.dias_restantes === 'number'
      ? Math.max(0, Math.floor(state.dias_restantes))
      : null;

  return (
    <section className="card welcome" aria-labelledby="activation-title">
      <p className="brand">FONDO</p>
      <h1 id="activation-title">Hola, {session.nombre}</h1>
      <p className="welcome-phone">
        Correo: <strong>{session.email}</strong>
      </p>

      <p className="read-only-banner" role="status">
        Estás en modo lectura: puedes ver tu fondo, pero no puedes usarlo todavía.
        {daysLeft !== null
          ? ` Te quedan ${daysLeft} día(s) para activarlo; si pasa una semana sin activar, tu registro se borra solo.`
          : ' Si pasa una semana sin activar, tu registro se borra solo.'}
      </p>

      <RealSummary session={session} />

      <form className="login-form" onSubmit={handleSubmit} noValidate>
        <div className="field">
          <label htmlFor="activation-code">Código de activación</label>
          <input
            id="activation-code"
            name="activation-code"
            type="text"
            inputMode="text"
            autoComplete="one-time-code"
            placeholder="El código que te entregó el administrador del sistema"
            maxLength={8}
            value={code}
            onChange={(event) => {
              setCode(onlyCode(event.target.value, 8));
              setError('');
            }}
          />
          <small>
            El administrador del sistema te lo entrega después de que pagues. El código es solo para ti y no
            vence mientras tu registro exista.
          </small>
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <button className="btn" type="submit" disabled={working}>
          {working ? 'Activando…' : 'Activar mi fondo'}
        </button>
      </form>

      {admin && (
        <section className="real-block" aria-labelledby="admin-codes-title">
          <h2 id="admin-codes-title">Códigos de activación (solo administrador del sistema)</h2>
          {codesError ? (
            <p className="form-error" role="alert">
              {codesError}
            </p>
          ) : codes.length === 0 ? (
            <p className="hint">No hay jefes pendientes de activar.</p>
          ) : (
            <ul className="real-balances">
              {codes.map((row) => (
                <li className="real-balance" key={row.org_id || row.codigo}>
                  <div className="real-balance-info">
                    <span className="real-balance-name">
                      {row.jefe_nombre || row.jefe_email || 'Jefe nuevo'}
                    </span>
                    <span className="real-balance-type">
                      {row.jefe_email || ''} · {row.org_nombre || ''}
                    </span>
                  </div>
                  <strong className="real-balance-value">{row.codigo}</strong>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">
            Pasa cada código solo a su jefe, después de que pague. Nadie más puede
            ver esta lista.
          </p>
        </section>
      )}

      <div className="welcome-actions">
        <button className="btn btn-secondary" type="button" onClick={onLogout}>
          Salir
        </button>
      </div>
    </section>
  );
}
