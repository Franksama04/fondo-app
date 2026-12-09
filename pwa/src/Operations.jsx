import { useState } from 'react';
import {
  RATES,
  loadBalances,
  loadOperations,
  parseUsdToCents,
  recordOperation,
} from './operations.js';

const TYPE_LABELS = {
  buy: 'Comprar USD',
  sell: 'Vender USD',
};

const numberFormatter = new Intl.NumberFormat('es-ES', {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatCents(cents) {
  return numberFormatter.format(cents / 100);
}

function formatUsd(cents) {
  return `USD ${formatCents(cents)}`;
}

function formatCup(cents) {
  return `CUP ${formatCents(cents)}`;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-ES');
}

export default function Operations({ onBack }) {
  const [type, setType] = useState('sell');
  const [amount, setAmount] = useState('');
  const [balances, setBalances] = useState(() => loadBalances());
  const [operations, setOperations] = useState(() => loadOperations());
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const rate = RATES[type];
  const parsedCents = parseUsdToCents(amount);
  const previewCupCents = parsedCents !== null && parsedCents > 0 ? parsedCents * rate : null;

  function handleSubmit(event) {
    event.preventDefault();

    try {
      const result = recordOperation({ type, amount });
      setBalances(result.balances);
      setOperations(result.operations);
      setAmount('');
      setError('');
      setSuccess(
        `${TYPE_LABELS[type]} registrada: ${formatUsd(result.operation.usdCents)} a ${result.operation.rate} CUP por USD (${formatCup(result.operation.cupCents)}).`,
      );
    } catch (operationError) {
      setSuccess('');
      setError(operationError.message || 'No se pudo registrar la operación.');
    }
  }

  const history = [...operations].reverse();

  return (
    <section className="card operations" aria-labelledby="operations-title">
      <div className="operations-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="operations-title">Operaciones</h1>
          <p className="hint">Compra y venta de divisas con saldos locales de ejemplo.</p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      <section className="balances" aria-label="Saldos actuales">
        <div className="balance">
          <span className="balance-label">Saldo USD</span>
          <strong className="balance-value">{formatUsd(balances.usdCents)}</strong>
        </div>
        <div className="balance">
          <span className="balance-label">Saldo CUP</span>
          <strong className="balance-value">{formatCup(balances.cupCents)}</strong>
        </div>
      </section>
      <p className="hint balances-hint">Saldos de ejemplo guardados solo en este dispositivo.</p>

      <p className="rate-note">
        <strong>Tasa de EJEMPLO, no real:</strong> compra {RATES.buy} CUP/USD · venta {RATES.sell}{' '}
        CUP/USD.
      </p>

      <form className="login-form" onSubmit={handleSubmit} noValidate>
        <div className="field">
          <label htmlFor="operation-type">Tipo de operación</label>
          <select
            id="operation-type"
            name="operation-type"
            value={type}
            aria-describedby="operation-type-hint"
            onChange={(event) => {
              setType(event.target.value);
              setError('');
              setSuccess('');
            }}
          >
            <option value="buy">Comprar USD</option>
            <option value="sell">Vender USD</option>
          </select>
          <small id="operation-type-hint">
            Comprar USD: pagas CUP · Vender USD: recibes CUP.
          </small>
        </div>

        <div className="field">
          <label htmlFor="operation-amount">Monto en USD</label>
          <input
            id="operation-amount"
            name="operation-amount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ej. 100"
            value={amount}
            aria-describedby="operation-amount-hint"
            onChange={(event) => {
              setAmount(event.target.value);
              setError('');
              setSuccess('');
            }}
          />
          <small id="operation-amount-hint">
            Máximo dos decimales. Se aplica la tasa de ejemplo de {rate} CUP por USD.
          </small>
        </div>

        {previewCupCents !== null && (
          <p className="operation-preview">
            {type === 'sell' ? 'Recibirás' : 'Pagarás'}{' '}
            <strong>{formatCup(previewCupCents)}</strong> ({formatUsd(parsedCents)} × {rate}).
          </p>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        {success && (
          <p className="form-success" role="status">
            {success}
          </p>
        )}

        <button className="btn" type="submit">
          Registrar operación
        </button>
      </form>

      <section className="operation-history" aria-labelledby="operation-history-title">
        <h2 id="operation-history-title">Historial de operaciones</h2>
        {history.length === 0 ? (
          <p className="hint">Aún no hay operaciones.</p>
        ) : (
          <ul>
            {history.map((operation) => (
              <li className="operation-item" key={operation.id}>
                <div className="operation-main">
                  <span className={`operation-type operation-type-${operation.type}`}>
                    {TYPE_LABELS[operation.type]}
                  </span>
                  <span className="operation-amount">{formatUsd(operation.usdCents)}</span>
                </div>
                <div className="operation-detail">
                  <span>{operation.rate} CUP/USD</span>
                  <span>{formatCup(operation.cupCents)}</span>
                </div>
                <time className="operation-date" dateTime={operation.createdAt}>
                  {formatDate(operation.createdAt)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
