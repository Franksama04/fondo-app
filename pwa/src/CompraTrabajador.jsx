import { useEffect, useState } from 'react';
import { parseMoneyToCents } from './caja.js';
import { fetchBalances, fetchMonedas } from './realData.js';
import {
  buildCompraTrabajadorPayload,
  equivalenteCupCents,
  formatOrderMoney,
  formatTasa,
  parseTasaToCents,
  submitCompraTrabajador,
  applyPendingBalanceEffects,
} from './realOrders.js';
import { getSessionScope } from './session.js';
import { loadSyncQueue } from './syncQueue.js';
import { useOnlineStatus } from './useOnline.js';

// Compra autónoma del trabajador (decisión de Miguel, 2026-12-17):
// el trabajador compra divisa por sí mismo, sin orden del jefe. Solo
// compra: pone quién le vende, moneda, monto y tasa; la app calcula
// los CUP y al confirmar se ejecuta en su caja (+moneda, -CUP), sin
// comisiones. Sin conexión queda pendiente y se envía sola al volver
// internet (cola de sincronización, idempotente por id).
export default function CompraTrabajador({ session, onBack }) {
  const online = useOnlineStatus();
  const [monedas, setMonedas] = useState([]);
  const [balances, setBalances] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [vendedor, setVendedor] = useState('');
  const [telefono, setTelefono] = useState('');
  const [direccion, setDireccion] = useState('');
  const [currency, setCurrency] = useState('');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');
  const [working, setWorking] = useState(false);

  async function reload() {
    setLoading(true);
    setLoadError('');
    try {
      const scope = getSessionScope(session);
      const [loadedMonedas, loadedBalances] = await Promise.all([
        fetchMonedas(scope),
        fetchBalances(scope),
      ]);
      const divisas = loadedMonedas.filter((m) => !m.es_base);
      setMonedas(divisas);
      setBalances(applyPendingBalanceEffects(loadedBalances, loadSyncQueue(), [], session?.userId).filter((b) => b.trabajador_id === session?.userId));
      setCurrency((current) =>
        divisas.some((m) => m.id === current)
          ? current
          : divisas.find((m) => m.codigo === 'EUR')?.id || divisas[0]?.id || '',
      );
    } catch (err) {
      setLoadError(err.message || 'No se pudieron cargar las monedas y tu caja.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedMoneda = monedas.find((m) => m.id === currency) || null;
  const saldoCup = balances.find((b) => b.moneda_codigo === 'CUP')?.saldo ?? null;
  const montoCents = parseMoneyToCents(amount);
  const tasaCents = parseTasaToCents(rate);
  const totalCup =
    montoCents && tasaCents ? equivalenteCupCents(montoCents, tasaCents) : null;
  const faltaCup = totalCup !== null && saldoCup !== null && totalCup > saldoCup;

  function clearMessages() {
    setFormError('');
    setFormSuccess('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!vendedor.trim()) {
      setFormError('Ingresa el nombre de quien te vende la moneda.');
      return;
    }
    if (!currency || !selectedMoneda) {
      setFormError('Selecciona la moneda que vas a comprar.');
      return;
    }
    if (montoCents === null) {
      setFormError('El monto debe ser mayor que 0 (máximo dos decimales).');
      return;
    }
    if (tasaCents === null) {
      setFormError('Escribe la tasa de esta compra, mayor que 0. Ej. 960.');
      return;
    }
    if (online && faltaCup) {
      setFormError(
        `No tienes CUP suficiente en tu caja: esta compra necesita ` +
          `${formatOrderMoney(totalCup, 'CUP')} y tienes ` +
          `${formatOrderMoney(saldoCup, 'CUP')}. Pide fondo al jefe.`,
      );
      return;
    }

    clearMessages();
    setWorking(true);
    const payload = buildCompraTrabajadorPayload({
      vendedor,
      telefono,
      direccion,
      monedaId: currency,
      monedaCodigo: selectedMoneda.codigo,
      montoCents,
      tasaCents,
      nota: note,
    });

    try {
      const result = await submitCompraTrabajador(payload);
      setVendedor('');
      setTelefono('');
      setDireccion('');
      setAmount('');
      setRate('');
      setNote('');
      if (result.enviado) {
        setFormSuccess(
          `Compra registrada: entraron ${formatOrderMoney(montoCents, selectedMoneda.codigo)} ` +
            `y salieron ${formatOrderMoney(payload.equivalente_cup, 'CUP')} de tu caja, ` +
            `a tasa ${formatTasa(payload.tasa)}. Sin comisiones. ` +
            'Queda en el historial de tu jefe como compra tuya.',
        );
      } else {
        setFormSuccess(
          (online
            ? 'Compra registrada: tu caja ya se actualizó en pantalla y el envío va detrás. '
            : 'Sin conexión: la compra quedó pendiente en este dispositivo y se enviará sola cuando vuelva internet. ') +
            'Sin duplicarse. Si al enviarse ya no hay CUP suficiente, ' +
            'quedará marcada con error en Sincronización y no se moverá dinero.',
        );
      }
      await reload();
    } catch (err) {
      setFormError(err.message || 'No se pudo registrar la compra.');
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="card orders" aria-labelledby="compra-title">
      <div className="orders-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="compra-title">Comprar moneda</h1>
          <p className="hint">
            Compra por tu cuenta, sin esperar una orden: escribe quién te
            vende, el monto y la tasa, y se registra en tu caja al momento.
            Sin comisiones.
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      {!online && (
        <p className="connection-note" role="status">
          Sin conexión. Puedes registrar la compra: quedará pendiente en
          este equipo y se enviará sola cuando vuelva internet.
        </p>
      )}

      {loading ? (
        <p className="hint">Cargando tu caja…</p>
      ) : loadError ? (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      ) : (
        <>
          <section className="balances" aria-label="Mi dinero">
            {balances.length === 0 ? (
              <p className="empty-state">
                Todavía no tienes saldo. Cuando tu jefe te asigne dinero,
                aparecerá aquí.
              </p>
            ) : (
              balances.map((balance) => (
                <div className="balance" key={balance.cuenta_id}>
                  <span className="balance-label">Saldo {balance.moneda_codigo}</span>
                  <strong className="balance-value">
                    {formatOrderMoney(balance.saldo, balance.moneda_codigo)}
                  </strong>
                </div>
              ))
            )}
          </section>

          <form className="login-form order-form" onSubmit={handleSubmit} noValidate>
            <h2 className="order-form-title">Nueva compra</h2>
            <div className="field">
              <label htmlFor="compra-vendedor">Nombre de quien te vende</label>
              <input
                id="compra-vendedor"
                name="compra-vendedor"
                type="text"
                autoComplete="name"
                placeholder="Ej. María Pérez"
                value={vendedor}
                onChange={(event) => {
                  setVendedor(event.target.value);
                  clearMessages();
                }}
              />
            </div>

            <div className="field-row">
              <div className="field">
                <label htmlFor="compra-moneda">Moneda</label>
                <select
                  id="compra-moneda"
                  name="compra-moneda"
                  value={currency}
                  onChange={(event) => {
                    setCurrency(event.target.value);
                    clearMessages();
                  }}
                >
                  {monedas.map((moneda) => (
                    <option key={moneda.id} value={moneda.id}>
                      {moneda.codigo} — {moneda.nombre}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="compra-monto">
                  Monto en {selectedMoneda?.codigo || 'moneda'}
                </label>
                <input
                  id="compra-monto"
                  name="compra-monto"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Ej. 500"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    clearMessages();
                  }}
                />
                <small>Máximo dos decimales.</small>
              </div>
            </div>

            <div className="field">
              <label htmlFor="compra-tasa">
                Tasa de esta compra (CUP por 1 {selectedMoneda?.codigo || 'divisa'})
              </label>
              <input
                id="compra-tasa"
                name="compra-tasa"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Ej. 960"
                value={rate}
                onChange={(event) => {
                  setRate(event.target.value);
                  clearMessages();
                }}
              />
              <small>
                {totalCup !== null
                  ? `${formatOrderMoney(montoCents, selectedMoneda?.codigo || '')} a ` +
                    `${formatTasa(tasaCents / 100)} = ${formatOrderMoney(totalCup, 'CUP')} ` +
                    'que salen de tu caja.'
                  : 'La app calcula sola los CUP que pagas.'}
              </small>
              {faltaCup && (
                <small className="form-error" role="alert">
                  Ojo: necesitas {formatOrderMoney(totalCup, 'CUP')} y tu caja
                  tiene {formatOrderMoney(saldoCup, 'CUP')}.
                </small>
              )}
            </div>

            <details className="optional-details">
              <summary>Datos opcionales (teléfono, dirección, nota)</summary>
              <p className="hint">Si es un vendedor conocido, puedes dejarlos vacíos.</p>
              <div className="field">
                <label htmlFor="compra-telefono">Teléfono de quien vende (opcional)</label>
                <input
                  id="compra-telefono"
                  name="compra-telefono"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="Teléfono de contacto"
                  value={telefono}
                  onChange={(event) => setTelefono(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="compra-direccion">Dirección (opcional)</label>
                <input
                  id="compra-direccion"
                  name="compra-direccion"
                  type="text"
                  autoComplete="street-address"
                  placeholder="Calle, número, municipio"
                  value={direccion}
                  onChange={(event) => setDireccion(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="compra-nota">Nota (opcional)</label>
                <textarea
                  id="compra-nota"
                  name="compra-nota"
                  rows={2}
                  placeholder="Detalles de la compra"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
            </details>

            {formError && (
              <p className="form-error" role="alert">
                {formError}
              </p>
            )}
            {formSuccess && (
              <p className="form-success" role="status">
                {formSuccess}
              </p>
            )}

            <button className="btn" type="submit" disabled={working || monedas.length === 0}>
              {working
                ? 'Registrando…'
                : online
                  ? 'Confirmar compra'
                  : 'Guardar pendiente (sin conexión)'}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
