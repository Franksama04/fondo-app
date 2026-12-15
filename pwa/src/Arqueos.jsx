import { useEffect, useState } from 'react';
import { buildPeriodReports, parseAmountToCents } from './arqueos.js';
import { fetchBalances, fetchMonedas } from './realData.js';
import {
  buildArqueoPayload,
  fetchRealArqueos,
  fetchRealPeriodData,
  groupArqueosByClose,
  submitRealArqueo,
} from './realArqueos.js';
import { countPendingItems, loadSyncQueue } from './syncQueue.js';
import { isOnline, useOnlineStatus } from './useOnline.js';
import { getOfflineStatus, OFFLINE_STATUS_EVENT, formatSavedAt } from './offlineCache.js';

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
          <strong className="arqueo-item-boss">Cierre de caja</strong>
          <time className="arqueo-item-date" dateTime={arqueo.createdAt}>
            {formatDate(arqueo.createdAt)}
          </time>
        </div>
        <span className="arqueo-item-id">Arqueo</span>
      </div>

      <div className="arqueo-money-grid">
        {arqueo.hasUsd && (
          <>
            <div className="arqueo-money">
              <span className="arqueo-money-label">Esperado USD</span>
              <strong>{formatMoney(arqueo.expectedUsdCents, 'USD')}</strong>
            </div>
            <div className="arqueo-money">
              <span className="arqueo-money-label">Contado USD</span>
              <strong>{formatMoney(arqueo.countedUsdCents, 'USD')}</strong>
            </div>
          </>
        )}
        {arqueo.hasCup && (
          <>
            <div className="arqueo-money">
              <span className="arqueo-money-label">Esperado CUP</span>
              <strong>{formatMoney(arqueo.expectedCupCents, 'CUP')}</strong>
            </div>
            <div className="arqueo-money">
              <span className="arqueo-money-label">Contado CUP</span>
              <strong>{formatMoney(arqueo.countedCupCents, 'CUP')}</strong>
            </div>
          </>
        )}
        {arqueo.hasEur && (
          <>
            <div className="arqueo-money">
              <span className="arqueo-money-label">Esperado EUR</span>
              <strong>{formatMoney(arqueo.expectedEurCents, 'EUR')}</strong>
            </div>
            <div className="arqueo-money">
              <span className="arqueo-money-label">Contado EUR</span>
              <strong>{formatMoney(arqueo.countedEurCents, 'EUR')}</strong>
            </div>
          </>
        )}
      </div>

      <div className="arqueo-differences">
        {arqueo.hasUsd && (
          <span className={differenceClass(arqueo.differenceUsdCents)}>
            {describeDifference(arqueo.differenceUsdCents, 'USD')}
          </span>
        )}
        {arqueo.hasCup && (
          <span className={differenceClass(arqueo.differenceCupCents)}>
            {describeDifference(arqueo.differenceCupCents, 'CUP')}
          </span>
        )}
        {arqueo.hasEur && (
          <span className={differenceClass(arqueo.differenceEurCents)}>
            {describeDifference(arqueo.differenceEurCents, 'EUR')}
          </span>
        )}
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

// Arqueos REALES (Supabase, RPC registrar_arqueo). Cierre de caja cuando el
// jefe quiera: no es diario, no es obligatorio, no bloquea nada. Compara el
// efectivo contado con el saldo del libro y guarda la diferencia en la
// base. El jefe arquea la caja central; el trabajador, solo su propia caja.
// Sin conexión, el arqueo queda pendiente y se envía solo al reconectar.
export default function Arqueos({ session, onBack }) {
  const online = useOnlineStatus();
  const isBoss = session?.role === 'jefe';

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [monedas, setMonedas] = useState([]);
  const [balances, setBalances] = useState([]);
  const [closes, setCloses] = useState([]);
  const [periodData, setPeriodData] = useState({ operations: [], orders: [], workers: [] });
  const [pendingCount, setPendingCount] = useState(() => countPendingItems(loadSyncQueue()));

  const [countedUsd, setCountedUsd] = useState('');
  const [countedCup, setCountedCup] = useState('');
  const [countedEur, setCountedEur] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [working, setWorking] = useState(false);

  const [savedAt, setSavedAt] = useState(() => getOfflineStatus().savedAt);

  async function reload() {
    setLoading(true);
    setLoadError('');
    try {
      const scope = session?.userId ? { userId: session.userId, orgId: session.orgId || '' } : undefined;
      const [loadedMonedas, loadedBalances, loadedArqueos, loadedPeriod] = await Promise.all([
        fetchMonedas(scope),
        fetchBalances(scope),
        fetchRealArqueos(scope),
        fetchRealPeriodData(session, scope),
      ]);
      setMonedas(loadedMonedas);
      setBalances(loadedBalances);
      setCloses(groupArqueosByClose(loadedArqueos));
      setPeriodData(loadedPeriod);
      setSavedAt(getOfflineStatus().savedAt);
    } catch (loadErr) {
      setLoadError(loadErr.message || 'No se pudieron cargar los arqueos.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setPendingCount(countPendingItems(loadSyncQueue()));
  }, [online, success]);

  useEffect(() => {
    function handleStatus() {
      setSavedAt(getOfflineStatus().savedAt);
      if (navigator.onLine) reload();
    }
    window.addEventListener(OFFLINE_STATUS_EVENT, handleStatus);
    window.addEventListener('online', handleStatus);
    return () => {
      window.removeEventListener(OFFLINE_STATUS_EVENT, handleStatus);
      window.removeEventListener('online', handleStatus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const myBalances = balances.filter((b) => {
    if (isBoss) return b.tipo === 'central';
    return b.trabajador_id === session?.userId;
  });
  const expectedByCode = new Map(myBalances.map((b) => [b.moneda_codigo, b.saldo]));
  const monedaByCode = new Map(monedas.map((m) => [m.codigo, m]));

  // Arqueos pendientes locales (cola) para que se vean sin conexión.
  const pendingArqueoItems = loadSyncQueue().filter((it) => it.status === 'pendiente' && it.type === 'arqueo');
  const pendingCloseGroups = (() => {
    const byTime = new Map();
    for (const item of pendingArqueoItems) {
      const row = item.data || {};
      const key = row.ocurrio_en || item.createdAt;
      if (!byTime.has(key)) {
        byTime.set(key, {
          id: `pendiente-${key}`,
          createdAt: key,
          note: row.nota || 'Arqueo pendiente de enviar',
          hasUsd: false, hasCup: false, hasEur: false,
          expectedUsdCents: 0, expectedCupCents: 0, expectedEurCents: 0,
          countedUsdCents: 0, countedCupCents: 0, countedEurCents: 0,
          differenceUsdCents: 0, differenceCupCents: 0, differenceEurCents: 0,
          pending: true,
        });
      }
      // sin código de moneda en payload antiguo no podemos ubicar columna; se muestra como pendiente.
      const g = byTime.get(key);
      g.pending = true;
    }
    return [...byTime.values()];
  })();
  const visibleCloses = (() => {
    const existingTimes = new Set(closes.map((c) => c.createdAt));
    const merged = [...closes];
    for (const pg of pendingCloseGroups) {
      if (!existingTimes.has(pg.createdAt)) merged.unshift(pg);
    }
    return merged.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  })();

  const periodReports = buildPeriodReports({
    arqueos: visibleCloses.map((c) => ({ id: c.id, createdAt: c.createdAt })),
    operations: periodData.operations,
    orders: periodData.orders,
    workers: periodData.workers,
  });

  async function handleSubmit(event) {
    event.preventDefault();

    // Solo se arquean las monedas con un monto escrito; vacío = no se toca.
    const entries = [];
    for (const [code, raw] of [
      ['USD', countedUsd],
      ['CUP', countedCup],
      ['EUR', countedEur],
    ]) {
      if (String(raw || '').trim() === '') continue;
      const cents = parseAmountToCents(raw);
      if (cents === null) {
        setError(`El efectivo contado en ${code} debe ser un monto válido (máximo dos decimales).`);
        return;
      }
      const moneda = monedaByCode.get(code);
      if (!moneda) {
        setError(`No existe la moneda ${code} en tu fondo.`);
        return;
      }
      entries.push({ code, moneda, cents });
    }

    if (entries.length === 0) {
      setError('Escribe al menos el efectivo contado en una moneda.');
      return;
    }

    setError('');
    setSuccess('');
    setWorking(true);

    // Un solo momento de cierre para todas las monedas del formulario.
    const ocurrioEn = new Date().toISOString();
    const results = [];
    let anyPending = false;

    try {
      for (const entry of entries) {
        const payload = buildArqueoPayload({
          trabajadorId: isBoss ? null : session?.userId,
          monedaId: entry.moneda.id,
          monedaCodigo: entry.code,
          contadoCents: entry.cents,
          nota: note,
        });
        payload.ocurrio_en = ocurrioEn;
        const result = await submitRealArqueo(payload);
        if (!result.enviado) anyPending = true;
        results.push({ ...entry, resultado: result.resultado || null });
      }

      if (anyPending) {
        setSuccess(
          'Sin conexión: el arqueo quedó pendiente en este dispositivo y se enviará solo cuando vuelva internet.',
        );
      } else {
        const parts = results.map((r) => {
          const diff = r.resultado?.diferencia;
          const expected = expectedByCode.get(r.code) ?? 0;
          const diffText =
            typeof diff === 'number' ? describeDifference(diff, r.code) : 'sin diferencia calculada';
          return `${r.code}: esperado ${formatMoney(expected, r.code)}, contado ${formatMoney(r.cents, r.code)} (${diffText})`;
        });
        setSuccess(`Caja cerrada. ${parts.join(' · ')}. Puedes seguir operando.`);
      }

      setCountedUsd('');
      setCountedCup('');
      setCountedEur('');
      setNote('');
      setPendingCount(countPendingItems(loadSyncQueue()));
      await reload();
    } catch (submitError) {
      setSuccess('');
      setError(submitError.message || 'No se pudo cerrar la caja.');
    } finally {
      setWorking(false);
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
            {isBoss ? ' Se arquea la caja central.' : ' Se arquea tu propia caja.'}
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      {!online && (
        <p className="connection-note" role="status">
          Sin conexión. Mostrando los datos de la última vez que hubo conexión
          {formatSavedAt(savedAt) ? ` (${formatSavedAt(savedAt)})` : ''}. Lo que hagas
          se guardará en este equipo y se enviará al volver la conexión.
        </p>
      )}
      {pendingCount > 0 && (
        <p className="hint" role="status">
          Tienes {pendingCount} cambio(s) pendiente(s) de enviar. Se enviarán solos al volver la conexión.
        </p>
      )}

      {loading ? (
        <p className="hint">Cargando arqueos…</p>
      ) : loadError ? (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      ) : (
        <>
          <section className="balances" aria-label="Efectivo esperado según el libro">
            {myBalances.length === 0 ? (
              <p className="hint">No hay saldos visibles todavía.</p>
            ) : (
              myBalances.map((balance) => (
                <div className="balance" key={balance.cuenta_id}>
                  <span className="balance-label">Esperado {balance.moneda_codigo}</span>
                  <strong className="balance-value">
                    {formatMoney(balance.saldo, balance.moneda_codigo)}
                  </strong>
                </div>
              ))
            )}
          </section>
          <p className="hint balances-hint">
            Saldos reales de Supabase. El arqueo compara lo contado con estos saldos.
          </p>

          <form className="login-form arqueo-form" onSubmit={handleSubmit} noValidate>
            <p className="arqueo-boss">
              {isBoss ? 'Jefe: ' : 'Trabajador: '}
              <strong>{session?.nombre || session?.email || session?.phone || '—'}</strong>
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
                  setSuccess('');
                }}
              />
              <small id="arqueo-usd-hint">Vacío = no se arquea USD. Máximo dos decimales.</small>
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
                  setSuccess('');
                }}
              />
              <small id="arqueo-cup-hint">Vacío = no se arquea CUP. Máximo dos decimales.</small>
            </div>

            <div className="field">
              <label htmlFor="arqueo-eur">Efectivo contado en EUR</label>
              <input
                id="arqueo-eur"
                name="arqueo-eur"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Ej. 120"
                value={countedEur}
                aria-describedby="arqueo-eur-hint"
                onChange={(event) => {
                  setCountedEur(event.target.value);
                  setError('');
                  setSuccess('');
                }}
              />
              <small id="arqueo-eur-hint">Vacío = no se arquea EUR. Máximo dos decimales.</small>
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
                  setSuccess('');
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
                {success}
              </p>
            )}

            <button className="btn" type="submit" disabled={working}>
              {working ? 'Guardando…' : isOnline() ? 'Cerrar caja' : 'Guardar pendiente (sin conexión)'}
            </button>
          </form>

          <section className="arqueo-history" aria-labelledby="arqueo-history-title">
            <h2 id="arqueo-history-title">Arqueos registrados</h2>
            {visibleCloses.length === 0 ? (
              <p className="hint">Aún no hay cierres de caja.</p>
            ) : (
              <ul>
                {visibleCloses.map((arqueo) => (
                  <ArqueoHistoryItem key={arqueo.id} arqueo={arqueo} />
                ))}
              </ul>
            )}
          </section>

          <section className="period-reports" aria-labelledby="period-reports-title">
            <h2 id="period-reports-title">Reportes por periodo</h2>
            <p className="hint">
              Cada periodo va de un cierre de caja al siguiente. El último tramo sigue abierto.
              Datos reales de operaciones y órdenes.
            </p>
            <ul>
              {periodReports.map((report) => (
                <PeriodReport key={report.id} report={report} />
              ))}
            </ul>
          </section>
        </>
      )}
    </section>
  );
}
