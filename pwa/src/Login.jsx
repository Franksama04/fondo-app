import { useState } from 'react';
import { createSession } from './session.js';

const PHONE_PATTERN = /^\d{8}$/;
const PIN_PATTERN = /^\d{4}$/;

function validate(phone, pin) {
  if (!phone && !pin) return 'Ingresa tu teléfono y tu PIN.';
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
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');

  function handleSubmit(event) {
    event.preventDefault();

    const message = validate(phone, pin);
    if (message) {
      setError(message);
      return;
    }

    setError('');
    setPin('');
    onLogin(createSession(phone));
  }

  return (
    <section className="card login" aria-labelledby="login-title">
      <p className="brand">FONDO</p>
      <h1 id="login-title">Entrar</h1>
      <p className="hint">Acceso de prueba local. No se envía nada a internet.</p>

      <form className="login-form" onSubmit={handleSubmit} noValidate>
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
    </section>
  );
}
