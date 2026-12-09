import { useState } from 'react';
import { redeemInvitation } from './auth.js';
import { hasSupabase } from './supabase.js';

const PHONE_PATTERN = /^\d{8}$/;
const PIN_PATTERN = /^\d{4}$/;
const CODE_PATTERN = /^[A-Z0-9]{6}$/;

function onlyDigits(value, maxLength) {
  return value.replace(/\D/g, '').slice(0, maxLength);
}

function onlyCode(value) {
  return value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6);
}

function validate({ phone, code, pin, pinConfirm }) {
  if (!PHONE_PATTERN.test(phone)) return 'El teléfono debe tener 8 dígitos.';
  if (!CODE_PATTERN.test(code)) return 'El código debe tener 6 caracteres.';
  if (!PIN_PATTERN.test(pin)) return 'El PIN debe tener 4 dígitos.';
  if (pin !== pinConfirm) return 'Los dos PIN no coinciden.';
  return '';
}

export default function Activate({ onBack, onLoginMode }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(null);
  const [working, setWorking] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();

    const message = validate({ phone, code, pin, pinConfirm });
    if (message) {
      setError(message);
      return;
    }

    if (!hasSupabase) {
      setError('Sin conexión a Supabase: no se puede activar la invitación ahora.');
      return;
    }

    setError('');
    setWorking(true);

    try {
      const result = await redeemInvitation({ phone, code, pin });
      setSuccess({ phone, pin, nombre: result.nombre });
      setPin('');
      setPinConfirm('');
      setCode('');
    } catch (activationError) {
      setSuccess(null);
      setError(activationError.message || 'No se pudo activar la invitación.');
    } finally {
      setWorking(false);
    }
  }

  if (success) {
    return (
      <div className="activation-result">
        <p className="form-success" role="status">
          Listo. Pídele a Frank que cree tu usuario en Supabase (Authentication, Add
          user, correo t{success.phone}@fondo.local, contraseña Fondo-{success.pin},
          Auto Confirm) y luego entra con teléfono + PIN.
        </p>

        <div className="activation-actions">
          <button className="btn" type="button" onClick={onLoginMode}>
            Entrar con teléfono + PIN
          </button>
          <button className="btn btn-secondary" type="button" onClick={onBack}>
            Volver
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="login-form" onSubmit={handleSubmit} noValidate>
      <p className="hint">
        Activa tu invitación una sola vez. Después Frank crea tu usuario en Supabase.
      </p>

      <div className="field">
        <label htmlFor="activate-phone">Teléfono</label>
        <input
          id="activate-phone"
          name="activate-phone"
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
        <label htmlFor="activate-code">Código de invitación</label>
        <input
          id="activate-code"
          name="activate-code"
          type="text"
          inputMode="text"
          autoComplete="one-time-code"
          placeholder="6 caracteres"
          maxLength={6}
          value={code}
          onChange={(event) => {
            setCode(onlyCode(event.target.value));
            setError('');
          }}
        />
        <small>El código que te compartió el jefe por WhatsApp o llamada.</small>
      </div>

      <div className="field">
        <label htmlFor="activate-pin">PIN</label>
        <input
          id="activate-pin"
          name="activate-pin"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          placeholder="4 dígitos"
          maxLength={4}
          value={pin}
          onChange={(event) => {
            setPin(onlyDigits(event.target.value, 4));
            setError('');
          }}
        />
        <small>Solo dígitos, 4 dígitos. No se guarda en texto plano.</small>
      </div>

      <div className="field">
        <label htmlFor="activate-pin-confirm">Repite el PIN</label>
        <input
          id="activate-pin-confirm"
          name="activate-pin-confirm"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          placeholder="4 dígitos"
          maxLength={4}
          value={pinConfirm}
          onChange={(event) => {
            setPinConfirm(onlyDigits(event.target.value, 4));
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
        {working ? 'Activando…' : 'Activar invitación'}
      </button>

      <button className="btn btn-secondary" type="button" onClick={onBack}>
        Volver
      </button>
    </form>
  );
}
