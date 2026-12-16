import { useState } from 'react';
import { createInvitation } from './auth.js';
import { hasSupabase } from './supabase.js';
import { createWorker, loadWorkers } from './workers.js';

const PHONE_PATTERN = /^\d{8}$/;

function onlyDigits(value, maxLength) {
  return value.replace(/\D/g, '').slice(0, maxLength);
}

export default function Workers({ session, onBack }) {
  const isRealBoss =
    session?.kind === 'real' && session.role === 'jefe' && hasSupabase;

  // Alta local (solo funciona sin sesión real de jefe).
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [workers, setWorkers] = useState(() => loadWorkers());
  const [error, setError] = useState('');
  const [invite, setInvite] = useState(null);

  // Invitación real en Supabase.
  const [realName, setRealName] = useState('');
  const [realPhone, setRealPhone] = useState('');
  const [realError, setRealError] = useState('');
  const [realInvite, setRealInvite] = useState(null);
  const [realWorking, setRealWorking] = useState(false);

  function handleSubmit(event) {
    event.preventDefault();

    try {
      const result = createWorker({ name, phone, pin });
      setWorkers(loadWorkers());
      setInvite({
        name: result.worker.name,
        phone: result.worker.phone,
        code: result.inviteCode,
      });
      setName('');
      setPhone('');
      setPin('');
      setError('');
    } catch (createError) {
      setInvite(null);
      setError(createError.message || 'No se pudo crear el trabajador.');
    }
  }

  async function handleRealSubmit(event) {
    event.preventDefault();

    const cleanName = realName.trim();
    const cleanPhone = realPhone.trim();

    if (!cleanName) {
      setRealError('Ingresa el nombre del trabajador.');
      return;
    }
    if (!PHONE_PATTERN.test(cleanPhone)) {
      setRealError('El teléfono debe tener 8 dígitos.');
      return;
    }
    if (!navigator.onLine || !hasSupabase) {
      setRealError('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
      return;
    }

    setRealError('');
    setRealWorking(true);

    try {
      const code = await createInvitation({ name: cleanName, phone: cleanPhone });
      setRealInvite({ name: cleanName, phone: cleanPhone, code });
      setRealName('');
      setRealPhone('');
    } catch (invitationError) {
      setRealInvite(null);
      const msg = String(invitationError?.message || '');
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.toLowerCase().includes('conexi')) {
        setRealError('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
      } else {
        setRealError(invitationError.message || 'No se pudo crear la invitación.');
      }
    } finally {
      setRealWorking(false);
    }
  }

  return (
    <section className="card workers" aria-labelledby="workers-title">
      <div className="workers-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="workers-title">Trabajadores</h1>
          <p className="hint">
            {isRealBoss
              ? 'Invita a un trabajador a tu fondo. El código se muestra una sola vez: compártelo solo con él.'
              : 'Alta local. Los datos se guardan solo en este dispositivo.'}
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      {isRealBoss ? (
        <>
          <form className="login-form" onSubmit={handleRealSubmit} noValidate>
            <div className="field">
              <label htmlFor="real-worker-name">Nombre</label>
              <input
                id="real-worker-name"
                name="real-worker-name"
                type="text"
                autoComplete="name"
                placeholder="Nombre y apellidos"
                value={realName}
                onChange={(event) => {
                  setRealName(event.target.value);
                  setRealError('');
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="real-worker-phone">Teléfono</label>
              <input
                id="real-worker-phone"
                name="real-worker-phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="8 dígitos"
                maxLength={8}
                value={realPhone}
                aria-describedby="real-worker-phone-hint"
                onChange={(event) => {
                  setRealPhone(onlyDigits(event.target.value, 8));
                  setRealError('');
                }}
              />
              <small id="real-worker-phone-hint">
                Solo dígitos, 8 dígitos (Cuba). La invitación vence en 7 días.
              </small>
            </div>

            {realError && (
              <p className="form-error" role="alert">
                {realError}
              </p>
            )}

            <button className="btn" type="submit" disabled={realWorking}>
              {realWorking ? 'Creando invitación…' : 'Invitar trabajador (real)'}
            </button>
          </form>

          {realInvite && (
            <div className="invite" role="status" aria-live="polite">
              <p className="invite-title">Invitación creada</p>
              <p className="invite-worker">
                <strong>{realInvite.name}</strong>
                <span>{realInvite.phone}</span>
              </p>
              <p className="invite-label">Código de invitación (un solo uso, 7 días)</p>
              <p className="invite-code">{realInvite.code}</p>
              <p className="invite-hint">
                Guárdalo ahora: no se volverá a mostrar. Compártelo por WhatsApp o
                llamada. No se envía SMS.
              </p>
              <div className="invite-actions">
                <a
                  className="btn btn-small"
                  href={`https://wa.me/?text=${encodeURIComponent(
                    `Hola ${realInvite.name}, tu invitación de FONDO es ${realInvite.code}. Vence en 7 días. Abre la app, entra en Trabajador → Primer registro con tu teléfono y este código, y elige tu PIN.`,
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Compartir por WhatsApp
                </a>
                <a className="btn btn-secondary btn-small" href={`tel:${realInvite.phone}`}>
                  Llamar
                </a>
                <button
                  className="btn btn-secondary btn-small"
                  type="button"
                  onClick={() => setRealInvite(null)}
                >
                  Cerrar
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <form className="login-form" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label htmlFor="worker-name">Nombre</label>
              <input
                id="worker-name"
                name="worker-name"
                type="text"
                autoComplete="name"
                placeholder="Nombre y apellidos"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError('');
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="worker-phone">Teléfono</label>
              <input
                id="worker-phone"
                name="worker-phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="8 dígitos"
                maxLength={8}
                value={phone}
                aria-describedby="worker-phone-hint"
                onChange={(event) => {
                  setPhone(onlyDigits(event.target.value, 8));
                  setError('');
                }}
              />
              <small id="worker-phone-hint">
                Solo dígitos, 8 dígitos (Cuba). Debe ser único.
              </small>
            </div>

            <div className="field">
              <label htmlFor="worker-pin">PIN</label>
              <input
                id="worker-pin"
                name="worker-pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                placeholder="4 dígitos"
                maxLength={4}
                value={pin}
                aria-describedby="worker-pin-hint"
                onChange={(event) => {
                  setPin(onlyDigits(event.target.value, 4));
                  setError('');
                }}
              />
              <small id="worker-pin-hint">
                Solo dígitos, 4 dígitos. No se guarda el PIN en texto plano.
              </small>
            </div>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button className="btn" type="submit">
              Crear trabajador
            </button>
          </form>

          {invite && (
            <div className="invite" role="status" aria-live="polite">
              <p className="invite-title">Trabajador creado</p>
              <p className="invite-worker">
                <strong>{invite.name}</strong>
                <span>{invite.phone}</span>
              </p>
              <p className="invite-label">Código de invitación (un solo uso)</p>
              <p className="invite-code">{invite.code}</p>
              <p className="invite-hint">Guárdalo ahora: no se volverá a mostrar.</p>
              <button
                className="btn btn-secondary"
                type="button"
                onClick={() => setInvite(null)}
              >
                Cerrar
              </button>
            </div>
          )}

          <section className="worker-list" aria-labelledby="worker-list-title">
            <h2 id="worker-list-title">Trabajadores creados</h2>
            {workers.length === 0 ? (
              <p className="hint">Aún no hay trabajadores.</p>
            ) : (
              <ul>
                {workers.map((worker) => (
                  <li className="worker-item" key={worker.id}>
                    <span className="worker-name">{worker.name}</span>
                    <span className="worker-phone">{worker.phone}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}
