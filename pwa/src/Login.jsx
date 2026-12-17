import { useState } from 'react';
import Activate from './Activate.jsx';
import { signInBoss, signInWorker, signUpBoss } from './auth.js';
import { hasSupabase, SUPABASE_OFFLINE_MESSAGE } from './supabase.js';
import { normalizeCubanPhone } from './registros.js';

const PHONE_PATTERN = /^\d{8}$/;
const PIN_PATTERN = /^\d{4}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Solo dos pestañas, como está definido: Jefe y Trabajador.
// No hay modo Local y no hay pantalla separada de "Activar invitación":
// la invitación se canjea dentro de la pestaña Trabajador, en
// "Primer registro". Sin conexión no se puede entrar por primera vez,
// porque el login real es con Supabase; una vez dentro, la sesión queda
// guardada y las operaciones sin conexión quedan pendientes (ver sync.js).
const MODES = [
  { id: 'jefe', label: 'Jefe' },
  { id: 'trabajador', label: 'Trabajador' },
];

function validateBoss(email, password) {
  if (!email.trim()) return 'Ingresa tu correo.';
  if (!EMAIL_PATTERN.test(email.trim())) return 'Ingresa un correo válido.';
  if (!password) return 'Ingresa tu contraseña.';
  return '';
}

function validateBossSignup(name, phone, email, password, passwordConfirm) {
  if (!name.trim()) return 'Ingresa tu nombre.';
  if (name.trim().length < 2) return 'Ingresa tu nombre completo.';
  if (!normalizeCubanPhone(phone)) return 'Ingresa tu teléfono móvil: 8 dígitos, empezando por 5.';
  const bossError = validateBoss(email, password);
  if (bossError) return bossError;
  if (password.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
  if (password !== passwordConfirm) return 'Las dos contraseñas no coinciden.';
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
  const [mode, setMode] = useState('jefe');
  // Jefe: 'entrar' o 'registrarse'. Trabajador: 'entrar' o 'registro'.
  const [bossForm, setBossForm] = useState('entrar');
  const [workerForm, setWorkerForm] = useState('entrar');
  const [name, setName] = useState('');
  const [bossPhone, setBossPhone] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [working, setWorking] = useState(false);

  function changeMode(nextMode) {
    setMode(nextMode);
    setError('');
    setInfo('');
    setPin('');
    setPassword('');
    setPasswordConfirm('');
  }

  function needSupabase() {
    if (!hasSupabase) {
      setError('Sin conexión: no se puede entrar ahora. Revisa tu conexión.');
      return false;
    }
    return true;
  }

  async function handleBossSubmit(event) {
    event.preventDefault();

    const message = validateBoss(email, password);
    if (message) {
      setError(message);
      return;
    }
    if (!needSupabase()) return;

    setError('');
    setInfo('');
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

  async function handleBossSignup(event) {
    event.preventDefault();

    const message = validateBossSignup(name, bossPhone, email, password, passwordConfirm);
    if (message) {
      setError(message);
      return;
    }
    if (!needSupabase()) return;

    setError('');
    setInfo('');
    setWorking(true);

    try {
      const session = await signUpBoss({ name, phone: bossPhone, email, password });
      setPassword('');
      setPasswordConfirm('');
      setInfo(
        'Tu fondo se creó en modo lectura. Pide al administrador del sistema tu código de activación después de pagar: al pegarlo, la app se activará sola.',
      );
      onLogin(session);
    } catch (signupError) {
      setError(signupError.message || 'No se pudo crear tu cuenta de jefe.');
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
    if (!needSupabase()) return;

    setError('');
    setInfo('');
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
      <h1 id="login-title">Entrar a FONDO</h1>
      <p className="hint login-sub">El dinero de tu equipo, anotado y al día, sin papeles que se pierdan.</p>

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

      {mode === 'jefe' && (
        <>
          <div className="sub-tabs" role="group" aria-label="Acceso de jefe">
            <button
              className={bossForm === 'entrar' ? 'sub-tab sub-tab-active' : 'sub-tab'}
              type="button"
              aria-pressed={bossForm === 'entrar'}
              onClick={() => {
                setBossForm('entrar');
                setError('');
                setInfo('');
              }}
            >
              Entrar
            </button>
            <button
              className={bossForm === 'registrarse' ? 'sub-tab sub-tab-active' : 'sub-tab'}
              type="button"
              aria-pressed={bossForm === 'registrarse'}
              onClick={() => {
                setBossForm('registrarse');
                setError('');
                setInfo('');
              }}
            >
              Crear cuenta de jefe
            </button>
          </div>

          {bossForm === 'entrar' ? (
            <form className="login-form" onSubmit={handleBossSubmit} noValidate>
              <p className="hint">Entra con el correo y la contraseña de tu cuenta de jefe.</p>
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
              {info && (
                <p className="form-success" role="status">
                  {info}
                </p>
              )}

              <button className="btn" type="submit" disabled={working}>
                {working ? 'Entrando…' : 'Entrar como jefe'}
              </button>
            </form>
          ) : (
            <form className="login-form" onSubmit={handleBossSignup} noValidate>
              <p className="hint">
                Crea tu propio fondo. Entrarás en modo lectura hasta que el administrador del sistema te entregue
                tu código de activación, después de pagar.
              </p>
              <div className="field">
                <label htmlFor="boss-name">Nombre</label>
                <input
                  id="boss-name"
                  name="boss-name"
                  type="text"
                  autoComplete="name"
                  placeholder="Tu nombre"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setError('');
                  }}
                />
              </div>

              <div className="field">
                <label htmlFor="boss-signup-phone">Teléfono</label>
                <input
                  id="boss-signup-phone"
                  name="boss-signup-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="+53 5XXX XXXX"
                  value={bossPhone}
                  onChange={(event) => {
                    setBossPhone(event.target.value);
                    setError('');
                  }}
                />
                <small>Tu móvil, para contactarte con tu código de activación.</small>
              </div>

              <div className="field">
                <label htmlFor="boss-signup-email">Correo</label>
                <input
                  id="boss-signup-email"
                  name="boss-signup-email"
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
                <label htmlFor="boss-signup-password">Contraseña</label>
                <input
                  id="boss-signup-password"
                  name="boss-signup-password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Al menos 8 caracteres"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setError('');
                  }}
                />
              </div>

              <div className="field">
                <label htmlFor="boss-signup-password-confirm">Repite la contraseña</label>
                <input
                  id="boss-signup-password-confirm"
                  name="boss-signup-password-confirm"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Repite la contraseña"
                  value={passwordConfirm}
                  onChange={(event) => {
                    setPasswordConfirm(event.target.value);
                    setError('');
                  }}
                />
              </div>

              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              {info && (
                <p className="form-success" role="status">
                  {info}
                </p>
              )}

              <button className="btn" type="submit" disabled={working}>
                {working ? 'Creando tu fondo…' : 'Crear mi fondo'}
              </button>
            </form>
          )}
        </>
      )}

      {mode === 'trabajador' && (
        <>
          <div className="sub-tabs" role="group" aria-label="Acceso de trabajador">
            <button
              className={workerForm === 'entrar' ? 'sub-tab sub-tab-active' : 'sub-tab'}
              type="button"
              aria-pressed={workerForm === 'entrar'}
              onClick={() => {
                setWorkerForm('entrar');
                setError('');
                setInfo('');
              }}
            >
              Entrar
            </button>
            <button
              className={workerForm === 'registro' ? 'sub-tab sub-tab-active' : 'sub-tab'}
              type="button"
              aria-pressed={workerForm === 'registro'}
              onClick={() => {
                setWorkerForm('registro');
                setError('');
                setInfo('');
              }}
            >
              Primer registro
            </button>
          </div>

          {workerForm === 'entrar' ? (
            <form className="login-form" onSubmit={handleWorkerSubmit} noValidate>
              <p className="hint">
                Entra con tu teléfono y tu PIN, después de activar tu invitación.
              </p>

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
          ) : (
            <>
              <p className="hint">
                Tu nombre ya lo puso tu jefe al crear la invitación. Pon tu teléfono,
                el código que te dio y el PIN que tú elijas: entrarás directo.
              </p>
              <Activate onBack={() => setWorkerForm('entrar')} onLogin={onLogin} />
            </>
          )}
        </>
      )}
    </section>
  );
}
