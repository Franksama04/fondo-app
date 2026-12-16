import { useEffect, useState } from 'react';
import { fetchActiveRates, fetchBalances, fetchMonedas } from './realData.js';
import { parseMoneyToCents } from './caja.js';
import { submitRealOperation } from './realOperations.js';
import { countPendingItems, loadSyncQueue } from './syncQueue.js';
import { isOnline, useOnlineStatus } from './useOnline.js';
import { getOfflineStatus, OFFLINE_STATUS_EVENT, formatSavedAt } from './offlineCache.js';

const TYPE_LABELS = {
  venta_divisa: 'Vender divisa',
  compra_divisa: 'Comprar divisa',
};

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

// Operaciones REALES (Supabase), no de ejemplo. Con conexión se envían por
// RPC; sin conexión quedan pendientes en el dispositivo y se envían solas
// cuando vuelve internet. La tasa es la vigente que definió el jefe.
export default function Operations({ session, onBack }) {
  const online = useOnlineStatus();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [monedas, setMonedas] = useState([]);
  const [rates, setRates] = useState([]);
  const [balances, setBalances] = useState([]);
  const [pendingCount, setPendingCount] = useState(() => countPendingItems(loadSyncQueue()));
  const [savedAt, setSavedAt] = useState(() => getOfflineStatus().savedAt);

  const [monedaId, setMonedaId] = useState('');
  const [type, setType] = useState('venta_divisa');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [working, setWorking] = useState(false);

  async function reload() {
    setLoading(true);
    setLoadError('');
    try {
      const scope = session?.userId ? { userId: session.userId, orgId: session.orgId || '' } : undefined;
      const [loadedMonedas, loadedRates, loadedBalances] = await Promise.all([
        fetchMonedas(scope),
        fetchActiveRates(scope),
        fetchBalances(scope),
      ]);
      setMonedas(loadedMonedas);
      setRates(loadedRates);
      setBalances(loadedBalances);
      setSavedAt(getOfflineStatus().savedAt);
      const operables = loadedMonedas.filter((m) => !m.es_base);
      setMonedaId((current) => current || operables[0]?.id || '');
    } catch (loadErr) {
      setLoadError(loadErr.message || 'No se pudieron cargar monedas y tasas.');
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
      // No recargar aquí: leer/guardar en caché emite este evento y se
      // crearía un bucle de recargas que satura el teléfono.
    }
    function handleOnline() {
      setSavedAt(getOfflineStatus().savedAt);
      reload();
    }
    window.addEventListener(OFFLINE_STATUS_EVENT, handleStatus);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener(OFFLINE_STATUS_EVENT, handleStatus);
      window.removeEventListener('online', handleOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rateByMoneda = new Map(rates.map((r) => [r.moneda_id, r]));
  const selectedRate = rateByMoneda.get(monedaId) || null;
  const selectedMoneda = monedas.find((m) => m.id === monedaId) || null;
  const rateValue =
    selectedRate !== null
      ? type === 'venta_divisa'
        ? Number(selectedRate.tasa_venta)
        : Number(selectedRate.tasa_compra)
      : null;
  const parsedCents = parseMoneyToCents(amount);
  const previewCupCents =
    parsedCents !== null && rateValue !== null && Number.isFinite(rateValue)
      ? Math.round((parsedCents / 100) * rateValue * 100)
      : null;

  async function handleSubmit(event) {
    event.preventDefault();

    if (!monedaId) {
      setError('Elige una moneda (USD o EUR).');
      return;
    }
    if (!selectedRate || !Number.isFinite(rateValue)) {
      setError(
        'No hay tasa vigente para esa moneda. El jefe debe definir la tasa en "Asignaciones y tasas" primero.',
      );
      return;
    }
    if (parsedCents === null) {
      setError('El monto debe ser mayor que 0, con dos decimales como máximo.');
      return;
    }

    setError('');
    setSuccess('');
    setWorking(true);

    try {
      const result = await submitRealOperation({
        tipo: type,
        monedaId,
        montoCents: parsedCents,
        tasaId: selectedRate.id,
        nota: note,
        // Las operaciones son del trabajador, en su propia caja.
        trabajadorId: session.userId,
      });

      setAmount('');
      setNote('');

      if (result.enviado) {
        const totalCup = result.resultado?.total_cup;
        // CORRECCIÓN noche 2026-12-10: la RPC puede devolver estado
        // 'revisar' (tasa desactualizada, tasa no vigente u hora dudosa) y
        // en ese caso el dinero SÍ se movió. Antes la pantalla decía
        // "registrada" como si todo estuviera bien y nadie se enteraba.
        if (result.resultado?.estado === 'revisar') {
          const motivo = String(result.resultado?.motivo_revision || '');
          const motivoTexto = motivo.includes('TASA_DESACTUALIZADA')
            ? 'la tasa cambió mientras hacías la operación'
            : motivo.includes('TASA_NO_VIGENTE')
              ? 'la tasa ya no es vigente'
              : motivo.includes('HORA_DUDOSA')
                ? 'la fecha/hora de la operación es dudosa'
                : motivo || 'revisión';
          setSuccess(
            `Operación registrada EN REVISIÓN (${motivoTexto}). El dinero sí se movió: revísala con el jefe antes de seguir. ${TYPE_LABELS[type]}: ${formatMoney(parsedCents, selectedMoneda.codigo)} a ${rateValue} CUP` +
              (typeof totalCup === 'number' ? ` (${formatMoney(totalCup, 'CUP')}).` : '.'),
          );
        } else {
          setSuccess(
            `${TYPE_LABELS[type]} registrada: ${formatMoney(parsedCents, selectedMoneda.codigo)} a ${rateValue} CUP` +
              (typeof totalCup === 'number' ? ` (${formatMoney(totalCup, 'CUP')}).` : '.'),
          );
        }
        await reload();
      } else {
        setSuccess(
          `Sin conexión: la operación quedó pendiente en este dispositivo y se enviará sola cuando vuelva internet. ${TYPE_LABELS[type]}: ${formatMoney(parsedCents, selectedMoneda.codigo)} a ${rateValue} CUP.`,
        );
        setPendingCount(countPendingItems(loadSyncQueue()));
      }
    } catch (submitError) {
      setSuccess('');
      setError(submitError.message || 'No se pudo registrar la operación.');
    } finally {
      setWorking(false);
    }
  }

  const myBalances = balances.filter((b) => b.trabajador_id === session?.userId);

  // El jefe no hace operaciones: asigna y desasigna dinero, pone las
  // tasas y manda las órdenes. Las operaciones son del trabajador.
  if (session?.role === 'jefe') {
    return (
      <section className="card operations" aria-labelledby="operations-title">
        <p className="brand">FONDO</p>
        <h1 id="operations-title">Operaciones</h1>
        <p className="hint">
          Las operaciones de compra y venta las hace cada trabajador en su
          caja. Como jefe, asigna y desasigna dinero y pon las tasas en
          «Asignaciones y tasas», y manda las órdenes desde «Órdenes».
        </p>
        <button className="btn btn-secondary" type="button" onClick={onBack}>
          Volver
        </button>
      </section>
    );
  }

  return (
    <section className="card operations" aria-labelledby="operations-title">
      <div className="operations-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="operations-title">Operaciones</h1>
          <p className="hint">
            Compra y venta de divisas con saldos reales. Sin comisiones.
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
      {online && savedAt && (
        <p className="hint" role="status">
          Datos guardados en este equipo. Última actualización: {formatSavedAt(savedAt)}.
        </p>
      )}

      {loading ? (
        <p className="hint">Cargando monedas y tasas…</p>
      ) : loadError ? (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      ) : (
        <>
          <section className="balances" aria-label="Saldos actuales">
            {myBalances.length === 0 ? (
              <p className="hint">No hay saldos visibles todavía.</p>
            ) : (
              myBalances.map((balance) => (
                <div className="balance" key={balance.cuenta_id}>
                  <span className="balance-label">Saldo {balance.moneda_codigo}</span>
                  <strong className="balance-value">
                    {formatMoney(balance.saldo, balance.moneda_codigo)}
                  </strong>
                </div>
              ))
            )}
          </section>

          <p className="rate-note">
            {selectedRate
              ? `Tasa vigente ${selectedMoneda?.codigo || ''}: compra ${selectedRate.tasa_compra} CUP · venta ${selectedRate.tasa_venta} CUP.`
              : 'No hay tasa vigente para la moneda elegida.'}
          </p>

          <form className="login-form" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label htmlFor="operation-moneda">Moneda</label>
              <select
                id="operation-moneda"
                value={monedaId}
                onChange={(event) => {
                  setMonedaId(event.target.value);
                  setError('');
                }}
              >
                {monedas
                  .filter((m) => !m.es_base)
                  .map((moneda) => (
                    <option key={moneda.id} value={moneda.id}>
                      {moneda.codigo} — {moneda.nombre}
                    </option>
                  ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="operation-type">Tipo de operación</label>
              <select
                id="operation-type"
                value={type}
                onChange={(event) => {
                  setType(event.target.value);
                  setError('');
                  setSuccess('');
                }}
              >
                <option value="venta_divisa">Vender divisa (recibes CUP)</option>
                <option value="compra_divisa">Comprar divisa (pagas CUP)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="operation-amount">Monto en {selectedMoneda?.codigo || 'divisa'}</label>
              <input
                id="operation-amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Ej. 100"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value);
                  setError('');
                }}
              />
              <small>Máximo dos decimales. Se aplica la tasa vigente.</small>
            </div>

            <div className="field">
              <label htmlFor="operation-note">Nota (opcional)</label>
              <input
                id="operation-note"
                type="text"
                autoComplete="off"
                placeholder="Ej. Cliente de la mañana"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>

            {previewCupCents !== null && (
              <p className="operation-preview">
                {type === 'venta_divisa' ? 'Recibirás' : 'Pagarás'}{' '}
                <strong>{formatMoney(previewCupCents, 'CUP')}</strong> (
                {formatMoney(parsedCents, selectedMoneda.codigo)} × {rateValue}).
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

            <button className="btn" type="submit" disabled={working}>
              {working
                ? 'Registrando…'
                : isOnline()
                  ? 'Registrar operación'
                  : 'Guardar pendiente (sin conexión)'}
            </button>
          </form>

          <p className="hint">
            Última sincronización: {formatDate(new Date().toISOString())}. Las
            operaciones pendientes se guardan con su propio id, así que al
            reenviarlas no se duplican.
          </p>
        </>
      )}
    </section>
  );
}
