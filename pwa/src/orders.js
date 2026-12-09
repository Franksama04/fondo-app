import { loadBalances, parseUsdToCents } from './operations.js';
import { enqueueOrder } from './syncQueue.js';
import { loadWorkers } from './workers.js';

const ORDERS_KEY = 'fondo.orders.v1';
const WORKER_FUNDS_KEY = 'fondo.workerFunds.v1';
// Misma clave que usa operations.js para los saldos generales. Se duplica aquí
// porque ese módulo no la exporta y no se modifica en esta rebanada.
const BALANCES_KEY = 'fondo.balances.v1';

const CURRENCIES = ['USD', 'CUP'];
const STATUSES = ['pending', 'delivered', 'failed', 'cancelled'];
const CURRENCY_FIELD = { USD: 'usdCents', CUP: 'cupCents' };

// Fondo inicial de ejemplo por trabajador, en centavos enteros. No hay comisiones.
export const INITIAL_WORKER_FUND = Object.freeze({
  usdCents: 100000, // USD 1000,00
  cupCents: 100000, // CUP 1000,00
});

export class OrderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OrderError';
  }
}

function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `order-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isFilledString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isFund(value) {
  return (
    value &&
    typeof value === 'object' &&
    isNonNegativeInteger(value.usdCents) &&
    isNonNegativeInteger(value.cupCents)
  );
}

function isWorkerFunds(value) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every(isFund)
  );
}

function isOrder(value) {
  if (!value || typeof value !== 'object') return false;
  if (!isFilledString(value.id) || !isFilledString(value.workerId)) return false;
  if (
    !isFilledString(value.beneficiary) ||
    !isFilledString(value.phone) ||
    !isFilledString(value.address)
  ) {
    return false;
  }
  if (!CURRENCIES.includes(value.currency)) return false;
  if (!isNonNegativeInteger(value.amountCents) || value.amountCents <= 0) return false;
  if (!STATUSES.includes(value.status)) return false;
  if (!isFilledString(value.createdAt) || !isFilledString(value.updatedAt)) return false;
  if (value.workerName !== undefined && typeof value.workerName !== 'string') return false;
  if (value.note !== undefined && typeof value.note !== 'string') return false;

  // Cada estado guarda su propio rastro para que una orden entregada nunca quede
  // sin el resumen de entrega en el historial local.
  if (value.status === 'delivered') {
    return isFilledString(value.summary) && isFilledString(value.deliveredAt);
  }
  if (value.status === 'failed') {
    return isFilledString(value.failureReason) && isFilledString(value.failedAt);
  }
  if (value.status === 'cancelled') {
    return isFilledString(value.cancelledAt);
  }

  return true;
}

function readItem(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function restoreItem(key, rawValue) {
  try {
    if (rawValue === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, rawValue);
    }
  } catch {
    // Si el almacenamiento no está disponible, no hay nada más que restaurar.
  }
}

// Guarda varias claves como una sola operación. Si una escritura falla, restaura
// las anteriores para que el dinero y el historial no queden desalineados.
function commit(entries) {
  const previous = entries.map(([key]) => [key, readItem(key)]);

  try {
    entries.forEach(([key, value]) => {
      localStorage.setItem(key, JSON.stringify(value));
    });
  } catch {
    previous.forEach(([key, rawValue]) => restoreItem(key, rawValue));
    throw new OrderError('No se pudo guardar la orden en este dispositivo.');
  }
}

export function loadOrders() {
  try {
    const raw = localStorage.getItem(ORDERS_KEY);
    if (!raw) return [];

    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];

    return data.filter(isOrder);
  } catch {
    return [];
  }
}

export function loadWorkerFunds() {
  let stored = {};

  try {
    const raw = localStorage.getItem(WORKER_FUNDS_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (isWorkerFunds(data)) {
        stored = data;
      }
    }
  } catch {
    // Datos corruptos o almacenamiento no disponible: se usan los fondos iniciales.
  }

  const workers = loadWorkers();
  const funds = { ...stored };
  let changed = false;

  workers.forEach((worker) => {
    if (!funds[worker.id]) {
      funds[worker.id] = { ...INITIAL_WORKER_FUND };
      changed = true;
    }
  });

  if (changed) {
    try {
      localStorage.setItem(WORKER_FUNDS_KEY, JSON.stringify(funds));
    } catch {
      // La app sigue funcionando con los fondos en memoria.
    }
  }

  return funds;
}

export function getWorkerFund(workerId) {
  const funds = loadWorkerFunds();
  return funds[workerId] || { ...INITIAL_WORKER_FUND };
}

function findPendingOrder(orders, orderId) {
  const index = orders.findIndex((order) => order.id === orderId);

  if (index === -1) {
    throw new OrderError('No se encontró la orden.');
  }

  if (orders[index].status !== 'pending') {
    throw new OrderError('Esta orden ya no está pendiente.');
  }

  return { index, order: orders[index] };
}

export function createOrder({
  workerId,
  beneficiary,
  phone,
  address,
  currency,
  amount,
  note,
}) {
  const workers = loadWorkers();
  const worker = workers.find((item) => item.id === workerId);

  if (!worker) {
    throw new OrderError('Selecciona un trabajador de la lista local.');
  }

  const cleanBeneficiary = String(beneficiary ?? '').trim();
  if (!cleanBeneficiary) {
    throw new OrderError('Ingresa el nombre del beneficiario.');
  }

  const cleanPhone = String(phone ?? '').trim();
  if (!cleanPhone) {
    throw new OrderError('Ingresa el teléfono del beneficiario.');
  }

  const cleanAddress = String(address ?? '').trim();
  if (!cleanAddress) {
    throw new OrderError('Ingresa la dirección de entrega.');
  }

  if (!CURRENCIES.includes(currency)) {
    throw new OrderError('Selecciona la moneda de la orden (USD o CUP).');
  }

  const amountCents = parseUsdToCents(amount);
  if (amountCents === null || amountCents <= 0) {
    throw new OrderError('El monto debe ser mayor que 0 (máximo dos decimales).');
  }

  const field = CURRENCY_FIELD[currency];
  const funds = loadWorkerFunds();
  const workerFund = funds[worker.id] || { ...INITIAL_WORKER_FUND };

  if (workerFund[field] < amountCents) {
    throw new OrderError(
      `El trabajador ${worker.name} no tiene fondo suficiente en ${currency}. Solicitar fondo.`,
    );
  }

  const balances = loadBalances();
  if (balances[field] < amountCents) {
    throw new OrderError(
      `El saldo general no tiene suficiente ${currency}. Solicitar fondo.`,
    );
  }

  const timestamp = nowIso();
  const order = {
    id: createId(),
    workerId: worker.id,
    workerName: worker.name,
    beneficiary: cleanBeneficiary,
    phone: cleanPhone,
    address: cleanAddress,
    currency,
    amountCents,
    note: String(note ?? '').trim(),
    status: 'pending',
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const orders = loadOrders();
  const nextOrders = [...orders, order];

  commit([[ORDERS_KEY, nextOrders]]);

  // La orden ya quedó guardada; se registra como pendiente de sincronizar.
  enqueueOrder(order);

  return { order, orders: nextOrders };
}

export function confirmDelivery({ orderId, summary }) {
  const orders = loadOrders();
  const { index, order } = findPendingOrder(orders, orderId);

  const cleanSummary = String(summary ?? '').trim();
  if (!cleanSummary) {
    throw new OrderError('Escribe un resumen corto de la entrega.');
  }

  const field = CURRENCY_FIELD[order.currency];
  const balances = loadBalances();
  const funds = loadWorkerFunds();
  const workerFund = funds[order.workerId] || { ...INITIAL_WORKER_FUND };

  // Se vuelve a comprobar el fondo en el momento de entregar: otras órdenes
  // pendientes pueden haber consumido el saldo desde que se creó esta orden.
  if (workerFund[field] < order.amountCents) {
    throw new OrderError(
      `El trabajador no tiene fondo suficiente en ${order.currency}. Solicitar fondo.`,
    );
  }

  if (balances[field] < order.amountCents) {
    throw new OrderError(
      `El saldo general no tiene suficiente ${order.currency}. Solicitar fondo.`,
    );
  }

  const timestamp = nowIso();
  const nextBalances = {
    ...balances,
    [field]: balances[field] - order.amountCents,
  };
  const nextWorkerFund = {
    ...workerFund,
    [field]: workerFund[field] - order.amountCents,
  };
  const nextFunds = {
    ...funds,
    [order.workerId]: nextWorkerFund,
  };
  const nextOrder = {
    ...order,
    status: 'delivered',
    summary: cleanSummary,
    deliveredAt: timestamp,
    updatedAt: timestamp,
  };
  const nextOrders = orders.map((item, itemIndex) =>
    itemIndex === index ? nextOrder : item,
  );

  // Orden + saldos en una sola escritura con rollback: ni la orden queda sin
  // historial ni el dinero puede descontarse dos veces.
  commit([
    [ORDERS_KEY, nextOrders],
    [WORKER_FUNDS_KEY, nextFunds],
    [BALANCES_KEY, nextBalances],
  ]);

  return {
    order: nextOrder,
    orders: nextOrders,
    balances: nextBalances,
    workerFunds: nextFunds,
  };
}

export function failOrder({ orderId, reason }) {
  const orders = loadOrders();
  const { index, order } = findPendingOrder(orders, orderId);

  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new OrderError('Escribe el motivo por el que no se pudo entregar.');
  }

  const timestamp = nowIso();
  const nextOrder = {
    ...order,
    status: 'failed',
    failureReason: cleanReason,
    failedAt: timestamp,
    updatedAt: timestamp,
  };
  const nextOrders = orders.map((item, itemIndex) =>
    itemIndex === index ? nextOrder : item,
  );

  // No se tocan saldos ni fondos: la orden falla y el dinero no se mueve.
  commit([[ORDERS_KEY, nextOrders]]);

  return { order: nextOrder, orders: nextOrders };
}

export function cancelOrder({ orderId, isBoss = false }) {
  if (!isBoss) {
    throw new OrderError('Solo el jefe puede cancelar una orden.');
  }

  const orders = loadOrders();
  const { index, order } = findPendingOrder(orders, orderId);

  const timestamp = nowIso();
  const nextOrder = {
    ...order,
    status: 'cancelled',
    cancelledAt: timestamp,
    updatedAt: timestamp,
  };
  const nextOrders = orders.map((item, itemIndex) =>
    itemIndex === index ? nextOrder : item,
  );

  // Cancelar tampoco mueve dinero.
  commit([[ORDERS_KEY, nextOrders]]);

  return { order: nextOrder, orders: nextOrders };
}
