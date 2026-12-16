import { useEffect, useState } from 'react';
import { fetchActiveRates, fetchBalances, fetchMonedas } from './realData.js';
import { asignarDineroTrabajador, cargarTrabajadoresCaja, definirTasa, parseMoneyToCents, registrarAporte, registrarRetiro } from './caja.js';
import { getOfflineStatus, OFFLINE_STATUS_EVENT, formatSavedAt, isNetworkError } from './offlineCache.js';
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

// Solo jefe. Poner/sacar dinero de la caja central y cambiar tasas, todo
// contra Supabase. Los saldos no se escriben a mano: cada aporte/retiro es
// un movimiento en el libro, y cada cambio de tasa cierra la anterior.
export default function CajaYTasas({ onBack }) {
  const online = useOnlineStatus();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [monedas, setMonedas] = useState([]);
  const [balances, setBalances] = useState([]);
  const [rates, setRates] = useState([]);
  const [savedAt, setSavedAt] = useState(() => getOfflineStatus().savedAt);

  const [moveMoneda, setMoveMoneda] = useState('');
  const [moveTipo, setMoveTipo] = useState('aporte');
  const [moveMonto, setMoveMonto] = useState('');
  const [moveNota, setMoveNota] = useState('');
  const [moveError, setMoveError] = useState('');
  const [moveSuccess, setMoveSuccess] = useState('');
  const [moveWorking, setMoveWorking] = useState(false);

  const [rateMoneda, setRateMoneda] = useState('');
  const [rateCompra, setRateCompra] = useState('');
  const [rateVenta, setRateVenta] = useState('');
  const [rateError, setRateError] = useState('');
  const [rateSuccess, setRateSuccess] = useState('');
  const [rateWorking, setRateWorking] = useState(false);

  const [trabajadores, setTrabajadores] = useState([]);
  const [assignTrabajador, setAssignTrabajador] = useState('');
  const [assignMoneda, setAssignMoneda] = useState('');
  const [assignMonto, setAssignMonto] = useState('');
  const [assignNota, setAssignNota] = useState('');
  const [assignError, setAssignError] = useState('');
  const [assignSuccess, setAssignSuccess] = useState('');
  const [assignWorking, setAssignWorking] = useState(false);

  async function reload() {
    setLoading(true);
    setLoadError('');
    try {
      const [loadedMonedas, loadedBalances, loadedRates, loadedTrabajadores] = await Promise.all([
        fetchMonedas(),
        fetchBalances(),
        fetchActiveRates(),
        cargarTrabajadoresCaja(),
      ]);
      setMonedas(loadedMonedas);
      setBalances(loadedBalances);
      setRates(loadedRates);
      setTrabajadores(loadedTrabajadores);
      if (loadedTrabajadores.length > 0) {
        setAssignTrabajador((current) => current || loadedTrabajadores[0].id);
      }
      setSavedAt(getOfflineStatus().savedAt);
      if (loadedMonedas.length > 0) {
        setMoveMoneda((current) => current || loadedMonedas[0].id);
        setAssignMoneda((current) => current || loadedMonedas[0].id);
        const noBase = loadedMonedas.filter((m) => !m.es_base);
        setRateMoneda((current) => current || noBase[0]?.id || '');
      }
    } catch (error) {
      setLoadError(error.message || 'No se pudieron cargar la caja y las tasas.');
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
    function handleOnline() { setSavedAt(getOfflineStatus().savedAt); reload(); } window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener(OFFLINE_STATUS_EVENT, handleStatus);
      window.removeEventListener('online', handleOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleMove(event) {
    event.preventDefault();
    if (!navigator.onLine) {
      setMoveError('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
      return;
    }
    const cents = parseMoneyToCents(moveMonto);
    if (!moveMoneda) {
      setMoveError('Elige una moneda.');
      return;
    }
    if (cents === null) {
      setMoveError('El monto debe ser mayor que 0, con dos decimales como máximo.');
      return;
    }
    setMoveError('');
    setMoveSuccess('');
    setMoveWorking(true);
    try {
      if (moveTipo === 'aporte') {
        await registrarAporte({ monedaId: moveMoneda, montoCents: cents, nota: moveNota });
        setMoveSuccess(`Aporte registrado: ${formatCents(cents)} en la caja central.`);
      } else {
        await registrarRetiro({ monedaId: moveMoneda, montoCents: cents, nota: moveNota });
        setMoveSuccess(`Retiro registrado: ${formatCents(cents)} de la caja central.`);
      }
      setMoveMonto('');
      setMoveNota('');
      await reload();
    } catch (error) {
      setMoveError(isNetworkError(error) ? 'Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.' : (error.message || 'No se pudo mover el dinero.'));
    } finally {
      setMoveWorking(false);
    }
  }

  async function handleAssign(event) {
    event.preventDefault();
    setAssignError('');
    setAssignSuccess('');
    if (!navigator.onLine) {
      setAssignError('Para asignar dinero hace falta conexión en el momento. Cuando vuelva, inténtalo de nuevo; el resto de la app sigue disponible con los datos guardados.');
      return;
    }
    if (!assignTrabajador) {
      setAssignError('Elige un trabajador.');
      return;
    }
    if (!assignMoneda) {
      setAssignError('Elige una moneda.');
      return;
    }
    const cents = parseMoneyToCents(assignMonto);
    if (cents === null || cents <= 0) {
      setAssignError('Escribe un monto mayor que cero, por ejemplo 100 o 100.50.');
      return;
    }
    const trabajador = trabajadores.find((item) => item.id === assignTrabajador);
    const moneda = monedas.find((item) => item.id === assignMoneda);
    setAssignWorking(true);
    try {
      await asignarDineroTrabajador({
        trabajadorId: assignTrabajador,
        monedaId: assignMoneda,
        montoCents: cents,
        nota: assignNota,
      });
      setAssignMonto('');
      setAssignNota('');
      await reload();
      setAssignSuccess(
        'Listo: asignaste ' + formatCents(cents) + ' ' + (moneda?.codigo || '') + ' a ' + (trabajador?.nombre || 'el trabajador') + '. Los saldos ya están actualizados.',
      );
    } catch (error) {
      setAssignError(error.message || 'No se pudo asignar el dinero.');
    } finally {
      setAssignWorking(false);
    }
  }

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
      setRateError(isNetworkError(error) ? 'Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.' : (error.message || 'No se pudo cambiar la tasa.'));
    } finally {
      setRateWorking(false);
    }
  }

  const rateByMoneda = new Map(rates.map((r) => [r.moneda_id, r]));
  const centralBalances = balances.filter((b) => b.tipo === 'central');

  return (
    <section className="card" aria-labelledby="caja-title">
      <div className="operations-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="caja-title">Caja y tasas</h1>
          <p className="hint">
            Solo el jefe. El dinero se mueve con aportes y retiros; el saldo nunca
            se escribe a mano.
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      {loading ? (
        <p className="hint">Cargando caja y tasas…</p>
      ) : loadError ? (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      ) : (
        <>
          <section className="real-block" aria-labelledby="caja-saldos-title">
            <h2 id="caja-saldos-title">Caja central ahora</h2>
            {centralBalances.length === 0 ? (
              <p className="hint">No hay saldos visibles todavía.</p>
            ) : (
              <ul className="real-balances">
                {centralBalances.map((balance) => (
                  <li className="real-balance" key={balance.cuenta_id}>
                    <div className="real-balance-info">
                      <span className="real-balance-name">{balance.nombre}</span>
                      <span className="real-balance-type">Caja central</span>
                    </div>
                    <strong className="real-balance-value">
                      {balance.moneda_codigo} {formatCents(balance.saldo)}
                    </strong>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="real-block" aria-labelledby="caja-mover-title">
            <h2 id="caja-mover-title">Poner o sacar dinero</h2>
            <form className="login-form" onSubmit={handleMove} noValidate>
              <div className="field">
                <label htmlFor="move-tipo">Movimiento</label>
                <select
                  id="move-tipo"
                  value={moveTipo}
                  onChange={(event) => {
                    setMoveTipo(event.target.value);
                    setMoveError('');
                    setMoveSuccess('');
                  }}
                >
                  <option value="aporte">Poner dinero (aporte)</option>
                  <option value="retiro">Sacar dinero (retiro)</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="move-moneda">Moneda</label>
                <select
                  id="move-moneda"
                  value={moveMoneda}
                  onChange={(event) => setMoveMoneda(event.target.value)}
                >
                  {monedas.map((moneda) => (
                    <option key={moneda.id} value={moneda.id}>
                      {moneda.codigo} — {moneda.nombre}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="move-monto">Monto</label>
                <input
                  id="move-monto"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Ej. 100"
                  value={moveMonto}
                  onChange={(event) => {
                    setMoveMonto(event.target.value);
                    setMoveError('');
                  }}
                />
                <small>Máximo dos decimales.</small>
              </div>

              <div className="field">
                <label htmlFor="move-nota">Nota (opcional)</label>
                <input
                  id="move-nota"
                  type="text"
                  autoComplete="off"
                  placeholder="Ej. Fondo inicial"
                  value={moveNota}
                  onChange={(event) => setMoveNota(event.target.value)}
                />
              </div>

              {moveError && (
                <p className="form-error" role="alert">
                  {moveError}
                </p>
              )}
              {moveSuccess && (
                <p className="form-success" role="status">
                  {moveSuccess}
                </p>
              )}

              <button className="btn" type="submit" disabled={moveWorking}>
                {moveWorking
                  ? 'Guardando…'
                  : moveTipo === 'aporte'
                    ? 'Poner dinero en la caja'
                    : 'Sacar dinero de la caja'}
              </button>
            </form>
          </section>

          <AsignarDineroSection
        trabajadores={trabajadores}
        monedas={monedas}
        online={online}
        assignTrabajador={assignTrabajador}
        setAssignTrabajador={setAssignTrabajador}
        assignMoneda={assignMoneda}
        setAssignMoneda={setAssignMoneda}
        assignMonto={assignMonto}
        setAssignMonto={setAssignMonto}
        assignNota={assignNota}
        setAssignNota={setAssignNota}
        assignError={assignError}
        assignSuccess={assignSuccess}
        assignWorking={assignWorking}
        onAssign={handleAssign}
      />

      <section className="real-block" aria-labelledby="caja-tasas-title">
            <h2 id="caja-tasas-title">Cambiar tasa</h2>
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


function AsignarDineroSection({
  trabajadores,
  monedas,
  online,
  assignTrabajador,
  setAssignTrabajador,
  assignMoneda,
  setAssignMoneda,
  assignMonto,
  setAssignMonto,
  assignNota,
  setAssignNota,
  assignError,
  assignSuccess,
  assignWorking,
  onAssign,
}) {
  return (
    <section className="real-block" aria-labelledby="asignar-dinero">
      <h2 id="asignar-dinero">Asignar dinero a un trabajador</h2>
      <p className="hint">
        Pasa dinero de la caja central al fondo de un trabajador de tu equipo. El saldo de la caja
        baja y el del trabajador sube en la misma moneda.
      </p>
      <p className="hint">
        Como al poner o sacar dinero de la caja, esta acción se confirma con conexión en el
        momento. Si ahora no hay conexión, puedes intentarlo cuando vuelva; el resto de la app
        sigue disponible con los datos guardados.
      </p>
      {!online && <p className="hint">Ahora mismo no hay conexión.</p>}
      {trabajadores.length === 0 ? (
        <p className="hint">
          Todavía no hay trabajadores en tu fondo. Cuando añadas uno, podrás asignarle dinero desde
          aquí.
        </p>
      ) : (
        <form className="login-form" onSubmit={onAssign} noValidate>
          <div className="field">
            <label htmlFor="assign-trabajador">Trabajador</label>
            <select
              id="assign-trabajador"
              value={assignTrabajador}
              onChange={(event) => setAssignTrabajador(event.target.value)}
            >
              {trabajadores.map((trabajador) => (
                <option key={trabajador.id} value={trabajador.id}>
                  {trabajador.nombre}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="assign-moneda">Moneda</label>
            <select
              id="assign-moneda"
              value={assignMoneda}
              onChange={(event) => setAssignMoneda(event.target.value)}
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
            <label htmlFor="assign-monto">Monto</label>
            <input
              id="assign-monto"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={assignMonto}
              onChange={(event) => setAssignMonto(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="assign-nota">Nota (opcional)</label>
            <input
              id="assign-nota"
              type="text"
              autoComplete="off"
              placeholder="Ej. Para el fondo de esta semana"
              value={assignNota}
              onChange={(event) => setAssignNota(event.target.value)}
            />
          </div>
          {assignError && (
            <p className="form-error" role="alert">
              {assignError}
            </p>
          )}
          {assignSuccess && (
            <p className="form-success" role="status">
              {assignSuccess}
            </p>
          )}
          <button
            className="btn"
            type="submit"
            disabled={assignWorking || !assignTrabajador || !assignMoneda}
          >
            {assignWorking ? 'Asignando…' : 'Asignar'}
          </button>
        </form>
      )}
    </section>
  );
}
