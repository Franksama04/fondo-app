import { useState } from 'react';
import {
  buildPeriodReports,
  createArqueo,
  loadArqueos,
  loadArqueosSnapshot,
} from './arqueos.js';

const numberFormatter = new Intl.NumberFormat('es-ES', {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatCents(cents) {
  return numberFormatter.format(cents / 100);
}

function formatMoney(cents, currency) {
  return `${currency} ${formatCents(cents)}`;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-ES');
}

function describeDifference(cents, currency) {
  if (cents === 0) return `${currency} cuadra`;
  if (cents > 0) return `Sobra ${formatMoney(cents, currency)}`;
  return `Falta ${formatMoney(Math.abs(cents), currency)}`;
}

function differenceClass(cents) {
  if (cents === 0) return 'arqueo-difference arqueo-difference-zero';
  if (cents > 0) return 'arqueo-difference arqueo-difference-over';
  return 'arqueo-difference arqueo-difference-short';
}

function periodTitle(report) {
  return report.closed ? 'Periodo cerrado' : 'Periodo actual (abierto)';
}

function periodRange(report) {
  const end = formatDate(report.to);
  if (!report.from) return `Desde el inicio de los registros hasta ${end}`;
  return `Desde ${formatDate(report.from)} hasta ${end}`;
}

function ArqueoHistoryItem({ arqueo }) {
  return (
    <li className="arqueo-item">
      <div className="arqueo-item-top">
        <div>
          <strong className="arqueo-item-boss">Jefe: {arqueo.boss}</strong>
          <time className="arqueo-item-date" dateTime={arqueo.createdAt}>
            {formatDate(arqueo.createdAt)}
          </time>
        </div>
        <span className="arqueo-item-id">Arqueo</span>
      </div>

      <div className="arqueo-money-grid">
        <div className="arqueo-money">
          <span className="arqueo-money-label">Esperado USD</span>
          <strong>{formatMoney(arqueo.expectedUsdCents, 'USD')}</strong>
        </div>
        <div className="arqueo-money">
          <span className="arqueo-money-label">Contado USD</span>
          <strong>{formatMoney(arqueo.countedUsdCents, 'USD')}</strong>
        </div>
        <div className="arqueo-money">
          <span className="arqueo-money-label">Esperado CUP</span>
          <strong>{formatMoney(arqueo.expectedCupCents, 'CUP')}</strong>
        </div>
        <div className="arqueo-money">
          <span className="arqueo-money-label">Contado CUP</span>
          <strong>{formatMoney(arqueo.countedCupCents, 'CUP')}</strong>
        </div>
      </div>

      <div className="arqueo-differences">
        <span className={differenceClass(arqueo.differenceUsdCents)}>
          {describeDifference(arqueo.differenceUsdCents, 'USD')}
        </span>
        <span className={differenceClass(arqueo.differenceCupCents)}>
          {describeDifference(arqueo.differenceCupCents, 'CUP')}
        </span>
      </div>

      {arqueo.note && <p className="arqueo-note">Nota: {arqueo.note}</p>}
    </li>
  );
}

function PeriodReport({ report }) {
  const { stats } = report;

  return (
    <li className="period-card">
      <div className="period-header">
        <div>
          <strong className="period-title">{periodTitle(report)}</strong>
          <p className="period-range">{periodRange(report)}</p>
        </div>
        <span className="period-ops">{stats.operationsCount} operación(es)</span>
      </div>

      <div className="period-totals">
        <div className="period-total">
          <span className="period-total-label">Total vendido</span>
          <strong>{formatMoney(stats.totalSoldUsdCents, 'USD')}</strong>
          <span className="period-total-sub">{formatMoney(stats.totalSoldCupCents, 'CUP')}</span>
        </div>
        <div className="period-total">
          <span className="period-total-label">Total entregado</span>
          <strong>{formatMoney(stats.totalDeliveredUsdCents, 'USD')}</strong>
          <span className="period-total-sub">{formatMoney(stats.totalDeliveredCupCents, 'CUP')}</span>
        </div>
      </div>

      <div className="period-counts">
        <span>Entregadas: {stats.deliveredCount}</span>
        <span>No se pudo: {stats.failedCount}</span>
        <span>Canceladas: {stats.cancelledCount}</span>
      </div>

      <div className="period-workers">
        <h3>Por trabajador</h3>
        {stats.perWorker.length === 0 ? (
          <p className="hint">Sin órdenes cerradas en este periodo.</p>
        ) : (
          <ul>
            {stats.perWorker.map((worker) => (
              <li className="period-worker" key={worker.workerId}>
                <span className="period-worker-name">{worker.workerName}</span>
                <span className="period-worker-detail">
                  Entregadas: {worker.deliveredCount}
                  {worker.deliveredUsdCents > 0
                    ? ` · ${formatMoney(worker.deliveredUsdCents, 'USD')}`
                    : ''}
                  {worker.deliveredCupCents > 0
                    ? ` · ${formatMoney(worker.deliveredCupCents, 'CUP')}`
                    : ''}
                  {' · '}No se pudo: {worker.failedCount}
                  {' · '}Canceladas: {worker.cancelledCount}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

export default function Arqueos({ session, onBack }) {
  const [snapshot] = useState(() => loadArqueosSnapshot());
  const [arqueos, setArqueos] = useState(snapshot.arqueos);
  const [countedUsd, setCountedUsd] = useState('');
  const [countedCup, setCountedCup] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(null);

  const { balances, operations, orders, workers } = snapshot;
  const history = [...arqueos].reverse();
  const periodReports = [...buildPeriodReports({ arqueos, operations, orders, workers })].reverse();

  function handleSubmit(event) {
    event.preventDefault();

    try {
      const result = createArqueo({
        boss: session?.phone ?? '',
        countedUsd,
        countedCup,
        note,
      });

      setArqueos(loadArqueos());
      setCountedUsd('');
      setCountedCup('');
      setNote('');
      setError('');
      setSuccess(result.arqueo);
    } catch (arqueoError) {
      setSuccess(null);
      setError(arqueoError.message || 'No se pudo cerrar la caja.');
    }
  }

  return (
    <section className="card arqueos" aria-labelledby="arqueos-title">
      <div className="arqueos-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="arqueos-title">Arqueos</h1>
          <p className="hint">
            Cierre de caja cuando el jefe quiera. No es obligatorio ni bloquea el resto de la app.
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      <section className="balances" aria-label="Efectivo esperado según operaciones y órdenes">
        <div className="balance">
          <span className="balance-label">Esperado USD</span>
          <strong className="balance-value">{formatMoney(balances.usdCents, 'USD')}</strong>
        </div>
        <div className="balance">
          <span className="balance-label">Esperado CUP</span>
          <strong className="balance-value">{formatMoney(balances.cupCents, 'CUP')}</strong>
        </div>
      </section>
      <p className="hint balances-hint">
        Calculado con los saldos locales que dejan las operaciones y las órdenes entregadas.
      </p>

      <form className="login-form arqueo-form" onSubmit={handleSubmit} noValidate>
        <p className="arqueo-boss">
          Jefe de la sesión: <strong>{session?.phone ?? '—'}</strong>
        </p>

        <div className="field">
          <label htmlFor="arqueo-usd">Efectivo contado en USD</label>
          <input
            id="arqueo-usd"
            name="arqueo-usd"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ej. 985.50"
            value={countedUsd}
            aria-describedby="arqueo-usd-hint"
            onChange={(event) => {
              setCountedUsd(event.target.value);
              setError('');
              setSuccess(null);
            }}
          />
          <small id="arqueo-usd-hint">Máximo dos decimales. Se guarda en centavos enteros.</small>
        </div>

        <div className="field">
          <label htmlFor="arqueo-cup">Efectivo contado en CUP</label>
          <input
            id="arqueo-cup"
            name="arqueo-cup"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ej. 12500"
            value={countedCup}
            aria-describedby="arqueo-cup-hint"
            onChange={(event) => {
              setCountedCup(event.target.value);
              setError('');
              setSuccess(null);
            }}
          />
          <small id="arqueo-cup-hint">Máximo dos decimales. Se guarda en centavos enteros.</small>
        </div>

        <div className="field">
          <label htmlFor="arqueo-note">Nota (opcional)</label>
          <textarea
            id="arqueo-note"
            name="arqueo-note"
            rows={2}
            placeholder="Ej. Faltante revisado con el turno de la mañana"
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              setError('');
              setSuccess(null);
            }}
          />
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        {success && (
          <p className="form-success" role="status">
            Caja cerrada. {describeDifference(success.differenceUsdCents, 'USD')} ·{' '}
            {describeDifference(success.differenceCupCents, 'CUP')}. Puedes seguir operando.
          </p>
        )}

        <button className="btn" type="submit">
          Cerrar caja
        </button>
      </form>

      <section className="arqueo-history" aria-labelledby="arqueo-history-title">
        <h2 id="arqueo-history-title">Arqueos registrados</h2>
        {history.length === 0 ? (
          <p className="hint">Aún no hay cierres de caja.</p>
        ) : (
          <ul>
            {history.map((arqueo) => (
              <ArqueoHistoryItem key={arqueo.id} arqueo={arqueo} />
            ))}
          </ul>
        )}
      </section>

      <section className="period-reports" aria-labelledby="period-reports-title">
        <h2 id="period-reports-title">Reportes por periodo</h2>
        <p className="hint">
          Cada periodo va de un cierre de caja al siguiente. El último tramo sigue abierto.
        </p>
        <ul>
          {periodReports.map((report) => (
            <PeriodReport key={report.id} report={report} />
          ))}
        </ul>
      </section>
    </section>
  );
}
