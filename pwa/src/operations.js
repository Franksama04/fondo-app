import { enqueueOperation } from './syncQueue.js';

const BALANCES_KEY = 'fondo.balances.v1';
const OPERATIONS_KEY = 'fondo.operations.v1';

// Tasas fijas de EJEMPLO (CUP por USD). No son tasas reales.
export const RATES = Object.freeze({
  buy: 950,
  sell: 980,
});

// Saldos iniciales de ejemplo, expresados en centavos (enteros).
export const INITIAL_BALANCES = Object.freeze({
  usdCents: 100000, // USD 1000,00
  cupCents: 0, // CUP 0,00
});

export class OperationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OperationError';
  }
}

function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `operation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isBalances(value) {
  return (
    value &&
    typeof value === 'object' &&
    isNonNegativeInteger(value.usdCents) &&
    isNonNegativeInteger(value.cupCents)
  );
}

function isOperation(value) {
  return (
    value &&
    typeof value.id === 'string' &&
    value.id !== '' &&
    (value.type === 'buy' || value.type === 'sell') &&
    isNonNegativeInteger(value.usdCents) &&
    value.usdCents > 0 &&
    isNonNegativeInteger(value.rate) &&
    value.rate > 0 &&
    isNonNegativeInteger(value.cupCents) &&
    typeof value.createdAt === 'string' &&
    value.createdAt !== ''
  );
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

export function loadBalances() {
  try {
    const raw = localStorage.getItem(BALANCES_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (isBalances(data)) {
        return { usdCents: data.usdCents, cupCents: data.cupCents };
      }
    }
  } catch {
    // Datos corruptos o almacenamiento no disponible: se usan los iniciales.
  }

  const initial = { ...INITIAL_BALANCES };

  try {
    localStorage.setItem(BALANCES_KEY, JSON.stringify(initial));
  } catch {
    // La app sigue funcionando con los saldos en memoria.
  }

  return initial;
}

export function loadOperations() {
  try {
    const raw = localStorage.getItem(OPERATIONS_KEY);
    if (!raw) return [];

    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];

    return data.filter(isOperation);
  } catch {
    return [];
  }
}

// Convierte un monto en USD escrito por la persona usuaria a centavos enteros.
// Acepta coma o punto decimal y como máximo dos decimales.
export function parseUsdToCents(input) {
  const normalized = String(input ?? '')
    .trim()
    .replace(',', '.');

  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const [wholePart, fractionPart = ''] = normalized.split('.');
  const cents = Number(wholePart) * 100 + Number(fractionPart.padEnd(2, '0'));

  return Number.isSafeInteger(cents) ? cents : null;
}

export function recordOperation({ type, amount }) {
  if (type !== 'buy' && type !== 'sell') {
    throw new OperationError('Selecciona si quieres comprar o vender USD.');
  }

  const usdCents = parseUsdToCents(amount);

  if (usdCents === null || usdCents <= 0) {
    throw new OperationError('El monto en USD debe ser mayor que 0 (máximo dos decimales).');
  }

  const rate = RATES[type];
  const cupCents = usdCents * rate;

  if (!Number.isSafeInteger(cupCents)) {
    throw new OperationError('El monto es demasiado grande.');
  }

  const balances = loadBalances();
  let nextBalances;

  if (type === 'sell') {
    if (usdCents > balances.usdCents) {
      throw new OperationError('No tienes suficiente saldo en USD para vender ese monto.');
    }

    nextBalances = {
      usdCents: balances.usdCents - usdCents,
      cupCents: balances.cupCents + cupCents,
    };
  } else {
    if (cupCents > balances.cupCents) {
      throw new OperationError('No tienes suficiente saldo en CUP para comprar ese monto.');
    }

    nextBalances = {
      usdCents: balances.usdCents + usdCents,
      cupCents: balances.cupCents - cupCents,
    };
  }

  if (!isBalances(nextBalances)) {
    throw new OperationError('El monto deja los saldos fuera de rango.');
  }

  const operation = {
    id: createId(),
    type,
    usdCents,
    rate,
    cupCents,
    createdAt: new Date().toISOString(),
  };

  const operations = loadOperations();
  const nextOperations = [...operations, operation];
  const previousBalances = readItem(BALANCES_KEY);
  const previousOperations = readItem(OPERATIONS_KEY);

  try {
    // Se guardan ambos registros; si el segundo falla, se restaura el primero
    // para que ninguna operación quede sin historial.
    localStorage.setItem(BALANCES_KEY, JSON.stringify(nextBalances));
    localStorage.setItem(OPERATIONS_KEY, JSON.stringify(nextOperations));
  } catch {
    restoreItem(BALANCES_KEY, previousBalances);
    restoreItem(OPERATIONS_KEY, previousOperations);
    throw new OperationError('No se pudo guardar la operación en este dispositivo.');
  }

  // La operación ya quedó guardada; se registra como pendiente de sincronizar.
  enqueueOperation(operation);

  return {
    operation,
    balances: nextBalances,
    operations: nextOperations,
  };
}
