import { useEffect, useState } from 'react';
import { parseMoneyToCents } from './caja.js';
import { fetchBalances, fetchMonedas } from './realData.js';
import {
  buildCancelPayload,
  buildConfirmPayload,
  buildCreateOrderPayload,
  buildFailPayload,
  buildResolverPayload,
  buildSolicitudPayload,
  fetchRealOrders,
  fetchRealWorkers,
  fetchSolicitudes,
  formatOrderMoney,
  formatTasa,
  parseTasaToCents,
  equivalenteCupCents,
  ORDER_TYPE_LABELS,
  loadDeliveryReceipts,
  saveDeliveryReceipt,
  submitCancelOrder,
  submitConfirmOrder,
  submitCreateOrder,
  submitFailOrder,
  submitResolverFondo,
  submitSolicitudFondo,
  applyPendingBalanceEffects,
} from './realOrders.js';
import { countPendingItems, loadSyncQueue } from './syncQueue.js';
import { isOnline, useOnlineStatus } from './useOnline.js';
import { getOfflineStatus, OFFLINE_STATUS_EVENT, formatSavedAt } from './offlineCache.js';

// Órdenes REALES (Supabase, migraciones 0006/0012/0013). Del jefe al
// trabajador, con tipo: compra, venta o entrega. En compra/venta la
// tasa va escrita en la orden por el jefe (no hay apartado de tasas);
// en entrega no hay tasa y al confirmar solo se resta el monto. El
// trabajador confirma (con resumen) o marca "No se pudo" (con motivo);
// solo el jefe cancela mientras sigue pendiente. Sin comisiones, nunca,
// y si la orden falla o se cancela no se mueve nada.
// Sin conexión, cada acción queda en la cola y se envía sola al reconectar.

const STATUS_LABELS = {
  pendiente: 'Pendiente',
  completada: 'Completada',
  fallida: 'No se pudo',
  cancelada: 'Cancelada',
};

// Qué tiene que hacer el trabajador con cada tipo, en una frase.
function orderInstruction(order) {
  const monto = formatOrderMoney(order.monto, currencyOf(order));
  const equivalente = formatOrderMoney(order.equivalente_cup, 'CUP');
  if (order.tipo === 'venta') {
    return `Entregar ${monto} y cobrar ${equivalente} (tasa ${formatTasa(order.tasa)}).`;
  }
  if (order.tipo === 'compra') {
    return `Recibir ${monto} y pagar ${equivalente} (tasa ${formatTasa(order.tasa)}).`;
  }
  return `Entregar ${monto}. Sin tasa: solo se resta de la caja al confirmar.`;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-ES');
}

function currencyOf(order) {
  const moneda = order?.monedas;
  if (Array.isArray(moneda)) return moneda[0]?.codigo || '';
  return moneda?.codigo || '';
}

function mergePendingOrders(serverOrders, queue, session) {
  const pending = (queue || []).filter((item) => item.status === 'pendiente');
  const byId = new Set((serverOrders || []).map((o) => o.id));
  const merged = [...(serverOrders || [])];

  for (const item of pending) {
    const d = item.data || {};
    if (item.type === 'orden_crear') {
      if (byId.has(d.id)) continue;
      merged.unshift({
        id: d.id,
        codigo: 'PENDIENTE',
        trabajador_id: d.trabajador_id,
        beneficiario_nombre: d.beneficiario_nombre,
        beneficiario_telefono: d.beneficiario_telefono,
        beneficiario_direccion: d.beneficiario_direccion,
        moneda_id: d.moneda_id,
        monto: d.monto,
        tipo: d.tipo || 'entrega',
        tasa: d.tasa ?? null,
        equivalente_cup: d.equivalente_cup ?? null,
        nota: d.nota,
        estado: 'pendiente',
        creada_en: d.ocurrio_en || item.createdAt,
        completada_en: null,
        motivo_fallo: null,
        motivo_cancelacion: null,
        monedas: { codigo: d.moneda_codigo || '' },
        _pending: true,
        _pendingLabel: 'Pendiente de enviar',
      });
      byId.add(d.id);
    } else if (item.type === 'compra_trabajador') {
      if (byId.has(d.id)) continue;
      merged.unshift({
        id: d.id,
        codigo: 'PENDIENTE',
        creada_por: session?.userId || null,
        trabajador_id: session?.userId || null,
        beneficiario_nombre: d.vendedor_nombre,
        beneficiario_telefono: d.vendedor_telefono,
        beneficiario_direccion: d.vendedor_direccion,
        moneda_id: d.moneda_id,
        monto: d.monto,
        tipo: 'compra',
        tasa: d.tasa ?? null,
        equivalente_cup: d.equivalente_cup ?? null,
        nota: d.nota,
        estado: 'completada',
        creada_en: d.ocurrio_en || item.createdAt,
        completada_en: d.ocurrio_en || item.createdAt,
        motivo_fallo: null,
        motivo_cancelacion: null,
        monedas: { codigo: d.moneda_codigo || '' },
        _pending: true,
        _pendingLabel: 'Compra pendiente de enviar',
      });
      byId.add(d.id);
    } else if (item.type === 'orden_confirmar') {
      const idx = merged.findIndex((o) => o.id === d.orden_id);
      if (idx >= 0) merged[idx] = { ...merged[idx], estado: 'completada', _pending: true, _pendingLabel: 'Entrega pendiente de enviar' };
    } else if (item.type === 'orden_fallida') {
      const idx = merged.findIndex((o) => o.id === d.orden_id);
      if (idx >= 0) merged[idx] = { ...merged[idx], estado: 'fallida', motivo_fallo: d.motivo, _pending: true, _pendingLabel: 'Marcado pendiente de enviar' };
    } else if (item.type === 'orden_cancelar') {
      const idx = merged.findIndex((o) => o.id === d.orden_id);
      if (idx >= 0) merged[idx] = { ...merged[idx], estado: 'cancelada', motivo_cancelacion: d.motivo, _pending: true, _pendingLabel: 'Cancelación pendiente de enviar' };
    }
  }

  // solicitudes pendientes locales
  return merged;
}

function mergePendingSolicitudes(server, queue) {
  const pending = (queue || []).filter((item) => item.status === 'pendiente');
  const byId = new Set((server || []).map((s) => s.id));
  const merged = [...(server || [])];
  for (const item of pending) {
    const d = item.data || {};
    if (item.type === 'solicitud_fondo') {
      if (byId.has(d.id)) continue;
      merged.unshift({
        id: d.id,
        moneda_id: d.moneda_id,
        monto: d.monto,
        nota: d.nota,
        estado: 'pendiente',
        creada_en: d.ocurrio_en || item.createdAt,
        respuesta: null,
        monedas: { codigo: d.moneda_codigo || '' },
        _pending: true,
      });
      byId.add(d.id);
    } else if (item.type === 'resolver_fondo') {
      const idx = merged.findIndex((s) => s.id === d.solicitud_id);
      if (idx >= 0) merged[idx] = { ...merged[idx], estado: d.aprobar ? 'aprobada' : 'rechazada', _pending: true };
    }
  }
  return merged;
}

function groupBalances(balances) {
  const byWorker = new Map();
  for (const balance of balances) {
    const nombre = balance.nombre || 'Trabajador';
    if (!byWorker.has(nombre)) byWorker.set(nombre, { nombre, saldos: [] });
    byWorker.get(nombre).saldos.push(balance);
  }
  return [...byWorker.values()];
}

export default function Orders({ session, onBack }) {
  const online = useOnlineStatus();
  const isBoss = session?.role === 'jefe';

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [monedas, setMonedas] = useState([]);
  const [workers, setWorkers] = useState([]);
  const [balances, setBalances] = useState([]);
  const [orders, setOrders] = useState([]);
  const [solicitudes, setSolicitudes] = useState([]);
  const [receipts, setReceipts] = useState(() => loadDeliveryReceipts());
  const [pendingCount, setPendingCount] = useState(() => countPendingItems(loadSyncQueue()));

  const [workerId, setWorkerId] = useState('');
  const [beneficiary, setBeneficiary] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [currency, setCurrency] = useState('');
  const [amount, setAmount] = useState('');
  const [orderType, setOrderType] = useState('venta');
  const [rate, setRate] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');
  const [formWorking, setFormWorking] = useState(false);

  const [feedback, setFeedback] = useState(null);
  const [action, setAction] = useState(null);
  const [actionText, setActionText] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionWorking, setActionWorking] = useState(false);
  // Cuando confirmar falla por fondo, se ofrece pedir fondo por esa orden.
  const [fundOffer, setFundOffer] = useState(null);

  const [savedAt, setSavedAt] = useState(() => getOfflineStatus().savedAt);

  async function reload() {
    setLoading(true);
    setLoadError('');
    try {
      const scope = session?.userId ? { userId: session.userId, orgId: session.orgId || '' } : undefined;
      const [loadedMonedas, loadedBalances, loadedOrders, loadedSolicitudes] = await Promise.all([
        fetchMonedas(scope),
        fetchBalances(scope),
        fetchRealOrders(session, scope),
        fetchSolicitudes(session, scope),
      ]);
      setMonedas(loadedMonedas);
      setBalances(applyPendingBalanceEffects(loadedBalances, loadSyncQueue(), loadedOrders, session?.userId));
      setOrders(loadedOrders);
      setSolicitudes(loadedSolicitudes);
      setSavedAt(getOfflineStatus().savedAt);
      setCurrency((current) => current || loadedMonedas.find((m) => m.codigo === 'USD')?.id || loadedMonedas[0]?.id || '');
      if (isBoss) {
        const loadedWorkers = await fetchRealWorkers(session, scope);
        setWorkers(loadedWorkers);
        setWorkerId((current) => current || loadedWorkers[0]?.id || '');
      }
    } catch (loadErr) {
      setLoadError(loadErr.message || 'No se pudieron cargar las órdenes.');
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
  }, [online, formSuccess, feedback]);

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

  const selectedWorker = workers.find((w) => w.id === workerId) || null;
  const selectedMoneda = monedas.find((m) => m.id === currency) || null;
  const myBalances = balances.filter((b) => {
    // Sin caja central: el jefe ve las cajas de sus trabajadores;
    // el trabajador, solo la suya.
    if (isBoss) return b.tipo === 'trabajador';
    return b.trabajador_id === session?.userId;
  });

  function clearFormMessages() {
    setFormError('');
    setFormSuccess('');
  }

  async function handleCreate(event) {
    event.preventDefault();
    if (!isBoss) return;

    const parsedCents = parseMoneyToCents(amount);
    if (!workerId) {
      setFormError('Selecciona un trabajador.');
      return;
    }
    if (!beneficiary.trim()) {
      setFormError('Ingresa el nombre del beneficiario. El teléfono y la dirección son opcionales.');
      return;
    }
    if (!currency) {
      setFormError('Selecciona la moneda.');
      return;
    }
    if (parsedCents === null) {
      setFormError('El monto debe ser mayor que 0 (máximo dos decimales).');
      return;
    }
    const conTasa = orderType === 'compra' || orderType === 'venta';
    const tasaCents = conTasa ? parseTasaToCents(rate) : null;
    if (conTasa && selectedMoneda?.es_base) {
      setFormError(
        'La compra y la venta van en una divisa (USD, EUR…), no en CUP. Para entregar pesos elige el tipo Entrega.',
      );
      return;
    }
    if (conTasa && tasaCents === null) {
      setFormError('Escribe la tasa de esta orden, mayor que 0. Ej. 960.');
      return;
    }

    setFormError('');
    setFormSuccess('');
    setFormWorking(true);

    const payload = buildCreateOrderPayload({
      trabajadorId: workerId,
      monedaId: currency,
      monedaCodigo: selectedMoneda?.codigo || '',
      montoCents: parsedCents,
      beneficiario: beneficiary,
      telefono: phone,
      direccion: address,
      nota: note,
      tipo: orderType,
      tasaCents,
    });

    try {
      const result = await submitCreateOrder(payload);
      setBeneficiary('');
      setPhone('');
      setAddress('');
      setAmount('');
      setRate('');
      setNote('');
      if (result.enviado) {
        setFormSuccess(
          `Orden de ${ORDER_TYPE_LABELS[orderType].toLowerCase()} ${result.resultado?.codigo || ''} creada para ` +
            `${selectedWorker?.nombre || 'el trabajador'}: ${formatOrderMoney(parsedCents, selectedMoneda?.codigo || '')}` +
            (payload.equivalente_cup
              ? ` a tasa ${formatTasa(payload.tasa)} = ${formatOrderMoney(payload.equivalente_cup, 'CUP')}`
              : '') +
            '. Queda pendiente, sin comisiones.',
        );
      } else {
        setFormSuccess(
          isOnline()
            ? 'Orden registrada en este dispositivo: se está enviando y aparecerá al trabajador al confirmarse. Si la señal falla, queda pendiente y se reintenta sola.'
            : 'Sin conexión: la orden quedó pendiente en este dispositivo y se enviará sola cuando vuelva internet.',
        );
      }
      setPendingCount(countPendingItems(loadSyncQueue()));
      await reload();
    } catch (createError) {
      setFormError(createError.message || 'No se pudo crear la orden.');
    } finally {
      setFormWorking(false);
    }
  }

  function startAction(order, type) {
    setAction({ orderId: order.id, type });
    setActionText('');
    setActionError('');
    setFeedback(null);
    setFundOffer(null);
  }

  function closeAction() {
    setAction(null);
    setActionText('');
    setActionError('');
  }

  async function handleActionSubmit(event) {
    event.preventDefault();
    if (!action) return;

    const target = orders.find((order) => order.id === action.orderId);
    if (!target) return;
    const label = `${target.beneficiario_nombre} · ${formatOrderMoney(target.monto, currencyOf(target))}`;
    const text = actionText.trim();

    if (!text) {
      setActionError(
        action.type === 'deliver'
          ? 'Escribe un resumen corto de lo hecho.'
          : 'Escribe el motivo.',
      );
      return;
    }

    setActionError('');
    setActionWorking(true);

    try {
      if (action.type === 'deliver') {
        const payload = buildConfirmPayload({
          ordenId: target.id,
          etiqueta: `${ORDER_TYPE_LABELS[target.tipo] || 'Entrega'}: ${label}`,
          resumen: text,
        });
        const result = await submitConfirmOrder(payload);
        if (result.enviado) {
          saveDeliveryReceipt(target.id, text);
          setReceipts(loadDeliveryReceipts());
          setFeedback({
            type: 'success',
            message:
              target.tipo === 'venta'
                ? `Venta confirmada con ${target.beneficiario_nombre}: salieron ${formatOrderMoney(target.monto, currencyOf(target))} y entraron ${formatOrderMoney(target.equivalente_cup, 'CUP')} en la caja. Sin comisiones.`
                : target.tipo === 'compra'
                  ? `Compra confirmada con ${target.beneficiario_nombre}: entraron ${formatOrderMoney(target.monto, currencyOf(target))} y salieron ${formatOrderMoney(target.equivalente_cup, 'CUP')} de la caja. Sin comisiones.`
                  : `Entrega confirmada a ${target.beneficiario_nombre}: se descontaron ${formatOrderMoney(target.monto, currencyOf(target))} de la caja del trabajador. Sin comisiones.`,
          });
        } else {
          saveDeliveryReceipt(target.id, text);
          setReceipts(loadDeliveryReceipts());
          setFeedback({
            type: 'success',
            message: 'Confirmación registrada: tu caja ya se actualizó en pantalla y el envío va detrás; si la señal falla, queda pendiente y se reintenta solo, sin duplicarse.',
          });
        }
      } else if (action.type === 'fail') {
        const payload = buildFailPayload({ ordenId: target.id, motivo: text, etiqueta: `No se pudo: ${label}` });
        const result = await submitFailOrder(payload);
        setFeedback({
          type: 'success',
          message: result.enviado
            ? 'Orden marcada como "No se pudo". No se movió dinero.'
            : 'Sin conexión: el "No se pudo" quedó pendiente y se enviará solo cuando vuelva internet. No se movió dinero.',
        });
      } else {
        const payload = buildCancelPayload({ ordenId: target.id, motivo: text, etiqueta: `Cancelar: ${label}` });
        const result = await submitCancelOrder(payload);
        setFeedback({
          type: 'success',
          message: result.enviado
            ? `Orden de ${target.beneficiario_nombre} cancelada. No se movió dinero.`
            : 'Sin conexión: la cancelación quedó pendiente y se enviará sola cuando vuelva internet. No se movió dinero.',
        });
      }

      closeAction();
      setPendingCount(countPendingItems(loadSyncQueue()));
      await reload();
    } catch (operationError) {
      const message = operationError.message || 'No se pudo actualizar la orden.';
      setActionError(message);
      // Fondo insuficiente al entregar: ofrecer pedir fondo por esa orden.
      if (action.type === 'deliver' && message.includes('fondo suficiente')) {
        setFundOffer(target);
      }
    } finally {
      setActionWorking(false);
    }
  }

  async function handleRequestFund(order) {
    setFeedback(null);
    setFundOffer(null);

    // En una compra lo que falta es CUP para pagar; en venta/entrega,
    // la moneda de la orden para entregar.
    const esCompra = order.tipo === 'compra';
    const monedaBase = monedas.find((m) => m.es_base);
    const monedaId = esCompra && monedaBase ? monedaBase.id : order.moneda_id;
    const montoCents = esCompra ? order.equivalente_cup : order.monto;
    const payload = buildSolicitudPayload({
      monedaId,
      montoCents,
      nota: `Para completar la orden ${order.codigo || ''} con ${order.beneficiario_nombre}.`,
      etiqueta: `Pedir fondo: ${formatOrderMoney(montoCents, esCompra ? 'CUP' : currencyOf(order))}`,
    });

    try {
      const result = await submitSolicitudFondo(payload);
      setFeedback({
        type: 'success',
        message: result.enviado
          ? 'Fondo solicitado al jefe. Cuando lo apruebe, podrás confirmar la orden.'
          : 'Sin conexión: la solicitud de fondo quedó pendiente y se enviará sola cuando vuelva internet.',
      });
      await reload();
    } catch (requestError) {
      setFeedback({ type: 'error', message: requestError.message || 'No se pudo solicitar fondo.' });
    }
  }

  async function handleResolve(solicitud, aprobar) {
    setFeedback(null);

    const payload = buildResolverPayload({
      solicitudId: solicitud.id,
      aprobar,
      montoCents: solicitud.monto,
      respuesta: aprobar ? 'Fondo aprobado' : 'Fondo rechazado',
      etiqueta: `${aprobar ? 'Aprobar' : 'Rechazar'} fondo: ${formatOrderMoney(solicitud.monto, currencyOf(solicitud))}`,
    });

    try {
      const result = await submitResolverFondo(payload);
      setFeedback({
        type: 'success',
        message: result.enviado
          ? aprobar
            ? 'Fondo aprobado: el dinero ya está en la caja del trabajador.'
            : 'Solicitud rechazada.'
          : 'Sin conexión: la respuesta quedó pendiente y se enviará sola cuando vuelva internet.',
      });
      await reload();
    } catch (resolveError) {
      setFeedback({ type: 'error', message: resolveError.message || 'No se pudo resolver la solicitud.' });
    }
  }

  const queue = loadSyncQueue();
  const visibleOrders = mergePendingOrders([...orders], queue, session);
  const visibleSolicitudes = mergePendingSolicitudes(solicitudes, queue);
  const pendingSolicitudes = visibleSolicitudes.filter((s) => s.estado === 'pendiente');

  return (
    <section className="card orders" aria-labelledby="orders-title">
      <div className="orders-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="orders-title">Órdenes</h1>
          <p className="hint">
            Del jefe al trabajador: compra, venta o entrega. La tasa de
            cada compra o venta va en la propia orden. Sin comisiones.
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
        <p className="hint">Cargando órdenes…</p>
      ) : loadError ? (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      ) : (
        <>
          {isBoss ? (
            <section aria-label="Dinero de tu equipo">
              {myBalances.length === 0 ? (
                <p className="empty-state">
                  Todavía no hay cajas de trabajadores. Invita a tu primer
                  trabajador y asígnale dinero.
                </p>
              ) : (
                <ul className="worker-cards">
                  {groupBalances(myBalances).map((worker) => (
                    <li className="worker-card" key={worker.nombre}>
                      <span className="worker-card-name">{worker.nombre}</span>
                      <span className="worker-card-balances">
                        {worker.saldos.map((balance) => (
                          <span className="balance-chip" key={balance.cuenta_id}>
                            <span className="balance-chip-code">{balance.moneda_codigo}</span>
                            <strong>{formatOrderMoney(balance.saldo, '')}</strong>
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <section className="balances" aria-label="Mi dinero">
              {myBalances.length === 0 ? (
                <p className="empty-state">
                  Todavía no tienes saldo. Cuando tu jefe te asigne dinero,
                  aparecerá aquí.
                </p>
              ) : (
                myBalances.map((balance) => (
                  <div className="balance" key={balance.cuenta_id}>
                    <span className="balance-label">Saldo {balance.moneda_codigo}</span>
                    <strong className="balance-value">
                      {formatOrderMoney(balance.saldo, balance.moneda_codigo)}
                    </strong>
                  </div>
                ))
              )}
            </section>
          )}

          {feedback && (
            <p
              className={feedback.type === 'error' ? 'form-error feedback' : 'form-success feedback'}
              role={feedback.type === 'error' ? 'alert' : 'status'}
            >
              {feedback.message}
            </p>
          )}

          {isBoss && (
            <form className="login-form order-form" onSubmit={handleCreate} noValidate>
              <h2 className="order-form-title">Nueva orden</h2>
              <p className="hint">
                Solo el nombre y el monto son obligatorios. En compra y
                venta escribe también la tasa de esta orden.
              </p>
              <div className="field">
                <span className="field-label" id="order-type-label">Tipo de orden</span>
                <div className="order-type-tabs" role="group" aria-labelledby="order-type-label">
                  {[
                    ['venta', 'Venta', 'Entrega divisa, cobra CUP'],
                    ['compra', 'Compra', 'Recibe divisa, paga CUP'],
                    ['entrega', 'Entrega', 'Solo entregar, sin tasa'],
                  ].map(([value, label, detail]) => (
                    <button
                      key={value}
                      type="button"
                      className={
                        orderType === value
                          ? `order-type-tab order-type-tab-${value} order-type-tab-active`
                          : `order-type-tab order-type-tab-${value}`
                      }
                      aria-pressed={orderType === value}
                      onClick={() => {
                        setOrderType(value);
                        clearFormMessages();
                      }}
                    >
                      <strong>{label}</strong>
                      <small>{detail}</small>
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label htmlFor="order-worker">Trabajador</label>
                <select
                  id="order-worker"
                  name="order-worker"
                  value={workerId}
                  disabled={workers.length === 0}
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
                        {worker.nombre} · {worker.telefono}
                      </option>
                    ))
                  )}
                </select>
                <small>
                  {workers.length === 0
                    ? 'Invita primero un trabajador en la pantalla Trabajadores.'
                    : 'Su caja se mueve cuando él confirma la orden.'}
                </small>
              </div>

              <div className="field">
                <label htmlFor="order-beneficiary">Nombre de quien recibe el dinero</label>
                <input
                  id="order-beneficiary"
                  name="order-beneficiary"
                  type="text"
                  autoComplete="name"
                  placeholder="Ej. María Pérez"
                  value={beneficiary}
                  onChange={(event) => {
                    setBeneficiary(event.target.value);
                    clearFormMessages();
                  }}
                />
              </div>

              <div className="field-row">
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
                  {monedas.map((moneda) => (
                    <option key={moneda.id} value={moneda.id}>
                      {moneda.codigo} — {moneda.nombre}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="order-amount">Monto en {selectedMoneda?.codigo || 'moneda'}</label>
                <input
                  id="order-amount"
                  name="order-amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Ej. 100"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    clearFormMessages();
                  }}
                />
                <small>Máximo dos decimales. Sin comisiones.</small>
              </div>

              </div>
              {(orderType === 'compra' || orderType === 'venta') && (
                <div className="field">
                  <label htmlFor="order-rate">
                    Tasa de esta orden (CUP por 1 {selectedMoneda?.codigo || 'divisa'})
                  </label>
                  <input
                    id="order-rate"
                    name="order-rate"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Ej. 960"
                    value={rate}
                    onChange={(event) => {
                      setRate(event.target.value);
                      clearFormMessages();
                    }}
                  />
                  <small>
                    {(() => {
                      const cents = parseMoneyToCents(amount);
                      const tasaCents = parseTasaToCents(rate);
                      if (cents && tasaCents) {
                        return (
                          `${formatOrderMoney(cents, selectedMoneda?.codigo || '')} a ${formatTasa(tasaCents / 100)} = ` +
                          `${formatOrderMoney(equivalenteCupCents(cents, tasaCents), 'CUP')} ` +
                          (orderType === 'venta' ? 'que cobra el trabajador.' : 'que paga el trabajador.')
                        );
                      }
                      return 'La tasa queda guardada en la orden; no hay tasa general que cambiar.';
                    })()}
                  </small>
                </div>
              )}
              <details className="optional-details">
                <summary>Datos opcionales (teléfono, dirección, nota)</summary>
                <p className="hint">Si es un cliente fijo, puedes dejarlos vacíos.</p>
              <div className="field">
                <label htmlFor="order-phone">Teléfono del beneficiario (opcional)</label>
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
                <label htmlFor="order-address">Dirección (opcional)</label>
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
                <label htmlFor="order-note">Nota (opcional)</label>
                <textarea
                  id="order-note"
                  name="order-note"
                  rows={2}
                  placeholder="Detalles para la entrega"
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

              <button className="btn" type="submit" disabled={formWorking || workers.length === 0}>
                {formWorking ? 'Creando…' : isOnline() ? 'Crear orden' : 'Guardar pendiente (sin conexión)'}
              </button>
            </form>
          )}

          {pendingSolicitudes.length > 0 && (
            <section className="order-list" aria-labelledby="fund-requests-title">
              <h2 id="fund-requests-title">Solicitudes de fondo pendientes</h2>
              <ul>
                {pendingSolicitudes.map((solicitud) => (
                  <li className="order-card" key={solicitud.id}>
                    <div className="order-card-top">
                      <div>
                        <h3 className="order-beneficiary">
                          {formatOrderMoney(solicitud.monto, currencyOf(solicitud))}
                        </h3>
                      </div>
                      <strong className="order-amount">Pendiente</strong>
                    </div>
                    <p className="order-note">
                      {solicitud.nota || 'El trabajador pide fondo para entregar una orden.'}
                    </p>
                    {isBoss && (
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
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="order-list" aria-labelledby="order-list-title">
            <h2 id="order-list-title">Órdenes</h2>
            <p className="hint order-list-hint">
              {isBoss
                ? 'Solo tú, como jefe, puedes cancelar una orden pendiente. La entrega la confirma el trabajador asignado.'
                : 'Solo tú puedes confirmar o marcar "No se pudo" en tus órdenes asignadas.'}
            </p>

            {visibleOrders.length === 0 ? (
              <p className="empty-state">Aún no hay órdenes. Cuando se cree la primera, aparecerá aquí.</p>
            ) : (
              <ul>
                {[...visibleOrders].sort((a, b) => (a.estado === 'pendiente' ? 0 : 1) - (b.estado === 'pendiente' ? 0 : 1) || String(b.creada_en || '').localeCompare(String(a.creada_en || ''))).map((order) => {
                  const isAssignedWorker =
                    !isBoss && order.trabajador_id === session?.userId;
                  const isActionOpen = action?.orderId === order.id;
                  const receipt = receipts[order.id];

                  return (
                    <li className={order.estado === 'pendiente' ? 'order-card order-card-pending' : 'order-card'} key={order.id}>
                      <div className="order-card-top">
                        <div>
                          <span className={`order-status order-status-${order.estado === 'completada' ? 'delivered' : order.estado === 'fallida' ? 'failed' : order.estado === 'cancelada' ? 'cancelled' : 'pending'}`}>
                            {STATUS_LABELS[order.estado] || order.estado}
                          </span>
                          <span className={`order-type-badge order-type-badge-${order.tipo || 'entrega'}`}>
                            {ORDER_TYPE_LABELS[order.tipo] || 'Entrega'}
                          </span>
                          {order.creada_por && order.creada_por === order.trabajador_id && order.tipo === 'compra' && (
                            <span className="sync-badge">Compra del trabajador</span>
                          )}
                          {order._pending && <span className="sync-badge">{order._pendingLabel || 'Pendiente de enviar'}</span>}
                          <h3 className="order-beneficiary">{order.beneficiario_nombre}</h3>
                        </div>
                        <strong className="order-amount">
                          {formatOrderMoney(order.monto, currencyOf(order))}
                        </strong>
                      </div>

                      <p className="order-instruction">{orderInstruction(order)}</p>

                      <dl className="order-details">
                        <div>
                          <dt>Código</dt>
                          <dd>{order.codigo}</dd>
                        </div>
                        {order.beneficiario_telefono && (
                          <div>
                            <dt>Teléfono</dt>
                            <dd>{order.beneficiario_telefono}</dd>
                          </div>
                        )}
                        {order.beneficiario_direccion && (
                          <div>
                            <dt>Dirección</dt>
                            <dd>{order.beneficiario_direccion}</dd>
                          </div>
                        )}
                        {(order.tipo === 'compra' || order.tipo === 'venta') && (
                          <>
                            <div>
                              <dt>Tasa</dt>
                              <dd>{formatTasa(order.tasa)} CUP</dd>
                            </div>
                            <div>
                              <dt>Equivalente</dt>
                              <dd>{formatOrderMoney(order.equivalente_cup, 'CUP')}</dd>
                            </div>
                          </>
                        )}
                        <div>
                          <dt>Creada</dt>
                          <dd>{formatDate(order.creada_en)}</dd>
                        </div>
                      </dl>

                      {order.nota && <p className="order-note">Nota: {order.nota}</p>}

                      {order.estado === 'completada' && (
                        <p className="order-trace">
                          {receipt
                            ? `Resumen: ${receipt.summary} · ${formatDate(order.completada_en)}`
                            : `Completada · ${formatDate(order.completada_en)}`}
                          {order.conflicto ? ' · En revisión por conflicto' : ''}
                        </p>
                      )}

                      {order.estado === 'fallida' && (
                        <p className="order-trace order-trace-failed">
                          Motivo: {order.motivo_fallo || '—'}
                        </p>
                      )}

                      {order.estado === 'cancelada' && (
                        <p className="order-trace">
                          Cancelada · {formatDate(order.creada_en)}
                          {order.motivo_cancelacion ? ` · Motivo: ${order.motivo_cancelacion}` : ''}
                        </p>
                      )}

                      {order.estado === 'pendiente' && (
                        <div className="order-actions">
                          {isAssignedWorker && (
                            <>
                              <button
                                className="btn btn-small"
                                type="button"
                                onClick={() => startAction(order, 'deliver')}
                              >
                                {order.tipo === 'venta'
                                  ? 'Confirmar venta'
                                  : order.tipo === 'compra'
                                    ? 'Confirmar compra'
                                    : 'Confirmar entrega'}
                              </button>
                              <button
                                className="btn btn-secondary btn-small"
                                type="button"
                                onClick={() => startAction(order, 'fail')}
                              >
                                No se pudo
                              </button>
                            </>
                          )}
                          {isBoss && (
                            <button
                              className="btn btn-secondary btn-small btn-cancel"
                              type="button"
                              onClick={() => startAction(order, 'cancel')}
                            >
                              Cancelar
                            </button>
                          )}
                          {!isBoss && !isAssignedWorker && (
                            <p className="hint">Esta orden no está asignada a ti.</p>
                          )}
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
                          <label htmlFor={`order-action-${order.id}`}>
                            {action.type === 'deliver'
                              ? 'Resumen corto de lo hecho'
                              : action.type === 'fail'
                                ? 'Motivo de "No se pudo"'
                                : 'Motivo de la cancelación'}
                          </label>
                          <input
                            id={`order-action-${order.id}`}
                            name="order-action-text"
                            type="text"
                            autoComplete="off"
                            placeholder={
                              action.type === 'deliver'
                                ? 'Ej. Hecho en mano con el cliente'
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
                                  ? 'Guardar confirmación'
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
        </>
      )}
    </section>
  );
}
