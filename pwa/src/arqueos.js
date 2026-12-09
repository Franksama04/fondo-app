import { loadBalances, loadOperations } from './operations.js';
import { loadOrders } from './orders.js';
import { loadWorkers } from './workers.js';

// Los arqueos viven únicamente en este dispositivo. No se sincronizan ni se
// envían a ningún servicio externo.
export const ARQUEOS_KEY = 'fondo.arqueos.v1';

export class ArqueoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArqueoError';
  }
}

function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `arqueo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isInteger(value) {
  return Number.isSafeInteger(value);
}

function isFilledString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isArqueo(value) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    isFilledString(value.id) &&
    isFilledString(value.createdAt) &&
    isFilledString(value.boss) &&
    isNonNegativeInteger(value.expectedUsdCents) &&
    isNonNegativeInteger(value.expectedCupCents) &&
    isNonNegativeInteger(value.countedUsdCents) &&
    isNonNegativeInteger(value.countedCupCents) &&
    isInteger(value.differenceUsdCents) &&
    isInteger(value.differenceCupCents) &&
    typeof value.note === 'string'
  );
}

export function loadArqueos() {
  try {
    const raw = localStorage.getItem(ARQUEOS_KEY);
    if (!raw) return [];

    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];

    return data.filter(isArqueo);
  } catch {
    return [];
  }
}

function saveArqueos(arqueos) {
  try {
    localStorage.setItem(ARQUEOS_KEY, JSON.stringify(arqueos));
  } catch {
    throw new ArqueoError('No se pudo guardar el arqueo en este dispositivo.');
  }
}

// Convierte un monto escrito a centavos enteros. Acepta coma o punto y como
// máximo dos decimales. Un campo vacío se interpreta como 0.
export function parseAmountToCents(input) {
  const normalized = String(input ?? '')
    .trim()
    .replace(',', '.');

  if (normalized === '') return 0;

  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const [wholePart, fractionPart = ''] = normalized.split('.');
  const cents = Number(wholePart) * 100 + Number(fractionPart.padEnd(2, '0'));

  return Number.isSafeInteger(cents) ? cents : null;
}

// La diferencia siempre se calcula en centavos enteros:
// positiva = sobra, negativa = falta, cero = cuadra.
export function calculateDifferenceCents(countedCents, expectedCents) {
  return countedCents - expectedCents;
}

export function getExpectedBalances() {
  const balances = loadBalances();
  return {
    usdCents: balances.usdCents,
    cupCents: balances.cupCents,
  };
}

function signature(arqueo) {
  return [
    arqueo.boss,
    arqueo.expectedUsdCents,
    arqueo.expectedCupCents,
    arqueo.countedUsdCents,
    arqueo.countedCupCents,
    arqueo.note,
  ].join('|');
}

export function createArqueo({ boss, countedUsd, countedCup, note }) {
  const cleanBoss = String(boss ?? '').trim();
  if (!cleanBoss) {
    throw new ArqueoError('No se pudo identificar al jefe de la sesión.');
  }

  const countedUsdCents = parseAmountToCents(countedUsd);
  if (countedUsdCents === null) {
    throw new ArqueoError('El efectivo contado en USD debe ser un monto válido (máximo dos decimales).');
  }

  const countedCupCents = parseAmountToCents(countedCup);
  if (countedCupCents === null) {
    throw new ArqueoError('El efectivo contado en CUP debe ser un monto válido (máximo dos decimales).');
  }

  const expected = getExpectedBalances();
  const arqueo = {
    id: createId(),
    createdAt: nowIso(),
    boss: cleanBoss,
    expectedUsdCents: expected.usdCents,
    expectedCupCents: expected.cupCents,
    countedUsdCents,
    countedCupCents,
    differenceUsdCents: calculateDifferenceCents(countedUsdCents, expected.usdCents),
    differenceCupCents: calculateDifferenceCents(countedCupCents, expected.cupCents),
    note: String(note ?? '').trim(),
  };

  const arqueos = loadArqueos();

  // Evita registrar dos veces el mismo cierre (por ejemplo, un doble toque en
  // el botón) aunque la operación se repita con los mismos datos.
  if (arqueos.some((existing) => signature(existing) === signature(arqueo))) {
    throw new ArqueoError('Este arqueo ya quedó registrado; no se guardó dos veces.');
  }

  saveArqueos([...arqueos, arqueo]);

  return { arqueo, arqueos: [...arqueos, arqueo] };
}

function parseTime(value) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

// El periodo es (desde, hasta]: incluye el cierre final y excluye el anterior,
// para que ninguna operación u orden se cuente en dos periodos.
function isInPeriod(value, fromTime, toTime) {
  const time = parseTime(value);
  if (time === null) return false;
  if (fromTime !== null && time <= fromTime) return false;
  if (toTime !== null && time > toTime) return false;
  return true;
}

export function buildPeriodStats({ from, to, operations = [], orders = [], workers = [] }) {
  const fromTime = from ? parseTime(from) : null;
  const toTime = to ? parseTime(to) : null;
  const workerNameById = new Map(workers.map((worker) => [worker.id, worker.name]));
  const workerStats = new Map();

  const stats = {
    operationsCount: 0,
    totalSoldUsdCents: 0,
    totalSoldCupCents: 0,
    deliveredCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    totalDeliveredUsdCents: 0,
    totalDeliveredCupCents: 0,
    perWorker: [],
  };

  function getWorkerStat(order) {
    const workerId = order.workerId || 'sin-trabajador';

    if (!workerStats.has(workerId)) {
      workerStats.set(workerId, {
        workerId,
        workerName:
          order.workerName || workerNameById.get(workerId) || 'Trabajador',
        deliveredCount: 0,
        failedCount: 0,
        cancelledCount: 0,
        deliveredUsdCents: 0,
        deliveredCupCents: 0,
      });
    }

    return workerStats.get(workerId);
  }

  operations.forEach((operation) => {
    if (!isInPeriod(operation.createdAt, fromTime, toTime)) return;

    stats.operationsCount += 1;

    if (operation.type === 'sell') {
      stats.totalSoldUsdCents += operation.usdCents;
      stats.totalSoldCupCents += operation.cupCents;
    }
  });

  orders.forEach((order) => {
    let eventAt = null;

    if (order.status === 'delivered') eventAt = order.deliveredAt;
    else if (order.status === 'failed') eventAt = order.failedAt;
    else if (order.status === 'cancelled') eventAt = order.cancelledAt;
    else return;

    if (!isInPeriod(eventAt, fromTime, toTime)) return;

    const worker = getWorkerStat(order);

    if (order.status === 'delivered') {
      stats.deliveredCount += 1;
      worker.deliveredCount += 1;

      if (order.currency === 'CUP') {
        stats.totalDeliveredCupCents += order.amountCents;
        worker.deliveredCupCents += order.amountCents;
      } else {
        stats.totalDeliveredUsdCents += order.amountCents;
        worker.deliveredUsdCents += order.amountCents;
      }
    } else if (order.status === 'failed') {
      stats.failedCount += 1;
      worker.failedCount += 1;
    } else if (order.status === 'cancelled') {
      stats.cancelledCount += 1;
      worker.cancelledCount += 1;
    }
  });

  stats.perWorker = [...workerStats.values()].sort((a, b) =>
    a.workerName.localeCompare(b.workerName, 'es'),
  );

  return stats;
}

// Devuelve los periodos delimitados por los arqueos, en orden cronológico.
// El último periodo queda abierto hasta "ahora".
export function buildPeriodReports({
  arqueos = [],
  operations = [],
  orders = [],
  workers = [],
  now = nowIso(),
}) {
  const sorted = [...arqueos].sort(
    (a, b) => (parseTime(a.createdAt) ?? 0) - (parseTime(b.createdAt) ?? 0),
  );
  const reports = [];
  let from = null;

  sorted.forEach((arqueo) => {
    reports.push({
      id: arqueo.id,
      arqueoId: arqueo.id,
      closed: true,
      from,
      to: arqueo.createdAt,
      stats: buildPeriodStats({
        from,
        to: arqueo.createdAt,
        operations,
        orders,
        workers,
      }),
    });
    from = arqueo.createdAt;
  });

  reports.push({
    id: 'periodo-actual',
    arqueoId: null,
    closed: false,
    from,
    to: now,
    stats: buildPeriodStats({ from, to: now, operations, orders, workers }),
  });

  return reports;
}

// Datos que necesita la pantalla en una sola lectura. No modifica nada.
export function loadArqueosSnapshot() {
  return {
    arqueos: loadArqueos(),
    balances: loadBalances(),
    operations: loadOperations(),
    orders: loadOrders(),
    workers: loadWorkers(),
  };
}
