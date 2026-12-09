import { useState } from 'react';
import {
  cancelOrder,
  confirmDelivery,
  createOrder,
  failOrder,
  loadOrders,
  loadWorkerFunds,
} from './orders.js';
import { loadBalances } from './operations.js';
import { loadWorkers } from './workers.js';

const STATUS_LABELS = {
  pending: 'Pendiente',
  delivered: 'Entregada',
  failed: 'No se pudo',
  cancelled: 'Cancelada',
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

export default function Orders({ onBack }) {
  const [workers] = useState(() => loadWorkers());
  const [workerId, setWorkerId] = useState(() => workers[0]?.id ?? '');
  const [beneficiary, setBeneficiary] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [orders, setOrders] = useState(() => loadOrders());
  const [balances, setBalances] = useState(() => loadBalances());
  const [workerFunds, setWorkerFunds] = useState(() => loadWorkerFunds());
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [action, setAction] = useState(null);
  const [actionText, setActionText] = useState('');
  const [actionError, setActionError] = useState('');

  const selectedWorker = workers.find((worker) => worker.id === workerId) || null;
  const selectedFund = selectedWorker ? workerFunds[selectedWorker.id] : null;

  function clearFormMessages() {
    setFormError('');
    setFormSuccess('');
  }

  function handleCreate(event) {
    event.preventDefault();

    try {
      const result = createOrder({
        workerId,
        beneficiary,
        phone,
        address,
        currency,
        amount,
        note,
      });

      setOrders(result.orders);
      setWorkerFunds(loadWorkerFunds());
      setBalances(loadBalances());
      setBeneficiary('');
      setPhone('');
      setAddress('');
      setAmount('');
      setNote('');
      setFormError('');
      setFeedback(null);
      setFormSuccess(
        `Orden creada para ${result.order.beneficiary}: ${formatMoney(
          result.order.amountCents,
          result.order.currency,
        )}. Queda pendiente, sin comisiones.`,
      );
    } catch (createError) {
      setFormSuccess('');
      setFormError(createError.message || 'No se pudo crear la orden.');
    }
  }

  function startAction(order, type) {
    setAction({ orderId: order.id, type });
    setActionText('');
    setActionError('');
    setFeedback(null);
  }

  function closeAction() {
    setAction(null);
    setActionText('');
    setActionError('');
  }

  function handleActionSubmit(event) {
    event.preventDefault();
    if (!action) return;

    const target = orders.find((order) => order.id === action.orderId);

    try {
      if (action.type === 'deliver') {
        const result = confirmDelivery({ orderId: action.orderId, summary: actionText });
        setOrders(result.orders);
        setBalances(result.balances);
        setWorkerFunds(result.workerFunds);
        setFeedback({
          type: 'success',
          message: `Entrega confirmada${
            target ? ` de ${target.beneficiary}` : ''
          }: se descontaron ${formatMoney(
            target?.amountCents ?? result.order.amountCents,
            target?.currency ?? result.order.currency,
          )} del fondo del trabajador y del saldo general. Sin comisiones.`,
        });
      } else {
        const result = failOrder({ orderId: action.orderId, reason: actionText });
        setOrders(result.orders);
        setFeedback({
          type: 'success',
          message: 'Orden marcada como "No se pudo". No se movió dinero.',
        });
      }

      closeAction();
    } catch (operationError) {
      setActionError(operationError.message || 'No se pudo actualizar la orden.');
    }
  }

  function handleCancel(order) {
    try {
      // En esta rebanada el usuario que entró con login es el jefe.
      const result = cancelOrder({ orderId: order.id, isBoss: true });
      setOrders(result.orders);
      closeAction();
      setFeedback({
        type: 'success',
        message: `Orden de ${order.beneficiary} cancelada. No se movió dinero.`,
      });
    } catch (cancelError) {
      setFeedback({
        type: 'error',
        message: cancelError.message || 'No se pudo cancelar la orden.',
      });
    }
  }

  const visibleOrders = [...orders].reverse();

  return (
    <section className="card orders" aria-labelledby="orders-title">
      <div className="orders-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="orders-title">Órdenes</h1>
          <p className="hint">
            Remesas locales. El dinero sale del fondo del trabajador asignado. Sin comisiones.
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      <section className="balances" aria-label="Saldos generales actuales">
        <div className="balance">
          <span className="balance-label">Saldo general USD</span>
          <strong className="balance-value">{formatMoney(balances.usdCents, 'USD')}</strong>
        </div>
        <div className="balance">
          <span className="balance-label">Saldo general CUP</span>
          <strong className="balance-value">{formatMoney(balances.cupCents, 'CUP')}</strong>
        </div>
      </section>

      {feedback && (
        <p
          className={feedback.type === 'error' ? 'form-error feedback' : 'form-success feedback'}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          {feedback.message}
        </p>
      )}

      <form className="login-form order-form" onSubmit={handleCreate} noValidate>
        <div className="field">
          <label htmlFor="order-worker">Trabajador</label>
          <select
            id="order-worker"
            name="order-worker"
            value={workerId}
            disabled={workers.length === 0}
            aria-describedby="order-worker-hint"
            onChange={(event) => {
              setWorkerId(event.target.value);
              clearFormMessages();
            }}
          >
            {workers.length === 0 ? (
              <option value="">Sin trabajadores</option>
            ) : (
              workers.map((worker) => (
                <option key={worker.id} value={worker.id}>
                  {worker.name} · {worker.phone}
                </option>
              ))
            )}
          </select>
          <small id="order-worker-hint">
            {workers.length === 0
              ? 'Crea primero un trabajador en la pantalla Trabajadores.'
              : 'El monto se descuenta de su fondo al confirmar la entrega.'}
          </small>
        </div>

        <div className="field">
          <label htmlFor="order-beneficiary">Beneficiario</label>
          <input
            id="order-beneficiary"
            name="order-beneficiary"
            type="text"
            autoComplete="name"
            placeholder="Nombre y apellidos"
            value={beneficiary}
            onChange={(event) => {
              setBeneficiary(event.target.value);
              clearFormMessages();
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="order-phone">Teléfono del beneficiario</label>
          <input
            id="order-phone"
            name="order-phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="Teléfono de contacto"
            value={phone}
            onChange={(event) => {
              setPhone(event.target.value);
              clearFormMessages();
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="order-address">Dirección</label>
          <input
            id="order-address"
            name="order-address"
            type="text"
            autoComplete="street-address"
            placeholder="Calle, número, municipio"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
              clearFormMessages();
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="order-currency">Moneda</label>
          <select
            id="order-currency"
            name="order-currency"
            value={currency}
            onChange={(event) => {
              setCurrency(event.target.value);
              clearFormMessages();
            }}
          >
            <option value="USD">USD</option>
            <option value="CUP">CUP</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="order-amount">Monto en {currency}</label>
          <input
            id="order-amount"
            name="order-amount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ej. 100"
            value={amount}
            aria-describedby="order-amount-hint"
            onChange={(event) => {
              setAmount(event.target.value);
              clearFormMessages();
            }}
          />
          <small id="order-amount-hint">
            Máximo dos decimales. Sin comisiones.
            {selectedFund
              ? ` Fondo del trabajador: USD ${formatCents(
                  selectedFund.usdCents,
                )} · CUP ${formatCents(selectedFund.cupCents)}.`
              : ''}
          </small>
        </div>

        <div className="field">
          <label htmlFor="order-note">Nota (opcional)</label>
          <textarea
            id="order-note"
            name="order-note"
            rows={2}
            placeholder="Detalles para la entrega"
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              clearFormMessages();
            }}
          />
        </div>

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

        <button className="btn" type="submit" disabled={workers.length === 0}>
          Crear orden
        </button>
      </form>

      <section className="order-list" aria-labelledby="order-list-title">
        <h2 id="order-list-title">Órdenes guardadas</h2>
        <p className="hint order-list-hint">
          Solo el jefe de esta sesión puede cancelar una orden pendiente.
        </p>

        {visibleOrders.length === 0 ? (
          <p className="hint">Aún no hay órdenes.</p>
        ) : (
          <ul>
            {visibleOrders.map((order) => {
              const workerName =
                workers.find((worker) => worker.id === order.workerId)?.name ||
                order.workerName ||
                'Trabajador';
              const isActionOpen = action?.orderId === order.id;

              return (
                <li className="order-card" key={order.id}>
                  <div className="order-card-top">
                    <div>
                      <span className={`order-status order-status-${order.status}`}>
                        {STATUS_LABELS[order.status]}
                      </span>
                      <h3 className="order-beneficiary">{order.beneficiary}</h3>
                    </div>
                    <strong className="order-amount">
                      {formatMoney(order.amountCents, order.currency)}
                    </strong>
                  </div>

                  <dl className="order-details">
                    <div>
                      <dt>Trabajador</dt>
                      <dd>{workerName}</dd>
                    </div>
                    <div>
                      <dt>Teléfono</dt>
                      <dd>{order.phone}</dd>
                    </div>
                    <div>
                      <dt>Dirección</dt>
                      <dd>{order.address}</dd>
                    </div>
                    <div>
                      <dt>Creada</dt>
                      <dd>{formatDate(order.createdAt)}</dd>
                    </div>
                  </dl>

                  {order.note && <p className="order-note">Nota: {order.note}</p>}

                  {order.status === 'delivered' && (
                    <p className="order-trace">
                      Resumen: {order.summary} · {formatDate(order.deliveredAt)}
                    </p>
                  )}

                  {order.status === 'failed' && (
                    <p className="order-trace order-trace-failed">
                      Motivo: {order.failureReason} · {formatDate(order.failedAt)}
                    </p>
                  )}

                  {order.status === 'cancelled' && (
                    <p className="order-trace">Cancelada · {formatDate(order.cancelledAt)}</p>
                  )}

                  {order.status === 'pending' && (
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
                        onClick={() => handleCancel(order)}
                      >
                        Cancelar
                      </button>
                    </div>
                  )}

                  {isActionOpen && (
                    <form className="order-action-form" onSubmit={handleActionSubmit}>
                      <label htmlFor={`order-action-${order.id}`}>
                        {action.type === 'deliver'
                          ? 'Resumen corto de la entrega'
                          : 'Motivo de "No se pudo"'}
                      </label>
                      <input
                        id={`order-action-${order.id}`}
                        name="order-action-text"
                        type="text"
                        autoComplete="off"
                        placeholder={
                          action.type === 'deliver'
                            ? 'Ej. Entregado en mano al beneficiario'
                            : 'Ej. No se encontró la dirección'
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
                        <button className="btn btn-small" type="submit">
                          {action.type === 'deliver' ? 'Guardar entrega' : 'Guardar motivo'}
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
    </section>
  );
}
