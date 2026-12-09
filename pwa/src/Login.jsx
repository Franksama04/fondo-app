import { useState } from 'react';
import Activate from './Activate.jsx';
import { signInBoss, signInWorker } from './auth.js';
import { createSession } from './session.js';
import { hasSupabase, SUPABASE_OFFLINE_MESSAGE } from './supabase.js';

const PHONE_PATTERN = /^\d{8}$/;
const PIN_PATTERN = /^\d{4}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MODES = [
  { id: 'local', label: 'Local' },
  { id: 'jefe', label: 'Jefe (correo)' },
  { id: 'trabajador', label: 'Trabajador (teléfono)' },
  { id: 'activar', label: 'Activar invitación' },
];

function validateLocal(phone, pin) {
  if (!phone && !pin) return 'Ingresa tu teléfono y tu PIN.';
  if (!phone) return 'Ingresa tu teléfono.';
  if (!PHONE_PATTERN.test(phone)) return 'El teléfono debe tener 8 dígitos.';
  if (!pin) return 'Ingresa tu PIN.';
  if (!PIN_PATTERN.test(pin)) return 'El PIN debe tener 4 dígitos.';
  return '';
}

function validateBoss(email, password) {
  if (!email.trim()) return 'Ingresa tu correo.';
  if (!EMAIL_PATTERN.test(email.trim())) return 'Ingresa un correo válido.';
  if (!password) return 'Ingresa tu contraseña.';
  return '';
}

function validateWorker(phone, pin) {
  if (!phone) return 'Ingresa tu teléfono.';
  if (!PHONE_PATTERN.test(phone)) return 'El teléfono debe tener 8 dígitos.';
  if (!pin) return 'Ingresa tu PIN.';
  if (!PIN_PATTERN.test(pin)) return 'El PIN debe tener 4 dígitos.';
  return '';
}

function onlyDigits(value, maxLength) {
  return value.replace(/\D/g, '').slice(0, maxLength);
}

export default function Login({ onLogin }) {
  const [mode, setMode] = useState(hasSupabase ? 'jefe' : 'local');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);

  function changeMode(nextMode) {
    setMode(nextMode);
    setError('');
    setPin('');
    setPassword('');
  }

  function handleLocalSubmit(event) {
    event.preventDefault();

    const message = validateLocal(phone, pin);
    if (message) {
      setError(message);
      return;
    }

    setError('');
    setPin('');
    onLogin(createSession(phone));
  }

  async function handleBossSubmit(event) {
    event.preventDefault();

    const message = validateBoss(email, password);
    if (message) {
      setError(message);
      return;
    }

    if (!hasSupabase) {
      setError('Sin conexión a Supabase: no se puede entrar como jefe ahora.');
      return;
    }

    setError('');
    setWorking(true);

    try {
      const session = await signInBoss(email, password);
      setPassword('');
      onLogin(session);
    } catch (loginError) {
      setError(loginError.message || 'No se pudo entrar como jefe.');
    } finally {
      setWorking(false);
    }
  }

  async function handleWorkerSubmit(event) {
    event.preventDefault();

    const message = validateWorker(phone, pin);
    if (message) {
      setError(message);
      return;
    }

    if (!hasSupabase) {
      setError('Sin conexión a Supabase: no se puede entrar como trabajador ahora.');
      return;
    }

    setError('');
    setWorking(true);

    try {
      const session = await signInWorker(phone, pin);
      setPin('');
      onLogin(session);
    } catch (loginError) {
      setError(loginError.message || 'No se pudo entrar como trabajador.');
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="card login" aria-labelledby="login-title">
      <p className="brand">FONDO</p>
      <h1 id="login-title">{mode === 'activar' ? 'Activar con invitación' : 'Entrar'}</h1>

      {!hasSupabase && (
        <p className="connection-note" role="status">
          {SUPABASE_OFFLINE_MESSAGE}
        </p>
      )}

      <div className="mode-tabs" role="group" aria-label="Tipo de acceso">
        {MODES.map((item) => (
          <button
            key={item.id}
            className={mode === item.id ? 'mode-tab mode-tab-active' : 'mode-tab'}
            type="button"
            aria-pressed={mode === item.id}
            onClick={() => changeMode(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {mode === 'local' && (
        <>
          <p className="hint">Acceso de prueba local. No se envía nada a internet.</p>

          <form className="login-form" onSubmit={handleLocalSubmit} noValidate>
            <div className="field">
              <label htmlFor="phone">Teléfono</label>
              <input
                id="phone"
                name="phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="8 dígitos"
                maxLength={8}
                value={phone}
                aria-describedby="phone-hint"
                onChange={(event) => {
                  setPhone(onlyDigits(event.target.value, 8));
                  setError('');
                }}
              />
              <small id="phone-hint">Solo dígitos, 8 dígitos (Cuba).</small>
            </div>

            <div className="field">
              <label htmlFor="pin">PIN</label>
              <input
                id="pin"
                name="pin"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                placeholder="4 dígitos"
                maxLength={4}
                value={pin}
                aria-describedby="pin-hint"
                onChange={(event) => {
                  setPin(onlyDigits(event.target.value, 4));
                  setError('');
                }}
              />
              <small id="pin-hint">Solo dígitos, 4 dígitos.</small>
            </div>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button className="btn" type="submit">
              Entrar
            </button>
          </form>
        </>
      )}

      {mode === 'jefe' && (
        <>
          <p className="hint">Cuenta real del jefe en Supabase.</p>

          <form className="login-form" onSubmit={handleBossSubmit} noValidate>
            <div className="field">
              <label htmlFor="boss-email">Correo</label>
              <input
                id="boss-email"
                name="boss-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                placeholder="correo@ejemplo.com"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setError('');
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="boss-password">Contraseña</label>
              <input
                id="boss-password"
                name="boss-password"
                type="password"
                autoComplete="current-password"
                placeholder="Contraseña"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError('');
                }}
              />
            </div>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button className="btn" type="submit" disabled={working}>
              {working ? 'Entrando…' : 'Entrar como jefe'}
            </button>
          </form>
        </>
      )}

      {mode === 'trabajador' && (
        <>
          <p className="hint">
            Entra con tu teléfono y tu PIN después de activar la invitación.
          </p>

          <form className="login-form" onSubmit={handleWorkerSubmit} noValidate>
            <div className="field">
              <label htmlFor="worker-login-phone">Teléfono</label>
              <input
                id="worker-login-phone"
                name="worker-login-phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="8 dígitos"
                maxLength={8}
                value={phone}
                onChange={(event) => {
                  setPhone(onlyDigits(event.target.value, 8));
                  setError('');
                }}
              />
              <small>Solo dígitos, 8 dígitos (Cuba).</small>
            </div>

            <div className="field">
              <label htmlFor="worker-login-pin">PIN</label>
              <input
                id="worker-login-pin"
                name="worker-login-pin"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                placeholder="4 dígitos"
                maxLength={4}
                value={pin}
                onChange={(event) => {
                  setPin(onlyDigits(event.target.value, 4));
                  setError('');
                }}
              />
            </div>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button className="btn" type="submit" disabled={working}>
              {working ? 'Entrando…' : 'Entrar como trabajador'}
            </button>
          </form>
        </>
      )}

      {mode === 'activar' && (
        <Activate
          onBack={() => changeMode(hasSupabase ? 'trabajador' : 'local')}
          onLoginMode={() => changeMode('trabajador')}
        />
      )}
    </section>
  );
}
