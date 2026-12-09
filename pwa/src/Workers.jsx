import { useState } from 'react';
import { createWorker, loadWorkers } from './workers.js';

function onlyDigits(value, maxLength) {
  return value.replace(/\D/g, '').slice(0, maxLength);
}

export default function Workers({ onBack }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [workers, setWorkers] = useState(() => loadWorkers());
  const [error, setError] = useState('');
  const [invite, setInvite] = useState(null);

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

  return (
    <section className="card workers" aria-labelledby="workers-title">
      <div className="workers-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="workers-title">Trabajadores</h1>
          <p className="hint">Alta local. Los datos se guardan solo en este dispositivo.</p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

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
          <small id="worker-phone-hint">Solo dígitos, 8 dígitos (Cuba). Debe ser único.</small>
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
          <small id="worker-pin-hint">Solo dígitos, 4 dígitos. No se guarda el PIN en texto plano.</small>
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
          <button className="btn btn-secondary" type="button" onClick={() => setInvite(null)}>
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
    </section>
  );
}
