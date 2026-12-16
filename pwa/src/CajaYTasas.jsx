import { useEffect, useState } from 'react';
import { fetchActiveRates, fetchBalances, fetchMonedas } from './realData.js';
import {
  asignarDineroTrabajador,
  cargarTrabajadoresCaja,
  definirTasa,
  desasignarDineroTrabajador,
  parseMoneyToCents,
} from './caja.js';
import { getOfflineStatus, OFFLINE_STATUS_EVENT } from './offlineCache.js';
import { useOnlineStatus } from './useOnline.js';

const moneyFormatter = new Intl.NumberFormat('es-ES', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatCents(cents) {
  const value = typeof cents === 'number' ? cents : Number(cents);
  if (!Number.isFinite(value)) return '—';
  return moneyFormatter.format(value / 100);
}

// Agrupa las cajas por trabajador para ver su dinero de un vistazo.
function groupBalances(balances) {
  const byWorker = new Map();
  for (const balance of balances) {
    const nombre = balance.nombre || 'Trabajador';
    if (!byWorker.has(nombre)) byWorker.set(nombre, { nombre, saldos: [] });
    byWorker.get(nombre).saldos.push(balance);
  }
  return [...byWorker.values()];
}

// Solo jefe. No hay caja central ni operaciones del jefe: aquí asigna
// dinero directo a la caja de cada trabajador, lo recoge desasignando
// (el cierre manual) y pone las tasas. Asignar, desasignar y cambiar
// tasas se confirman con conexión en el momento.
export default function CajaYTasas({ onBack, focus }) {
  const online = useOnlineStatus();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [monedas, setMonedas] = useState([]);
  const [balances, setBalances] = useState([]);
  const [rates, setRates] = useState([]);
  const [savedAt, setSavedAt] = useState(() => getOfflineStatus().savedAt);
  const [trabajadores, setTrabajadores] = useState([]);

  const [rateMoneda, setRateMoneda] = useState('');
  const [rateCompra, setRateCompra] = useState('');
  const [rateVenta, setRateVenta] = useState('');
  const [rateError, setRateError] = useState('');
  const [rateSuccess, setRateSuccess] = useState('');
  const [rateWorking, setRateWorking] = useState(false);

  async function reload() {
    setLoading(true);
    setLoadError('');
    try {
      const [loadedMonedas, loadedBalances, loadedRates, loadedTrabajadores] =
        await Promise.all([
          fetchMonedas(),
          fetchBalances(),
          fetchActiveRates(),
          cargarTrabajadoresCaja(),
        ]);
      setMonedas(loadedMonedas);
      setBalances(loadedBalances);
      setRates(loadedRates);
      setTrabajadores(loadedTrabajadores);
      setSavedAt(getOfflineStatus().savedAt);
      if (loadedMonedas.length > 0) {
        const noBase = loadedMonedas.filter((m) => !m.es_base);
        setRateMoneda((current) => current || noBase[0]?.id || '');
      }
    } catch (error) {
      setLoadError(error.message || 'No se pudieron cargar las asignaciones y las tasas.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function handleStatus() {
      setSavedAt(getOfflineStatus().savedAt);
      // No recargar aquí: guardar en caché emite este evento y se crearía un bucle.
    }
    window.addEventListener(OFFLINE_STATUS_EVENT, handleStatus);
    function handleOnline() {
      setSavedAt(getOfflineStatus().savedAt);
      reload();
    }
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener(OFFLINE_STATUS_EVENT, handleStatus);
      window.removeEventListener('online', handleOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleRate(event) {
    event.preventDefault();
    if (!navigator.onLine) {
      setRateError('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
      return;
    }
    if (!rateMoneda) {
      setRateError('Elige una moneda (USD o EUR).');
      return;
    }
    setRateError('');
    setRateSuccess('');
    setRateWorking(true);
    try {
      await definirTasa({ monedaId: rateMoneda, compra: rateCompra, venta: rateVenta });
      setRateSuccess('Tasa nueva guardada. La anterior quedó cerrada.');
      setRateCompra('');
      setRateVenta('');
      await reload();
    } catch (error) {
      setRateError(error.message || 'No se pudo cambiar la tasa.');
    } finally {
      setRateWorking(false);
    }
  }

  useEffect(() => {
    if (loading || !focus) return undefined;
    const timer = setTimeout(() => {
      document
        .getElementById(`seccion-${focus}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return () => clearTimeout(timer);
  }, [loading, focus]);

  const rateByMoneda = new Map(rates.map((r) => [r.moneda_id, r]));
  const workerBalances = balances.filter((b) => b.tipo === 'trabajador');

  return (
    <section className="card" aria-labelledby="asignaciones-title">
      <div className="operations-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="asignaciones-title">Asignaciones y tasas</h1>
          <p className="hint">
            Solo el jefe. Asigna dinero a cada trabajador, recógelo
            desasignando cuando cierres con él, y pon las tasas. Estas
            acciones se confirman con conexión en el momento.
          </p>
          {!online && (
            <p className="hint">
              Ahora mismo no hay conexión: puedes ver los datos guardados y
              asignar, desasignar o cambiar tasas cuando vuelva internet.
            </p>
          )}
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      {loading ? (
        <p className="hint">Cargando asignaciones y tasas…</p>
      ) : loadError ? (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      ) : (
        <>
          <section className="real-block panel-section" aria-labelledby="saldos-trabajadores-title">
            <h2 id="saldos-trabajadores-title">Saldos de los trabajadores</h2>
            {workerBalances.length === 0 ? (
              <p className="hint">
                Todavía no hay saldos de trabajadores. Cuando añadas un
                trabajador y le asignes dinero, su caja aparecerá aquí.
              </p>
            ) : (
              <ul className="worker-cards">
                {groupBalances(workerBalances).map((worker) => (
                  <li className="worker-card" key={worker.nombre}>
                    <span className="worker-card-name">{worker.nombre}</span>
                    <span className="worker-card-balances">
                      {worker.saldos.map((balance) => (
                        <span className="balance-chip" key={balance.cuenta_id}>
                          <span className="balance-chip-code">{balance.moneda_codigo}</span>
                          <strong>{formatCents(balance.saldo)}</strong>
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <MoverDineroSection
            modo="asignar"
            trabajadores={trabajadores}
            monedas={monedas}
            online={online}
            onDone={reload}
          />
          <MoverDineroSection
            modo="desasignar"
            trabajadores={trabajadores}
            monedas={monedas}
            online={online}
            onDone={reload}
          />

          <section className="real-block panel-section" id="seccion-tasas" aria-labelledby="tasas-title">
            <h2 id="tasas-title">Cambiar tasa</h2>
            <p className="hint">
              La tasa nueva cierra la anterior. La moneda base (CUP) no lleva tasa.
            </p>
            <form className="login-form" onSubmit={handleRate} noValidate>
              <div className="field">
                <label htmlFor="rate-moneda">Moneda</label>
                <select
                  id="rate-moneda"
                  value={rateMoneda}
                  onChange={(event) => {
                    setRateMoneda(event.target.value);
                    const current = rateByMoneda.get(event.target.value);
                    setRateCompra(current ? String(current.tasa_compra) : '');
                    setRateVenta(current ? String(current.tasa_venta) : '');
                    setRateError('');
                  }}
                >
                  {monedas
                    .filter((m) => !m.es_base)
                    .map((moneda) => (
                      <option key={moneda.id} value={moneda.id}>
                        {moneda.codigo} — {moneda.nombre}
                        {rateByMoneda.get(moneda.id)
                          ? ` (ahora ${rateByMoneda.get(moneda.id).tasa_compra}/${rateByMoneda.get(moneda.id).tasa_venta})`
                          : ' (sin tasa todavía)'}
                      </option>
                    ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="rate-compra">Compra (CUP por unidad)</label>
                <input
                  id="rate-compra"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Ej. 950"
                  value={rateCompra}
                  onChange={(event) => {
                    setRateCompra(event.target.value);
                    setRateError('');
                  }}
                />
              </div>

              <div className="field">
                <label htmlFor="rate-venta">Venta (CUP por unidad)</label>
                <input
                  id="rate-venta"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Ej. 980"
                  value={rateVenta}
                  onChange={(event) => {
                    setRateVenta(event.target.value);
                    setRateError('');
                  }}
                />
              </div>

              {rateError && (
                <p className="form-error" role="alert">
                  {rateError}
                </p>
              )}
              {rateSuccess && (
                <p className="form-success" role="status">
                  {rateSuccess}
                </p>
              )}

              <button className="btn" type="submit" disabled={rateWorking}>
                {rateWorking ? 'Guardando…' : 'Guardar tasa nueva'}
              </button>
            </form>
          </section>
        </>
      )}
    </section>
  );
}

// Asignar (poner dinero en la caja del trabajador) y desasignar
// (recogerlo, el cierre manual) comparten formulario.
function MoverDineroSection({ modo, trabajadores, monedas, online, onDone }) {
  const esAsignar = modo === 'asignar';
  const [trabajadorId, setTrabajadorId] = useState('');
  const [monedaId, setMonedaId] = useState('');
  const [monto, setMonto] = useState('');
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!trabajadorId && trabajadores.length > 0) setTrabajadorId(trabajadores[0].id);
  }, [trabajadores, trabajadorId]);
  useEffect(() => {
    if (!monedaId && monedas.length > 0) setMonedaId(monedas[0].id);
  }, [monedas, monedaId]);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setSuccess('');
    if (!navigator.onLine) {
      setError(
        esAsignar
          ? 'Para asignar dinero hace falta conexión en el momento. Cuando vuelva, inténtalo de nuevo; el resto de la app sigue disponible con los datos guardados.'
          : 'Para desasignar dinero hace falta conexión en el momento. Cuando vuelva, inténtalo de nuevo; el resto de la app sigue disponible con los datos guardados.',
      );
      return;
    }
    if (!trabajadorId) {
      setError('Elige un trabajador.');
      return;
    }
    if (!monedaId) {
      setError('Elige una moneda.');
      return;
    }
    const cents = parseMoneyToCents(monto);
    if (cents === null || cents <= 0) {
      setError('Escribe un monto mayor que cero, por ejemplo 100 o 100.50.');
      return;
    }
    const trabajador = trabajadores.find((item) => item.id === trabajadorId);
    const moneda = monedas.find((item) => item.id === monedaId);
    setWorking(true);
    try {
      const args = { trabajadorId, monedaId, montoCents: cents, nota };
      if (esAsignar) {
        await asignarDineroTrabajador(args);
      } else {
        await desasignarDineroTrabajador(args);
      }
      setMonto('');
      setNota('');
      await onDone();
      setSuccess(
        esAsignar
          ? `Listo: asignaste ${formatCents(cents)} ${moneda?.codigo || ''} a ${trabajador?.nombre || 'el trabajador'}. Los saldos ya están actualizados.`
          : `Listo: desasignaste ${formatCents(cents)} ${moneda?.codigo || ''} de ${trabajador?.nombre || 'el trabajador'}. Los saldos ya están actualizados.`,
      );
    } catch (submitError) {
      setError(submitError.message || 'No se pudo completar la acción.');
    } finally {
      setWorking(false);
    }
  }

  const idBase = esAsignar ? 'assign' : 'unassign';
  return (
    <section
      className={esAsignar ? 'real-block panel-section panel-assign' : 'real-block panel-section panel-unassign'}
      id={esAsignar ? 'seccion-asignar' : 'seccion-desasignar'}
      aria-labelledby={`${idBase}-dinero`}
    >
      <h2 id={`${idBase}-dinero`}>
        {esAsignar ? 'Asignar dinero a un trabajador' : 'Desasignar dinero de un trabajador'}
      </h2>
      <p className="hint">
        {esAsignar
          ? 'El dinero entra directo en la caja del trabajador, en la moneda que elijas.'
          : 'Recoges dinero de la caja del trabajador: así haces el cierre con él, manualmente. No puedes desasignar más de lo que tiene en esa moneda.'}
      </p>
      {!online && <p className="hint">Ahora mismo no hay conexión.</p>}
      {trabajadores.length === 0 ? (
        <p className="hint">
          Todavía no hay trabajadores en tu fondo. Cuando añadas uno, podrás{' '}
          {esAsignar ? 'asignarle' : 'desasignarle'} dinero desde aquí.
        </p>
      ) : (
        <form className="login-form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor={`${idBase}-trabajador`}>Trabajador</label>
            <select
              id={`${idBase}-trabajador`}
              value={trabajadorId}
              onChange={(event) => setTrabajadorId(event.target.value)}
            >
              {trabajadores.map((trabajador) => (
                <option key={trabajador.id} value={trabajador.id}>
                  {trabajador.nombre}
                </option>
              ))}
            </select>
          </div>
          <div className="field-row">
          <div className="field">
            <label htmlFor={`${idBase}-moneda`}>Moneda</label>
            <select
              id={`${idBase}-moneda`}
              value={monedaId}
              onChange={(event) => setMonedaId(event.target.value)}
            >
              {monedas.map((moneda) => (
                <option key={moneda.id} value={moneda.id}>
                  {moneda.codigo}
                  {moneda.nombre ? ' — ' + moneda.nombre : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${idBase}-monto`}>Monto</label>
            <input
              id={`${idBase}-monto`}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={monto}
              onChange={(event) => setMonto(event.target.value)}
            />
          </div>
          </div>
          <div className="field">
            <label htmlFor={`${idBase}-nota`}>Nota (opcional)</label>
            <input
              id={`${idBase}-nota`}
              type="text"
              autoComplete="off"
              placeholder={
                esAsignar ? 'Ej. Para el fondo de esta semana' : 'Ej. Cierre de la semana'
              }
              value={nota}
              onChange={(event) => setNota(event.target.value)}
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
          <button
            className="btn"
            type="submit"
            disabled={working || !trabajadorId || !monedaId}
          >
            {working
              ? esAsignar
                ? 'Asignando…'
                : 'Desasignando…'
              : esAsignar
                ? 'Asignar'
                : 'Desasignar'}
          </button>
        </form>
      )}
    </section>
  );
}
