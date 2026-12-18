export const SYNC_QUEUE_KEY = 'fondo.syncQueue.v1';

// Avisa a la app de que entró un pendiente nuevo para que la
// sincronización automática lo intente enviar sin esperar a un botón.
export const SYNC_QUEUE_EVENT = 'fondo:sync-queue';

export const SYNC_STATUS = Object.freeze({
  PENDING: 'pendiente',
  SYNCED: 'sincronizado',
  ERROR: 'error',
});

const SYNC_TYPES = [
  'operacion',
  // 'orden' es solo el ejemplo local viejo: queda pendiente con su aviso,
  // nunca se envía (no tiene RPC). Los tipos nuevos sí tienen RPC real.
  'orden',
  'orden_crear',
  'orden_confirmar',
  'orden_fallida',
  'orden_cancelar',
  'compra_trabajador',
  'solicitud_fondo',
  'resolver_fondo',
  'arqueo',
];
const STATUSES = Object.values(SYNC_STATUS);

function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function isFilledString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isQueueItem(value) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    isFilledString(value.id) &&
    isFilledString(value.sourceId) &&
    SYNC_TYPES.includes(value.type) &&
    value.data &&
    typeof value.data === 'object' &&
    !Array.isArray(value.data) &&
    isFilledString(value.data.id) &&
    STATUSES.includes(value.status) &&
    typeof value.createdAt === 'string' &&
    value.createdAt !== '' &&
    typeof value.updatedAt === 'string' &&
    value.updatedAt !== '' &&
    Number.isSafeInteger(value.attempts) &&
    value.attempts >= 0 &&
    (value.error === null || typeof value.error === 'string') &&
    (value.nextAttemptAt === undefined || value.nextAttemptAt === null ||
      typeof value.nextAttemptAt === 'string') &&
    (value.syncedAt === null || typeof value.syncedAt === 'string')
  );
}

export function loadSyncQueue() {
  try {
    const raw = localStorage.getItem(SYNC_QUEUE_KEY);
    if (!raw) return [];

    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];

    return data.filter(isQueueItem);
  } catch {
    return [];
  }
}

function saveSyncQueue(queue) {
  try {
    // La cola no crece sin fin en el teléfono: se conservan los 20
    // sincronizados más recientes como comprobante; los pendientes y
    // con error nunca se podan.
    const synced = queue.filter((i) => i.status === SYNC_STATUS.SYNCED);
    const keep = synced.length > 20
      ? queue.filter((i) => i.status !== SYNC_STATUS.SYNCED || synced.slice(-20).includes(i))
      : queue;
    localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(keep));
    return true;
  } catch {
    return false;
  }
}

// Añade una operación u orden a la cola. Es idempotente por tipo + id local:
// volver a registrar el mismo registro no crea un segundo pendiente.
export function enqueueSyncItem(type, data) {
  if (!SYNC_TYPES.includes(type) || !data || !isFilledString(data.id)) {
    return null;
  }

  const queue = loadSyncQueue();
  const existing = queue.find(
    (item) => item.type === type && item.sourceId === data.id,
  );

  if (existing) return existing;

  const timestamp = nowIso();
  const item = {
    id: createId(),
    sourceId: data.id,
    type,
    data,
    status: SYNC_STATUS.PENDING,
    attempts: 0,
    error: null,
    nextAttemptAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    syncedAt: null,
  };

  const nextQueue = [...queue, item];
  if (!saveSyncQueue(nextQueue)) return null;
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SYNC_QUEUE_EVENT));
    }
  } catch {
    // Sin evento, la app igual sincroniza al abrir y al volver la red.
  }
  return item;
}

export function countPendingItems(queue = loadSyncQueue()) {
  return queue.filter((item) => item.status === SYNC_STATUS.PENDING).length;
}

function updateItem(itemId, changes) {
  const queue = loadSyncQueue();
  let changed = false;

  const nextQueue = queue.map((item) => {
    if (item.id !== itemId) return item;
    changed = true;
    return { ...item, ...changes, updatedAt: nowIso() };
  });

  if (!changed) return queue;
  saveSyncQueue(nextQueue);
  return nextQueue;
}

export function markItemSynced(itemId) {
  return updateItem(itemId, {
    status: SYNC_STATUS.SYNCED,
    error: null,
    nextAttemptAt: null,
    syncedAt: nowIso(),
  });
}

// Espera creciente entre reintentos: 5 s, 10 s, 20 s, 40 s y tope 60 s.
// Con mala señal no se martilla la red ni se gasta batería/datos; el
// botón de reintento de Sincronización fuerza el envío al momento.
export function retryDelayMs(attempts) {
  return Math.min(60000, 5000 * 2 ** Math.max(0, attempts - 1));
}

// Un fallo de red o del servidor no borra nada: el ítem sigue pendiente y
// guarda el último error para mostrarlo en pantalla.
export function markItemPendingWithError(itemId, message) {
  const queue = loadSyncQueue();
  const current = queue.find((item) => item.id === itemId);
  const attempts = (current?.attempts ?? 0) + 1;
  const error = String(message ?? 'No se pudo sincronizar.').slice(0, 300);

  return updateItem(itemId, {
    status: SYNC_STATUS.PENDING,
    error,
    attempts,
    nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)).toISOString(),
    syncedAt: null,
  });
}

export function markItemAsError(itemId, message) {
  return updateItem(itemId, {
    status: SYNC_STATUS.ERROR,
    error: String(message ?? 'Error de sincronización.').slice(0, 300),
    syncedAt: null,
  });
}
