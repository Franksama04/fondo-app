import { useState } from 'react';
import { parseMoneyToCents } from './caja.js';
import {
  buildTestReport,
  cancelTestOrder,
  clearPrueba,
  closeTestCaja,
  confirmTestDelivery,
  createTestOrder,
  failTestOrder,
  loadPrueba,
  requestTestFund,
  resetPrueba,
  resolveTestFund,
  submitTestOperation,
} from './prueba.js';

// MODO DE PRUEBA — todo de mentira, nada de dinero real.
//
// Aquí se puede probar TODO: crear una orden, confirmarla, marcar
// "No se pudo", cancelarla, pedir fondo, operar, cerrar caja y ver
// reportes. Nada de esto toca Supabase ni la caja real: son solo datos
// locales guardados en fondo.prueba.v1. "Limpiar prueba" borra solo
// estos datos de mentira y vuelve a sembrar la prueba; los datos reales
// no se tocan. Salir es solo cerrar la pantalla.

const STATUS_LABELS = {
  pendiente: 'Pendiente',
  completada: 'Entregada',
  fallida: 'No se pudo',
  cancelada: 'Cancelada',
};

function formatCents(cents, currency = '') {
  const value = typeof cents === 'number' ? cents : Number(cents);
  if (!Number.isFinite(value)) return `${currency} —`;
  const text = (value / 100).toLocaleString('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return currency ? `${currency} ${text}` : text;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-ES');
}

function formatOperation(operation) {
  if (operation.tipo === 'venta_divisa') {
    return `Venta ${formatCents(operation.montoCents, 'USD')} → ${formatCents(operation.cupCents || 0, 'CUP')}`;
  }
  if (operation.tipo === 'compra_divisa') {
    return `Compra ${formatCents(operation.montoCents, 'USD')} ← ${formatCents(operation.cupCents || 0, 'CUP')}`;
  }
  if (operation.tipo === 'pago_remesa') {
    return `Pago de remesa ${formatCents(operation.montoCents, operation.moneda)}`;
  }
  if (operation.tipo === 'asignacion_fondo') {
    return `Fondo asignado ${formatCents(operation.montoCents, operation.moneda)}`;
  }
  return `${operation.tipo} ${formatCents(operation.montoCents, operation.moneda)}`;
}

export default function Prueba({ onBack }) {
  const [doc, setDoc] = useState(() => loadPrueba());
  const [feedback, setFeedback] = useState(null);

  const [opType, setOpType] = useState('venta_divisa');
  const [opAmount, setOpAmount] = useState('');
  const [opError, setOpError] = useState('');
  const [opSuccess, setOpSuccess] = useState('');
  const [opWorking, setOpWorking] = useState(false);

  const [beneficiary, setBeneficiary] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [orderError, setOrderError] = useState('');
  const [orderSuccess, setOrderSuccess] = useState('');
  const [orderWorking, setOrderWorking] = useState(false);

  const [action, setAction] = useState(null);
  const [actionText, setActionText] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionWorking, setActionWorking] = useState(false);
  const [fundOffer, setFundOffer] = useState(null);

  const [countedUsd, setCountedUsd] = useState('');
  const [countedCup, setCountedCup] = useState('');
  const [arqueoNote, setArqueoNote] = useState('');
  const [arqueoError, setArqueoError] = useState('');
  const [arqueoSuccess, setArqueoSuccess] = useState('');
  const [arqueoWorking, setArqueoWorking] = useState(false);

  const report = buildTestReport(doc);
  const pendingSolicitudes = doc.solicitudes.filter((s) => s.estado === 'pendiente');

  function showFeedback(type, message) {
    setFeedback({ type, message });
  }

  function handleOperation(event) {
    event.preventDefault();
    const parsedCents = parseMoneyToCents(opAmount);
    if (parsedCents === null) {
      setOpError('El monto debe ser mayor que 0 (máximo dos decimales).');
      return;
    }

    setOpError('');
    setOpSuccess('');
    setOpWorking(true);
    try {
      const { doc: nextDoc, cupCents } = submitTestOperation({
        tipo: opType,
        montoCents: parsedCents,
      });
      setDoc(nextDoc);
      setOpAmount('');
      setOpSuccess(
        opType === 'venta_divisa'
          ? `Prueba: vendiste ${formatCents(parsedCents, 'USD')} y sumaste ${formatCents(cupCents, 'CUP')}.`
          : `Prueba: compraste ${formatCents(parsedCents, 'USD')} con ${formatCents(cupCents, 'CUP')}.`,
      );
    } catch (operationError) {
      setOpError(operationError.message || 'No se pudo hacer la operación de prueba.');
    } finally {
      setOpWorking(false);
    }
  }

  function handleCreateOrder(event) {
    event.preventDefault();
    const parsedCents = parseMoneyToCents(amount);
    if (parsedCents === null) {
      setOrderError('El monto debe ser mayor que 0 (máximo dos decimales).');
      return;
    }

    setOrderError('');
    setOrderSuccess('');
    setOrderWorking(true);
    try {
      const { doc: nextDoc, order } = createTestOrder({
        beneficiario,
        telefono,
        direccion,
        moneda: currency,
        montoCents: parsedCents,
        nota: note,
      });
      setDoc(nextDoc);
      setBeneficiary('');
      setPhone('');
      setAddress('');
      setAmount('');
      setNote('');
      setOrderSuccess(`Prueba: orden ${order.codigo} creada para ${doc.worker.nombre}, pendiente.`);
    } catch (createError) {
      setOrderError(createError.message || 'No se pudo crear la orden de prueba.');
    } finally {
      setOrderWorking(false);
    }
  }

  function startAction(order, type) {
    setAction({ orderId: order.id, type });
    setActionText('');
    setActionError('');
    setFundOffer(null);
  }

  function closeAction() {
    setAction(null);
    setActionText('');
    setActionError('');
  }

  function handleActionSubmit(event) {
    event.preventDefault();
    if (!action) return;
    const order = doc.orders.find((item) => item.id === action.orderId);
    if (!order) return;

    const text = actionText.trim();
    if (!text) {
      setActionError(
        action.type === 'deliver'
          ? 'Escribe un resumen corto de la entrega.'
          : 'Escribe el motivo.',
      );
      return;
    }

    setActionError('');
    setActionWorking(true);
    try {
      if (action.type === 'deliver') {
        const { doc: nextDoc } = confirmTestDelivery({ orderId: order.id, summary: text });
        setDoc(nextDoc);
        showFeedback(
          'success',
          `Prueba: entrega de ${order.codigo} confirmada. Se descontaron ${formatCents(order.montoCents, order.moneda)} de la caja del trabajador de prueba.`,
        );
      } else if (action.type === 'fail') {
        const { doc: nextDoc } = failTestOrder({ orderId: order.id, motivo: text });
        setDoc(nextDoc);
        showFeedback('success', 'Prueba: orden marcada como "No se pudo". No se movió dinero.');
      } else {
        const { doc: nextDoc } = cancelTestOrder({ orderId: order.id, motivo: text });
        setDoc(nextDoc);
        showFeedback('success', `Prueba: orden ${order.codigo} cancelada. No se movió dinero.`);
      }
      closeAction();
    } catch (actionErrorValue) {
      setActionError(actionErrorValue.message || 'No se pudo actualizar la orden de prueba.');
      if (action.type === 'deliver' && actionErrorValue.needsFund) {
        setFundOffer(order);
      }
    } finally {
      setActionWorking(false);
    }
  }

  function handleRequestFund(order) {
    setFundOffer(null);
    try {
      const { doc: nextDoc } = requestTestFund({
        moneda: order.moneda,
        montoCents: order.montoCents,
        nota: `Para entregar la orden ${order.codigo} a ${order.beneficiario}.`,
      });
      setDoc(nextDoc);
      showFeedback('success', 'Prueba: fondo solicitado al jefe. Apruébalo abajo para seguir.');
    } catch (requestError) {
      showFeedback('error', requestError.message || 'No se pudo solicitar fondo.');
    }
  }

  function handleResolve(solicitud, aprobar) {
    try {
      const { doc: nextDoc } = resolveTestFund({
        solicitudId: solicitud.id,
        aprobar,
        respuesta: aprobar ? 'Fondo aprobado (prueba)' : 'Fondo rechazado (prueba)',
      });
      setDoc(nextDoc);
      showFeedback(
        'success',
        aprobar
          ? 'Prueba: fondo aprobado, el dinero ya está en la caja del trabajador de prueba.'
          : 'Prueba: solicitud rechazada.',
      );
    } catch (resolveError) {
      showFeedback('error', resolveError.message || 'No se pudo resolver la solicitud.');
    }
  }

  function handleCloseCaja(event) {
    event.preventDefault();
    const usd = parseMoneyToCents(countedUsd || '0');
    const cup = parseMoneyToCents(countedCup || '0');
    if (usd === null || cup === null) {
      setArqueoError('Los montos contados deben ser montos válidos (máximo dos decimales).');
      return;
    }

    setArqueoError('');
    setArqueoSuccess('');
    setArqueoWorking(true);
    try {
      const { doc: nextDoc, arqueo } = closeTestCaja({
        countedUsdCents: usd,
        countedCupCents: cup,
        nota: arqueoNote,
      });
      setDoc(nextDoc);
      setCountedUsd('');
      setCountedCup('');
      setArqueoNote('');
      setArqueoSuccess(
        `Prueba: cierre guardado. Diferencia USD ${formatCents(arqueo.differenceUsdCents, '')}, CUP ${formatCents(arqueo.differenceCupCents, '')}.`,
      );
    } catch (arqueoErrorValue) {
      setArqueoError(arqueoErrorValue.message || 'No se pudo cerrar la caja de prueba.');
    } finally {
      setArqueoWorking(false);
    }
  }

  function handleClear() {
    setDoc(resetPrueba());
    setFeedback(null);
    setOpError('');
    setOpSuccess('');
    setOrderError('');
    setOrderSuccess('');
    setArqueoError('');
    setArqueoSuccess('');
    setAction(null);
    setFundOffer(null);
    showFeedback('success', 'Prueba limpia: todo volvió a los datos de mentira iniciales. Los datos reales no se tocaron.');
  }

  function handleExit() {
    clearPrueba();
    onBack();
  }

  return (
    <section className="card orders" aria-labelledby="prueba-title">
      <div className="orders-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="prueba-title">Modo de prueba</h1>
          <p className="hint">
            Todo con datos de mentira. Practica todo el flujo sin tocar dinero real.
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      <div className="test-banner" role="note">
        <strong>MODO DE PRUEBA.</strong> Nada de lo que hagas aquí mueve dinero
        real ni toca la caja real. La prueba vive solo en este teléfono, con
        datos de mentira, y se puede limpiar cuando quieras.
      </div>

      <div className="prueba-actions">
        <button className="btn btn-secondary btn-small" type="button" onClick={handleClear}>
          Limpiar prueba y volver a empezar
        </button>
        <button className="btn btn-secondary btn-small" type="button" onClick={handleExit}>
          Salir del modo de prueba
        </button>
      </div>

      {feedback && (
        <p
          className={feedback.type === 'error' ? 'form-error feedback' : 'form-success feedback'}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          {feedback.message}
        </p>
      )}

      <section className="balances" aria-label="Saldos de prueba">
        <div className="balance">
          <span className="balance-label">Caja del trabajador (prueba) USD</span>
          <strong className="balance-value">{formatCents(doc.workerFund.usdCents, 'USD')}</strong>
        </div>
        <div className="balance">
          <span className="balance-label">Caja del trabajador (prueba) CUP</span>
          <strong className="balance-value">{formatCents(doc.workerFund.cupCents, 'CUP')}</strong>
        </div>
        <div className="balance">
          <span className="balance-label">Caja central (prueba) USD</span>
          <strong className="balance-value">{formatCents(doc.central.usdCents, 'USD')}</strong>
        </div>
        <div className="balance">
          <span className="balance-label">Tasa de prueba</span>
          <strong className="balance-value">1 USD = {doc.rate} CUP</strong>
        </div>
      </section>

      <p className="hint">
        Jefe de prueba: Frank (tú). Trabajador de prueba: {doc.worker.nombre} ·{' '}
        {doc.worker.telefono}. En la prueba haces los dos papeles.
      </p>

      <section className="order-list" aria-labelledby="prueba-operacion-title">
        <h2 id="prueba-operacion-title">1. Operar (prueba)</h2>
        <form className="login-form" onSubmit={handleOperation} noValidate>
          <div className="field">
            <label htmlFor="prueba-op-type">Tipo</label>
            <select
              id="prueba-op-type"
              name="prueba-op-type"
              value={opType}
              onChange={(event) => setOpType(event.target.value)}
            >
              <option value="venta_divisa">Vender USD por CUP</option>
              <option value="compra_divisa">Comprar USD con CUP</option>
            </select>
            <small>Solo USD, a la tasa de mentira de {doc.rate} CUP.</small>
          </div>

          <div className="field">
            <label htmlFor="prueba-op-amount">Monto en USD</label>
            <input
              id="prueba-op-amount"
              name="prueba-op-amount"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="Ej. 50"
              value={opAmount}
              onChange={(event) => {
                setOpAmount(event.target.value);
                setOpError('');
                setOpSuccess('');
              }}
            />
          </div>

          {opError && (
            <p className="form-error" role="alert">
              {opError}
            </p>
          )}
          {opSuccess && (
            <p className="form-success" role="status">
              {opSuccess}
            </p>
          )}

          <button className="btn" type="submit" disabled={opWorking}>
            {opWorking ? 'Guardando…' : 'Hacer operación de prueba'}
          </button>
        </form>
      </section>

      <section className="order-list" aria-labelledby="prueba-orden-title">
        <h2 id="prueba-orden-title">2. Crear orden (prueba)</h2>
        <form className="login-form order-form" onSubmit={handleCreateOrder} noValidate>
          <div className="field">
            <label htmlFor="prueba-beneficiary">Beneficiario</label>
            <input
              id="prueba-beneficiary"
              name="prueba-beneficiary"
              type="text"
              autoComplete="name"
              placeholder="Nombre y apellidos"
              value={beneficiary}
              onChange={(event) => {
                setBeneficiary(event.target.value);
                setOrderError('');
                setOrderSuccess('');
              }}
            />
          </div>

          <div className="field">
            <label htmlFor="prueba-phone">Teléfono del beneficiario</label>
            <input
              id="prueba-phone"
              name="prueba-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="Teléfono de contacto"
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value);
                setOrderError('');
                setOrderSuccess('');
              }}
            />
          </div>

          <div className="field">
            <label htmlFor="prueba-address">Dirección</label>
            <input
              id="prueba-address"
              name="prueba-address"
              type="text"
              autoComplete="street-address"
              placeholder="Calle, número, municipio"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                setOrderError('');
                setOrderSuccess('');
              }}
            />
          </div>

          <div className="field">
            <label htmlFor="prueba-currency">Moneda</label>
            <select
              id="prueba-currency"
              name="prueba-currency"
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
            >
              <option value="USD">USD</option>
              <option value="CUP">CUP</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="prueba-amount">Monto</label>
            <input
              id="prueba-amount"
              name="prueba-amount"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="Ej. 100"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setOrderError('');
                setOrderSuccess('');
              }}
            />
          </div>

          <div className="field">
            <label htmlFor="prueba-note">Nota (opcional)</label>
            <textarea
              id="prueba-note"
              name="prueba-note"
              rows={2}
              placeholder="Detalles para la entrega"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>

          {orderError && (
            <p className="form-error" role="alert">
              {orderError}
            </p>
          )}
          {orderSuccess && (
            <p className="form-success" role="status">
              {orderSuccess}
            </p>
          )}

          <button className="btn" type="submit" disabled={orderWorking}>
            {orderWorking ? 'Creando…' : 'Crear orden de prueba'}
          </button>
        </form>
      </section>

      {pendingSolicitudes.length > 0 && (
        <section className="order-list" aria-labelledby="prueba-fund-title">
          <h2 id="prueba-fund-title">Solicitudes de fondo (prueba)</h2>
          <ul>
            {pendingSolicitudes.map((solicitud) => (
              <li className="order-card" key={solicitud.id}>
                <div className="order-card-top">
                  <div>
                    <h3 className="order-beneficiary">
                      {formatCents(solicitud.montoCents, solicitud.moneda)}
                    </h3>
                  </div>
                  <strong className="order-amount">Pendiente</strong>
                </div>
                <p className="order-note">{solicitud.nota || 'El trabajador pide fondo (prueba).'}</p>
                <div className="order-actions">
                  <button
                    className="btn btn-small"
                    type="button"
                    onClick={() => handleResolve(solicitud, true)}
                  >
                    Aprobar fondo
                  </button>
                  <button
                    className="btn btn-secondary btn-small"
                    type="button"
                    onClick={() => handleResolve(solicitud, false)}
                  >
                    Rechazar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="order-list" aria-labelledby="prueba-orders-title">
        <h2 id="prueba-orders-title">3. Órdenes de prueba</h2>
        {doc.orders.length === 0 ? (
          <p className="hint">Aún no hay órdenes de prueba. Crea una arriba.</p>
        ) : (
          <ul>
            {doc.orders.map((order) => {
              const isActionOpen = action?.orderId === order.id;
              return (
                <li className="order-card" key={order.id}>
                  <div className="order-card-top">
                    <div>
                      <span className={`order-status order-status-${order.estado === 'completada' ? 'delivered' : order.estado === 'fallida' ? 'failed' : order.estado === 'cancelada' ? 'cancelled' : 'pending'}`}>
                        {STATUS_LABELS[order.estado] || order.estado}
                      </span>
                      <h3 className="order-beneficiary">{order.beneficiario}</h3>
                    </div>
                    <strong className="order-amount">
                      {formatCents(order.montoCents, order.moneda)}
                    </strong>
                  </div>

                  <dl className="order-details">
                    <div>
                      <dt>Código</dt>
                      <dd>{order.codigo}</dd>
                    </div>
                    <div>
                      <dt>Teléfono</dt>
                      <dd>{order.telefono}</dd>
                    </div>
                    <div>
                      <dt>Dirección</dt>
                      <dd>{order.direccion}</dd>
                    </div>
                    <div>
                      <dt>Creada</dt>
                      <dd>{formatDate(order.createdAt)}</dd>
                    </div>
                  </dl>

                  {order.nota && <p className="order-note">Nota: {order.nota}</p>}
                  {order.estado === 'completada' && (
                    <p className="order-trace">
                      Resumen: {order.summary} · {formatDate(order.deliveredAt)}
                    </p>
                  )}
                  {order.estado === 'fallida' && (
                    <p className="order-trace order-trace-failed">
                      Motivo: {order.failureReason}
                    </p>
                  )}
                  {order.estado === 'cancelada' && (
                    <p className="order-trace">Motivo: {order.cancelReason}</p>
                  )}

                  {order.estado === 'pendiente' && (
                    <div className="order-actions">
                      <button
                        className="btn btn-small"
                        type="button"
                        onClick={() => startAction(order, 'deliver')}
                      >
                        Confirmar entrega
                      </button>
                      <button
                        className="btn btn-secondary btn-small"
                        type="button"
                        onClick={() => startAction(order, 'fail')}
                      >
                        No se pudo
                      </button>
                      <button
                        className="btn btn-secondary btn-small btn-cancel"
                        type="button"
                        onClick={() => startAction(order, 'cancel')}
                      >
                        Cancelar
                      </button>
                    </div>
                  )}

                  {fundOffer?.id === order.id && (
                    <div className="order-action-form">
                      <p className="form-error" role="alert">
                        No hay fondo suficiente para esta entrega.
                      </p>
                      <button
                        className="btn btn-small"
                        type="button"
                        onClick={() => handleRequestFund(order)}
                      >
                        Solicitar fondo al jefe
                      </button>
                    </div>
                  )}

                  {isActionOpen && (
                    <form className="order-action-form" onSubmit={handleActionSubmit}>
                      <label htmlFor={`prueba-action-${order.id}`}>
                        {action.type === 'deliver'
                          ? 'Resumen corto de la entrega'
                          : action.type === 'fail'
                            ? 'Motivo de "No se pudo"'
                            : 'Motivo de la cancelación'}
                      </label>
                      <input
                        id={`prueba-action-${order.id}`}
                        name="prueba-action-text"
                        type="text"
                        autoComplete="off"
                        placeholder={
                          action.type === 'deliver'
                            ? 'Ej. Entregado en mano al beneficiario'
                            : action.type === 'fail'
                              ? 'Ej. No se encontró la dirección'
                              : 'Ej. El beneficiario ya no está'
                        }
                        value={actionText}
                        onChange={(event) => {
                          setActionText(event.target.value);
                          setActionError('');
                        }}
                      />

                      {actionError && (
                        <p className="form-error" role="alert">
                          {actionError}
                        </p>
                      )}

                      <div className="order-action-buttons">
                        <button className="btn btn-small" type="submit" disabled={actionWorking}>
                          {actionWorking
                            ? 'Guardando…'
                            : action.type === 'deliver'
                              ? 'Guardar entrega'
                              : action.type === 'fail'
                                ? 'Guardar motivo'
                                : 'Cancelar orden'}
                        </button>
                        <button
                          className="btn btn-secondary btn-small"
                          type="button"
                          onClick={closeAction}
                        >
                          Cerrar
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="order-list" aria-labelledby="prueba-arqueo-title">
        <h2 id="prueba-arqueo-title">4. Cerrar caja (prueba)</h2>
        <p className="hint">
          Cuenta el efectivo de mentira que deberías tener y compáralo con lo que dice la prueba.
          El cierre es cuando tú decidas, no es diario.
        </p>
        <form className="login-form" onSubmit={handleCloseCaja} noValidate>
          <div className="field">
            <label htmlFor="prueba-counted-usd">Efectivo contado en USD</label>
            <input
              id="prueba-counted-usd"
              name="prueba-counted-usd"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="Ej. 400"
              value={countedUsd}
              onChange={(event) => {
                setCountedUsd(event.target.value);
                setArqueoError('');
                setArqueoSuccess('');
              }}
            />
          </div>

          <div className="field">
            <label htmlFor="prueba-counted-cup">Efectivo contado en CUP</label>
            <input
              id="prueba-counted-cup"
              name="prueba-counted-cup"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="Ej. 49000"
              value={countedCup}
              onChange={(event) => {
                setCountedCup(event.target.value);
                setArqueoError('');
                setArqueoSuccess('');
              }}
            />
          </div>

          <div className="field">
            <label htmlFor="prueba-arqueo-note">Nota (opcional)</label>
            <input
              id="prueba-arqueo-note"
              name="prueba-arqueo-note"
              type="text"
              autoComplete="off"
              placeholder="Ej. Cierre semanal de Bambúa"
              value={arqueoNote}
              onChange={(event) => setArqueoNote(event.target.value)}
            />
          </div>

          {arqueoError && (
            <p className="form-error" role="alert">
              {arqueoError}
            </p>
          )}
          {arqueoSuccess && (
            <p className="form-success" role="status">
              {arqueoSuccess}
            </p>
          )}

          <button className="btn" type="submit" disabled={arqueoWorking}>
            {arqueoWorking ? 'Guardando…' : 'Cerrar caja de prueba'}
          </button>
        </form>

        {doc.arqueos.length > 0 && (
          <ul>
            {doc.arqueos.map((arqueo) => (
              <li className="order-card" key={arqueo.id}>
                <div className="order-card-top">
                  <div>
                    <h3 className="order-beneficiary">Cierre de prueba</h3>
                  </div>
                  <strong className="order-amount">{formatDate(arqueo.createdAt)}</strong>
                </div>
                <dl className="order-details">
                  <div>
                    <dt>Esperado USD</dt>
                    <dd>{formatCents(arqueo.expectedUsdCents, 'USD')}</dd>
                  </div>
                  <div>
                    <dt>Contado USD</dt>
                    <dd>{formatCents(arqueo.countedUsdCents, 'USD')}</dd>
                  </div>
                  <div>
                    <dt>Diferencia USD</dt>
                    <dd>{formatCents(arqueo.differenceUsdCents, 'USD')}</dd>
                  </div>
                  <div>
                    <dt>Esperado CUP</dt>
                    <dd>{formatCents(arqueo.expectedCupCents, 'CUP')}</dd>
                  </div>
                  <div>
                    <dt>Contado CUP</dt>
                    <dd>{formatCents(arqueo.countedCupCents, 'CUP')}</dd>
                  </div>
                  <div>
                    <dt>Diferencia CUP</dt>
                    <dd>{formatCents(arqueo.differenceCupCents, 'CUP')}</dd>
                  </div>
                </dl>
                {arqueo.note && <p className="order-note">Nota: {arqueo.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="order-list" aria-labelledby="prueba-report-title">
        <h2 id="prueba-report-title">5. Reporte (prueba)</h2>
        <dl className="order-details">
          <div>
            <dt>Operaciones de prueba</dt>
            <dd>{report.operationsCount}</dd>
          </div>
          <div>
            <dt>USD vendidos en la prueba</dt>
            <dd>{formatCents(report.totalSoldUsdCents, 'USD')}</dd>
          </div>
          <div>
            <dt>CUP recibidos por ventas</dt>
            <dd>{formatCents(report.totalSoldCupCents, 'CUP')}</dd>
          </div>
          <div>
            <dt>Órdenes entregadas</dt>
            <dd>{report.deliveredCount}</dd>
          </div>
          <div>
            <dt>Entregado en USD</dt>
            <dd>{formatCents(report.totalDeliveredUsdCents, 'USD')}</dd>
          </div>
          <div>
            <dt>Entregado en CUP</dt>
            <dd>{formatCents(report.totalDeliveredCupCents, 'CUP')}</dd>
          </div>
          <div>
            <dt>Órdenes "No se pudo"</dt>
            <dd>{report.failedCount}</dd>
          </div>
          <div>
            <dt>Órdenes canceladas</dt>
            <dd>{report.cancelledCount}</dd>
          </div>
          <div>
            <dt>Solicitudes pendientes</dt>
            <dd>{report.solicitudesPendientes}</dd>
          </div>
          <div>
            <dt>Solicitudes aprobadas</dt>
            <dd>{report.solicitudesAprobadas}</dd>
          </div>
          <div>
            <dt>Cierres de caja de prueba</dt>
            <dd>{report.arqueosCount}</dd>
          </div>
        </dl>
        {doc.operations.length > 0 && (
          <ul>
            {doc.operations.map((operation) => (
              <li className="order-card" key={operation.id}>
                <p className="order-note">
                  {formatOperation(operation)} · {formatDate(operation.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
